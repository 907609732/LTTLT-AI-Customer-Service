import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { BrowserWindow, dialog } from 'electron'
import type { BackendCommand, BackendSnapshot } from '../src/shared/contracts/backend'

/** Runs only in the isolated desktop harness, never against daily userData. */
export async function simulationOnboardingChecks(options: {
  win: BrowserWindow
  runtime: { snapshot(): BackendSnapshot; execute(command: BackendCommand): Promise<unknown> }
  load(route: string): Promise<void>
  check(name: string, route: string, run: () => Promise<void>): Promise<void>
  outputDir: string
}) {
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
        await clickText('我已登录')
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
        const onboardingItem = `Array.from(document.querySelectorAll('.el-dropdown__popper[aria-hidden="false"] [role="menuitem"]')).find(item => item.textContent.trim() === '新手引导')`
        await wait(`Boolean(${onboardingItem})`, '店铺菜单中的新手引导')
        await evaluate(`(${onboardingItem}).click()`)
        await wait(
          `Boolean(document.querySelector('.new-store-header')) && document.body.innerText.includes('导入完成：3 项') && Array.from(document.querySelectorAll('button')).some(button => button.textContent.trim() === '开始学习')`,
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
