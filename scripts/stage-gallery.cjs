/* The sibling web Gallery builds independently. Copy only its production output. */
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const project = fs.realpathSync(path.resolve(__dirname, '..'))
const source = path.resolve(project, '../WinUIonWebGallery/dist')
const target = path.resolve(project, 'renderer')
assert.equal(path.dirname(target), project)
if (!fs.existsSync(path.join(source, 'index.html'))) {
  console.error('Build the sibling WinUIonWebGallery first: npm --prefix ../WinUIonWebGallery run build')
  process.exitCode = 1
} else {
  const index = fs.readFileSync(path.join(source, 'index.html'), 'utf8')
  if (!index.includes('src="/WinUIonWeb/assets/')) throw new Error('Build Gallery with its default /WinUIonWeb/ base for the desktop; unset GALLERY_BASE_PATH first.')
  if (fs.existsSync(target) && fs.lstatSync(target).isSymbolicLink()) throw new Error('Refusing to stage through a symlink.')
  fs.rmSync(target, { recursive: true, force: true })
  fs.cpSync(source, target, { recursive: true, filter: sourcePath => !fs.lstatSync(sourcePath).isSymbolicLink() })
  console.log('Staged Gallery production output.')
}
