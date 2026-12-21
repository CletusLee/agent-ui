import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'

test('preflight results do not survive changed workflow or an obsolete response', async () => {
  const values = []
  let cursor = 0, resolveRequest
  const react = {
    useState(initial) { const i = cursor++; if (!(i in values)) values[i] = initial; return [values[i], v => { values[i] = typeof v === 'function' ? v(values[i]) : v }] },
    useRef(initial) { const i = cursor++; if (!(i in values)) values[i] = { current: initial }; return values[i] },
    useMemo: fn => fn(), useCallback: fn => fn, useEffect: () => {}
  }
  const jsx = (type, props) => ({ type, props: props ?? {} })
  const source = readFileSync(new URL('../src/components/managed/ManagedTenantsServices.tsx', import.meta.url), 'utf8')
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText
  const exports = {}
  Function('require', 'exports', js)(specifier => {
    if (specifier === 'react') return react
    if (specifier === 'react/jsx-runtime') return { jsx, jsxs: jsx, Fragment: 'fragment' }
    if (specifier === 'lucide-react') return new Proxy({}, { get: (_, key) => String(key) })
    if (specifier === './api') return { cpFetch: () => new Promise(resolve => { resolveRequest = resolve }), ManagedApiError: class extends Error {}, ROLE_LABELS: {} }
    if (specifier.startsWith('./')) return { __esModule: true, default: 'Mock', ManagedTenantMembersPanel: 'Mock' }
    throw new Error('Unexpected import: ' + specifier)
  }, exports)
  const render = () => { cursor = 0; return exports.default({ tenantId: 'pay', tenantName: 'Pay', session: { isPlatformAdmin: true, managedTeamIds: [], configMode: 'versioned' }, runtimes: [{ id: 'r1', name: 'One', environment: 'UAT' }, { id: 'r2', name: 'Two', environment: 'UAT' }], onSessionExpired() {} }) }
  const nodes = n => n && typeof n === 'object' ? [n, ...[n.props?.children].flat(Infinity).flatMap(nodes)] : []
  const btn = tree => nodes(tree).find(n => n.type === 'button' && [n.props.children].flat(Infinity).includes('Run preflight'))
  const workflow = tree => nodes(tree).find(n => n.type === 'input' && n.props.value === 'software-delivery')
  let tree = render()
  btn(tree).props.onClick()
  resolveRequest({ canStart: true, steps: [] })
  await new Promise(resolve => setTimeout(resolve, 0))
  tree = render()
  assert.ok(nodes(tree).some(n => n.props?.children === 'Ready (canStart = true)'))
  workflow(tree).props.onChange({ target: { value: 'different' } })
  tree = render()
  assert.ok(!nodes(tree).some(n => n.props?.children === 'Ready (canStart = true)'))
  btn(tree).props.onClick()
  const input = nodes(render()).find(n => n.type === 'input' && n.props.value === 'different')
  input.props.onChange({ target: { value: 'newer' } })
  resolveRequest({ canStart: true, steps: [] })
  await new Promise(resolve => setTimeout(resolve, 0))
  tree = render()
  assert.ok(!nodes(tree).some(n => n.props?.children === 'Ready (canStart = true)'))
})
