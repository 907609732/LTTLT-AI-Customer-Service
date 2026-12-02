import type { BrowserWindow } from 'electron'
import assert from 'node:assert/strict'

/** UI-only checks: no real credentials, remote login, model calls or buyer messages. */
export async function simpleLoginChecks(options: {
  win: BrowserWindow
  load(route: string): Promise<void>
  check(name: string, route: string, run: () => Promise<void>): Promise<void>
}) {
  const { win, load, check } = options
  const evaluate = <T>(script: string) => win.webContents.executeJavaScript(script) as Promise<T>
  async function wait(script: string) {
    for (let attempt = 0; attempt < 80; attempt++) {
      if (await evaluate<boolean>(script)) return
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    throw new Error('等待登录界面超时')
  }
  const open = async () => {
    await evaluate(
      `(async () => { document.querySelector('.top-compute-trigger').click(); await Promise.resolve(); document.querySelector('.account-entry')?.click() })()`,
    )
    await wait(`Boolean(document.querySelector('.simple-login-dialog .service-option'))`)
  }
  await check('login:one-entry-and-two-simple-options', '/', async () => {
    await load('/')
    await open()
    const text = await evaluate<string>(`document.querySelector('.simple-login-dialog').innerText`)
    assert.match(text, /官方登录/)
    assert.ok(await evaluate(`!document.querySelector('.top-actions .login-trigger')`))
    assert.ok(
      await evaluate(`Boolean(document.querySelector('.service-option [data-account-recharge]'))`),
    )
  })
  await check('login:recharge-entry', '/', async () => {
    await load('/')
    await open()
    await evaluate(`document.querySelector('.service-option [data-account-recharge]').click()`)
    await wait(
      `location.hash==='#/shop/recharge'&&Boolean(document.querySelector('.billing-dashboard'))`,
    )
    const body = await evaluate<string>('document.body.innerText')
    assert.ok(body.includes('支持我们'))
    assert.ok(body.includes('支持套餐'))
  })
  await check('login:closing-clears-unsaved-key', '/', async () => {
    await load('/')
    await open()
    await evaluate(`document.querySelector('.api-entry button').click()`)
    await wait(`Boolean(document.querySelector('.simple-login-dialog input[type="password"]'))`)
    await evaluate(`(() => {
      const input = document.querySelector('.simple-login-dialog input[type="password"]');
      input.value = 'isolated-unsaved-placeholder';
      input.dispatchEvent(new Event('input', {bubbles: true}));
      document.querySelector('.simple-login-dialog .el-dialog__headerbtn').click();
    })()`)
    await wait(
      `!document.querySelector('.simple-login-dialog') || document.querySelector('.simple-login-dialog').getBoundingClientRect().width === 0`,
    )
    await open()
    await evaluate(`document.querySelector('.api-entry button').click()`)
    await wait(`Boolean(document.querySelector('.simple-login-dialog input[type="password"]'))`)
    assert.equal(
      await evaluate(`document.querySelector('.simple-login-dialog input[type="password"]').value`),
      '',
    )
    await evaluate(`document.querySelector('.simple-login-dialog .el-dialog__headerbtn').click()`)
  })
  await check('settings:legacy-route-redirect', '/settings', async () => {
    await load('/settings')
    assert.equal(await evaluate<boolean>(`location.hash.includes('/shop/manage')`), true)
    assert.doesNotMatch(await evaluate<string>('document.body.innerText'), /高级模型配置/)
  })
}
