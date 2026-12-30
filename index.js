import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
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

const STATE_VERSION = 2
const DEFAULT_TIMEOUT_MS = 120000
const MAX_TIMEOUT_MS = 600000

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
  '- `bash` 按会话所选主机执行：主机是 local 时走 Git Bash；选中远端执行主机时在目标机器上以 POSIX `bash` 执行，路径、目录和命令都按那台机器的 Linux 语义（`C:\\dir` 那套不适用）。',
  '- 需要后台任务时传 `run_in_background: true`，用 `job_output` 收回输出、`job_kill` 终止；后台任务绑定启动时选中的主机。',
].join('\n')

/**
 * 切回 PowerShell 后写进系统提示的规则。
 *
 * 会话中途切换时，模型上下文里往往还留着“本会话用 Git Bash”的旧印象。现在 `bash`
 * 在所有终端模式下都可用（本机走 Git Bash），所以这条规则的重点变成：本机用 pwsh，
 * 远端用 bash，且 pwsh 只在本机有效。
 */
const PWSH_RULE = [
  '## Shell: PowerShell',
  '- 本会话的终端是 PowerShell：**本机**命令请用 `pwsh` 工具。',
  '- `bash` 工具在这个模式下同样可用：本机调用时它用 Git Bash（MSYS2）执行；若会话已切到执行主机（远端），它在那台机器上以 POSIX bash 执行。',
  '- `pwsh` 只在本机可用：会话选中远端主机时不要调用 `pwsh`，改用 `bash`。',
  '- 如果某个工具报告“未知工具”，说明本会话的工具目录还没刷新：请如实告知用户，让用户重新发起一轮或新开会话。',
].join('\n')

/** WSL 模式：命令在 Linux 里跑，文件工具仍用 Windows 路径。 */
const WSL_RULE = [
  '## Shell: WSL (Linux)',
  '- 当前会话的 `bash` 工具运行在 WSL Linux 里，不是 Git Bash，也不是 Windows PowerShell；`pwsh` 不可用。',
  '- 路径是 Linux 形式：会话工作区映射到 `/mnt/<盘符>/...`，例如 `C:\\a\\b` → `/mnt/c/a/b`；需要转换时用 `wslpath -w` / `wslpath -u`。',
  '- `read` / `write` / `edit` / `glob` / `grep` 这些文件工具仍然接收 Windows 路径（`D:\\...`），不要把 `/mnt/...` 传给它们。',
  '- 构建缓存已重定向到 /dev/shm；静态链接的程序（Go、musl）不会走加速，`/mnt` 访问会明显变慢。',
  '- 本模式下的 `bash` 由 dsh-wsl-shift 提供，它没有声明执行主机支持：会话选中远端主机时调用 `bash` 会以 HOST_UNSUPPORTED 失败，需要先切回 `local` 主机。',
].join('\n')

/**
 * Windows PowerShell 5.1 的 Get-Content / Select-String / Import-Csv 默认按
 * ANSI/OEM 读取文件，读 UTF-8 中文文件会乱码。PowerShell 7 本身默认 UTF-8，
 * 加上这些默认参数也无害。
 *
 * 注入点是 `ctx.shell.resolve(request)`：只改传给执行器的 spec.command，
 * 不碰工具参数 `args.command`。因此工具卡片、job label、会话日志里显示的
 * 永远是模型写的原始命令，看不到这段 preamble。
 */
const PS_UTF8_PREAMBLE =
  "$PSDefaultParameterValues['Get-Content:Encoding']='utf8'; " +
  "$PSDefaultParameterValues['Select-String:Encoding']='utf8'; " +
  "$PSDefaultParameterValues['Import-Csv:Encoding']='utf8'; "

/** 只在命令确实用到受影响的 cmdlet（含别名）时才注入，避免给每条命令加无用语句。 */
const PS_NEEDS_UTF8 = /(?:^|[^A-Za-z0-9_.-])(Get-Content|gc|cat|type|Select-String|sls|Import-Csv|ipcsv)(?![A-Za-z0-9_-])/i

/** 包装函数的全局标记：跨插件实例识别“已经包过”，避免重复包裹导致递归。 */
const UTF8_WRAPPER = Symbol.for('dsh-bash-env.utf8Wrapper')
const UTF8_ORIGINAL = Symbol.for('dsh-bash-env.utf8Original')
const STDERR_REPAIRED = Symbol.for('dsh-bash-env.stderrRepaired')

function stateFile() {
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  return join(home, 'dsh-bash-env', 'state.json')
}

function emptyState() {
  return {
    version: STATE_VERSION,
    global: false,
    defaultMode: 'pwsh',
    bashPath: '',
    timeoutMs: DEFAULT_TIMEOUT_MS,
    pwshUtf8: true,
    sessions: {},
  }
}

function loadState() {
  try {
    const raw = JSON.parse(readFileSync(stateFile(), 'utf8').replace(/^\uFEFF/, ''))
    const state = emptyState()
    state.global = raw?.global === true
    state.defaultMode = raw?.defaultMode === 'bash' ? 'bash' : raw?.defaultMode === 'wsl' ? 'wsl' : 'pwsh'
    state.bashPath = typeof raw?.bashPath === 'string' ? raw.bashPath : ''
    state.pwshUtf8 = raw?.pwshUtf8 !== false
    const timeout = Number(raw?.timeoutMs)
    if (Number.isFinite(timeout)) state.timeoutMs = Math.min(MAX_TIMEOUT_MS, Math.max(1000, Math.trunc(timeout)))
    if (raw?.sessions !== null && typeof raw?.sessions === 'object') {
      for (const [id, mode] of Object.entries(raw.sessions)) {
        if (typeof id === 'string' && (mode === 'bash' || mode === 'pwsh' || mode === 'wsl')) state.sessions[id] = mode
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
 * 进程级的“会话注册表”：记录本插件在该会话名下注册过的所有 disposer
 * （bash 工具、system prompt section、隐藏 pwsh 的限制）。
 *
 * 为什么要放在 globalThis 而不是普通变量：
 * tools.register / restrict / systemPrompt.section 的 disposer 锚定在调用时的 ctx
 * 上（即 agent.ctx）。插件一旦热重载换实例，旧实例的 disposer 就不再被我们持有，
 * 但那些注册仍然挂在 Agent 上——于是出现“切到 PowerShell 了，bash 却还在工具目录里”
 * 或者“pwsh 被旧限制永久隐藏”。按 sessionId 记住它们，新实例也能撤销。
 */
const SESSION_REGISTRY_KEY = Symbol.for('dsh-bash-env.sessionRegistrations')

function sessionRegistry() {
  if (globalThis[SESSION_REGISTRY_KEY] === undefined) globalThis[SESSION_REGISTRY_KEY] = new Map()
  return globalThis[SESSION_REGISTRY_KEY]
}

function trackRegistration(sessionId, dispose) {
  if (typeof dispose !== 'function' || sessionId.length === 0) return
  const registry = sessionRegistry()
  const set = registry.get(sessionId) ?? new Set()
  set.add(dispose)
  registry.set(sessionId, set)
}

function untrackRegistration(sessionId, dispose) {
  const registry = sessionRegistry()
  const set = registry.get(sessionId)
  if (set === undefined) return
  set.delete(dispose)
  if (set.size === 0) registry.delete(sessionId)
}

/**
 * 撤销某个会话名下所有仍登记的注册（任意插件实例注册的都算）。
 * @returns 实际撤销成功的条数。
 */
function releaseSessionRegistrations(sessionId) {
  if (sessionId.length === 0) return 0
  const registry = sessionRegistry()
  const set = registry.get(sessionId)
  if (set === undefined) return 0
  registry.delete(sessionId)
  let released = 0
  for (const dispose of set) {
    try {
      dispose()
      released += 1
    } catch {
      // 所属 fiber 可能已销毁，注册随之消失。
    }
  }
  return released
}

/** 该会话名下已登记的注册数量（诊断用）。 */
function sessionRegistrationCount(sessionId) {
  return sessionRegistry().get(sessionId)?.size ?? 0
}

/**
 * 查询工具是否仍注册在该 Agent 的 scope 里（并尊重 restrict）。
 *
 * 不能只依赖 `tools.get(name, agent)`：0.3.0 的 `get()` 查该 scope 选中的 root registry，
 * PTC/program root 只暴露 `run_code`，已注册的 `bash`/`pwsh` 会返回 undefined；用它做
 * 健康检查会让插件误判并无限重挂（每轮注册又触发 tools/change，最终堆满宿主内存）。
 * `registered(name, agent)` 直接查 scope 的注册/限制、不经过 root，是正确判据；
 * 旧版没有它时退回 `get`。
 */
const TOOL_COMPOSITION_ERROR = 'INVALID_TOOL_COMPOSITION'

/** DSH 的 ToolCompositionError：同名定义不止一份，或注册表包含成环。 */
function isToolCompositionError(error) {
  return (
    error !== null &&
    typeof error === 'object' &&
    (error.code === TOOL_COMPOSITION_ERROR || error.name === 'ToolCompositionError')
  )
}

export function isToolRegistered(tools, name, agent) {
  if (tools === undefined || tools === null) return false
  try {
    if (typeof tools.registered === 'function') return tools.registered(name, agent) !== undefined
    return typeof tools.get === 'function' && tools.get(name, agent) !== undefined
  } catch (error) {
    // ToolCompositionError 表示同名定义不止一份或包含成环：注册不但存在，而且已经
    // 冲突。必须按「存在」返回——若按「缺失」处理，健康检查会不断重挂，又会撞回
    // 同一个冲突，形成新的 tools/change 自激循环。冲突本身交给 registerOwnTool
    // 的诊断与状态端点呈现。
    // 其余异常（服务不可用、方法抛错等）无法证明工具存在，按不可见处理。
    if (isToolCompositionError(error)) return true
    return false
  }
}

/**
 * 某个终端模式下，本插件的注册是否已经「健康」到可以不再重挂。
 *
 * 纯函数，便于回归测试；调用方只负责把实时可见性传进来。
 * - `bash` 必须存在（所有终端模式都由本插件或 dsh-wsl-shift 提供）；
 * - Git Bash 模式：`pwsh` 必须被隐藏；
 * - pwsh 模式：挂载时 `pwsh` 就不存在（`pwshAvailable !== true`，例如最小化预设）
 *   不算不健康，否则会因预设本来没有 `pwsh` 而反复重挂；挂载时它还在、现在却消失
 *   才是漂移，重挂一次后 `pwshAvailable` 会被重新记录，不会成环；
 * - WSL 模式：其余由对方的 ready/代数检查处理。
 */
export function isTerminalModeHealthy({ desired, bashVisible, pwshVisible, pwshAvailable }) {
  if (bashVisible !== true) return false
  if (desired === 'bash') return pwshVisible !== true
  if (desired === 'pwsh') return pwshAvailable !== true || pwshVisible === true
  return true
}

/**
 * dsh-wsl-shift 的联动握手（由对方发布到 globalThis）。
 *
 * 约定：对方 ready 时暴露 createTool/status/onReady；我方在选中 wsl 时调用
 * createTool 注册工具，并在自身启用期间发布 __DSH_BASH_ENV__ 让对方不要抢 bash 名字。
 */
function wslApi() {
  const api = globalThis.__DSH_WSL_SHIFT__
  if (api === undefined || api === null) return undefined
  if (typeof api.createTool !== 'function') return undefined
  return api
}

function wslStatus() {
  const api = wslApi()
  if (api === undefined) return { present: false, ready: false, distro: null }
  let status
  try {
    status = typeof api.status === 'function' ? api.status() : { ready: api.ready === true, distro: api.distro ?? null }
  } catch {
    status = { ready: api.ready === true, distro: api.distro ?? null }
  }
  return {
    present: true,
    ready: status?.ready === true,
    distro: typeof status?.distro === 'string' ? status.distro : null,
  }
}

/** 我方对外握手：让 dsh-wsl-shift 知道终端由本插件统管，不要自己注册 bash。 */
const BASH_ENV_HANDSHAKE = '__DSH_BASH_ENV__'

/**
 * 对外握手里的插件版本。
 *
 * 直接读本包 package.json，不再手写一份：这两处曾经各自写死（package.json 2.0.0、
 * 握手 2.1.0），升级后无从判断到底哪个才是真实版本。读取失败（例如插件被单文件
 * 打包、拿不到 package.json）时退回字面量，握手本身不因此失效。
 */
const PACKAGE_VERSION = (() => {
  try {
    const manifest = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'))
    return typeof manifest?.version === 'string' && manifest.version.length > 0 ? manifest.version : '2.1.0'
  } catch {
    return '2.1.0'
  }
})()

/**
 * 订阅 dsh-wsl-shift 的 ready 变化。
 *
 * 两个插件谁先加载不确定：这里做成幂等的“谁先到谁订阅”，
 * 后续对账时再试一次即可补上（对方晚加载也能订阅到）。
 */
let wslReadySubscribed = false

/**
 * dsh-wsl-shift 的 ready 代数。
 *
 * 对方热重载会换端口/token，甚至换掉执行器实现（例如把脚本从 argv 改走 stdin）。
 * 我这边缓存过它的工具定义，光靠“模式没变”不会重建，于是会一直用旧实现。
 * 每次 ready 回调递增一次，对账时发现代数不一致就重新 createTool。
 */
let wslGeneration = 0

function subscribeWslReady(callback) {
  if (wslReadySubscribed) return
  const api = globalThis.__DSH_WSL_SHIFT__
  if (typeof api?.onReady !== 'function') return
  try {
    api.onReady((status) => {
      wslGeneration += 1
      callback(status)
    })
    wslReadySubscribed = true
  } catch {
    // 对方拒绝订阅时下次对账再试。
  }
}

function publishHandshake() {
  try {
    globalThis[BASH_ENV_HANDSHAKE] = {
      api: 1,
      active: true,
      version: PACKAGE_VERSION,
      ownsTerminal: true,
      modes: ['pwsh', 'bash', 'wsl'],
    }
  } catch {
    // globalThis 不可写时忽略。
  }
}

function retireHandshake() {
  try {
    const current = globalThis[BASH_ENV_HANDSHAKE]
    if (current !== undefined && current !== null) current.active = false
  } catch {
    // ignore
  }
}

/**
 * 进程内共享的执行器开关。
 *
 * 插件热重载可能短暂存在两个实例：设置页由其中一个实例处理，执行器包装在另一个
 * 实例上。把开关放在 globalThis，可保证“保存设置”立即对所有实例生效，不必等重载。
 */
const SHARED_KEY = Symbol.for('dsh-bash-env.shared')
function sharedSettings(seed) {
  if (globalThis[SHARED_KEY] === undefined) globalThis[SHARED_KEY] = { pwshUtf8: seed ?? true }
  if (seed !== undefined) globalThis[SHARED_KEY].pwshUtf8 = seed
  return globalThis[SHARED_KEY]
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
  const shared = sharedSettings(state.pwshUtf8)
  /** @type {Map<object, { mode?: 'bash'|'pwsh'|'wsl', toolMode?: 'bash'|'wsl', wslGeneration?: number, toolDefinition?: object, toolDispose?: () => void, restriction?: () => void, section?: () => void, pwshSection?: () => void, conflict?: boolean, busy?: boolean }>} */
  const records = new Map()
  let basePromise
  let defineToolPromise
  let bashPathPromise

  // 握手：告诉 dsh-wsl-shift “终端由本插件统管”，它据此不抢 `bash` 这个名字。
  // 禁用/卸载时把 active 置 false，对方即可独立接管。
  publishHandshake()
  ctx.effect(() => () => {
    retireHandshake()
  })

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

  const validateBashPath = (value) => {
    const path = typeof value === 'string' ? value.trim() : ''
    if (path.length === 0) return ''
    if (!isAbsolute(path)) throw new Error('Git Bash 路径必须是绝对路径')
    if (!existsSync(path)) throw new Error(`Git Bash 路径不存在：${path}`)
    let stat
    try {
      stat = statSync(path)
    } catch {
      throw new Error(`无法读取 Git Bash 路径：${path}`)
    }
    if (!stat.isFile()) throw new Error(`Git Bash 路径不是文件：${path}`)
    return path
  }

  const detectBashPath = (configured = state.bashPath) => {
    if (configured.length > 0) return validateBashPath(configured)
    return resolveGitBashPath(process.env.DSH_GIT_BASH)
  }

  const ensureBashPath = () => {
    bashPathPromise ??= Promise.resolve()
      .then(() => detectBashPath())
      .catch((error) => {
        bashPathPromise = undefined
        throw error
      })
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
    if (explicit === 'bash' || explicit === 'pwsh' || explicit === 'wsl') return explicit
    if (state.global) return 'bash'
    return state.defaultMode
  }
  const scopeOf = (agent) => {
    if (overrideOf(agent) !== undefined) return 'session'
    return state.global ? 'global' : 'default'
  }
  const statusLine = (agent) => `mode=${modeOf(agent)} scope=${scopeOf(agent)}`
  const humanStatus = (agent) => {
    const current = modeOf(agent)
    const status = wslStatus()
    const label = current === 'bash'
      ? 'Git Bash'
      : current === 'wsl'
        ? `WSL${status.distro === null ? '' : `（${status.distro}）`}`
        : 'PowerShell'
    const scope = scopeOf(agent)
    const scopeText = scope === 'global' ? '全局' : scope === 'session' ? '仅本会话' : '默认'
    return `当前终端：${label}（${scopeText}）\n${statusLine(agent)}`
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
    const sessionId = record.sessionId ?? ''
    // 先按会话撤销所有登记过的注册（可能是旧插件实例注册的），再清理本记录里的引用。
    const released = releaseSessionRegistrations(sessionId)
    if (released > 0) {
      ctx.logger.warn(`dsh-bash-env: 撤销了 ${released} 条 Git Bash 注册（会话 ${sessionId}）。`)
    }
    const failures = []
    const attempt = (label, dispose) => {
      if (typeof dispose !== 'function') return
      try {
        dispose()
      } catch (error) {
        failures.push(`${label}: ${String(error)}`)
      }
    }
    attempt('section', record.section)
    attempt('tool', record.toolDispose)
    if (failures.length > 0) {
      ctx.logger.warn(`dsh-bash-env: 撤销 Git Bash 注册时出错（可能是 Agent 已销毁）：${failures.join('; ')}`)
    }
    record.restriction = undefined
    record.section = undefined
    record.toolDispose = undefined
    record.pwshSection = undefined
    record.pwshAvailable = undefined
    // 关键：缓存下来的工具定义属于上一种模式，必须作废。
    // 曾经因为没清这里，切过 WSL 再切回 Git Bash 时复用了 WSL 的执行器，
    // 表现为「选了 Git Bash，uname -s 却是 Linux」。
    record.toolDefinition = undefined
    record.toolMode = undefined
    record.mode = 'pwsh'
  }

  /** 某个工具在该 Agent 的注册/限制里是否仍然存在（见 isToolRegistered 的说明）。 */
  const visibleTool = (agent, name) => isToolRegistered(ctx.get('tools'), name, agent)

  /**
   * 注册本插件自己的工具，并对“同名工具已被别的插件注册”给出明确诊断。
   *
   * 实测冲突：dsh-wsl-shift 在独立模式下也会注册名为 `bash` 的工具，
   * 与本插件的 Git Bash 工具撞名，宿主抛 `tool "bash" is already registered in this scope`。
   * 这条错误以前会让人以为“切换坏了”，所以这里转成可操作的提示。
   */
  const registerOwnTool = (agent, record, definition, sessionId) => {
    if (visibleTool(agent, 'bash')) {
      ctx.logger.warn(
        `dsh-bash-env: 会话 ${sessionId} 里已有别的插件注册的 \`bash\` 工具（很可能是 dsh-wsl-shift 独立模式），` +
          '本插件不再重复注册。请重载或重启 dsh-wsl-shift，让它检测到 __DSH_BASH_ENV__ 握手后退出独立模式。',
      )
      record.conflict = true
      return false
    }
    try {
      record.toolDispose = agent.ctx.tools.register(definition)
      trackRegistration(sessionId, record.toolDispose)
      record.conflict = false
      return true
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (message.includes('already registered')) {
        ctx.logger.warn(`dsh-bash-env: \`bash\` 工具已被其它插件占用（会话 ${sessionId}）：${message}`)
        record.conflict = true
        return false
      }
      throw error
    }
  }

  /**
   * 挂载本插件的 `bash` 工具，并施加该终端模式需要的东西。
   *
   * `bash` 现在在**所有终端模式**下都注册（这是「默认 pwsh + 选中远端主机」也有
   * shell 可用的前提）。`variant` 是本会话的终端模式，只影响两件事：
   *
   * - 是否隐藏 `pwsh`：`bash` 模式隐藏；`pwsh` 模式必须保留（两者并存）；
   * - 系统提示段落写哪一份。
   *
   * 工具本身两种模式完全一致：本地调用一律走 Git Bash（pwsh 模式下也是），远端
   * 调用一律走 POSIX bash。所以切换模式只需重挂这一份定义，不存在两个 bash。
   */
  const mountOurBash = async (agent, record, variant) => {
    const Base = await ensureBase()
    const defineTool = await ensureDefineTool()
    const sessionId = idOf(agent)
    record.sessionId = sessionId
    record.agent = agent
    // 挂载前先清掉该会话可能遗留的旧注册（旧实例遗留的 bash 工具/限制），
    // 否则会出现重复注册或“切走了 bash 却还在”的漂移。
    // 同一 Agent 作用域内 `bash` 只能有一份：一律先 dispose 再 register。
    releaseSessionRegistrations(sessionId)
    // pwsh 模式下 `bash` 与 `pwsh` 并存，切回来时要确保限制已经撤销。
    if (variant !== 'bash') {
      ensurePwshVisible(agent, record)
      // 记录挂载完成时 pwsh 是否真的在目录里。预设本来就没有 pwsh（例如最小化预设）
      // 时，健康检查不能因为它「仍不可见」而反复重挂：0.3.0 的 restrict({ deny })
      // 对不存在的名字也会成功，不能靠它判断 pwsh 是否存在。
      record.pwshAvailable = visibleTool(agent, 'pwsh')
    }
    if (record.toolDefinition === undefined || record.toolMode !== 'bash') {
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
        // 惰性解析：设置页改路径、或本机后来才装上 Git Bash，都不必重挂工具。
        resolveBashPath: ensureBashPath,
        timeoutMs: state.timeoutMs,
        onWarning: (message) => ctx.logger.warn(`dsh-bash-env: ${message}`),
      })
      record.toolMode = 'bash'
    }
    registerOwnTool(agent, record, record.toolDefinition, sessionId)
    // 只有 Git Bash 模式才隐藏 pwsh；pwsh 模式下两者并存。
    // restrict 是匿名限制、只能靠这条 disposer 撤销，所以同样登记到进程级注册表：
    // 换插件实例、Agent 重建之后仍能按 sessionId 找到并撤销，避免出现
    // “切回 PowerShell 却再也看不到 pwsh”的死限制。
    if (variant === 'bash') {
      // 只有限制前确实能看到 pwsh，才说明是「我们把它藏起来了」；预设本来就没有
      // pwsh 时不要记 everRestricted，免得切回 pwsh 时误报「被无法撤销的限制隐藏」。
      const pwshWasVisible = visibleTool(agent, 'pwsh')
      try {
        const dispose = agent.ctx.tools.restrict({ deny: ['pwsh'] })
        record.restriction = dispose
        // 记住“本会话挂过 pwsh 限制”：切回 PowerShell 时据此判断要不要抢救 pwsh，
        // 避免把预设本来就没有 pwsh 的会话也一起清理（0.3.0 没有 knownNames 可查）。
        record.everRestricted = record.everRestricted === true || pwshWasVisible
        trackRegistration(sessionId, dispose)
      } catch (error) {
        // 预设里没有 pwsh（例如最小化预设）时会报 unknown global tool，此时无需隐藏。
        ctx.logger.debug?.(`dsh-bash-env: 无需隐藏 pwsh：${String(error)}`)
      }
    }
    try {
      record.section = agent.ctx.systemPrompt.section({
        name: variant === 'bash' ? 'dsh-bash-env/gitbash' : 'dsh-bash-env/pwsh',
        order: 1010,
        text: () => (variant === 'bash' ? BASH_RULE : PWSH_RULE),
      })
      trackRegistration(sessionId, record.section)
    } catch (error) {
      ctx.logger.warn(`dsh-bash-env: 无法添加终端提示：${String(error)}`)
    }
    record.mode = variant
  }

  /**
   * 挂载 WSL 模式：工具定义由 dsh-wsl-shift 提供，本插件只负责注册与生命周期，
   * 以及隐藏 pwsh。对方未就绪时抛错，由 applyAgent 降级回 PowerShell。
   */
  const mountWsl = async (agent, record) => {
    const api = wslApi()
    const status = wslStatus()
    if (api === undefined || status.ready !== true) {
      throw new Error(
        status.present ? 'dsh-wsl-shift 未就绪（WSL 或 Server 未启动）' : '未检测到 dsh-wsl-shift（未安装或未启用）',
      )
    }
    const sessionId = idOf(agent)
    record.sessionId = sessionId
    record.agent = agent
    releaseSessionRegistrations(sessionId)

    const isolated = agent.ctx.isolate('shell')
    const subprocess = ctx.get('subprocess')
    if (subprocess !== undefined) {
      Object.defineProperty(isolated, 'subprocess', { value: subprocess, configurable: true })
    }
    const definition = await api.createTool({ ctx: isolated, agent })
    record.toolDefinition = definition
    record.toolMode = 'wsl'
    record.wslGeneration = wslGeneration
    // WSL 模式下 `bash` 本来就该存在：如果对方已自己注册（独立模式），
    // 就直接用它的，本插件不再重复注册，也不报错。
    registerOwnTool(agent, record, definition, sessionId)

    const pwshWasVisible = visibleTool(agent, 'pwsh')
    try {
      const dispose = agent.ctx.tools.restrict({ deny: ['pwsh'] })
      record.restriction = dispose
      record.everRestricted = record.everRestricted === true || pwshWasVisible
      trackRegistration(sessionId, dispose)
    } catch (error) {
      ctx.logger.debug?.(`dsh-bash-env: WSL 模式无需隐藏 pwsh：${String(error)}`)
    }
    try {
      record.section = agent.ctx.systemPrompt.section({
        name: 'dsh-bash-env/wsl',
        order: 1010,
        text: () => WSL_RULE,
      })
      trackRegistration(sessionId, record.section)
    } catch (error) {
      ctx.logger.warn(`dsh-bash-env: 无法添加 WSL 提示：${String(error)}`)
    }
    record.mode = 'wsl'
  }

  /**
   * 切回 PowerShell 时，确保 pwsh 真的回到工具目录。
   *
   * visibleTool 用 registered 按该 Agent 的 scope 解析 shadow 与 restrict（PTC 会话下
   * 也不能用会被 root 遮蔽的 get）。看不到就说明有遗留限制。只有本插件确实挂过限制
   * 的会话才撤销（`everRestricted`）：否则会把预设本来就没有 pwsh（例如最小化预设）
   * 的会话也一并清理。
   */
  const ensurePwshVisible = (agent, record) => {
    const tools = ctx.get('tools')
    if (tools === undefined) return
    if (typeof tools.registered !== 'function' && typeof tools.get !== 'function') return
    if (visibleTool(agent, 'pwsh')) return
    if (record?.everRestricted !== true) return
    const sessionId = idOf(agent)
    const released = releaseSessionRegistrations(sessionId)
    if (visibleTool(agent, 'pwsh')) {
      ctx.logger.warn(`dsh-bash-env: 撤销了 ${released} 条遗留注册，pwsh 已恢复（会话 ${sessionId}）。`)
    } else {
      ctx.logger.warn(
        `dsh-bash-env: pwsh 仍被一条本插件无法撤销的限制隐藏（会话 ${sessionId}）。请完整重启 DSH 以清理旧实例留下的限制。`,
      )
    }
  }

  /**
   * 把当前选择同步到单个 Agent。
   * 所有注册都挂在 agent.ctx 上，因此只影响该 Agent，并随它销毁。
   *
   * 关键不变量：
   * - 每个 Agent 作用域里 `bash` 只有一份（重挂一律「先撤销再注册」）；
   * - `bash` 在所有终端模式下都存在；
   * - `pwsh` 只在 Git Bash / WSL 模式下隐藏，pwsh 模式下必须可用；
   * - 每次重挂都会触发 `tools/change`，所以「健康」时必须早退，不能反复自激。
   */
  const applyAgent = async (agent) => {
    let record = records.get(agent)
    if (record === undefined) {
      record = {}
      records.set(agent, record)
    }
    record.agent = agent
    record.sessionId = idOf(agent)
    if (record.busy === true) return false
    const desired = modeOf(agent)
    const sessionId = idOf(agent)

    // WSL 就绪后清掉降级标记，允许重新尝试挂载。
    if (desired === 'wsl' && wslStatus().ready === true) record.degradedWsl = false
    // 已稳定停在「选了 wsl 但对方未就绪」的降级态：不要再重试，否则每次
    // tools/change 都会重挂一次、再次触发 tools/change。
    if (desired === 'wsl' && record.degradedWsl === true && record.mode === 'pwsh' && wslStatus().ready !== true) {
      return true
    }

    /** 该模式下的「健康」判据：bash 在、pwsh 的可见性符合该模式。 */
    const healthy = () =>
      isTerminalModeHealthy({
        desired,
        bashVisible: visibleTool(agent, 'bash'),
        pwshVisible: visibleTool(agent, 'pwsh'),
        pwshAvailable: record.pwshAvailable,
      })

    if (record.mode === desired && healthy()) {
      if (desired === 'wsl' && record.wslGeneration !== wslGeneration) {
        // 对方热重载过（ready 代数变了）：重建工具定义，否则会一直用旧执行器。
        ctx.logger.warn(`dsh-bash-env: dsh-wsl-shift 已重载，准备重建会话 ${sessionId} 的 WSL 执行器。`)
      } else {
        if (desired === 'pwsh') ensurePwshVisible(agent, record)
        return true
      }
    }

    record.busy = true
    try {
      unmountBash(record)
      if (desired === 'wsl') {
        try {
          await mountWsl(agent, record)
          return true
        } catch (error) {
          // WSL 未就绪：降级为 pwsh 模式，但**保留**会话里的 wsl 选择，等它就绪后自动切回。
          // 注意：这里绝不退回本插件自己的实现执行 WSL 命令——那会绕过 dsh-wsl-shift 的
          // 文件加速 hook，看起来能用，实际全是慢路径，而且是另一种行为。
          ctx.logger.warn(
            `dsh-bash-env: WSL 模式不可用，已降级为 PowerShell 模式（会话选择仍保留为 wsl，待其就绪自动切回）：${String(error)}`,
          )
          record.degradedWsl = true
          record.toolDefinition = undefined
          record.toolMode = undefined
          await mountOurBash(agent, record, 'pwsh')
          return false
        }
      }
      await mountOurBash(agent, record, desired)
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

  /**
   * 延后一次全量对账。
   *
   * applyAgent 本身是幂等的（目标模式已一致就直接返回），所以注册/撤销工具触发的
   * tools/change 会在下一次对账里自然收敛，不会形成死循环。
   */
  let reconcileTimer
  let reconciling = false
  const scheduleReconcile = () => {
    if (reconcileTimer !== undefined) return
    reconcileTimer = setTimeout(() => {
      reconcileTimer = undefined
      if (reconciling) return
      reconciling = true
      // 对方可能在本插件之后才加载：每次对账都试一次订阅（幂等）。
      subscribeWslReady(() => {
        if (Object.values(state.sessions).includes('wsl') || state.defaultMode === 'wsl') scheduleReconcile()
      })
      void applyAll()
        .catch((error) => ctx.logger.warn(`dsh-bash-env: 终端状态对账失败：${String(error)}`))
        .finally(() => {
          reconciling = false
        })
    }, 50)
    reconcileTimer.unref?.()
  }

  /** 路径或超时改变后，现有 Agent 需要重建执行器实例。 */
  const rebuildBashAgents = async () => {
    bashPathPromise = undefined
    for (const agent of ctx.agents.list()) {
      const record = records.get(agent)
      // bash 与 pwsh 两种模式都用本插件的 Git Bash 执行器；wsl 用的是对方的定义。
      if (record === undefined || (record.mode !== 'bash' && record.mode !== 'pwsh')) continue
      unmountBash(record)
      record.mode = undefined
      record.toolDefinition = undefined
      await applyAgent(agent)
    }
  }

  // 所有 Agent 都有中文回复规则；Git Bash 说明只挂在切换后的 Agent 上。
  ctx.effect(() =>
    ctx.systemPrompt.section({
      name: 'dsh-bash-env/language',
      order: 1005,
      text: () => LANGUAGE_RULE,
    }),
  )

  // Windows PowerShell 5.1 的 Get-Content / Select-String / Import-Csv 默认按
  // ANSI 读取 UTF-8 文件。注入点选在 subprocess.spawn 的 argv 上：
  //   - 工具参数、job label、会话日志、工具卡片始终是模型写的原始命令；
  //   - 官方执行器已经先拼好自己的 console 编码 preamble，我们再补文件读取默认值。
  // 这条路径同时覆盖前台、后台与沙箱受限模式（都最终经过 ctx.subprocess.spawn）。
  const isPwshArgv = (argv) => {
    if (!Array.isArray(argv) || argv.length < 2) return false
    const exe = String(argv[0] ?? '').toLowerCase()
    if (!/(^|[\\/])(powershell|pwsh)\.exe$/.test(exe)) return false
    return argv.includes('-Command')
  }

  /**
   * 严格 UTF-8 解码失败时退回 GBK（Windows 中文 ANSI 代码页）。
   * PowerShell 语法错误的 stderr 就是这种“任意 preamble 都还没执行”的 GBK 文本。
   */
  const decodeMaybeAnsi = (bytes) => {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    } catch {
      try {
        return new TextDecoder('gbk').decode(bytes)
      } catch {
        return bytes.toString('utf8')
      }
    }
  }

  /**
   * 包装 subprocess 收集器的 stderr 读取：用原始字节而不是已经被 UTF-8
   * 解码替换过的文本，避免中文语法错误变成一串 U+FFFD。
   */
  const repairStderrDecoding = (handle) => {
    try {
      const stderr = handle?.collected?.stderr
      if (stderr === undefined || typeof stderr.readFrom !== 'function') return
      if (stderr[STDERR_REPAIRED] === true) return
      if (typeof stderr.snapshot !== 'function') return
      const original = stderr.readFrom.bind(stderr)
      stderr.readFrom = (fromByte) => {
        const read = original(fromByte)
        // 只有真的出现替换字符时才重解码，正常 UTF-8 输出零代价。
        if (typeof read?.text !== 'string' || !read.text.includes('\uFFFD')) return read
        const snapshot = stderr.snapshot()
        const bytes = snapshot?.bytes
        if (!Buffer.isBuffer(bytes)) return read
        const windowStart = snapshot.totalBytes - bytes.length
        const lossy = fromByte < windowStart
        const slice = lossy ? bytes : bytes.subarray(Math.max(0, fromByte - windowStart))
        return {
          ...read,
          text: decodeMaybeAnsi(slice),
          lossy,
        }
      }
      stderr[STDERR_REPAIRED] = true
    } catch (error) {
      ctx.logger.warn(`dsh-bash-env: 无法修复 stderr 解码：${String(error)}`)
    }
  }

  let warnedNoSubprocess = false
  let installedSpawnService
  let installedSpawnWrapper

  const installUtf8SpawnWrapper = () => {
    const subprocess = ctx.get('subprocess')
    if (subprocess === undefined || typeof subprocess.spawn !== 'function') {
      if (!warnedNoSubprocess) {
        warnedNoSubprocess = true
        ctx.logger.warn('dsh-bash-env: 没有找到 ctx.subprocess.spawn，PowerShell 5.1 的 UTF-8 修复不会生效。')
      }
      return
    }
    if (subprocess.spawn?.[UTF8_WRAPPER] === true) return

    const wrapper = function spawnWithUtf8Defaults(spec) {
      const inner = wrapper[UTF8_ORIGINAL]
      const isPwsh = isPwshArgv(spec?.argv)
      let effective = spec
      if (isPwsh) {
        // wsl.exe 默认输出 UTF-16LE；WSL_UTF8=1 让它输出 UTF-8，
        // 这样在 PowerShell 里调用 wsl 也不会出现中文乱码。
        effective = { ...effective, env: { ...effective.env, WSL_UTF8: '1' } }
      }
      if (shared.pwshUtf8 === true && isPwsh) {
        // 原生子进程（最典型的是 python）在管道/重定向下默认按系统 ANSI 代码页
        // （简体中文 Windows 是 GBK/936）输出，而 PowerShell 5.1 已由 DSH 官方
        // preamble 设成按 UTF-8 解码原生输出，于是「GBK 字节被当成 UTF-8」→ 中文
        // 变成 `���` 或 `æ£€æŸ¥` 一类乱码。给子进程强制 UTF-8：
        // - PYTHONUTF8=1：Python UTF-8 模式（stdio、文件默认编码、os 环境都走 UTF-8）；
        // - PYTHONIOENCODING=utf-8：显式固定 stdin/stdout/stderr 编码；
        // - 两者对非 Python 程序无副作用，会原样传给它们再传给各自的子进程。
        effective = {
          ...effective,
          env: { ...effective.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' },
        }
        const index = spec.argv.indexOf('-Command') + 1
        const payload = spec.argv[index]
        if (
          typeof payload === 'string' &&
          payload.length > 0 &&
          !payload.includes("$PSDefaultParameterValues['Get-Content:Encoding']") &&
          PS_NEEDS_UTF8.test(payload)
        ) {
          const argv = spec.argv.slice()
          // 拼在同一行，PowerShell 的错误行号不会因此偏移。
          argv[index] = PS_UTF8_PREAMBLE + payload
          effective = { ...effective, argv }
        }
      }
      const handle = inner.call(this, effective)
      // 解析错误（语法错误）发生在任何 preamble 执行之前，此时 PowerShell 仍用
      // 系统 ANSI 代码页写 stderr，收集器按 UTF-8 解码就会变成乱码。这里在读取层
      // 兜底：原始字节不是合法 UTF-8 时按 GBK 解码，再以 UTF-8 交出去。
      if (shared.pwshUtf8 === true && isPwsh) repairStderrDecoding(handle)
      return handle
    }
    wrapper[UTF8_WRAPPER] = true
    wrapper[UTF8_ORIGINAL] = subprocess.spawn
    subprocess.spawn = wrapper
    if (subprocess.spawn?.[UTF8_WRAPPER] !== true) {
      ctx.logger.warn('dsh-bash-env: 无法包装 ctx.subprocess.spawn，PowerShell 5.1 的 UTF-8 修复可能不生效。')
      return
    }
    installedSpawnService = subprocess
    installedSpawnWrapper = wrapper
  }

  ctx.effect(() => {
    // 旧版本把包装挂在 ctx.shell.resolve 上；迁移到 subprocess 层后先清掉，
    // 否则它会带着过期的开关状态继续注入。
    const shell = ctx.get('shell')
    if (shell !== undefined && Object.prototype.hasOwnProperty.call(shell, 'resolve')) {
      try {
        delete shell.resolve
        ctx.logger.warn('dsh-bash-env: 已移除旧版本遗留在 ctx.shell.resolve 上的包装。')
      } catch (error) {
        ctx.logger.warn(`dsh-bash-env: 无法移除遗留的 ctx.shell.resolve 包装：${String(error)}`)
      }
    }
    installUtf8SpawnWrapper()
    const disposers = [
      ctx.on('app-boot/config-reload', () => installUtf8SpawnWrapper()),
      ctx.on('tools/change', () => installUtf8SpawnWrapper()),
    ]
    return () => {
      for (const dispose of disposers) dispose()
      if (installedSpawnService === undefined) return
      if (installedSpawnService.spawn?.[UTF8_WRAPPER] !== true) return
      installedSpawnService.spawn = installedSpawnWrapper[UTF8_ORIGINAL]
    }
  })

  // restrict 负责“看不到”，guard 负责给模型一句能行动的说明。
  //
  // `bash` 在所有终端模式下都可用，所以这里只剩两类兜底：
  // - 该模式下 `pwsh` 已被隐藏（Git Bash / WSL）却仍被调用 → 指路改用 bash；
  // - `pwsh` 只在本机可用，会话选中远端主机却调用 pwsh → 指路改用 bash。
  ctx.effect(() =>
    ctx.tools.guard((exec) => {
      if (exec.name !== 'bash' && exec.name !== 'pwsh') return undefined
      // 优先用这次调用自己的 Agent；currentInitiator 在多 Agent/子 Agent 场景
      // 可能指向别的会话，会把模式判断错。
      const agent = exec.agent ?? ctx.agents.currentInitiator()
      if (agent === undefined) return undefined
      const mode = modeOf(agent)
      if (exec.name === 'pwsh' && exec.host !== undefined) {
        return '`pwsh` 只在本机可用。本会话已选中远端执行主机，请改用 `bash` 工具（它会在那台机器上以 POSIX bash 执行）。'
      }
      if (exec.name === 'pwsh' && (mode === 'bash' || mode === 'wsl')) {
        return '本会话的 `pwsh` 已被隐藏：当前终端是 Git Bash/WSL。请改用 `bash` 工具执行命令，不要重试 `pwsh`；若确实需要 PowerShell，请让用户在输入框旁的选择器里切回。'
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
      // 兜底对账：Agent 的工具集发生变化（预设挂载、插件重载、外部 restrict）
      // 时重新对齐一次，避免残留 bash 工具或缺失切换。
      ctx.on('tools/change', () => scheduleReconcile()),
      ctx.on('app-boot/config-reload', () => scheduleReconcile()),
    ]
    // dsh-wsl-shift 的 ready 是异步的：它一就绪就重新对账，
    // 让选了 wsl 的会话自动从 PowerShell 降级状态恢复成 WSL。
    subscribeWslReady(() => {
      const hasWslSession = Object.values(state.sessions).includes('wsl') || state.defaultMode === 'wsl'
      if (hasWslSession) scheduleReconcile()
    })
    return () => {
      for (const dispose of disposers) dispose()
      if (reconcileTimer !== undefined) {
        clearTimeout(reconcileTimer)
        reconcileTimer = undefined
      }
      for (const agent of [...records.keys()]) release(agent)
    }
  })

  ctx.effect(() =>
    ctx.commands.register({
      name: 'terminal',
      description: '切换当前会话的终端：PowerShell / Git Bash / WSL，或全局替换',
      input: { hint: 'status | pwsh | bash | wsl | global | off' },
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

        if (arg === 'wsl') {
          const status = wslStatus()
          if (status.present !== true) {
            return {
              kind: 'error',
              text: '未检测到 dsh-wsl-shift 插件：请先安装并启用它，然后重试。',
            }
          }
          if (status.ready !== true) {
            return {
              kind: 'error',
              text: `dsh-wsl-shift 尚未就绪${status.distro === null ? '' : `（${status.distro}）`}：请等它启动完成，或用 /wsl-shift doctor 查看原因。`,
            }
          }
          state.sessions[id] = 'wsl'
          save()
          const applied = await applyAgent(agent)
          if (!applied) {
            return { kind: 'error', text: `切换到 WSL 失败，已回退 PowerShell。${statusLine(agent)}` }
          }
          return {
            kind: 'success',
            text: `已切换为 WSL${status.distro === null ? '' : `（${status.distro}）`}（仅本会话）。\n${statusLine(agent)}`,
          }
        }

        if (arg === 'pwsh' || arg === 'powershell') {
          state.sessions[id] = 'pwsh'
          save()
          await applyAgent(agent)
          return {
            kind: 'success',
            text: `已切换为 PowerShell（仅本会话）。本机命令用 \`pwsh\`；\`bash\` 仍可用（本机走 Git Bash，远端走 POSIX bash）。\n${statusLine(agent)}`,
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
            text: `已恢复默认：所有 Agent 使用 PowerShell 或其会话覆盖。\n${statusLine(agent)}`,
          }
        }

        return { kind: 'error', text: '用法：/terminal status | pwsh | bash | global | off' }
      },
    }),
  )

  const publicSettings = () => ({
    global: state.global,
    defaultMode: state.defaultMode,
    bashPath: state.bashPath,
    timeoutMs: state.timeoutMs,
    pwshUtf8: state.pwshUtf8,
    // 让设置页知道 WSL 选项是否可用（dsh-wsl-shift 就绪才有意义）。
    wsl: wslStatus(),
  })

  const detectResult = (pathOverride) => {
    try {
      const candidate = typeof pathOverride === 'string' ? pathOverride.trim() : ''
      return { ok: true, path: candidate.length > 0 ? validateBashPath(candidate) : detectBashPath() }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  const sendJson = (response, status, value) => {
    response.statusCode = status
    response.setHeader('content-type', 'application/json; charset=utf-8')
    response.end(JSON.stringify(value))
  }

  const readJsonBody = (request) =>
    new Promise((resolve, reject) => {
      let body = ''
      request.setEncoding('utf8')
      request.on('data', (chunk) => {
        body += chunk
        if (body.length > 65536) {
          reject(new Error('请求体过大'))
          request.destroy()
        }
      })
      request.on('end', () => {
        try {
          resolve(JSON.parse(body))
        } catch {
          reject(new Error('请求体不是合法 JSON'))
        }
      })
      request.on('error', reject)
    })

  const updateSettings = async (input) => {
    if (typeof input.global !== 'boolean') throw new Error('global 必须是布尔值')
    if (input.defaultMode !== 'pwsh' && input.defaultMode !== 'bash' && input.defaultMode !== 'wsl') {
      throw new Error('defaultMode 必须是 pwsh、bash 或 wsl')
    }
    const bashPath = validateBashPath(input.bashPath)
    const timeoutMs = Number(input.timeoutMs)
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > MAX_TIMEOUT_MS) {
      throw new Error(`timeoutMs 必须是 1000-${MAX_TIMEOUT_MS} 的整数`)
    }
    const pwshUtf8 = input.pwshUtf8 !== false

    const executorChanged = bashPath !== state.bashPath || timeoutMs !== state.timeoutMs
    const turningGlobalOn = input.global && !state.global
    state.global = input.global
    state.defaultMode = input.defaultMode
    state.bashPath = bashPath
    state.timeoutMs = timeoutMs
    state.pwshUtf8 = pwshUtf8
    shared.pwshUtf8 = pwshUtf8
    if (turningGlobalOn) state.sessions = {}
    save()

    if (executorChanged) bashPathPromise = undefined
    await applyAll()
    if (executorChanged) await rebuildBashAgents()
    return publicSettings()
  }

  // 选择器挂载时读取状态：用只读 HTTP 路由，避免每次打开页面都往会话日志里写
  // 一次 /terminal status 命令记录。
  //
  // 用 ctx.inject 而不是直接 ctx.get('webServer')：插件挂载可能早于 webserver，
  // 一次性的 get 取不到就永久没有路由了（表现为 404 / 诊断失明）。
  ctx.inject(['webServer'], (webCtx) => {
    const webServer = webCtx.webServer
    if (webServer === undefined) return
    ctx.effect(() => {
      const disposers = [
        webServer.register({
          // 与会话选择器等价的切换入口（同一个 /terminal 命令），
          // 便于脚本/排障直接验证某个会话的切换是否真的生效。
          // 这会改变会话状态，保持 0.3.0 的默认要求（认证 + 内存 Peer）。
          path: '/plugins/dsh-bash-env/session-mode',
          handler: (request, response) => {
            if (request.method !== 'POST') {
              response.statusCode = 405
              response.setHeader('allow', 'POST')
              response.end()
              return
            }
            void readJsonBody(request)
              .then(async (body) => {
                const sessionId = typeof body?.session === 'string' ? body.session : ''
                const requested = body?.mode
                const mode = requested === 'bash' || requested === 'pwsh' || requested === 'wsl' ? requested : undefined
                if (sessionId.length === 0 || mode === undefined) {
                  sendJson(response, 400, { ok: false, error: '需要 { session, mode: "bash" | "pwsh" | "wsl" }' })
                  return
                }
                const agent = ctx.agents.get(sessionId)
                if (agent === undefined) {
                  sendJson(response, 409, { ok: false, error: `会话不在线：${sessionId}` })
                  return
                }
                const commands = ctx.get('commands')
                if (commands === undefined) {
                  sendJson(response, 500, { ok: false, error: 'commands 服务不可用' })
                  return
                }
                await commands.execute(agent, `/terminal ${mode}`, [], new AbortController().signal)
                await applyAgent(agent)
                sendJson(response, 200, {
                  ok: true,
                  mode: modeOf(agent),
                  visible: {
                    bash: visibleTool(agent, 'bash'),
                    pwsh: visibleTool(agent, 'pwsh'),
                  },
                  registrations: sessionRegistrationCount(sessionId),
                })
              })
              .catch((error) => {
                sendJson(response, 500, { ok: false, error: error instanceof Error ? error.message : String(error) })
              })
          },
        }),
        webServer.register({
          // 诊断：每个在线 Agent 的终端模式、记录状态与实际工具可见性。
          // 只读且只监听本机，声明匿名以免被 0.3.0 的默认认证拦掉；写路由仍要求认证。
          path: '/plugins/dsh-bash-env/agents',
          auth: 'anonymous',
          handler: (request, response) => {
            if (request.method !== 'GET') {
              response.statusCode = 405
              response.setHeader('allow', 'GET')
              response.end()
              return
            }
            const agents = ctx.agents.list().map((agent) => {
              const sessionId = idOf(agent)
              let visible
              try {
                visible = {
                  bash: visibleTool(agent, 'bash'),
                  pwsh: visibleTool(agent, 'pwsh'),
                }
              } catch (error) {
                visible = { error: String(error) }
              }
              const record = records.get(agent)
              return {
                sessionId,
                mode: modeOf(agent),
                scope: scopeOf(agent),
                storedSession: state.sessions[sessionId] ?? null,
                recordMode: record?.mode ?? null,
                recordBusy: record?.busy === true,
                conflict: record?.conflict === true,
                registrations: sessionRegistrationCount(sessionId),
                visible,
              }
            })
            sendJson(response, 200, { global: state.global, defaultMode: state.defaultMode, wsl: wslStatus(), agents })
          },
        }),
        webServer.register({
          // 面板读取的只读状态：匿名，否则 0.3.0 的默认认证会让选择器拿不到状态。
          path: '/plugins/dsh-bash-env/terminal-state',
          auth: 'anonymous',
          resource: (request) => {
            const url = new URL(request.url)
            const sessionId = url.searchParams.get('session') ?? ''
            const agent = ctx.agents.get(sessionId)
            const mode = agent !== undefined
              ? modeOf(agent)
              : (state.sessions[sessionId] ?? (state.global ? 'bash' : state.defaultMode))
            const scope = agent !== undefined
              ? scopeOf(agent)
              : state.sessions[sessionId] !== undefined
                ? 'session'
                : state.global
                  ? 'global'
                  : 'default'
            return new Response(JSON.stringify({ mode, scope, wsl: wslStatus() }), {
              headers: { 'content-type': 'application/json; charset=utf-8' },
            })
          },
        }),
        webServer.register({
          path: '/plugins/dsh-bash-env/settings',
          // 读设置与探测结果只读，匿名；保存设置改成 required，避免未认证的写。
          auth: (request) => (request.method === 'GET' ? 'anonymous' : 'required'),
          handler: (request, response) => {
            if (request.method === 'GET') {
              sendJson(response, 200, { ok: true, settings: publicSettings(), detected: detectResult() })
              return
            }
            if (request.method !== 'POST') {
              response.statusCode = 405
              response.setHeader('allow', 'GET, POST')
              response.end()
              return
            }
            void readJsonBody(request)
              .then(async (body) => {
                const settings = await updateSettings(body)
                sendJson(response, 200, { ok: true, settings, detected: detectResult() })
              })
              .catch((error) => {
                sendJson(response, 400, { ok: false, error: error instanceof Error ? error.message : String(error) })
              })
          },
        }),
        webServer.register({
          path: '/plugins/dsh-bash-env/detect',
          // 只读探测 Git Bash 路径：匿名，写设置仍要认证。
          auth: 'anonymous',
          handler: (request, response) => {
            if (request.method !== 'GET') {
              response.statusCode = 405
              response.setHeader('allow', 'GET')
              response.end()
              return
            }
            const url = new URL(request.url ?? '/', 'http://127.0.0.1')
            const result = detectResult(url.searchParams.get('path') ?? '')
            sendJson(response, result.ok ? 200 : 500, result)
          },
        }),
      ]
      return () => {
        for (const dispose of disposers) dispose()
      }
    })
  })

  if (state.global) {
    ctx.logger.warn(
      'dsh-bash-env: 全局替换处于开启状态——所有 Agent 的终端都是 Git Bash，pwsh 被隐藏；依赖 PowerShell 的 Agent/子代理可能异常。',
    )
  }
  for (const agent of ctx.agents.list()) {
    void applyAgent(agent)
  }
}
