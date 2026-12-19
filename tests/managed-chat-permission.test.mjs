import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import ts from 'typescript'

test('managed viewer cannot submit chat even if capability evidence is stale', () => {
  const source = readFileSync(new URL('../src/components/chat/ChatArea/ChatArea.tsx', import.meta.url), 'utf8')
  const exports = {}
  const jsx = (type, props) => ({ type, props: props ?? {} })
  const state = { agents: [{ id: 'a', name: 'Agent' }], teams: [], isEndpointActive: true, isEndpointLoading: false, sessionsData: [], messages: [], isStreaming: false, setMode() {} }
  const modules = {
    react: { useEffect() {} },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    'lucide-react': { Bot: 'Bot', Database: 'Database', MessageSquare: 'MessageSquare', Users: 'Users' },
    nuqs: { parseAsString: {}, useQueryStates: () => [{ agent: 'a', team: null, db_id: 'db', session: null }, () => {}] },
    '@/store': { useStore: () => state },
    '@/control/workspaceRoutes': { chatHistoryIssue: () => null },
    '@/hooks/useCapabilities': { useCapabilities: () => ({ allowed: () => true, status: () => 'available', reason: () => '' }), useRunRestriction: () => null },
    '@/components/managed/ManagedContext': { useManaged: () => ({ mode: 'managed', activeRuntimeId: 'rt', runtimes: [{ id: 'rt', allowedActions: ['runtime.read'] }] }) },
    './ChatInput': { __esModule: true, default: 'ChatInput' },
    './MessageArea': { __esModule: true, default: 'MessageArea' }
  }
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText
  Function('require', 'exports', js)(specifier => modules[specifier] ?? (() => { throw new Error(specifier) })(), exports)
  const nodes = n => n && typeof n === 'object' ? [n, ...[n.props?.children].flat(Infinity).flatMap(nodes)] : []
  const tree = exports.default()
  assert.equal(nodes(tree).find(n => n.type === 'ChatInput').props.canSend, false)
})
