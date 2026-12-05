import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { app, BrowserWindow, dialog, type Session } from 'electron'
import type { BackendCommand, BackendSnapshot } from '../src/shared/contracts/backend'

/** Runs only in the isolated desktop harness, never against daily userData. */
export async function simulationOnboardingChecks(options: {
  win: BrowserWindow
  runtime: { snapshot(): BackendSnapshot; execute(command: BackendCommand): Promise<unknown> }
  load(route: string): Promise<void>
  check(name: string, route: string, run: () => Promise<void>): Promise<void>
  outputDir: string
}) {
  await options.check('business:shared-store-onboarding', '/', async () => {
    const { win, runtime, load } = options
    const workspaceId = runtime.snapshot().workspaceId
    const before = new Set(runtime.snapshot().stores.map((store) => store.id))
    const file = path.join(options.outputDir, 'onboarding-product.csv')
    fs.writeFileSync(
      file,
      'productId,title,description\nONBOARD-001,隔离引导商品,用于核对普通店铺导入\n',
      'utf8',
    )
    const openDialog = dialog.showOpenDialog
    let fileDialogs = 0
    dialog.showOpenDialog = (async () => {
      fileDialogs++
      return { canceled: false, filePaths: [file] }
    }) as typeof dialog.showOpenDialog
    const sessions = new Set<Session>()
    const intercept = (session: Session) => {
      session.protocol.handle(
        'https',
        () =>
          new Response('<h1>隔离商家后台</h1>', {
            headers: { 'content-type': 'text/html; charset=utf-8' },
          }),
      )
      sessions.add(session)
    }
    const execute = (command: string): Promise<unknown> =>
      win.webContents.executeJavaScript(command)
    const wait = async (expression: string) => {
      for (let attempt = 0; attempt < 125; attempt++) {
        if (await execute(expression)) return
        await new Promise((resolve) => setTimeout(resolve, 80))
      }
      throw Error(`等待界面状态超时：${expression}`)
    }
    const click = async (selector: string) => {
      const button = `document.querySelector(${JSON.stringify(selector)})`
      await wait(`Boolean(${button} && !${button}.disabled)`)
      await execute(`${button}.click()`)
    }
    app.on('session-created', intercept)
    try {
      for (const platform of ['sim-local', 'doudian-web']) {
        await load('/')
        await click('[aria-label="添加店铺"]')
        if (platform === 'sim-local') {
          await click('.add-platform-options button')
          await click('[aria-label="本机模拟店铺入口"]')
          await execute(`(() => {
            const input = document.querySelector('input[aria-label="店铺名称"]');
            input.value = '普通模拟引导店';
            input.dispatchEvent(new Event('input', { bubbles: true }));
          })()`)
        } else await click('[data-platform="doudian-web"]')
        await click('.add-platform-dialog button[type="submit"]')
        await wait(`Boolean(document.querySelector('.login-confirm button:enabled'))`)
        const store = runtime
          .snapshot()
          .stores.find((row) => !before.has(row.id) && row.platform === platform)
        assert.ok(store?.runtime.open)
        assert.equal(store.developerSimulation, undefined)
        if (platform === 'doudian-web') {
          await runtime.execute({
            workspaceId,
            action: 'close-store',
            storeId: store.id,
            values: {},
          })
          await wait(
            `document.querySelector('.login-confirm button:enabled')?.textContent.trim() === '打开商家后台'`,
          )
          await click('.login-confirm button')
          await wait(
            `document.querySelector('.login-confirm button:enabled')?.textContent.trim() === '我已登录'`,
          )
          assert.ok(sessions.size > 0, '独立商家后台应使用被隔离网络拦截的分区')
        }
        await click('.login-confirm button')
        await wait(
          `document.querySelector('.catalog-start [data-onboarding-start]:enabled')?.textContent.trim() === '选择资料文件'`,
        )
        await click('[data-onboarding-start]')
        await wait(
          `document.querySelector('.import-selection')?.textContent.includes('隔离引导商品')`,
        )
        await click('.import-selection button')
        await click('[data-onboarding-continue-reading]')
        await wait(`Boolean(document.querySelector('.shop-setup-page [data-start]:enabled'))`)
        const connected = runtime.snapshot().stores.find((row) => row.id === store.id)
        assert.equal(connected?.aiEnabled, false)
        if (platform === 'doudian-web') {
          assert.equal(connected?.runtime.online, false)
          assert.equal(connected?.runtime.authenticated, null)
        }
        await runtime.execute({
          workspaceId,
          action: 'remove-store',
          storeId: store.id,
          values: { confirmed: true },
        })
      }
      assert.equal(fileDialogs, 2)
    } finally {
      app.removeListener('session-created', intercept)
      dialog.showOpenDialog = openDialog
      for (const store of runtime.snapshot().stores.filter((row) => !before.has(row.id)))
        await runtime.execute({
          workspaceId,
          action: 'remove-store',
          storeId: store.id,
          values: { confirmed: true },
        })
      for (const session of sessions) session.protocol.unhandle('https')
    }
  })
  await options.check('business:simulation-onboarding', '/', async () => {
    const { win, runtime } = options
    const workspaceId = runtime.snapshot().workspaceId
    const original = runtime.snapshot().stores.map((row) => ({ id: row.id, ai: row.aiEnabled }))
    const openDialog = dialog.showOpenDialog
    let fileDialogs = 0
    // A regression must fail without leaving an unattended native picker blocking the harness.
    dialog.showOpenDialog = (async () => {
      fileDialogs++
      return { canceled: true, filePaths: [] }
    }) as typeof dialog.showOpenDialog
    const evaluate = <T>(code: string): Promise<T> => win.webContents.executeJavaScript(code)
    async function wait(code: string, label: string) {
      for (let attempt = 0; attempt < 150; attempt++) {
        if (await evaluate<boolean>(code)) return
        await new Promise((resolve) => setTimeout(resolve, 80))
      }
      throw Error(`等待超时：${label}; ${await evaluate<string>('document.body.innerText')}`)
    }
    async function clickText(text: string) {
      await evaluate(`(() => {
        const button = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === ${JSON.stringify(text)});
        if (!button) throw Error('按钮不存在'); button.click();
      })()`)
    }
    let monitor: BrowserWindow | undefined
    const testStores: string[] = []
    try {
      await options.load('/')
      await runtime.execute({ workspaceId, action: 'open-runtime-logs', values: {} })
      monitor = BrowserWindow.getAllWindows().find((row) =>
        row.webContents.getURL().endsWith('#/logs'),
      )
      assert.ok(monitor)
      for (let attempt = 0; attempt < 100; attempt++) {
        if (
          await monitor.webContents.executeJavaScript(
            'Boolean(window.yunduoDesktop?.developerDebug)',
          )
        )
          break
        await new Promise((resolve) => setTimeout(resolve, 80))
      }
      async function gm(input: string, storeId?: string) {
        return monitor!.webContents.executeJavaScript(
          `window.yunduoDesktop.developerDebug.gm(${JSON.stringify({ workspaceId, input, storeId })})`,
        ) as Promise<{ ok: boolean; text: string }>
      }
      for (const platform of ['pdd-web', 'xianyu', 'doudian-web', 'kuaishou']) {
        const created = await gm(`onboarding create ${platform} normal`)
        assert.equal(created.ok, true, created.text)
        const store = runtime
          .snapshot()
          .stores.find((row) => row.developerSimulation?.platform === platform)
        assert.ok(store)
        testStores.push(store.id)
        await options.load('/')
        await wait(`Boolean(document.querySelector('[data-store="${store.id}"]'))`, '模拟店卡片')
        await evaluate(`document.querySelector('[data-store="${store.id}"]').click()`)
        await wait(
          `Boolean(document.querySelector('.login-confirm button:not(:disabled)'))`,
          '模拟登录步骤',
        )
        await clickText('继续')
        await wait(`Boolean(document.querySelector('[data-onboarding-start]'))`, '导入步骤')
        await evaluate(`document.querySelector('[data-onboarding-start]').click()`)
        await wait(`Boolean(document.querySelector('.import-selection'))`, '测试商品预览')
        const text = await evaluate<string>('document.body.innerText')
        assert.match(text, /SIM-CUP-001|陶瓷马克杯/)
        assert.equal(fileDialogs, 0, '模拟店不得弹出文件选择')
        await evaluate(`document.querySelector('.import-selection button').click()`)
        await wait(
          `document.body.innerText.includes('succeeded') || document.body.innerText.includes('导入完成') || document.body.innerText.includes('已完成')`,
          '导入任务完成',
        )
        for (const format of ['json', 'csv']) {
          const exported = await gm(`onboarding export ${format}`, store.id)
          assert.equal(exported.ok, true, exported.text)
          const file = exported.text.match(/已导出真实知识库文件：([^\r\n]+)/)?.[1]?.trim()
          assert.ok(file, exported.text)
          assert.match(fs.readFileSync(file, 'utf8'), /这个杯子可以放微波炉吗/)
          fs.copyFileSync(file, path.join(options.outputDir, `${platform}.${format}`))
        }
        fs.writeFileSync(
          path.join(options.outputDir, `${platform}-read.png`),
          (await win.webContents.capturePage()).toPNG(),
        )
        // Resume from the persisted checkpoint through the same menu that users open.
        await runtime.execute({ workspaceId, action: 'close-store', storeId: store.id, values: {} })
        await options.load('/')
        const more = JSON.stringify(`[data-store="${store.id}"] .store-more`)
        await wait(`Boolean(document.querySelector(${more}))`, '模拟店恢复入口')
        await evaluate(`document.querySelector(${more}).click()`)
        const onboardingItem = `Array.from(document.querySelectorAll('.el-dropdown__popper[aria-hidden="false"] [role="menuitem"]')).find(item => item.textContent.trim() === '基础设置')`
        await wait(`Boolean(${onboardingItem})`, '店铺菜单中的基础设置')
        await evaluate(`(${onboardingItem}).click()`)
        await wait(
          `Boolean(document.querySelector('.new-store-header')) && document.body.innerText.includes('导入完成：3 项') && Boolean(document.querySelector('[data-onboarding-continue-reading]'))`,
          '继续显示已导入的商品并等待手动学习',
        )
      }
      assert.equal(fileDialogs, 0)
      for (const before of original) {
        const after = runtime.snapshot().stores.find((row) => row.id === before.id)
        assert.ok(after)
        assert.equal(after.aiEnabled, before.ai)
      }
    } finally {
      dialog.showOpenDialog = openDialog
      monitor?.destroy()
      for (const storeId of testStores) {
        await runtime.execute({
          workspaceId,
          action: 'remove-store',
          storeId,
          values: { confirmed: true },
        })
      }
    }
  })
}
