const { spawnSync } = require('node:child_process')
const path = require('node:path')
const root = path.resolve(__dirname, '..')
const prepare = spawnSync(process.execPath, [path.join(__dirname, 'prepare-debug.cjs')], { cwd: root, stdio: 'inherit' })
if (prepare.error || prepare.status !== 0) {
  if (prepare.error) console.error(prepare.error)
  process.exit(prepare.status ?? 1)
}
const env = { ...process.env, WINUI_GALLERY_DESKTOP_DEBUG: '1', ELECTRON_ENABLE_LOGGING: '1' }
delete env.ELECTRON_RUN_AS_NODE
const child = spawnSync(require('electron'), [
  '--inspect=127.0.0.1:9229',
  '--remote-debugging-port=9222',
  '--remote-debugging-address=127.0.0.1',
  '.',
  '--gallery-devtools',
  ...process.argv.slice(2),
], { cwd: root, stdio: 'inherit', env })
if (child.error) console.error(child.error)
process.exitCode = child.status ?? 1
