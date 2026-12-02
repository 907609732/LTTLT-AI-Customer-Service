import type { BrowserWindow } from 'electron'
import assert from 'node:assert/strict'

export async function genericPhraseChecks(options: {
  win: BrowserWindow
  load(route: string): Promise<void>
  check(name: string, route: string, run: () => Promise<void>): Promise<void>
}) {
  const { win, load, check } = options
  await check('generic-phrases:sidebar-entry-removed-and-copy-guard', '/shop/manage', async () => {
    await load('/shop/manage')
    const footer = await win.webContents.executeJavaScript(
      `document.querySelector('.sidebar-footer').innerText`,
    )
    assert.doesNotMatch(footer, /快捷回复/)
    assert.equal(
      await win.webContents.executeJavaScript(
        `window.yunduoDesktop.copyGenericPhrase('unknown').then(()=>false,()=>true)`,
      ),
      true,
    )
  })
}
