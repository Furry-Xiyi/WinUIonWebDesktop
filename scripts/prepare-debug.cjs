const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const net = require('node:net')

const desktop = fs.realpathSync(path.resolve(__dirname, '..'))
const gallery = path.resolve(desktop, '../WinUIonWebGallery')
const outDir = path.join(desktop, 'renderer-debug')
const vite = path.join(gallery, 'node_modules/vite/bin/vite.js')

async function main() {
  if (!fs.existsSync(vite)) throw new Error('WinUIonWebGallery dependencies are missing. Install the Gallery dependencies first.')
  if (!fs.existsSync(require('electron'))) throw new Error('Electron is not installed. Run npm ci in WinUIonWebDesktop first.')
  if (fs.existsSync(outDir) && (fs.lstatSync(outDir).isSymbolicLink() ||
      !fs.lstatSync(outDir).isDirectory() || fs.realpathSync(outDir) !== outDir)) {
    throw new Error('Refusing to replace an unexpected renderer-debug directory.')
  }
  await checkInspectorPort()
  const result = spawnSync(process.execPath, [vite, 'build', '--outDir', outDir, '--emptyOutDir', '--sourcemap'], {
    cwd: gallery,
    stdio: 'inherit',
    env: { ...process.env, GALLERY_BASE_PATH: '/WinUIonWeb/' },
  })
  if (result.error) throw result.error
  if (result.status !== 0) process.exitCode = result.status ?? 1
}

function checkInspectorPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', error => reject(error.code === 'EADDRINUSE'
      ? new Error('Renderer debug port 9222 is in use. Close the previous debug session and try again.') : error))
    server.listen({ host: '127.0.0.1', port: 9222, exclusive: true }, () => server.close(resolve))
  })
}

main().catch(error => { console.error(error.message); process.exitCode = 1 })
