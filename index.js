import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { resolveGitBashPath } from './shell.js'
import { createBashTool } from './tool.js'

/**
 * dsh-bash-env 的宿主侧管理器。
 *
 * 关键设计（为什么不会再让 DSH 起不来）：
 * - 宿主 composition 只多一个本插件，不替换 ctx.shell、不动 pwsh 行。
 * - 用户选择 Git Bash 后，才在该 Agent 自己的 ctx 上注册一个自定义 bash 工具
 *   （直接实例化官方 LocalBashExecutor，argv 换成 Git Bash），并 restrict pwsh。
 * - 所有注册只影响该 Agent，随 Agent 销毁；全局替换只是对所有 Agent 做同一件事。
 * - 因此不存在替换宿主 shell 时的启动竞态，也不会让 sessionController 不可用。
 */

const STATE_VERSION = 1

const LANGUAGE_RULE = [
  '## Language',
  '- 始终使用简体中文回复用户，除非用户明确要求使用其他语言。代码、命令、路径和标识符保持原样。',
].join('\n')

const BASH_RULE = [
  '## Shell: Git Bash (MSYS2)',
  '- 当前会话的终端是 Git Bash；`pwsh` 不可用，不要调用 PowerShell。',
  '- 使用 POSIX shell 语法。`C:\\dir` 与 `/c/dir` 都可用；需要转换时使用 `cygpath -w` / `cygpath -u`。',
  '- Git Bash 调用原生 Windows 程序时，以 `/` 开头的参数可能被 MSYS 改写；必要时给命令加 `MSYS_NO_PATHCONV=1` 前缀，或用双斜杠表示参数。',
  '- 在 read-only / workspace-write 权限下，Cygwin 需要创建命名管道，而 Windows 低完整性令牌会拒绝，Git Bash 会在启动前失败。遇到该错误时，请让用户把本会话权限切换为「完全访问」(danger-full-access)。',
  '- 本工具的 bash 调用是前台执行；需要后台任务时使用其它可用工具。',
].join('\n')

function stateFile() {
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  return join(home, 'dsh-bash-env', 'state.json')
}

function emptyState() {
  return { version: STATE_VERSION, global: false, sessions: {} }
}

function loadState() {
  try {
    const raw = JSON.parse(readFileSync(stateFile(), 'utf8').replace(/^\uFEFF/, ''))
    const state = emptyState()
    state.global = raw?.global === true
    if (raw?.sessions !== null && typeof raw?.sessions === 'object') {
      for (const [id, mode] of Object.entries(raw.sessions)) {
        if (typeof id === 'string' && (mode === 'bash' || mode === 'pwsh')) state.sessions[id] = mode
      }
    }
    return state
  } catch {
    return emptyState()
  }
}

function idOf(agent) {
  return agent?.session?.id ?? ''
}

/**
 * 会话级 / 全局终端选择器。
 * - `bash` / `pwsh`：只改当前会话（覆盖全局）。
 * - `global`：所有 Agent 用 Git Bash，并清空会话覆盖。
 * - `off`：清空全局和会话覆盖，恢复 PowerShell。
 * - 空参数 / `status`：报告当前状态。
 */
export const inject = ['commands', 'tools', 'agents', 'systemPrompt']
export const name = 'dsh-bash-env'

export function apply(ctx) {
  const state = loadState()
  /** @type {Map<object, { mode?: 'bash'|'pwsh', toolDefinition?: object, toolDispose?: () => void, restriction?: () => void, section?: () => void, busy?: boolean }>} */
  const records = new Map()
  let basePromise
  let defineToolPromise
  let bashPathPromise

  const ensureBase = () => {
    basePromise ??= ctx.loader.import('@deepseek-ai/dsh-bash-local', () => ({})).then((mod) => {
      const Base = mod.LocalBashExecutor ?? mod.default
      if (typeof Base !== 'function') {
        throw new Error('dsh-bash-env: 无法加载 @deepseek-ai/dsh-bash-local，请确认 DSH 版本 >= 0.2.2-rc.1')
      }
      return Base
    })
    return basePromise
  }

  const ensureDefineTool = () => {
    defineToolPromise ??= ctx.loader.import('@deepseek-ai/dsh-tools', () => ({})).then((mod) => {
      if (typeof mod.defineTool !== 'function') throw new Error('dsh-bash-env: 无法加载 defineTool')
      return mod.defineTool
    })
    return defineToolPromise
  }

  const ensureBashPath = () => {
    bashPathPromise ??= Promise.resolve().then(() => resolveGitBashPath(process.env.DSH_GIT_BASH))
    return bashPathPromise
  }

  const save = () => {
    try {
      const file = stateFile()
      mkdirSync(dirname(file), { recursive: true })
      const tmp = `${file}.${process.pid}.tmp`
      writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
      renameSync(tmp, file)
    } catch (error) {
      ctx.logger.warn(`dsh-bash-env: 无法保存终端状态：${String(error)}`)
    }
  }

  const overrideOf = (agent) => state.sessions[idOf(agent)]
  const modeOf = (agent) => {
    const explicit = overrideOf(agent)
    if (explicit === 'bash' || explicit === 'pwsh') return explicit
    return state.global ? 'bash' : 'pwsh'
  }
  const scopeOf = (agent) => {
    if (overrideOf(agent) !== undefined) return 'session'
    return state.global ? 'global' : 'default'
  }
  const statusLine = (agent) => `mode=${modeOf(agent)} scope=${scopeOf(agent)}`
  const humanStatus = (agent) => {
    const mode = modeOf(agent) === 'bash' ? 'Git Bash' : 'PowerShell'
    const scope = scopeOf(agent)
    const scopeText = scope === 'global' ? '全局' : scope === 'session' ? '仅本会话' : '默认'
    return `当前终端：${mode}（${scopeText}）\n${statusLine(agent)}`
  }
  const permissionNote = (agent) => {
    try {
      const policy = ctx.get('sandboxPolicy')?.resolve({ session: agent.session })
      if (policy !== undefined && policy.mode !== 'danger-full-access') {
        return '\n注意：当前会话权限不是「完全访问」，执行 bash 前请先切换到「完全访问」；Cygwin 在受限令牌下无法启动。'
      }
    } catch {
      // 权限服务不可用时只提示工具本身的错误。
    }
    return ''
  }

  const unmountBash = (record) => {
    try {
      record.restriction?.()
    } catch {
      // 旧限制可能已随 Agent 销毁。
    }
    try {
      record.section?.()
    } catch {
      // 旧 section 可能已随 Agent 销毁。
    }
    try {
      record.toolDispose?.()
    } catch {
      // 旧工具注册可能已随 Agent 销毁。
    }
    record.restriction = undefined
    record.section = undefined
    record.toolDispose = undefined
    record.mode = 'pwsh'
  }

  const mountBash = async (agent, record) => {
    const Base = await ensureBase()
    const defineTool = await ensureDefineTool()
    const bashPath = await ensureBashPath()
    if (record.toolDefinition === undefined) {
      // 关键：在独立的 shell 隔离域里实例化官方执行器。直接放在 agent.ctx 上会
      // 撞上宿主已注册的 pwsh shell（service "shell" has been registered）。
      const isolated = agent.ctx.isolate('shell')
      // 直接实例化执行器没有 fiber 的 inject 声明，这里把 subprocess 作为
      // 自有属性挂到隔离上下文上；执行器只读取这一个宿主服务。
      const subprocess = ctx.get('subprocess')
      if (subprocess !== undefined) {
        Object.defineProperty(isolated, 'subprocess', { value: subprocess, configurable: true })
      }
      record.toolDefinition = createBashTool({
        Base,
        defineTool,
        ctx: isolated,
        bashPath,
        onWarning: (message) => ctx.logger.warn(`dsh-bash-env: ${message}`),
      })
    }
    record.toolDispose = agent.ctx.tools.register(record.toolDefinition)
    record.restriction = agent.ctx.tools.restrict({ deny: ['pwsh'] })
    try {
      record.section = agent.ctx.systemPrompt.section({
        name: 'dsh-bash-env/gitbash',
        order: 1010,
        text: () => BASH_RULE,
      })
    } catch (error) {
      ctx.logger.warn(`dsh-bash-env: 无法添加 Git Bash 提示：${String(error)}`)
    }
    record.mode = 'bash'
  }

  /**
   * 把当前选择同步到单个 Agent。
   * 所有注册都挂在 agent.ctx 上，因此只影响该 Agent，并随它销毁。
   */
  const applyAgent = async (agent) => {
    let record = records.get(agent)
    if (record === undefined) {
      record = {}
      records.set(agent, record)
    }
    if (record.busy === true) return false
    const desired = modeOf(agent)
    if (record.mode === desired) return true

    record.busy = true
    try {
      unmountBash(record)
      if (desired === 'bash') await mountBash(agent, record)
      return true
    } catch (error) {
      ctx.logger.warn(`dsh-bash-env: 无法为 Agent 应用终端设置：${String(error)}`)
      try {
        const file = join(dirname(stateFile()), 'last-error.txt')
        mkdirSync(dirname(file), { recursive: true })
        writeFileSync(file, `${new Date().toISOString()}\n${error instanceof Error ? error.stack ?? error.message : String(error)}\n`, 'utf8')
      } catch {
        // 诊断文件写不进去就只依赖 logger。
      }
      return false
    } finally {
      record.busy = false
    }
  }

  const release = (agent) => {
    const record = records.get(agent)
    if (record === undefined) return
    unmountBash(record)
    records.delete(agent)
  }

  const applyAll = async () => {
    await Promise.all(ctx.agents.list().map((agent) => applyAgent(agent)))
  }

  // 所有 Agent 都有中文回复规则；Git Bash 说明只挂在切换后的 Agent 上。
  ctx.effect(() =>
    ctx.systemPrompt.section({
      name: 'dsh-bash-env/language',
      order: 1005,
      text: () => LANGUAGE_RULE,
    }),
  )

  // 双保险：restrict 负责“看不到”，guard 负责“就算调用也拒绝”。
  ctx.effect(() =>
    ctx.tools.guard((exec) => {
      if (exec.name !== 'bash' && exec.name !== 'pwsh') return undefined
      const agent = ctx.agents.currentInitiator()
      if (agent === undefined) return undefined
      const mode = modeOf(agent)
      if (exec.name === 'bash' && mode !== 'bash') {
        return 'Git Bash 尚未为此会话启用。请用输入框旁的终端选择器切换到 Git Bash。'
      }
      if (exec.name === 'pwsh' && mode === 'bash') {
        return '此会话已切换到 Git Bash，pwsh 不可用。'
      }
      return undefined
    }),
  )

  ctx.effect(() => {
    const disposers = [
      ctx.on('agent/created', ({ agent }) => {
        void applyAgent(agent)
      }),
      ctx.on('agent/disposed', ({ agent }) => release(agent)),
    ]
    return () => {
      for (const dispose of disposers) dispose()
      for (const agent of [...records.keys()]) release(agent)
    }
  })

  ctx.effect(() =>
    ctx.commands.register({
      name: 'terminal',
      description: '切换当前会话的终端：PowerShell / Git Bash，或全局替换',
      input: { hint: 'status | pwsh | bash | global | off' },
      handler: async ({ agent, rawInput }) => {
        const id = idOf(agent)
        const arg = rawInput.trim().toLowerCase()

        if (arg === '' || arg === 'status') {
          return { kind: 'success', text: humanStatus(agent) }
        }

        if (arg === 'bash' || arg === 'gitbash') {
          state.sessions[id] = 'bash'
          save()
          await applyAgent(agent)
          return {
            kind: 'success',
            text: `已切换为 Git Bash（仅本会话）。${permissionNote(agent)}\n${statusLine(agent)}`,
          }
        }

        if (arg === 'pwsh' || arg === 'powershell') {
          state.sessions[id] = 'pwsh'
          save()
          await applyAgent(agent)
          return {
            kind: 'success',
            text: `已切换为 PowerShell（仅本会话）。\n${statusLine(agent)}`,
          }
        }

        if (arg === 'global') {
          state.global = true
          state.sessions = {}
          save()
          await applyAll()
          ctx.logger.warn(
            'dsh-bash-env: 已启用全局替换——所有 Agent 的终端都是 Git Bash，pwsh 被隐藏；依赖 PowerShell 的 Agent/子代理可能异常。',
          )
          return {
            kind: 'success',
            text: `⚠️ 已全局切换到 Git Bash：所有 Agent 都失去 pwsh，依赖 PowerShell 的 Agent/子代理会异常。可随时选择「PowerShell」恢复。\n${statusLine(agent)}`,
          }
        }

        if (arg === 'off' || arg === 'reset') {
          state.global = false
          state.sessions = {}
          save()
          await applyAll()
          return {
            kind: 'success',
            text: `已恢复默认：所有 Agent 使用 PowerShell。\n${statusLine(agent)}`,
          }
        }

        return { kind: 'error', text: '用法：/terminal status | pwsh | bash | global | off' }
      },
    }),
  )

  // 选择器挂载时读取状态：用只读 HTTP 路由，避免每次打开页面都往会话日志里写
  // 一次 /terminal status 命令记录。
  const webServer = ctx.get('webServer')
  if (webServer !== undefined) {
    ctx.effect(() =>
      webServer.register({
        path: '/plugins/dsh-bash-env/terminal-state',
        resource: (request) => {
          const url = new URL(request.url)
          const sessionId = url.searchParams.get('session') ?? ''
          const agent = ctx.agents.get(sessionId)
          const mode = agent !== undefined ? modeOf(agent) : (state.sessions[sessionId] ?? (state.global ? 'bash' : 'pwsh'))
          const scope = agent !== undefined
            ? scopeOf(agent)
            : state.sessions[sessionId] !== undefined
              ? 'session'
              : state.global
                ? 'global'
                : 'default'
          return new Response(JSON.stringify({ mode, scope }), {
            headers: { 'content-type': 'application/json; charset=utf-8' },
          })
        },
      }),
    )
  }

  if (state.global) {
    ctx.logger.warn(
      'dsh-bash-env: 全局替换处于开启状态——所有 Agent 的终端都是 Git Bash，pwsh 被隐藏；依赖 PowerShell 的 Agent/子代理可能异常。',
    )
  }
  for (const agent of ctx.agents.list()) {
    void applyAgent(agent)
  }
}
