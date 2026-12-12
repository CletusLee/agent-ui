// This is a separate Next project. Nothing in the direct project imports it.
import {
  cpSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  realpathSync
} from 'node:fs'
import { createServer } from 'node:net'
import { spawn } from 'node:child_process'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'

const {
  values: { manual, frontend, sync }
} = parseArgs({
  options: {
    manual: { type: 'boolean' },
    frontend: { type: 'boolean' },
    sync: { type: 'boolean' }
  }
})
if (manual && (frontend || sync))
  throw Error('Use pnpm dev:mock without extra flags.')
if (process.env.NODE_ENV === 'production')
  throw Error('Isolated previews cannot run in production.')
const host = '127.0.0.1'
const port = frontend ? 3199 : 3198
const origin = 'http://' + host + ':' + port

// Never rewrite an occupied preview. Next also binds the explicit port, so
// losing a race after this check fails instead of picking another origin.
if (!sync) {
  const probe = createServer()
  await new Promise((accept, reject) => {
    probe.on('error', reject)
    probe.listen(port, host, () => probe.close(accept))
  })
}
const dir = resolve(
  'coverage',
  'isolated-ui',
  manual ? 'manual' : frontend ? 'frontend' : 'suite'
)
mkdirSync(dir, { recursive: true })
if (realpathSync(dir) !== dir) throw Error('Expected a local test directory')
const out = (path) => resolve(dir, path)
const read = (path) => readFileSync(path, 'utf8')
const write = (path, content) => writeFileSync(out(path), content)
const copy = (file, path = file) => copyFileSync(file, out(path))
function substitute(text, before, after) {
  if (text.split(before).length !== 2)
    throw Error('Unexpected preview template: ' + before)
  return text.replace(before, () => after)
}

const automated = manual
  ? []
  : ['control-frontend.js', 'search-views.js', 'control-tests.js']
const assets = new Set([
  'control-data.js',
  'control-fixture.js',
  'mobile.html',
  ...automated
])
// Never follow a stale junction, symlink or hard link back into the checkout.
function checkTree(path) {
  const stat = lstatSync(path)
  if (stat.isDirectory()) {
    for (const name of readdirSync(path)) checkTree(resolve(path, name))
  } else if (!stat.isFile() || stat.nlink !== 1) {
    throw Error('Unsafe preview file: ' + path)
  }
}
for (const name of readdirSync(dir)) {
  if (name === '.next') {
    if (
      !lstatSync(out(name)).isDirectory() ||
      realpathSync(out(name)) !== out(name)
    )
      throw Error('Expected a separate preview build directory.')
  } else checkTree(out(name))
}
if (
  existsSync(out('src/app/api')) ||
  readdirSync(dir).some((name) => name.startsWith('.env'))
)
  throw Error('Preview cannot contain server routes or environment files.')
mkdirSync(out('public'), { recursive: true })
if (readdirSync(out('public')).some((name) => !assets.has(name)))
  throw Error('Unexpected public file in isolated preview.')
cpSync('src', out('src'), {
  recursive: true,
  filter: (path) => {
    if (lstatSync(path).isSymbolicLink())
      throw Error('Unexpected link in preview input')
    return resolve(path) !== resolve('src/app/api')
  }
})
for (const file of [
  'tsconfig.json',
  'tailwind.config.ts',
  'postcss.config.mjs'
])
  copy(file)
// --sync may be used for type checks before Next creates its declarations.
if (!existsSync(out('next-env.d.ts')))
  write(
    'next-env.d.ts',
    '/// <reference types="next" />\n/// <reference types="next/image-types/global" />\n'
  )
// Never inherit build/start scripts, environment files or production outputs.
write(
  'package.json',
  JSON.stringify({ name: 'isolated-control-preview', private: true })
)
const csp = [
  "default-src 'self'",
  "connect-src 'self' ws://" + host + ':' + port,
  "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "object-src 'none'",
  "worker-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'self'"
].join('; ')
write(
  'next.config.ts',
  `import { PHASE_DEVELOPMENT_SERVER } from 'next/constants'
export default function preview(phase: string) {
  if (phase !== PHASE_DEVELOPMENT_SERVER) throw Error('This preview is development only.')
  return {
    devIndicators: false,
    async headers() {
      return [{ source: '/:path*', headers: [
        { key: 'Content-Security-Policy', value: ${JSON.stringify(csp)} },
        { key: 'X-DNS-Prefetch-Control', value: 'off' },
        { key: 'Cache-Control', value: 'no-store' }
      ] }]
    }
  }
}`
)

copy('tests/control-data.js', 'public/control-data.js')
for (const name of automated) copy('tests/' + name, 'public/' + name)
let script = substitute(
  read('tests/control-fixture.js'),
  "location.port !== '3198'",
  "location.port !== '" + port + "'"
)
if (manual)
  script = substitute(script, 'const manual = false', 'const manual = true')
write('public/control-fixture.js', script)
write(
  'src/app/layout.tsx',
  substitute(
    read('tests/mock/layout.tsx'),
    '{/* Suite scripts */}',
    automated
      .map((name) => '<script defer src="/' + name + '"></script>')
      .join('')
  )
)
copy('tests/mock/mock.css', 'src/app/mock.css')
copy(
  'tests/mock/ConnectionSource.tsx',
  'src/components/control/ConnectionSource.tsx'
)
copy('tests/mock/Gate.tsx', 'src/app/Gate.tsx')
if (manual) {
  for (const file of ['Connections.tsx', 'Editor.tsx', 'examples.ts'])
    copy('tests/mock/' + file, 'src/components/control/' + file)
  copy('tests/mock/AuthToken.tsx', 'src/components/chat/Sidebar/AuthToken.tsx')
  write(
    'src/app/bootstrap.ts',
    "export { prepare } from '@/components/control/examples'\n"
  )
  // The shared switcher still uses the real transition/abort logic. Only
  // the editor, list and credential UI are replaced, never Chat or transport.
  const manager = 'src/components/control/ConnectionManager.tsx'
  write(
    manager,
    read(manager)
      .replaceAll('Add AgentOS', 'Add example')
      .replaceAll('Add token', 'Change scenario')
      .replaceAll('Edit connection', 'Change scenario')
      .replace('Production environment', 'Simulated production example')
      .replace(
        'Remove this saved connection and its token from this browser?',
        'Remove this example until the next reset?'
      )
      .replace(
        'Tokens clear on reload.',
        'Choose a healthy example or change its scenario.'
      )
  )
  const status = 'src/control/connections.ts'
  write(
    status,
    substitute(
      read(status),
      "active ? 'Connected' : 'Available'",
      "active ? 'Simulated' : 'Ready'"
    )
  )
} else {
  write(
    'src/app/bootstrap.ts',
    'export const prepare: (() => Promise<void>) | undefined = undefined\n'
  )
}
write(
  'public/mobile.html',
  `<!doctype html>
  <title>[SIMULATION] Agent UI · 375 px</title>
  <style>body{margin:0;background:#dfe6ec}iframe{display:block;border:0;margin:auto}</style>
  <iframe width="375" height="844" title="Agent UI at 375 px"${manual ? ' src="/?view=control"' : ''}></iframe>
  ${
    manual
      ? ''
      : `<script>
    const suite=new URLSearchParams(location.search).get('suite') || 'demo'
    document.querySelector('iframe').src='/?view=control&suite='+encodeURIComponent(suite)
  </script>`
  }`
)

if (!sync) {
  console.log('MOCK DEVELOPMENT MODE · ' + origin + '/?view=control')
  const child = spawn(
    process.execPath,
    [
      resolve('node_modules/next/dist/bin/next'),
      'dev',
      '--hostname',
      host,
      '--port',
      String(port)
    ],
    {
      cwd: dir,
      stdio: 'inherit',
      env: {
        ...process.env,
        NODE_ENV: 'development',
        NEXT_TELEMETRY_DISABLED: '1'
      }
    }
  )
  for (const signal of ['SIGINT', 'SIGTERM'])
    process.on(signal, () => child.kill(signal))
  child.on('exit', (code) => {
    process.exitCode = code ?? 1
  })
}
