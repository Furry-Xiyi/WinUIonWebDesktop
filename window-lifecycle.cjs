/** Never create a new Gallery window while the application is shutting down.
 * Keep macOS' intentional no-window/Dock behavior, but quit on Windows/Linux.
 */
function installWindowLifecycle(app, platform) {
  let quitting = false
  app.on('before-quit', () => { quitting = true })
  app.on('window-all-closed', () => {
    if (platform === 'darwin' || quitting) return
    quitting = true
    app.quit()
  })
  return { get quitting() { return quitting } }
}

/** Electron permits an opener to create an initially hidden popup. If the
 * opener closes while its child is still an about:blank/failed-load window,
 * that child is not a user-visible window and must not keep the app alive.
 * Once the child was presented, it may be an independent tab/window. */
function closeUnpresentedPopupWithOwner(owner, popup) {
  if (!owner || popup.isDestroyed() || popup.isVisible() || popup.isMinimized()) return
  const detach = () => {
    owner.removeListener('closed', closeOrphan)
    popup.removeListener('show', detach)
    popup.removeListener('closed', detach)
  }
  const closeOrphan = () => {
    detach()
    if (!popup.isDestroyed() && !popup.isVisible() && !popup.isMinimized()) popup.destroy()
  }
  if (owner.isDestroyed()) { closeOrphan(); return }
  owner.once('closed', closeOrphan)
  popup.once('show', detach)
  popup.once('closed', detach)
}

module.exports = { installWindowLifecycle, closeUnpresentedPopupWithOwner }

