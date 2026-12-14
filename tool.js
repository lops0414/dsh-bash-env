import { isAbsolute, posix, resolve as resolvePath } from 'node:path'

/**
 * 自定义 bash 工具：直接实例化官方 LocalBashExecutor，但把 argv 换成 Git Bash。
 *
 * 为什么不挂官方 tool-bash + shell 服务：
 * Cordis 的普通服务查找会优先命中 Host realm，Agent ctx 上再 provide 一个
 * shell 并不能可靠地让 tool-bash 用上它（我们实测 tool-bash 仍会执行 pwsh）。
 * 因此这里绕过 ctx.shell，直接复用 LocalBashExecutor 的进程机制（超时、
 * 输出截断、spill、终止），只把工具面注册到 Agent 作用域。
 *
 * 后台任务通过 ctx.jobs 注册，和官方 bash 工具使用同一套 job_output /
 * job_list / job_kill 与完成通知。
 *
 * 执行主机（execution host）：工具声明 `host: 'bound'`，因此当会话选中远端
 * 主机时，DSH 会把调用连同 `exec.host`（{ id, cwd }）一起交给我们；我们在
 * 远端分支里通过 `ctx.execHosts` 定义一段自包含函数，交给目标机器用
 * POSIX `bash -c` 执行，而不是退回本机、也不靠 ssh 转述。
 */
const DEFAULT_TIMEOUT_MS = 120000
const MAX_TIMEOUT_MS = 600000
const BACKGROUND_TIMEOUT_MS = 24 * 60 * 60 * 1000
const MAX_OUTPUT_BYTES = 64000
const MAX_SPILL_BYTES = 64 * 1024 * 1024
const GRACE_MS = 3000

/** 执行主机确认「本次运行启动的进程都已结束」后返回的取消码。 */
const EXPORT_HOST_RUN_STOPPED = 'EXEC_HOST_RUN_STOPPED'
/** 连接在守护进程作答前断开的错误码：无法判断命令是否仍在运行。 */
const EXEC_HOST_OUTCOME_UNKNOWN = 'EXEC_HOST_OUTCOME_UNKNOWN'

const field = (value) => ({ get: () => value })

function executorConfig(timeoutMs, maxTimeoutMs) {
  return {
    cwd: field(undefined),
    timeoutMs: field(timeoutMs),
    maxTimeoutMs: field(maxTimeoutMs),
    maxOutputBytes: field(MAX_OUTPUT_BYTES),
    maxSpillBytes: field(MAX_SPILL_BYTES),
    graceMs: field(GRACE_MS),
  }
}

function streamText(output) {
  if (!output.truncated) return output.text
  return `${output.text}\n[output truncated; full output: ${output.spillPath ?? '(unavailable)'}]`
}

function renderResult(result) {
  const out = streamText(result.stdout)
  const err = streamText(result.stderr)
  let body = out
  if (err.length > 0) {
    if (body.length > 0 && !body.endsWith('\n')) body += '\n'
    body += `[stderr]\n${err}`
  }
  if (body.length === 0) body = '(no output)'

  const markers = []
  if (result.timedOut) markers.push(`[timed out after ${result.timeoutMs}ms]`)
  if (result.signal !== null) markers.push(`[killed by signal: ${result.signal}]`)
  else if (typeof result.exitCode === 'number' && result.exitCode !== 0) markers.push(`[exit code: ${result.exitCode}]`)
  if (markers.length === 0) return body
  if (!body.endsWith('\n')) body += '\n'
  return body + markers.join('\n')
}

/** 进程的 stdout/stderr 作为 jobs 的非消费拉取源；进程在 run() 里才 spawn。 */
function processSources(proc) {
  const source = (channel) => ({
    channel,
    read: (fromByte) => {
      const live = proc()
      return live === undefined
        ? { text: '', nextOffset: fromByte, lossy: false }
        : live.observed[channel].readFrom(fromByte)
    },
  })
  return [source('stdout'), source('stderr')]
}

/** 把进程终态映射成 jobs 的 outcome。 */
function processOutcome(proc) {
  if (proc.status === 'killed') {
    return {
      status: 'killed',
      detail: proc.signal !== null ? `signal: ${proc.signal}` : 'killed before exit',
    }
  }
  return { status: 'completed', detail: `exit code: ${proc.exitCode ?? 0}` }
}

/** 把异步准备 + 进程生命周期包装成 jobs 的同步 hooks。 */
function processJob(start, outcome) {
  const controller = new AbortController()
  let proc
  return {
    cancel: (reason) => {
      if (controller.signal.aborted) return
      controller.abort(reason)
      proc?.kill?.()
    },
    done: (async () => {
      try {
        proc = await start(controller.signal)
        try {
          if (controller.signal.aborted) proc.kill?.()
        } finally {
          await proc.done
        }
        return outcome(proc)
      } catch (error) {
        return {
          status: controller.signal.aborted && proc === undefined ? 'killed' : 'failed',
          detail: error instanceof Error ? error.message : String(error),
        }
      }
    })(),
  }
}

/* ------------------------------------------------------------------ *
 * 执行主机（远端）分支
 * ------------------------------------------------------------------ */

/**
 * 在目标机器上跑一条命令。
 *
 * **这段函数的源码会被 `execHosts.define()` 序列化后送到远端运行**，因此只能
 * 引用参数 `request` 与远端上下文 `host`，不能闭包本文件里的任何变量。
 * 与官方 `@deepseek-ai/dsh-tool-bash` 的 exec-host 实现保持同一语义：
 * 用守护进程的环境、以 `bash -c` 执行，命令退出后按字节预算保留各流的尾部，
 * 并把目标机器报告的沙箱事实原样带回。
 *
 * @param request - 命令、目标目录、相对 workdir 与每流字节上限。
 * @param host - 远端上下文（fs / path / cwd / platform / limits / exec）。
 * @returns `exited` 正常结束；`workdir` 目录不可用；`platform` 目标不是 POSIX。
 */
async function remoteBashCommand(request, host) {
  if (host.platform === 'win32') return { kind: 'platform', platform: host.platform }
  const base = request.cwd === undefined ? host.cwd : request.cwd
  const cwd = request.workdir === undefined ? base : host.path.resolve(base, request.workdir)
  let directory = false
  try {
    directory = (await host.fs.stat(cwd)).isDirectory()
  } catch (missing) {
    // 目录不存在或不可读，统一在下面报成不可用的 workdir。
  }
  if (!directory) return { kind: 'workdir', cwd }
  // 一个字符串结果最多按 2 字节/UTF-16 码元计，码元不会超过它的 UTF-8 字节数；
  // 结果里还有 cwd，长度由调用方给出，这里一并扣掉。
  const budget = Math.max(
    0,
    Math.min(request.maxBytes, Math.floor((host.limits.maxMessageBytes - 4096 - 2 * cwd.length) / 4)),
  )
  const tail = (text, discarded) => {
    const bytes = Buffer.from(text, 'utf8')
    if (bytes.length <= budget) return { text, truncated: discarded }
    let start = bytes.length - budget
    // 从字符边界开始：跳过 UTF-8 续字节，避免把中文截成乱码。
    while (start < bytes.length && ((bytes[start] & 0xc0) === 0x80)) start += 1
    return { text: bytes.subarray(start).toString('utf8'), truncated: true }
  }
  const result = await host.exec(['/usr/bin/env', 'bash', '-c', request.command], { cwd })
  const sandbox = result.sandbox
  return {
    kind: 'exited',
    cwd,
    exitCode: result.exitCode,
    signal: result.signal,
    stdout: tail(result.stdout, result.stdoutTruncated),
    stderr: tail(result.stderr, result.stderrTruncated),
    ...(sandbox === undefined ? {} : { sandbox }),
  }
}

/**
 * 远端结果的校验器。
 *
 * `execHosts.define()` 只要求 `result` 提供 `safeParse`（见 `dsh-exec-host` 的
 * `definition.result.safeParse(value)`），所以这里用一个自带 `safeParse` 的结构
 * 校验器：不新增 `zod` 依赖，也不会因为 DSH 内部 zod 版本变化而失效。
 */
const REMOTE_RESULT = {
  safeParse(value) {
    const fail = (reason) => ({ success: false, error: new Error(reason) })
    const isStream = (stream) =>
      stream !== null
      && typeof stream === 'object'
      && typeof stream.text === 'string'
      && typeof stream.truncated === 'boolean'
    if (value === null || typeof value !== 'object') return fail('result is not an object')
    switch (value.kind) {
      case 'exited':
        if (typeof value.cwd !== 'string') return fail('exited result has no cwd')
        if (!isStream(value.stdout)) return fail('exited result has no stdout stream')
        if (!isStream(value.stderr)) return fail('exited result has no stderr stream')
        return { success: true, data: value }
      case 'workdir':
        return typeof value.cwd === 'string' ? { success: true, data: value } : fail('workdir result has no cwd')
      case 'platform':
        return typeof value.platform === 'string'
          ? { success: true, data: value }
          : fail('platform result has no platform')
      default:
        return fail(`unknown result kind "${String(value.kind)}"`)
    }
  },
}

/**
 * 远端「解析后运行」需要的目录：本机视角下这条命令会落在远端哪个目录。
 * 只是给人看的标签，真正的解析在远端函数里用 `host.path.resolve` 完成。
 */
function requestedDirectory(target, workdir) {
  if (workdir === undefined) return target.cwd ?? '.'
  return posix.isAbsolute(workdir) || target.cwd === undefined ? workdir : posix.join(target.cwd, workdir)
}

/** 远端拒绝（workdir 不可用 / 非 POSIX）转成给模型看的错误。 */
function remoteRefusal(outcome, hostId) {
  if (outcome.kind === 'workdir') {
    return new Error(`workdir "${outcome.cwd}" is not a directory on host "${hostId}"`)
  }
  return new Error(`bash runs only on POSIX hosts; host "${hostId}" runs on ${outcome.platform}`)
}

/** 远端结果渲染成和本地一致的模型可见文本。 */
function renderRemote(outcome) {
  const stream = (value, label) => value.truncated
    ? `${value.text}\n[${label} truncated; earlier output was dropped on the execution host]`
    : value.text
  let body = stream(outcome.stdout, 'stdout')
  const err = stream(outcome.stderr, 'stderr')
  if (err.length > 0) {
    if (body.length > 0 && !body.endsWith('\n')) body += '\n'
    body += `[stderr]\n${err}`
  }
  if (body.length === 0) body = '(no output)'
  const markers = []
  if (outcome.signal !== null) markers.push(`[killed by signal: ${outcome.signal}]`)
  else if (typeof outcome.exitCode === 'number' && outcome.exitCode !== 0) markers.push(`[exit code: ${outcome.exitCode}]`)
  if (markers.length === 0) return body
  if (!body.endsWith('\n')) body += '\n'
  return body + markers.join('\n')
}

/**
 * 本机没有可用 Git Bash 时的提示。
 *
 * 现在 bash 在所有终端模式下都注册（见 index.js），所以「PowerShell 模式 + 本机」
 * 也可能调到它；此时必须给出可操作的错误，而不是静默退回 PowerShell。
 */
const MISSING_GIT_BASH = [
  '本机未找到 Git Bash（MSYS2），无法在本地执行这条命令。',
  '可以：① 在设置页里显式指定 Git Bash 路径；② 把本会话切到远端执行主机（bash 会在那台机器上以 POSIX bash 执行）；',
  '③ 如果只需要 PowerShell，请改用 `pwsh` 工具。',
].join('\n')

/**
 * 生成一个注册到 Agent ctx 的 bash 工具定义。
 *
 * @param options.Base 官方 LocalBashExecutor 类（通过 loader.import 加载）。
 * @param options.defineTool 官方 defineTool。
 * @param options.ctx Agent 的 scoped Context。
 * @param options.resolveBashPath 惰性解析本机 Git Bash 路径（找不到时抛错）。
 * @param options.bashPath 已解析好的 Git Bash 路径（与 resolveBashPath 二选一）。
 * @param options.onWarning 需要记录但不暴露给模型的告警。
 */
export function createBashTool({
  Base,
  defineTool,
  ctx,
  resolveBashPath,
  bashPath,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  onWarning,
}) {
  /** 本次调用要用的 Git Bash 可执行文件；解析失败时换成可操作的说明。 */
  const bashExecutable = async () => {
    try {
      const resolved = typeof resolveBashPath === 'function'
        ? await resolveBashPath()
        : bashPath
      if (typeof resolved === 'string' && resolved.length > 0) return resolved
      throw new Error('解析结果为空')
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      throw new Error(`${MISSING_GIT_BASH}\n（解析失败：${detail}）`)
    }
  }

  class GitBashLocal extends Base {
    async execute(spec) {
      // 路径按调用解析：设置页改路径、或本机后来才装好 Git Bash，都不必等重挂工具。
      const executable = await bashExecutable()
      // Windows 原生程序默认按控制台代码页（通常 936/GBK）输出中文。
      // 每次调用先切到 65001，让 cmd / powershell / python 等也输出 UTF-8；
      // POSIX 工具的 locale 由 spawnSpec 里的 LANG/LC_ALL 固定为 UTF-8。
      const prefix = process.platform === 'win32'
        ? 'chcp.com 65001 >/dev/null 2>&1 || true\n'
        : ''
      return this.executeArgv(spec, [executable, '--noprofile', '--norc', '-c', prefix + spec.command])
    }

    spawnSpec(spec, argv, stdoutMaxBytes, signal) {
      const spawn = super.spawnSpec(spec, argv, stdoutMaxBytes, signal)
      return {
        ...spawn,
        env: {
          ...spawn.env,
          LANG: 'C.UTF-8',
          LC_ALL: 'C.UTF-8',
          LC_CTYPE: 'C.UTF-8',
          PYTHONUTF8: '1',
          PYTHONIOENCODING: 'utf-8',
          // wsl.exe 默认输出 UTF-16LE（中文会变成乱码，需要 tr -d '\0' 之类的土办法）。
          // WSL_UTF8=1 让它改输出 UTF-8，pipe/重定向都正常。
          WSL_UTF8: '1',
        },
      }
    }
  }

  // 一个执行器同时服务前台和后台：后台显式传 24h 超时，前台把模型给的
  // timeoutMs 夹到 600000。两个执行器会在同一个 isolate ctx 上重复注册
  // shell 服务，所以这里只实例化一次。
  const executor = new GitBashLocal(ctx, executorConfig(timeoutMs, BACKGROUND_TIMEOUT_MS))

  /* ---------------------------------------------------------------- *
   * 执行主机：注册表与远端函数
   * ---------------------------------------------------------------- */

  /**
   * 已定义的远端函数缓存。
   *
   * `ctx.tools` 的注册表可能随插件重载更换，所以按注册表实例缓存：换一个
   * registry 就重新 `define` 一次（只是序列化源码，不连远端）。
   */
  let remoteDefinition

  const execHostRegistry = () => {
    const registry = ctx.get('execHosts')
    if (registry === undefined || typeof registry.define !== 'function') {
      throw new Error(
        'execution host support is unavailable in this composition: ctx.execHosts is missing (mount the exec-host bundle)',
      )
    }
    return registry
  }

  const remoteRunner = () => {
    const registry = execHostRegistry()
    if (remoteDefinition?.registry === registry) return remoteDefinition
    remoteDefinition = { registry, run: registry.define(remoteBashCommand, { result: REMOTE_RESULT }) }
    return remoteDefinition
  }

  /**
   * 这条调用要带到远端的沙箱策略。
   *
   * 与 `@deepseek-ai/dsh-sandbox` 的 `remoteSandboxPolicy` 等价：模式原样传，
   * workspaceRoot 换成**目标机器上的**目录（远端路径语义）；本机的
   * additionalWritableRoots 与 sessionId 不传（前者是本机目录，后者是本地会话
   * 身份）。`danger-full-access` 且没指定目录时不传策略——不传本身就是该模式。
   */
  const remoteSandboxPolicy = async (policy, target, signal) => {
    if (policy === undefined) return undefined
    if (target.cwd !== undefined) return { mode: policy.mode, workspaceRoot: target.cwd }
    if (policy.mode === 'danger-full-access') return undefined
    const registry = execHostRegistry()
    const capabilities = await registry.capabilities(registry.handle(target.id), { signal })
    return { mode: policy.mode, workspaceRoot: capabilities.cwd }
  }

  /**
   * 在远端跑一条前台命令。
   * @returns 远端结果，或超时后的 `timedOut` 标记。
   */
  const runRemote = async (target, request, signal, callTimeoutMs) => {
    const { registry, run } = remoteRunner()
    const handle = registry.handle(target.id)
    const sandbox = await remoteSandboxPolicy(request.sandboxPolicy, target, signal)
    const timeout = new AbortController()
    const timer = setTimeout(
      () => timeout.abort(new Error(`timed out after ${callTimeoutMs}ms`)),
      callTimeoutMs,
    )
    try {
      const outcome = await run(
        handle,
        {
          command: request.command,
          cwd: target.cwd,
          workdir: request.workdir,
          maxBytes: request.maxBytes,
        },
        {
          signal: AbortSignal.any([signal, timeout.signal]),
          ...(sandbox === undefined ? {} : { sandbox }),
        },
      )
      return { timedOut: false, outcome }
    } catch (error) {
      if (signal.aborted || !timeout.signal.aborted) throw error
      return { timedOut: true, outcome: undefined }
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * 远端分支的入口。
   *
   * 与本地分支的关键差异：
   * - 不做「必须 danger-full-access 才能启动 Git Bash」的检查（那是 Windows 本地
   *   执行器限制 Cygwin/命名管道的问题，与远端 POSIX 无关）；
   * - 不传 chcp / LANG / LC_ALL / PYTHONUTF8 那套 Windows 补丁，也不传 DSH_* 环境；
   * - workdir 用远端路径语义；目录不存在时给出可读错误。
   */
  const executeOnExecHost = async (args, exec, target) => {
    const agent = exec.agent
    const policy = agent === undefined
      ? undefined
      : (() => {
        try {
          return ctx.get('sandboxPolicy')?.resolve({ session: agent.session })
        } catch (error) {
          onWarning?.(`无法读取沙箱策略：${String(error)}`)
          return undefined
        }
      })()

    const request = {
      command: args.command,
      workdir: args.workdir,
      maxBytes: MAX_OUTPUT_BYTES,
      sandboxPolicy: policy,
    }

    if (args.run_in_background === true) {
      const jobs = ctx.get('jobs')
      if (jobs === undefined) {
        throw new Error('background jobs are unavailable in this composition (ctx.jobs is missing)')
      }
      const { registry, run } = remoteRunner()
      const handle = registry.handle(target.id)
      const jobId = jobs.start({
        kind: 'bash',
        label: args.command,
        ...exec.callId === undefined
          ? {}
          : { toolCall: { callId: exec.callId, ...exec.rootCallId === undefined ? {} : { rootCallId: exec.rootCallId } } },
        ...agent === undefined ? {} : { owner: agent.id },
        run: (job) => {
          // 后台任务比启动它的调用活得久，所以只由 job 自己的取消来终止这次运行。
          const controller = new AbortController()
          const done = (async () => {
            let outcome
            try {
              const sandbox = await remoteSandboxPolicy(request.sandboxPolicy, target, controller.signal)
              outcome = await run(
                handle,
                {
                  command: request.command,
                  cwd: target.cwd,
                  workdir: request.workdir,
                  maxBytes: request.maxBytes,
                },
                {
                  signal: controller.signal,
                  awaitStop: true,
                  ...(sandbox === undefined ? {} : { sandbox }),
                },
              )
            } catch (error) {
              const code = error?.code
              if (code === EXPORT_HOST_RUN_STOPPED || controller.signal.aborted) {
                return { status: 'killed', detail: `stopped on host "${target.id}"` }
              }
              if (code === EXEC_HOST_OUTCOME_UNKNOWN) {
                return {
                  status: 'failed',
                  detail: `the connection to host "${target.id}" ended before the command finished, `
                    + `so whether it still runs there is unknown: ${error?.message ?? String(error)}`,
                }
              }
              return { status: 'failed', detail: error instanceof Error ? error.message : String(error) }
            }
            if (outcome.kind !== 'exited') {
              return { status: 'failed', detail: remoteRefusal(outcome, target.id).message }
            }
            const append = (stream, channel) => {
              if (stream.text.length === 0) return
              job.append(stream.text, { channel, ...stream.truncated ? { gapBefore: true } : {} })
            }
            append(outcome.stdout, 'stdout')
            append(outcome.stderr, 'stderr')
            return {
              status: outcome.exitCode === null ? 'killed' : 'completed',
              detail: `exit code on host "${target.id}": ${outcome.exitCode ?? 0}`,
              ...outcome.exitCode === null ? {} : { exitCode: outcome.exitCode },
              ...outcome.signal === null ? {} : { signal: outcome.signal },
            }
          })()
          return {
            cancel: (reason) => { controller.abort(new Error(reason ?? 'the background job was stopped')) },
            done,
          }
        },
      })
      return `background job started: ${jobId}\n[status: running on host "${target.id}" at ${requestedDirectory(target, args.workdir)}]`
    }

    const limit = args.timeoutMs === undefined
      ? timeoutMs
      : Math.min(MAX_TIMEOUT_MS, Math.max(1, args.timeoutMs))
    const { timedOut, outcome } = await runRemote(target, request, exec.signal, limit)
    if (timedOut) {
      return `(no output)\n[timed out after ${limit}ms; the command may still run on host "${target.id}"]`
    }
    if (outcome.kind !== 'exited') throw remoteRefusal(outcome, target.id)
    return renderRemote(outcome)
  }

  /* ---------------------------------------------------------------- *
   * 本地分支（Git Bash / MSYS2）
   * ---------------------------------------------------------------- */

  const executeOnLocalBash = async (args, exec) => {
    const agent = exec.agent
    if (agent !== undefined) {
      try {
        const policy = ctx.get('sandboxPolicy')?.resolve({ session: agent.session })
        if (policy !== undefined && policy.mode !== 'danger-full-access') {
          throw new Error(
            `Git Bash 无法在 ${policy.mode} 权限下启动（Cygwin 需要命名管道，Windows 低完整性令牌会拒绝）。请先把本会话权限切换为「完全访问」(danger-full-access)。`,
          )
        }
      } catch (error) {
        if (error instanceof Error && error.message.startsWith('Git Bash 无法在')) throw error
        onWarning?.(`无法读取沙箱策略：${String(error)}`)
      }
    }

    const workdir = await (async () => {
      let base = process.cwd()
      if (agent !== undefined) {
        try {
          const workingDirectory = ctx.get('workingDirectory')
          if (workingDirectory !== undefined) base = await workingDirectory.ensure(agent, exec.signal)
        } catch (error) {
          onWarning?.(`无法读取会话工作目录，回退到进程目录：${String(error)}`)
        }
      }
      if (args.workdir === undefined) return base
      return isAbsolute(args.workdir) ? args.workdir : resolvePath(base, args.workdir)
    })()

    let dshEnv
    try {
      const shellEnv = ctx.get('shellEnv')
      if (shellEnv !== undefined && typeof shellEnv.collect === 'function') dshEnv = shellEnv.collect(exec)
    } catch (error) {
      onWarning?.(`无法收集 DSH_* 环境：${String(error)}`)
    }

    if (args.run_in_background === true) {
      const jobs = ctx.get('jobs')
      if (jobs === undefined) {
        throw new Error('background jobs are unavailable in this composition (ctx.jobs is missing)')
      }
      let proc
      const jobId = jobs.start({
        kind: 'bash',
        label: args.command,
        ...exec.callId === undefined
          ? {}
          : { toolCall: { callId: exec.callId, ...exec.rootCallId === undefined ? {} : { rootCallId: exec.rootCallId } } },
        ...agent === undefined ? {} : { owner: agent.id },
        output: processSources(() => proc),
        run: () => {
          const hooks = processJob(
            async (signal) => {
              const spec = executor.resolve({
                command: args.command,
                workdir,
                timeoutMs: BACKGROUND_TIMEOUT_MS,
                ...dshEnv === undefined ? {} : { dshEnv },
                signal,
              })
              proc = await executor.execute(spec)
              return proc
            },
            processOutcome,
          )
          return { done: hooks.done, cancel: hooks.cancel }
        },
      })
      return `background job started: ${jobId}\n[status: running]`
    }

    const spec = executor.resolve({
      command: args.command,
      workdir,
      ...args.timeoutMs === undefined
        ? {}
        : { timeoutMs: Math.min(MAX_TIMEOUT_MS, Math.max(1, args.timeoutMs)) },
      ...dshEnv === undefined ? {} : { dshEnv },
      signal: exec.signal,
    })
    const handle = await executor.execute(spec)
    await handle.done
    return renderResult(await handle.result())
  }

  return defineTool({
    name: 'bash',
    description: [
      'Execute a bash command and return stdout/stderr.',
      'In a Git Bash (MSYS2) session it runs in Git Bash; when the session targets an execution host it runs there as POSIX bash.',
      'Each call runs in a fresh non-login shell; pass `workdir` instead of using `cd`.',
      'Set `run_in_background: true` to start a background job and return its job id; collect with job_output, stop with job_kill.',
      'On Windows, Windows paths (`C:\\dir`) and POSIX paths (`/c/dir`) both work; convert with cygpath when needed.',
      'Provide `description` before `command` in the arguments.',
    ].join(' '),
    parameters: {
      description: {
        type: 'string',
        required: true,
        description: 'Clear, concise description of what this command does in active voice (5-10 words, shown in the UI).',
      },
      command: {
        type: 'string',
        required: true,
        description: 'The bash command to execute.',
      },
      timeoutMs: {
        type: 'number',
        description: 'Timeout in milliseconds. Defaults to the configured terminal timeout; capped at 600000. Ignored for background jobs.',
      },
      workdir: {
        type: 'string',
        description: 'Working directory for this command. Defaults to the session workspace; a relative path resolves against it.',
      },
      run_in_background: {
        type: 'boolean',
        description: 'Run in the background and return a job id immediately (collect with job_output, stop with job_kill). No timeout applies.',
      },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    // 声明「绑定的执行主机」：选中远端主机时 DSH 会把调用交给我们（exec.host），
    // 而不是以 HOST_UNSUPPORTED 拒绝。不声明就等于「只在本机跑」。
    host: 'bound',
    async execute(args, exec) {
      if (exec.host !== undefined) return executeOnExecHost(args, exec, exec.host)
      return executeOnLocalBash(args, exec)
    },
  })
}
