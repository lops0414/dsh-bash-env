window.__ModuleLoader__.load({
  id: 'dsh-bash-env',
  factory(require) {
    const React = require('react')

    const NS = 'dsh-bash-env'
    const PACKAGE = 'dsh-bash-env'

    const zh = {
      'select.aria': '选择当前会话的终端',
      'select.title': '终端：PowerShell 或 Git Bash',
      'mode.pwsh': 'PowerShell',
      'mode.bashSession': 'Git Bash（本会话）',
      'mode.bashGlobal': 'Git Bash（全局）',
      'confirm.global':
        '⚠️ 全局替换会让所有 Agent 失去 PowerShell，依赖 PowerShell 的 Agent/子代理可能异常。确定要继续吗？',
      'error.prefix': '终端切换失败',
    }
    const en = {
      'select.aria': 'Choose the terminal for this session',
      'select.title': 'Terminal: PowerShell or Git Bash',
      'mode.pwsh': 'PowerShell',
      'mode.bashSession': 'Git Bash (this session)',
      'mode.bashGlobal': 'Git Bash (global)',
      'confirm.global':
        'WARNING: Global replacement removes PowerShell from every agent. Agents or subagents that depend on PowerShell may fail. Continue?',
      'error.prefix': 'Terminal switch failed',
    }

    const CSS = [
      '.dbe{display:inline-flex;align-items:center;gap:2px;min-width:0}',
      '.dbe-icon{color:var(--dsw-alias-label-tertiary);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;line-height:1;letter-spacing:-.5px}',
      '.dbe-select{height:28px;max-width:170px;border:none;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:18px;padding:0 4px;cursor:pointer;outline:none}',
      '@media (hover:hover){.dbe-select:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}}',
      '.dbe-select:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}',
      '.dbe-select:disabled{opacity:.6;cursor:default}',
      '.dbe-error{color:var(--dsw-alias-state-error-primary,#e5484d);font-size:12px;font-weight:600;line-height:1;cursor:help}',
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

    function TerminalSelect({ t, terminal }) {
      const [mode, setMode] = React.useState(null)
      const [scope, setScope] = React.useState('default')
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState('')

      React.useEffect(() => {
        let alive = true
        terminal
          .status()
          .then((result) => {
            if (!alive) return
            if (!result.ok) {
              setError(result.error)
              return
            }
            const parsed = parseStatus(result.text)
            if (parsed !== null) {
              setMode(parsed.mode)
              setScope(parsed.scope)
            }
          })
          .catch((failure) => {
            if (alive) setError(String(failure))
          })
        return () => {
          alive = false
        }
      }, [])

      const run = async (arg) => {
        setBusy(true)
        setError('')
        try {
          const result = await terminal.set(arg)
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

      const onChange = async (event) => {
        const next = event.target.value
        if (next === 'global') {
          if (!window.confirm(t('confirm.global'))) {
            event.target.value = value
            return
          }
          await run('global')
          return
        }
        if (next === 'bash') {
          await run('bash')
          return
        }
        await run('pwsh')
      }

      const option = (key, label) => React.createElement('option', { key, value: key }, label)

      return React.createElement(
        'span',
        { className: 'dbe' },
        React.createElement('span', { className: 'dbe-icon', 'aria-hidden': true }, '>_'),
        React.createElement(
          'select',
          {
            className: 'dbe-select',
            value,
            disabled: busy || mode === null,
            'aria-label': t('select.aria'),
            title: error === '' ? t('select.title') : `${t('error.prefix')}: ${error}`,
            onChange,
          },
          option('pwsh', t('mode.pwsh')),
          option('bash', t('mode.bashSession')),
          option('global', t('mode.bashGlobal')),
        ),
        error === ''
          ? null
          : React.createElement('span', { className: 'dbe-error', role: 'status', title: error }, '!'),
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
