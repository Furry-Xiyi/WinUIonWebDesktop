const { spawnSync } = require('node:child_process')
const executable = process.argv[2] || require('electron')
const args = process.argv[2] ? process.argv.slice(3) : ['.']
const result = spawnSync(executable, [...args, '--gallery-smoke', '--enable-logging=stderr'], {
  stdio: 'inherit', timeout: 105000, windowsHide: true,
})
if (result.error) console.error(result.error)
process.exitCode = result.status ?? 1
