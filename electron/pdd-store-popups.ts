import type { BrowserWindow, BrowserWindowConstructorOptions, WebContents } from 'electron'

const merchantOrigin = 'https://mms.pinduoduo.com'

function webUrl(value: string) {
  try {
    const url = new URL(value)
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) return url
  } catch {
    // Invalid and non-web URLs do not leave the desktop app.
  }
}

export function installPddStorePopups(
  page: WebContents,
  createWindow: (options: BrowserWindowConstructorOptions) => BrowserWindow,
  openExternal: (url: string) => Promise<void>,
) {
  const install = (opener: WebContents) => {
    opener.setWindowOpenHandler(({ url }) => {
      const target = webUrl(url)
      if (
        webUrl(opener.getURL())?.origin !== merchantOrigin ||
        (url !== 'about:blank' && target?.origin !== merchantOrigin)
      ) {
        if (target && target.origin !== merchantOrigin)
          void openExternal(target.href).catch(() => {})
        return { action: 'deny' }
      }
      return {
        action: 'allow',
        createWindow: (options) => {
          const child = createWindow({
            ...options,
            webPreferences: {
              ...options.webPreferences,
              session: page.session,
              preload: undefined,
              sandbox: true,
              contextIsolation: true,
              nodeIntegration: false,
              webviewTag: false,
              webSecurity: true,
            },
          })
          const guard = (event: Electron.Event, destination: string) => {
            if (destination !== 'about:blank' && webUrl(destination)?.origin !== merchantOrigin)
              event.preventDefault()
          }
          const closeWithOpener = () => {
            if (!child.isDestroyed()) child.destroy()
          }
          opener.once('destroyed', closeWithOpener)
          child.once('closed', () => opener.removeListener('destroyed', closeWithOpener))
          child.webContents.on('will-navigate', guard)
          child.webContents.on('will-redirect', guard)
          install(child.webContents)
          return child.webContents
        },
      }
    })
  }
  install(page)
}
