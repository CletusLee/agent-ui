// Build in an ignored, isolated directory so the user's existing .next output
// and any running server are not overwritten. The child test owns a disposable DB.
import { cpSync, existsSync, mkdirSync, mkdtempSync, symlinkSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { spawnSync } from 'node:child_process'

const root = process.cwd()
if (!existsSync(join(root, 'node_modules', 'next'))) throw new Error('Run from agent-ui-delivery with dependencies installed')
const sandboxRoot = join(root, '.next')
mkdirSync(sandboxRoot, { recursive: true })
const isolated = mkdtempSync(join(sandboxRoot, 'versioned-live-'))
for (const name of ['src', 'db', 'scripts', 'tests', 'package.json', 'tsconfig.json', 'next.config.ts',
  'next-env.d.ts', 'postcss.config.mjs', 'tailwind.config.ts', 'components.json']) {
  if (existsSync(join(root, name))) cpSync(join(root, name), join(isolated, name), { recursive: true })
}
symlinkSync(resolve(root, 'node_modules'), join(isolated, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir')
const env = { ...process.env, NEXT_TELEMETRY_DISABLED: '1' }
for (const args of [
  [join(isolated, 'node_modules/next/dist/bin/next'), 'build'],
  [join(isolated, 'tests/versioned-config-live-e2e.mjs')]
]) {
  const run = spawnSync(process.execPath, args, { cwd: isolated, env, stdio: 'inherit' })
  if (run.status !== 0) throw new Error('Isolated verification failed with exit code ' + run.status)
}
