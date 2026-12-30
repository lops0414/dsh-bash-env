// Regression tests for the registration health check.
// Run: node tools/test-visible-tool.mjs   (or: npm test)
import assert from 'node:assert/strict'
import { isTerminalModeHealthy, isToolRegistered } from '../index.js'

const agent = { session: { id: 'session-test' } }
const calls = []

// DSH 0.3.0 native root: get() and registered() both resolve the entry.
{
  const native = {
    get(name, scope) { calls.push(['native.get', name, scope]); return name === 'bash' ? { name } : undefined },
    registered(name, scope) { calls.push(['native.registered', name, scope]); return name === 'bash' ? { name } : undefined },
  }
  assert.equal(isToolRegistered(native, 'bash', agent), true)
  // Must prefer registered(); a native root is not what the incident was about.
  assert.deepEqual(calls, [['native.registered', 'bash', agent]])
  calls.length = 0
}

// PTC/program root: get() only exposes run_code and returns undefined for a
// registered bash/pwsh entry, while registered() still sees the registration.
// The old implementation used get() only and therefore remounted forever.
{
  const ptc = {
    get(name) { calls.push(['ptc.get', name]); return name === 'run_code' ? { name } : undefined },
    registered(name, scope) { calls.push(['ptc.registered', name, scope]); return name === 'bash' ? { name } : undefined },
  }
  assert.equal(ptc.get('bash', agent), undefined)
  assert.equal(isToolRegistered(ptc, 'bash', agent), true)
  // A tool hidden by restrict() is absent from registered() and reads as invisible.
  assert.equal(isToolRegistered(ptc, 'pwsh', agent), false)
  assert.equal(calls.filter(([kind]) => kind === 'ptc.get').length, 1)
  assert.equal(calls.filter(([kind]) => kind === 'ptc.registered').length, 2)
  calls.length = 0
}

// Older DSH without registered(): fall back to get().
{
  const legacy = { get(name) { return name === 'pwsh' ? { name } : undefined } }
  assert.equal(isToolRegistered(legacy, 'pwsh', agent), true)
  assert.equal(isToolRegistered(legacy, 'bash', agent), false)
}

// A ToolCompositionError means the name is offered more than once (or an
// inclusion cycles): the registration exists and is in conflict. It must count
// as present, otherwise the health check remounts into the same conflict on
// every tools/change.
{
  const composition = Object.assign(new Error('tool "bash" has several definitions'), {
    name: 'ToolCompositionError',
    code: 'INVALID_TOOL_COMPOSITION',
  })
  assert.equal(isToolRegistered({ registered() { throw composition } }, 'bash', agent), true)
  // The legacy get() path can surface the same error from the root.
  assert.equal(isToolRegistered({ get() { throw composition } }, 'bash', agent), true)
  // Match by error name too, in case a future revision changes the code.
  const byName = Object.assign(new Error('ambiguous'), { name: 'ToolCompositionError' })
  assert.equal(isToolRegistered({ registered() { throw byName } }, 'bash', agent), true)
}

// Missing service / missing methods / unrelated failures prove nothing about
// presence: treat as not visible instead of breaking reconciliation.
assert.equal(isToolRegistered(undefined, 'bash', agent), false)
assert.equal(isToolRegistered(null, 'bash', agent), false)
assert.equal(isToolRegistered({}, 'bash', agent), false)
assert.equal(isToolRegistered({ registered() { throw new Error('boom') } }, 'bash', agent), false)
assert.equal(isToolRegistered({ get() { throw new Error('root unavailable') } }, 'bash', agent), false)
assert.equal(
  isToolRegistered({ get() { throw Object.assign(new Error('unavailable'), { code: 'TOOL_REGISTRY_UNAVAILABLE' }) } }, 'bash', agent),
  false,
)

// Mode health beyond the registry lookup.
{
  const healthy = (desired, bashVisible, pwshVisible, pwshAvailable) =>
    isTerminalModeHealthy({ desired, bashVisible, pwshVisible, pwshAvailable })

  // Missing bash is never healthy: this is what keeps a PTC-root session from
  // being seen as missing bash (registered() sees it even when get() does not).
  assert.equal(healthy('bash', false, false, undefined), false)
  assert.equal(healthy('pwsh', false, true, true), false)
  assert.equal(healthy('wsl', false, false, undefined), false)

  // Git Bash mode wants pwsh hidden; a visible pwsh means the restriction drifted.
  assert.equal(healthy('bash', true, false, undefined), true)
  assert.equal(healthy('bash', true, true, undefined), false)

  // pwsh mode: both exist.
  assert.equal(healthy('pwsh', true, true, true), true)
  // Drift: pwsh existed when we mounted it and vanished afterwards -> remount once.
  assert.equal(healthy('pwsh', true, false, true), false)
  // A preset without pwsh (e.g. minimal) has nothing to restore: do NOT remount
  // forever just because pwsh stays absent.
  assert.equal(healthy('pwsh', true, false, false), true)
  // WSL: bash present is enough here; readiness is tracked separately.
  assert.equal(healthy('wsl', true, false, undefined), true)
}

console.log('isToolRegistered + isTerminalModeHealthy: all regression checks passed')
