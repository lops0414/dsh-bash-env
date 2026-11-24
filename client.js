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
      'select.title': '终端：PowerShell 或 Git Bash',
      'mode.pwsh': 'PowerShell',
      'mode.bashSession': 'Git Bash（本会话）',
      'mode.bashGlobal': 'Git Bash（全局）',
      'confirm.title': '确认全局替换？',
      'confirm.global':
        '全局替换会让所有 Agent 失去 PowerShell，依赖 PowerShell 的 Agent/子代理可能异常。之后可随时切回。',
      'confirm.cancel': '取消',
      'confirm.ok': '确认全局替换',
      'error.prefix': '终端切换失败',
      'menu.label': '终端选项',
    }
    const en = {
      'select.aria': 'Choose the terminal for this session',
      'select.title': 'Terminal: PowerShell or Git Bash',
      'mode.pwsh': 'PowerShell',
      'mode.bashSession': 'Git Bash (this session)',
      'mode.bashGlobal': 'Git Bash (global)',
      'confirm.title': 'Enable global replacement?',
      'confirm.global':
        'Global replacement removes PowerShell from every agent. Agents or subagents that depend on PowerShell may fail. You can switch back at any time.',
      'confirm.cancel': 'Cancel',
      'confirm.ok': 'Enable global replacement',
      'error.prefix': 'Terminal switch failed',
      'menu.label': 'Terminal options',
    }

    const CSS = [
      '.dbe{position:relative;display:inline-flex;align-items:center;min-width:0}',
      '.dbe-trigger{display:inline-flex;align-items:center;gap:6px;height:30px;padding:2px 6px 2px 3px;border:none;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:18px;cursor:pointer;white-space:nowrap}',
      '@media (hover:hover){.dbe-trigger:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}}',
      '.dbe-trigger:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}',
      '.dbe-trigger:disabled{opacity:.6;cursor:default}',
      '.dbe-tile{position:relative;width:20px;height:20px;border:none;border-radius:0;background:transparent;display:grid;place-items:center;color:var(--dsw-alias-label-secondary);flex:none}',
      '.dbe-label{max-width:150px;overflow:hidden;text-overflow:ellipsis}',
      '.dbe-chevron{display:grid;place-items:center;color:var(--dsw-alias-label-tertiary);transition:transform .12s ease}',
      '.dbe-chevron[data-open="true"]{transform:rotate(180deg)}',
      '.dbe-dot{position:absolute;top:-2px;right:-2px;width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-state-error-primary,#e5484d);box-shadow:0 0 0 1.5px var(--dsw-alias-bg-module-platform)}',
      '.dbe-menu{position:fixed;z-index:10000;min-width:214px;padding:4px;border:.5px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-module-platform);box-shadow:0 10px 30px rgba(0,0,0,.14),0 2px 8px rgba(0,0,0,.08)}',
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
      const match = /mode=(pwsh|bash)\s+scope=(session|global|default)/.exec(text ?? '')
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
        if (data?.mode !== 'bash' && data?.mode !== 'pwsh') return { ok: false, error: 'invalid terminal state' }
        return { ok: true, text: `mode=${data.mode} scope=${data.scope}` }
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
      { key: 'pwsh', label: 'mode.pwsh', icon: PowerShellGlyph },
      { key: 'bash', label: 'mode.bashSession', icon: TerminalGlyph },
      { key: 'global', label: 'mode.bashGlobal', icon: GlobeGlyph },
    ]

    function Floating({ children }) {
      if (children === null || children === undefined) return null
      return createPortal === undefined ? h(React.Fragment, null, children) : createPortal(children, document.body)
    }

    function TerminalSelect({ t, terminal }) {
      const [mode, setMode] = React.useState(null)
      const [scope, setScope] = React.useState('default')
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState('')
      const [open, setOpen] = React.useState(false)
      const [confirming, setConfirming] = React.useState(false)
      const [position, setPosition] = React.useState({ left: 0, bottom: 0 })
      const triggerRef = React.useRef(null)
      const menuRef = React.useRef(null)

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
              setScope(parsed.scope)
            }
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

      // 菜单位置：跟随触发按钮，向上展开；滚动/缩放时重新计算。
      React.useLayoutEffect(() => {
        if (!open) return undefined
        const place = () => {
          const trigger = triggerRef.current
          if (trigger === null) return
          const rect = trigger.getBoundingClientRect()
          const width = 214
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
      }, [open])

      // 点击外部关闭；Escape 关闭菜单/确认框。
      React.useEffect(() => {
        if (!open && !confirming) return undefined
        const onPointerDown = (event) => {
          const target = event.target
          if (menuRef.current?.contains(target)) return
          if (triggerRef.current?.contains(target)) return
          setOpen(false)
        }
        const onKeyDown = (event) => {
          if (event.key !== 'Escape') return
          setOpen(false)
          setConfirming(false)
          triggerRef.current?.focus()
        }
        document.addEventListener('mousedown', onPointerDown)
        document.addEventListener('keydown', onKeyDown)
        return () => {
          document.removeEventListener('mousedown', onPointerDown)
          document.removeEventListener('keydown', onKeyDown)
        }
      }, [open, confirming])

      React.useEffect(() => {
        if (open) menuRef.current?.querySelector('button')?.focus()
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
            setScope(parsed.scope)
          }
        } catch (failure) {
          setError(String(failure))
        } finally {
          setBusy(false)
        }
      }

      const value = mode === 'bash' ? (scope === 'global' ? 'global' : 'bash') : 'pwsh'
      const current = OPTIONS.find((option) => option.key === value) ?? OPTIONS[0]
      const label = t(current.label)

      const choose = (key) => {
        setOpen(false)
        if (key === value) return
        if (key === 'global') {
          setConfirming(true)
          return
        }
        void run(key)
      }

      const confirmGlobal = () => {
        setConfirming(false)
        void run('global')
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
          h('span', { className: 'dbe-tile' }, h(current.icon, {})),
          h('span', { className: 'dbe-label' }, label),
          h('span', { className: 'dbe-chevron', 'data-open': String(open) }, h(ChevronGlyph, {})),
          error === '' ? null : h('span', { className: 'dbe-dot', 'aria-hidden': true }),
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
              ...OPTIONS.map((option) =>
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
                  h('span', { className: 'dbe-item-label' }, t(option.label)),
                  option.key === value ? h('span', { className: 'dbe-check' }, h(CheckGlyph, {})) : null,
                ),
              ),
            ))
          : null,
        confirming
          ? h(Floating, null, h(
              'div',
              {
                className: 'dbe-overlay',
                onMouseDown: (event) => {
                  if (event.target === event.currentTarget) setConfirming(false)
                },
              },
              h(
                'div',
                { className: 'dbe-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'dbe-confirm-title' },
                h('div', { className: 'dbe-dialog-title', id: 'dbe-confirm-title' }, t('confirm.title')),
                h('p', { className: 'dbe-dialog-text' }, t('confirm.global')),
                h(
                  'div',
                  { className: 'dbe-actions' },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dbe-btn',
                      onClick: () => {
                        setConfirming(false)
                        triggerRef.current?.focus()
                      },
                    },
                    t('confirm.cancel'),
                  ),
                  h('button', { type: 'button', className: 'dbe-btn dbe-btn-danger', onClick: confirmGlobal }, t('confirm.ok')),
                ),
              ),
            ))
          : null,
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
      },
    }
  },
})
