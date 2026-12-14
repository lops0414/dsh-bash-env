window.__ModuleLoader__.load({
  id: 'dsh-bash-env',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    let createPortal
    try {
      const reactDom = require('react-dom')
      createPortal = typeof reactDom.createPortal === 'function' ? reactDom.createPortal : undefined
    } catch {
      createPortal = undefined
    }

    const NS = 'dsh-bash-env'
    const PACKAGE = 'dsh-bash-env'

    const zh = {
      'select.aria': '选择当前会话的终端',
      'select.title': '终端：PowerShell、Git Bash 或 WSL',
      'mode.pwsh': 'PowerShell',
      'mode.bashSession': 'Git Bash',
      'mode.wsl': 'WSL',
      'mode.bashGlobal': 'Git Bash（全局）',
      'confirm.title': '确认全局替换？',
      'confirm.global':
        '全局替换会让所有 Agent 失去 PowerShell，依赖 PowerShell 的 Agent/子代理可能异常。之后可随时切回。',
      'confirm.cancel': '取消',
      'confirm.ok': '确认全局替换',
      'error.prefix': '终端切换失败',
      'menu.label': '终端选项',
      'settings.nav': 'Git Bash 终端',
      'settings.title': 'Git Bash 终端',
      'settings.intro': '配置新会话的默认终端、全局替换、Git Bash 路径和命令超时。',
      'settings.defaultMode': '新会话默认终端',
      'settings.defaultMode.desc': '没有单独切换过的会话使用这个终端。',
      'settings.global': '对所有 Agent 生效（全局替换）',
      'settings.global.desc': '开启后所有 Agent 都使用 Git Bash，pwsh 被隐藏。依赖 PowerShell 的 Agent/子代理会异常。',
      'settings.pwshUtf8': '修复 PowerShell 5.1 文件读取编码',
      'settings.pwshUtf8.desc': '修复 Windows PowerShell 5.1 的两类中文乱码：① 文件读取——给用到 Get-Content / Select-String / Import-Csv（含别名）的命令注入默认 UTF-8；② 语法错误——stderr 不是合法 UTF-8 时按 GBK 解码。注入不进入工具参数，界面上显示的命令保持原样。PowerShell 7 默认 UTF-8。',
      'settings.bashPath': 'Git Bash 路径',
      'settings.bashPath.desc': '留空自动探测；自定义时填写 bash.exe 的绝对路径。',
      'settings.bashPath.placeholder': '留空自动探测',
      'settings.detect': '重新检测',
      'settings.detected': '当前检测到',
      'settings.detectFailed': '检测失败',
      'settings.timeout': '命令超时（毫秒）',
      'settings.timeout.desc': '范围 1000–600000；单次调用仍可覆盖。',
      'settings.save': '保存',
      'settings.saving': '保存中…',
      'settings.saved': '已保存',
      'settings.failed': '保存失败',
      'settings.loading': '加载中…',
      'settings.loadFailed': '无法读取设置',
      'settings.globalWarning': '全局替换已开启：所有 Agent 都使用 Git Bash。',
    }
    const en = {
      'select.aria': 'Choose the terminal for this session',
      'select.title': 'Terminal: PowerShell, Git Bash, or WSL',
      'mode.pwsh': 'PowerShell',
      'mode.bashSession': 'Git Bash',
      'mode.wsl': 'WSL',
      'mode.bashGlobal': 'Git Bash (global)',
      'confirm.title': 'Enable global replacement?',
      'confirm.global':
        'Global replacement removes PowerShell from every agent. Agents or subagents that depend on PowerShell may fail. You can switch back at any time.',
      'confirm.cancel': 'Cancel',
      'confirm.ok': 'Enable global replacement',
      'error.prefix': 'Terminal switch failed',
      'menu.label': 'Terminal options',
      'settings.nav': 'Git Bash terminal',
      'settings.title': 'Git Bash terminal',
      'settings.intro': 'Configure the default terminal for new sessions, global replacement, the Git Bash path, and the command timeout.',
      'settings.defaultMode': 'Default terminal for new sessions',
      'settings.defaultMode.desc': 'Sessions that were not switched individually use this terminal.',
      'settings.global': 'Apply to every agent (global replacement)',
      'settings.global.desc': 'Every agent uses Git Bash and pwsh is hidden. Agents or subagents that depend on PowerShell may fail.',
      'settings.pwshUtf8': 'Fix PowerShell 5.1 Chinese mojibake',
      'settings.pwshUtf8.desc': 'Fixes both Windows PowerShell 5.1 mojibake cases: (1) file reads — inject UTF-8 defaults for Get-Content / Select-String / Import-Csv and their aliases; (2) syntax errors — decode stderr as GBK when it is not valid UTF-8. The injection never touches tool arguments, so the command shown in the UI stays as written. PowerShell 7 is UTF-8 by default.',
      'settings.bashPath': 'Git Bash path',
      'settings.bashPath.desc': 'Leave empty to auto-detect, or enter the absolute path to bash.exe.',
      'settings.bashPath.placeholder': 'Auto-detect',
      'settings.detect': 'Detect again',
      'settings.detected': 'Detected',
      'settings.detectFailed': 'Detection failed',
      'settings.timeout': 'Command timeout (ms)',
      'settings.timeout.desc': 'Range 1000–600000; a single call may still override it.',
      'settings.save': 'Save',
      'settings.saving': 'Saving…',
      'settings.saved': 'Saved',
      'settings.failed': 'Save failed',
      'settings.loading': 'Loading…',
      'settings.loadFailed': 'Unable to read settings',
      'settings.globalWarning': 'Global replacement is on: every agent uses Git Bash.',
    }

    /**
     * 找到宿主输入栏底部那一行（flex-wrap 容器）。
     *
     * 我们的触发器插在 `conversation.input.left` 里，祖先链上先是 display:contents 的
     * slot 包装（宽度 0），再是 `tools` 行（nowrap），最后才是允许换行的 `row`。
     * 只认「允许换行且确实有宽度」的那一层，避免误判。
     */
    function hostRowOf(node) {
      let el = node?.parentElement ?? null
      while (el !== null && el !== document.body) {
        const style = window.getComputedStyle(el)
        if (style.flexWrap === 'wrap' && el.getBoundingClientRect().width > 200) return el
        el = el.parentElement
      }
      return null
    }

    const CSS = [
      '.dbe{position:relative;display:inline-flex;align-items:center;min-width:0;max-width:100%}',
      '.dbe-trigger{display:inline-flex;align-items:center;gap:4px;height:28px;max-width:220px;min-width:0;padding:0 4px 0 8px;border:none;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:13px;font-weight:400;line-height:20px;cursor:pointer}',
      '@media (hover:hover){.dbe-trigger:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}}',
      '.dbe-trigger:focus-visible{box-shadow:0 0 0 2px var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline:none}',
      '.dbe-trigger:disabled{color:var(--dsw-alias-label-dimmed);cursor:default}',
      '.dbe-trigger-icon{display:inline-flex;flex:none;width:14px;height:14px;color:inherit}',
      '.dbe-trigger-icon svg{width:14px;height:14px}',
      // 触发按钮的文本宽度固定成「PowerShell」那么宽：内部 span 不能把父容器撑开。
      '.dbe-label-wrap{position:relative;display:block;flex:0 1 auto;min-width:0;max-width:var(--dbe-label-cap,none);overflow:hidden}',
      '.dbe-label{display:block;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dbe-label[data-marquee="true"]{text-overflow:clip}',
      '.dbe-label-track{display:inline-flex;white-space:nowrap;will-change:transform}',
      '.dbe-label-copy{display:inline-block}',
      // 每份复制自带右侧留白，配合 translateX(-50%) 得到无缝循环；
      // 只在跑马灯启用时加，避免普通状态下多出一段空白把按钮撑宽。
      '.dbe-label[data-marquee="true"] .dbe-label-copy{padding-right:28px}',
      '.dbe-label[data-marquee="true"] .dbe-label-track{animation:dbe-marquee var(--dbe-marquee-duration,6s) linear infinite}',
      '@keyframes dbe-marquee{from{transform:translateX(0)}to{transform:translateX(-50%)}}',
      '@media (prefers-reduced-motion:reduce){.dbe-label[data-marquee="true"] .dbe-label-track{animation:none}.dbe-label[data-marquee="true"]{text-overflow:ellipsis}}',
      // 隐藏量具：绝对定位 + 不换行，scrollWidth 就是文本的自然宽度。
      '.dbe-label-probe{position:absolute;left:0;top:0;visibility:hidden;pointer-events:none;white-space:nowrap}',
      '.dbe-chevron{display:inline-flex;color:var(--dsw-alias-label-caption);flex:none;transition:transform .12s}',
      '.dbe-chevron[data-open="true"]{transform:rotate(180deg)}',
      '.dbe-menu{position:fixed;z-index:10000;width:max-content;min-width:0;max-width:calc(100vw - 16px);padding:4px;border:.5px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-module-platform);box-shadow:0 10px 30px rgba(0,0,0,.14),0 2px 8px rgba(0,0,0,.08)}',
      '.dbe-item{width:100%;display:flex;align-items:center;gap:8px;height:34px;padding:0 8px;border:none;border-radius:7px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;text-align:left;cursor:pointer}',
      '@media (hover:hover){.dbe-item:hover{background:var(--dsw-alias-interactive-bg-hover)}}',
      '.dbe-item:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}',
      '.dbe-item-icon{display:grid;place-items:center;width:18px;height:18px;color:var(--dsw-alias-label-secondary);flex:none}',
      '.dbe-item-label{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dbe-check{display:grid;place-items:center;color:var(--dsw-alias-state-business-primary);flex:none}',
      '.dbe-overlay{position:fixed;inset:0;z-index:10001;background:rgba(0,0,0,.32);display:flex;align-items:center;justify-content:center;padding:24px}',
      '.dbe-dialog{width:min(380px,100%);box-sizing:border-box;border-radius:12px;border:.5px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-module-platform);box-shadow:0 20px 60px rgba(0,0,0,.25);padding:20px;color:var(--dsw-alias-label-primary)}',
      '.dbe-dialog-title{margin:0 0 8px;font-size:15px;font-weight:600;line-height:22px}',
      '.dbe-dialog-text{margin:0;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:20px}',
      '.dbe-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:18px}',
      '.dbe-btn{height:30px;padding:0 12px;border-radius:7px;border:.5px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:18px;cursor:pointer}',
      '@media (hover:hover){.dbe-btn:hover{background:var(--dsw-alias-interactive-bg-hover)}}',
      '.dbe-btn:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}',
      '.dbe-btn-danger{border-color:transparent;background:var(--dsw-alias-state-error-primary,#d93a3f);color:#fff}',
      '@media (hover:hover){.dbe-btn-danger:hover{filter:brightness(.94);background:var(--dsw-alias-state-error-primary,#d93a3f)}}',
      '.dbs-page{width:100%;max-width:760px;box-sizing:border-box;padding:8px 16px 24px;display:flex;flex-direction:column}',
      '.dbs-header{display:flex;flex-direction:column;gap:4px;padding:8px 0 16px}',
      '.dbs-title{margin:0;font-size:16px;font-weight:600;line-height:24px;color:var(--dsw-alias-label-primary)}',
      '.dbs-intro{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}',
      '.dbs-row{display:flex;align-items:flex-start;gap:24px;padding:16px 0;border-bottom:.5px solid var(--dsw-alias-border-l2)}',
      '.dbs-row:last-of-type{border-bottom:none}',
      '.dbs-row-text{flex:1;min-width:0}',
      '.dbs-row-title{font-size:14px;line-height:22px;color:var(--dsw-alias-label-primary)}',
      '.dbs-row-desc{margin-top:2px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}',
      '.dbs-control{flex:none;display:flex;align-items:center;gap:8px;min-width:0}',
      '.dbs-select,.dbs-input{height:32px;box-sizing:border-box;border:none;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;padding:0 12px}',
      '.dbs-select{min-width:150px}',
      '.dbs-input{width:300px;max-width:100%}',
      '.dbs-number{width:150px}',
      '.dbs-switch{position:relative;width:40px;height:22px;padding:0;border:none;border-radius:11px;background:var(--dsw-alias-border-l2);cursor:pointer;transition:background .15s}',
      '.dbs-switch[data-on="true"]{background:var(--dsw-alias-state-business-primary)}',
      '.dbs-switch:focus-visible{box-shadow:0 0 0 2px var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline:none}',
      '.dbs-knob{position:absolute;top:3px;left:3px;width:16px;height:16px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.2);transition:transform .15s}',
      '.dbs-switch[data-on="true"] .dbs-knob{transform:translateX(18px)}',
      '.dbs-warning{margin-top:6px;font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary,#d93a3f)}',
      '.dbs-hint{margin-top:4px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}',
      '.dbs-code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;word-break:break-all}',
      '.dbs-actions{display:flex;align-items:center;gap:10px;padding-top:18px}',
      '.dbs-primary{height:32px;padding:0 16px;border:none;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-state-business-primary);color:#fff;font:inherit;font-size:13px;font-weight:500;cursor:pointer}',
      '.dbs-primary:disabled{opacity:.6;cursor:default}',
      '.dbs-secondary{height:32px;padding:0 12px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;cursor:pointer}',
      '.dbs-secondary:focus-visible,.dbs-primary:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}',
      '.dbs-status{font-size:12px;line-height:18px}',
      '.dbs-status[data-kind="ok"]{color:var(--dsw-alias-state-success-primary,#2da44e)}',
      '.dbs-status[data-kind="error"]{color:var(--dsw-alias-state-error-primary,#d93a3f)}',
    ].join('')

    function ensureStyle() {
      const tagId = `${PACKAGE}/terminal.css`
      if (typeof document === 'undefined') return () => {}
      if (document.querySelector(`style[data-plugin-css="${tagId}"]`) !== null) return () => {}
      const tag = document.createElement('style')
      tag.dataset.plugin = PACKAGE
      tag.dataset.pluginCss = tagId
      tag.textContent = CSS
      document.head.appendChild(tag)
      return () => tag.remove()
    }

    function parseStatus(text) {
      const match = /mode=(pwsh|bash|wsl)\s+scope=(session|global|default)/.exec(text ?? '')
      return match === null ? null : { mode: match[1], scope: match[2] }
    }

    async function execute(ctx, sessionId, line) {
      const result = await ctx.remote.commands.execute(sessionId, line, [])
      if (!result.ok) return { ok: false, error: `${result.error.message} (${result.error.code})` }
      if (result.value === undefined) return { ok: false, error: `unknown command: ${line.split(' ')[0]}` }
      const command = result.value.result
      if (command.kind === 'error') return { ok: false, error: command.text }
      return { ok: true, text: command.text ?? '' }
    }

    async function fetchState(sessionId) {
      try {
        const response = await fetch(
          `/plugins/dsh-bash-env/terminal-state?session=${encodeURIComponent(sessionId)}`,
          { headers: { accept: 'application/json' } },
        )
        if (!response.ok) return { ok: false, error: `HTTP ${response.status}` }
        const data = await response.json()
        if (data?.mode !== 'bash' && data?.mode !== 'pwsh' && data?.mode !== 'wsl') {
          return { ok: false, error: 'invalid terminal state' }
        }
        return {
          ok: true,
          text: `mode=${data.mode} scope=${data.scope}`,
          wsl: data.wsl ?? { present: false, ready: false, distro: null },
        }
      } catch (failure) {
        return { ok: false, error: String(failure) }
      }
    }

    // ── SVG 图标（全部用 path/rect/circle 绘制，不用文字模拟） ──────────────

    const svg = (props, ...children) =>
      h(
        'svg',
        {
          viewBox: '0 0 16 16',
          width: 14,
          height: 14,
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.1,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
          ...props,
        },
        ...children,
      )

    const TerminalGlyph = () =>
      svg(
        {},
        h('rect', { x: 2, y: 2.5, width: 12, height: 11, rx: 2 }),
        h('path', { d: 'M4.8 6.2 6.6 8l-1.8 1.8' }),
        h('path', { d: 'M8.4 10h2.8' }),
      )

    const PowerShellGlyph = () =>
      svg(
        {},
        h('path', { d: 'M9.2 2 4.5 8.7h3L6.8 14l4.7-6.7h-3L9.2 2Z', fill: 'currentColor', stroke: 'none' }),
      )

    const GlobeGlyph = () =>
      svg(
        {},
        h('circle', { cx: 8, cy: 8, r: 5.5 }),
        h('path', { d: 'M2.5 8h11' }),
        h('path', { d: 'M8 2.5c2.1 2 2.1 9 0 11M8 2.5c-2.1 2-2.1 9 0 11' }),
      )

    const ChevronGlyph = () => svg({ width: 12, height: 12, strokeWidth: 1.2 }, h('path', { d: 'M4 6.5 8 10l4-3.5' }))

    const CheckGlyph = () => svg({ width: 14, height: 14, strokeWidth: 1.5 }, h('path', { d: 'M3.5 8.5l3 3 6-6' }))

    const OPTIONS = [
      { key: 'pwsh', label: 'mode.pwsh', icon: PowerShellGlyph, requiresWsl: false },
      { key: 'bash', label: 'mode.bashSession', icon: TerminalGlyph, requiresWsl: false },
      { key: 'wsl', label: 'mode.wsl', icon: GlobeGlyph, requiresWsl: true },
    ]

    /** 只有 dsh-wsl-shift 就绪时才显示 WSL 选项。 */
    function visibleOptions(wsl) {
      return OPTIONS.filter((option) => option.requiresWsl !== true || wsl?.ready === true)
    }

    /** 选项标签：WSL 带上发行版名，例如「WSL Ubuntu-26.04」。 */
    function optionLabel(t, option, wsl) {
      const base = t(option.label)
      if (option.key !== 'wsl') return base
      return wsl?.distro === undefined || wsl.distro === null ? base : `${base} ${wsl.distro}`
    }

    function Floating({ children }) {
      if (children === null || children === undefined) return null
      return createPortal === undefined ? h(React.Fragment, null, children) : createPortal(children, document.body)
    }

    function TerminalSelect({ t, terminal }) {
      const [mode, setMode] = React.useState(null)
      const [wsl, setWsl] = React.useState({ present: false, ready: false, distro: null })
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState('')
      const [open, setOpen] = React.useState(false)
      const [position, setPosition] = React.useState({ left: 0, bottom: 0 })
      const triggerRef = React.useRef(null)
      const menuRef = React.useRef(null)
      const wrapRef = React.useRef(null)
      const probeRef = React.useRef(null)
      const capRef = React.useRef(null)
      // 触发按钮文本的上限（px），由视口裁定：
      // - 窄屏（移动端）：收窄到「PowerShell」的实测宽度，更长的文本跑马灯；
      // - 宽屏（PC）：不设上限，长文本完整显示，只有被父容器真实挤压时才跑马灯。
      const [powerShellWidth, setPowerShellWidth] = React.useState(0)
      const [narrow, setNarrow] = React.useState(false)
      // 自适应上限：宿主输入栏底部那一行是 flex-wrap 容器，移动端文字放大后我们的
      // 触发器可能成为压垮它的最后一根稻草，把整行挤成两行。检测到换行就单向收窄
      // 自己的文本上限（跑马灯兜底），直到那一行重新装得下。
      const [fitCap, setFitCap] = React.useState(null)
      const baseCap = narrow ? powerShellWidth : 0
      const capPx = fitCap !== null && (baseCap === 0 || fitCap < baseCap) ? fitCap : baseCap
      const [marquee, setMarquee] = React.useState({ on: false, duration: 6 })

      React.useEffect(() => {
        let alive = true
        terminal
          .status()
          .then((result) => {
            if (!alive) return
            if (!result.ok) {
              setError(result.error)
              setMode('pwsh')
              return
            }
            const parsed = parseStatus(result.text)
            if (parsed !== null) {
              setMode(parsed.mode)
            }
            if (result.wsl !== undefined) setWsl(result.wsl)
          })
          .catch((failure) => {
            if (alive) {
              setError(String(failure))
              setMode('pwsh')
            }
          })
        return () => {
          alive = false
        }
      }, [])

      // 量一次「PowerShell」的宽度作为窄屏上限；字体/缩放变化时重量。
      React.useLayoutEffect(() => {
        const measureCap = () => {
          const node = capRef.current
          if (node === null) return
          const width = node.scrollWidth
          if (width > 0) setPowerShellWidth((previous) => (Math.abs(previous - width) < 1 ? previous : width))
        }
        measureCap()
        if (typeof ResizeObserver !== 'function') return undefined
        const observer = new ResizeObserver(measureCap)
        observer.observe(document.documentElement)
        return () => observer.disconnect()
      }, [])

      // 视口裁定：窄屏才收窄文本，宽屏让它完整显示。
      React.useEffect(() => {
        if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined
        const query = window.matchMedia('(max-width: 639px)')
        const onChange = (event) => setNarrow(event.matches)
        setNarrow(query.matches)
        if (typeof query.addEventListener === 'function') {
          query.addEventListener('change', onChange)
          return () => query.removeEventListener('change', onChange)
        }
        query.addListener(onChange)
        return () => query.removeListener(onChange)
      }, [])

      // 当前模式与显示文本先算出来：下面的测量与渲染都要用。
      const options = visibleOptions(wsl)
      // 当前模式若不在可选列表里（例如 wsl 运行时掉线），退回第一个选项，避免下拉显示空白。
      const value = options.some((option) => option.key === mode) ? mode : options[0].key
      const current = OPTIONS.find((option) => option.key === value) ?? OPTIONS[0]
      const label = optionLabel(t, current, wsl)

      // 换了标签或断点，就重新给一次完整宽度，让下面的 fit 重新判断。
      React.useEffect(() => {
        setFitCap(null)
      }, [label, narrow])

      // 宿主那一行换行时，把自己的文本上限收窄一档；收窄后本 effect 重跑再测，
      // 直到那一行重新装得下，或用尽 24px 下限（此时换行来自宿主自己的控件）。
      React.useEffect(() => {
        const host = hostRowOf(wrapRef.current)
        if (host === null) return undefined
        let frame
        const fit = () => {
          if (frame !== undefined) cancelAnimationFrame(frame)
          frame = requestAnimationFrame(() => {
            frame = undefined
            const current = wrapRef.current
            if (current === null) return
            const tops = new Set([...host.children].map((el) => Math.round(el.getBoundingClientRect().top)))
            if (tops.size <= 1) return
            setFitCap((previous) => {
              const width = previous ?? Math.round(current.clientWidth)
              const next = width - 8
              return next >= 24 ? next : 24
            })
          })
        }
        fit()
        if (typeof ResizeObserver !== 'function') return undefined
        const observer = new ResizeObserver(fit)
        observer.observe(host)
        return () => {
          observer.disconnect()
          if (frame !== undefined) cancelAnimationFrame(frame)
        }
      }, [label, narrow, fitCap])

      // 文本是否超出可用宽度：超出才启用跑马灯，够宽就保持普通样式。
      React.useLayoutEffect(() => {
        const wrap = wrapRef.current
        const probe = probeRef.current
        if (wrap === null || probe === null) return undefined
        const measure = () => {
          const natural = probe.scrollWidth
          // 按「实际可用宽度」判定，不再固定拿「PowerShell」当基准：
          // 移动端（尤其 Firefox）输入栏更窄时，PowerShell 自己也会被挤到换行，
          // 这时它同样需要跑马灯。wrap 被 flex 挤压后的 clientWidth 就是真正可用的宽度；
          // 宽屏下 wrap 会自然撑到文本宽度，因此不会误触发。
          const available = wrap.clientWidth
          const overflows = available > 0 && natural > available + 2
          // 速度恒定：约 36px/秒，最短 4 秒，避免短文本闪得太快。
          const duration = Math.max(4, Math.round((natural / 36) * 10) / 10)
          setMarquee((previous) =>
            previous.on === overflows && previous.duration === duration ? previous : { on: overflows, duration },
          )
        }
        measure()
        if (typeof ResizeObserver !== 'function') {
          window.addEventListener('resize', measure)
          return () => window.removeEventListener('resize', measure)
        }
        const observer = new ResizeObserver(measure)
        observer.observe(wrap)
        return () => observer.disconnect()
      }, [label, capPx, narrow, powerShellWidth])

      // 菜单位置：跟随触发按钮，向上展开；滚动/缩放时重新计算。
      React.useLayoutEffect(() => {
        if (!open) return undefined
        const place = () => {
          const trigger = triggerRef.current
          if (trigger === null) return
          const rect = trigger.getBoundingClientRect()
          // 菜单宽度由内容决定（见 .dbe-menu 的 width:max-content），
          // 这里必须用实测宽度做边界钳制，不能再用一个写死的估计值。
          const width = menuRef.current?.offsetWidth ?? rect.width
          let left = rect.left
          let bottomEdge = window.innerHeight
          // 没有 react-dom portal 时，fixed 会被带 transform 的祖先当成
          // containing block；这里找到它并换算成祖先坐标系，避免菜单跑偏。
          if (createPortal === undefined) {
            let node = trigger.parentElement
            while (node !== null && node !== document.body) {
              const style = window.getComputedStyle(node)
              if (style.transform !== 'none' || style.filter !== 'none' || style.perspective !== 'none') {
                const box = node.getBoundingClientRect()
                left = rect.left - box.left
                bottomEdge = box.bottom
                break
              }
              node = node.parentElement
            }
          }
          setPosition({
            left: Math.max(8, Math.min(left, window.innerWidth - width - 8)),
            bottom: bottomEdge - rect.top + 6,
          })
        }
        place()
        window.addEventListener('resize', place)
        window.addEventListener('scroll', place, true)
        return () => {
          window.removeEventListener('resize', place)
          window.removeEventListener('scroll', place, true)
        }
      }, [open, wsl.ready])

      // 点击外部关闭；Escape 关闭菜单/确认框。
      React.useEffect(() => {
        if (!open) return undefined
        const onPointerDown = (event) => {
          const target = event.target
          if (menuRef.current?.contains(target)) return
          if (triggerRef.current?.contains(target)) return
          setOpen(false)
        }
        const onKeyDown = (event) => {
          if (event.key !== 'Escape') return
          setOpen(false)
          triggerRef.current?.focus()
        }
        document.addEventListener('mousedown', onPointerDown)
        document.addEventListener('keydown', onKeyDown)
        return () => {
          document.removeEventListener('mousedown', onPointerDown)
          document.removeEventListener('keydown', onKeyDown)
        }
      }, [open])

      React.useEffect(() => {
        if (open) menuRef.current?.querySelector('button')?.focus()
      }, [open])

      // 菜单打开期间轻量轮询终端状态。
      // dsh-wsl-shift 的就绪比页面晚是常态（拉 WSL、装 hook 都要时间），只读一次的话
      // 用户得重开面板才看得到 WSL 选项。这里只在菜单打开时每 2 秒探一次，关闭即停，
      // 不打开菜单就没有任何后台请求。
      React.useEffect(() => {
        if (!open) return undefined
        let alive = true
        let timer
        const poll = async () => {
          try {
            const result = await terminal.status()
            if (!alive || !result.ok) return
            const parsed = parseStatus(result.text)
            if (parsed !== null) setMode(parsed.mode)
            if (result.wsl !== undefined) setWsl(result.wsl)
          } catch {
            // 轮询失败保留上一次状态，下一拍再试。
          }
          if (alive) timer = setTimeout(poll, 2000)
        }
        poll()
        return () => {
          alive = false
          clearTimeout(timer)
        }
      }, [open])

      const run = async (key) => {
        setBusy(true)
        setError('')
        try {
          const result = await terminal.set(key)
          if (!result.ok) {
            setError(result.error)
            return
          }
          const parsed = parseStatus(result.text)
          if (parsed !== null) {
            setMode(parsed.mode)
          }
          // 切换成功后刷新一次 WSL 就绪状态：可能出现「选 wsl 时它恰好未就绪」的降级。
          const refreshed = await terminal.status()
          if (refreshed.ok) {
            const after = parseStatus(refreshed.text)
            if (after !== null) setMode(after.mode)
            if (refreshed.wsl !== undefined) setWsl(refreshed.wsl)
          }
        } catch (failure) {
          setError(String(failure))
        } finally {
          setBusy(false)
        }
      }

      const choose = (key) => {
        setOpen(false)
        if (key === value) return
        void run(key)
      }
      return h(
        'span',
        { className: 'dbe' },
        h(
          'button',
          {
            ref: triggerRef,
            type: 'button',
            className: 'dbe-trigger',
            disabled: busy || mode === null,
            'aria-haspopup': 'listbox',
            'aria-expanded': open,
            'aria-label': t('select.aria'),
            title: error === '' ? t('select.title') : `${t('error.prefix')}: ${error}`,
            onClick: () => setOpen(!open),
          },
          h('span', { className: 'dbe-trigger-icon' }, h(current.icon, {})),
          h(
            'span',
            {
              className: 'dbe-label-wrap',
              ref: wrapRef,
              // 上限要始终生效：它既决定跑马灯的可用宽度，也是「宿主那行装不下时
              // 主动收窄自己」的唯一手段。宽屏 capPx 为 0，等于不限制。
              style: capPx > 0 ? { '--dbe-label-cap': `${capPx}px` } : undefined,
            },
            h(
              'span',
              {
                className: 'dbe-label',
                'data-marquee': String(marquee.on),
                style: { '--dbe-marquee-duration': `${marquee.duration}s` },
              },
              h(
                'span',
                { className: 'dbe-label-track' },
                h('span', { className: 'dbe-label-copy' }, label),
                // 第二份用于无缝循环；无障碍层面隐藏，避免读屏重复。
                marquee.on ? h('span', { className: 'dbe-label-copy', 'aria-hidden': 'true' }, label) : null,
              ),
            ),
          ),
          // 两个不可见量具都放在按钮内部：继承 13px 字号，且不受裁剪影响。
          // probe 给出当前文本的自然宽度，cap 给出「PowerShell」的宽度基准。
          h('span', { className: 'dbe-label-probe', ref: probeRef, 'aria-hidden': 'true' }, label),
          h('span', { className: 'dbe-chevron', 'data-open': String(open) }, h(ChevronGlyph, {})),
          h('span', { className: 'dbe-label-probe', ref: capRef, 'aria-hidden': 'true' }, t('mode.pwsh')),
        ),
        open
          ? h(Floating, null, h(
              'div',
              {
                ref: menuRef,
                className: 'dbe-menu',
                role: 'listbox',
                'aria-label': t('menu.label'),
                style: { left: `${position.left}px`, bottom: `${position.bottom}px` },
              },
              ...options.map((option) =>
                h(
                  'button',
                  {
                    key: option.key,
                    type: 'button',
                    className: 'dbe-item',
                    role: 'option',
                    'aria-selected': option.key === value,
                    onClick: () => choose(option.key),
                  },
                  h('span', { className: 'dbe-item-icon' }, h(option.icon, {})),
                  h('span', { className: 'dbe-item-label' }, optionLabel(t, option, wsl)),
                  option.key === value ? h('span', { className: 'dbe-check' }, h(CheckGlyph, {})) : null,
                ),
              ),
            ))
          : null,
      )
    }

    function SettingsPage({ t }) {
      const [loading, setLoading] = React.useState(true)
      const [loadError, setLoadError] = React.useState('')
      const [settings, setSettings] = React.useState(null)
      const [detected, setDetected] = React.useState(null)
      const [detectBusy, setDetectBusy] = React.useState(false)
      const [saving, setSaving] = React.useState(false)
      const [status, setStatus] = React.useState(null)

      React.useEffect(() => {
        let alive = true
        fetch('/plugins/dsh-bash-env/settings', { headers: { accept: 'application/json' } })
          .then(async (response) => {
            const data = await response.json().catch(() => null)
            if (!response.ok || data?.ok === false) throw new Error(data?.error ?? `HTTP ${response.status}`)
            if (!alive) return
            setSettings(data.settings)
            setDetected(data.detected)
          })
          .catch((failure) => {
            if (alive) setLoadError(String(failure.message ?? failure))
          })
          .finally(() => {
            if (alive) setLoading(false)
          })
        return () => {
          alive = false
        }
      }, [])

      const update = (patch) => {
        setSettings((current) => (current === null ? current : { ...current, ...patch }))
      }

      const detect = async () => {
        setDetectBusy(true)
        try {
          const query = settings?.bashPath ? `?path=${encodeURIComponent(settings.bashPath)}` : ''
          const response = await fetch(`/plugins/dsh-bash-env/detect${query}`, {
            headers: { accept: 'application/json' },
          })
          const data = await response.json().catch(() => null)
          if (!response.ok || data?.ok === false) {
            setDetected({ ok: false, error: data?.error ?? `HTTP ${response.status}` })
          } else {
            setDetected(data)
          }
        } catch (failure) {
          setDetected({ ok: false, error: String(failure.message ?? failure) })
        } finally {
          setDetectBusy(false)
        }
      }

      const save = async () => {
        if (settings === null) return
        setSaving(true)
        setStatus(null)
        try {
          const response = await fetch('/plugins/dsh-bash-env/settings', {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify(settings),
          })
          const data = await response.json().catch(() => null)
          if (!response.ok || data?.ok === false) throw new Error(data?.error ?? `HTTP ${response.status}`)
          setSettings(data.settings)
          setDetected(data.detected)
          setStatus({ kind: 'ok', text: t('settings.saved') })
        } catch (failure) {
          setStatus({ kind: 'error', text: `${t('settings.failed')}: ${failure.message ?? failure}` })
        } finally {
          setSaving(false)
        }
      }

      if (loading) {
        return h('section', { className: 'dbs-page' }, h('p', { className: 'dbs-intro' }, t('settings.loading')))
      }
      if (loadError !== '') {
        return h(
          'section',
          { className: 'dbs-page' },
          h('p', { className: 'dbs-warning' }, `${t('settings.loadFailed')}: ${loadError}`),
        )
      }
      if (settings === null) return null

      const row = (title, description, control, extra) =>
        h(
          'div',
          { className: 'dbs-row' },
          h(
            'div',
            { className: 'dbs-row-text' },
            h('div', { className: 'dbs-row-title' }, title),
            description === undefined ? null : h('div', { className: 'dbs-row-desc' }, description),
            extra ?? null,
          ),
          h('div', { className: 'dbs-control' }, control),
        )

      return h(
        'section',
        { className: 'dbs-page' },
        h(
          'header',
          { className: 'dbs-header' },
          h('h2', { className: 'dbs-title' }, t('settings.title')),
          h('p', { className: 'dbs-intro' }, t('settings.intro')),
        ),
        row(
          t('settings.defaultMode'),
          t('settings.defaultMode.desc'),
          h(
            'select',
            {
              className: 'dbs-select',
              value: settings.defaultMode,
              onChange: (event) => update({ defaultMode: event.target.value }),
            },
            h('option', { value: 'pwsh' }, t('mode.pwsh')),
            h('option', { value: 'bash' }, t('mode.bashSession')),
            settings.wsl?.ready === true
              ? h(
                  'option',
                  { value: 'wsl' },
                  settings.wsl.distro === null || settings.wsl.distro === undefined
                    ? t('mode.wsl')
                    : `${t('mode.wsl')} ${settings.wsl.distro}`,
                )
              : null,
          ),
        ),
        row(
          t('settings.global'),
          t('settings.global.desc'),
          h(
            'button',
            {
              type: 'button',
              role: 'switch',
              'aria-checked': settings.global,
              'aria-label': t('settings.global'),
              className: 'dbs-switch',
              'data-on': String(settings.global),
              onClick: () => update({ global: !settings.global }),
            },
            h('span', { className: 'dbs-knob' }),
          ),
          settings.global ? h('div', { className: 'dbs-warning' }, t('settings.globalWarning')) : null,
        ),
        row(
          t('settings.pwshUtf8'),
          t('settings.pwshUtf8.desc'),
          h(
            'button',
            {
              type: 'button',
              role: 'switch',
              'aria-checked': settings.pwshUtf8,
              'aria-label': t('settings.pwshUtf8'),
              className: 'dbs-switch',
              'data-on': String(settings.pwshUtf8),
              onClick: () => update({ pwshUtf8: !settings.pwshUtf8 }),
            },
            h('span', { className: 'dbs-knob' }),
          ),
        ),
        row(
          t('settings.bashPath'),
          t('settings.bashPath.desc'),
          h(
            React.Fragment,
            null,
            h('input', {
              className: 'dbs-input',
              value: settings.bashPath,
              placeholder: t('settings.bashPath.placeholder'),
              spellCheck: false,
              onChange: (event) => update({ bashPath: event.target.value }),
            }),
            h(
              'button',
              { type: 'button', className: 'dbs-secondary', disabled: detectBusy, onClick: () => void detect() },
              detectBusy ? '…' : t('settings.detect'),
            ),
          ),
          h(
            'div',
            { className: 'dbs-hint' },
            detected === null
              ? null
              : detected.ok
                ? h(React.Fragment, null, `${t('settings.detected')}: `, h('span', { className: 'dbs-code' }, detected.path))
                : `${t('settings.detectFailed')}: ${detected.error}`,
          ),
        ),
        row(
          t('settings.timeout'),
          t('settings.timeout.desc'),
          h('input', {
            className: 'dbs-input dbs-number',
            type: 'number',
            min: 1000,
            max: 600000,
            step: 1000,
            value: settings.timeoutMs,
            onChange: (event) => update({ timeoutMs: Number(event.target.value) }),
          }),
        ),
        h(
          'div',
          { className: 'dbs-actions' },
          h(
            'button',
            { type: 'button', className: 'dbs-primary', disabled: saving, onClick: () => void save() },
            saving ? t('settings.saving') : t('settings.save'),
          ),
          status === null
            ? null
            : h('span', { className: 'dbs-status', 'data-kind': status.kind, role: 'status' }, status.text),
        ),
      )
    }


    return {
      inject: ['slots', 'locale', 'remote', 'remote.commands'],
      apply(ctx) {
        ctx.effect(() => ensureStyle(), 'dsh-bash-env: styles')
        ctx.effect(
          () =>
            ctx.locale.register(NS, {
              zh,
              en,
            }),
          'dsh-bash-env: dictionaries',
        )
        let t = (key) => key
        try {
          t = ctx.locale.bind(NS)
        } catch (error) {
          console.warn('[dsh-bash-env] locale bind unavailable:', error)
        }
        ctx.slots.inject('conversation.input.left', () =>
          ctx.slots.register(
            {
              name: 'conversation.input.left',
              id: PACKAGE,
              order: 20,
              locale: NS,
              inject: (sessionId) => ({
                terminal: {
                  sessionId,
                  status: () => fetchState(sessionId),
                  set: (arg) => execute(ctx, sessionId, `/terminal ${arg}`),
                },
              }),
            },
            TerminalSelect,
          ),
        )
        try {
          ctx.slots.inject('settings.section', () =>
            ctx.slots.register(
              {
                name: 'settings.section',
                id: PACKAGE,
                order: 20,
                label: () => t('settings.nav'),
                locale: NS,
              },
              (props) => h(SettingsPage, { ...props, t }),
            ),
          )
        } catch (error) {
          console.warn('[dsh-bash-env] settings.section unavailable:', error)
        }
        try {
          ctx.slots.inject('settings.section.icon', () =>
            ctx.slots.register(
              {
                name: 'settings.section.icon',
                id: PACKAGE,
                order: 20,
              },
              () => h(TerminalGlyph, {}),
            ),
          )
        } catch (error) {
          console.warn('[dsh-bash-env] settings.section.icon unavailable:', error)
        }
      },
    }
  },
})
