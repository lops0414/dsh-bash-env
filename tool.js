import { isAbsolute, resolve as resolvePath } from 'node:path'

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
 */
const DEFAULT_TIMEOUT_MS = 120000
const MAX_TIMEOUT_MS = 600000
const BACKGROUND_TIMEOUT_MS = 24 * 60 * 60 * 1000
const MAX_OUTPUT_BYTES = 64000
const MAX_SPILL_BYTES = 64 * 1024 * 1024
const GRACE_MS = 3000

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

/**
 * 生成一个注册到 Agent ctx 的 bash 工具定义。
 *
 * @param options.Base 官方 LocalBashExecutor 类（通过 loader.import 加载）。
 * @param options.defineTool 官方 defineTool。
 * @param options.ctx Agent 的 scoped Context。
 * @param options.bashPath Git Bash 的 bash.exe 路径。
 * @param options.onWarning 需要记录但不暴露给模型的告警。
 */
export function createBashTool({ Base, defineTool, ctx, bashPath, timeoutMs = DEFAULT_TIMEOUT_MS, onWarning }) {
  class GitBashLocal extends Base {
    async execute(spec) {
      // Windows 原生程序默认按控制台代码页（通常 936/GBK）输出中文。
      // 每次调用先切到 65001，让 cmd / powershell / python 等也输出 UTF-8；
      // POSIX 工具的 locale 由 spawnSpec 里的 LANG/LC_ALL 固定为 UTF-8。
      const prefix = process.platform === 'win32'
        ? 'chcp.com 65001 >/dev/null 2>&1 || true\n'
        : ''
      return this.executeArgv(spec, [bashPath, '--noprofile', '--norc', '-c', prefix + spec.command])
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

  return defineTool({
    name: 'bash',
    description: [
      'Execute a bash command in Git Bash (MSYS2) and return stdout/stderr.',
      'Each call runs in a fresh non-login shell; pass `workdir` instead of using `cd`.',
      'Set `run_in_background: true` to start a background job and return its job id; collect with job_output, stop with job_kill.',
      'Windows paths (`C:\\dir`) and POSIX paths (`/c/dir`) both work; convert with cygpath when needed.',
      'Commands run with the harness process authority after the session is switched to full access.',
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
        description: 'Working directory for this command. Defaults to the session workspace.',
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
    async execute(args, exec) {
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
    },
  })
}
