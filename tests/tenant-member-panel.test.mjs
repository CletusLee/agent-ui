import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'

test('editing a scoped member preserves its runtime scope in preview and proposal', async () => {
  const values = []
  let cursor = 0, effect
  const react = {
    useState(initial) {
      const index = cursor++
      if (!(index in values)) values[index] = initial
      return [values[index], value => { values[index] = typeof value === 'function' ? value(values[index]) : value }]
    },
    useCallback: fn => fn,
    useEffect: fn => { if (!effect) effect = fn }
  }
  const jsx = (type, props) => ({ type, props: props ?? {} })
  const source = readFileSync(new URL('../src/components/managed/ManagedTenantMembersPanel.tsx', import.meta.url), 'utf8')
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 } }).outputText
  const exports = {}
  Function('require', 'exports', js)(specifier => {
    if (specifier === 'react') return react
    if (specifier === 'react/jsx-runtime') return { jsx, jsxs: jsx, Fragment: 'fragment' }
    if (specifier === './api') return { readCsrfToken: () => 'csrf' }
    throw new Error('Unexpected import: ' + specifier)
  }, exports)
  const requests = []
  let failHistory = false
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url, options = {}) => {
    requests.push({ url, options })
    if (url.includes('/members?')) return Response.json({ items: [{ bindingId: 'binding', userId: 'other', displayName: 'User', status: 'active', role: 'developer', environments: ['UAT'], runtimeIds: ['r1', 'r2'], scopeValid: true, revision: 1 }] })
    if (url.includes('/members/changes') && failHistory) return Response.json({ code: 'internal_error' }, { status: 500 })
    if (url.includes('/member-candidates') || url.includes('/members/changes')) return Response.json({ items: [] })
    if (url.endsWith('/preview')) return Response.json({ ok: true, errors: [], diff: {}, current: { runtimeIds: ['r1', 'r2'] }, next: { runtimeIds: ['r1', 'r2'] } })
    if (url.endsWith('/proposals')) return Response.json({ changeId: 'change' })
    throw new Error('Unexpected request: ' + url)
  }
  const render = () => { cursor = 0; return exports.ManagedTenantMembersPanel({ tenantId: 'pay', tenantName: 'Pay', currentUserId: 'admin', isPlatformAdmin: false }) }
  const children = node => node && typeof node === 'object' ? [node, ...[node.props?.children].flat(Infinity).flatMap(children)] : []
  const button = (tree, label) => children(tree).find(n => n.type === 'button' && n.props.children === label)
  try {
    render()
    effect()
    await new Promise(resolve => setTimeout(resolve, 0))
    let tree = render()
    button(tree, 'Edit').props.onClick()
    tree = render()
    await button(tree, 'Preview changes').props.onClick()
    const preview = requests.find(r => r.url.endsWith('/preview'))
    assert.deepEqual(JSON.parse(preview.options.body).document.spec.runtimeIds, ['r1', 'r2'])
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = render()
    children(tree).find(n => n.type === 'input' && n.props.placeholder?.includes('UAT')).props.onChange({ target: { value: 'role update' } })
    tree = render()
    button(tree, 'Submit for independent review').props.onClick()
    const proposal = requests.find(r => r.url.endsWith('/proposals'))
    assert.deepEqual(JSON.parse(proposal.options.body).document.spec.runtimeIds, ['r1', 'r2'])
    await new Promise(resolve => setTimeout(resolve, 0))
    failHistory = true
    tree = render()
    button(tree, 'Refresh').props.onClick()
    await new Promise(resolve => setTimeout(resolve, 0))
    tree = render()
    assert.ok(children(tree).some(n => n.props.role === 'alert' && String(n.props.children).includes('Could not load role change history')))
  } finally { globalThis.fetch = originalFetch }
})
