import { simpleLoginChecks } from './simple-login-checks'
import { app, BrowserWindow, WebContentsView, ipcMain, screen, type Session } from 'electron'
import type { BackendSnapshot } from '../src/shared/contracts/backend'
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import os from 'node:os'
import { createWindow, rendererPath, loadRenderer } from './windows'
import { createKnowledgeWindow } from './knowledge-window'
import { registerKnowledgeIpc } from './knowledge-ipc'
import { registerDesktopIpc } from './ipc'
import { createLocalRuntime, requireAppFrame } from './local-runtime'
import { createWorkspaceRuntime } from './workspace-runtime'
import { registerBusinessIpc } from './business-ipc'
import { registerPlatformFeatureIpc } from './platform-feature-ipc'
import { registerDeveloperDebugIpc } from './developer-debug/ipc'
import { developerDebugChecks } from './developer-debug-checks'
import { simulationOnboardingChecks } from './simulation-onboarding-checks'
import { businessChecks } from './business-checks'
import { domSendChecks } from './dom-send-checks'
import { productReplyCheck } from './product-reply-check'
import { simChecks } from './sim-checks'
import { genericPhraseChecks } from './generic-phrase-checks'
import { managedChecks } from './managed-checks'

const isolatedRoot =
  process.env.YUNDUO_SMOKE_DATA_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'yunduo-smoke-'))
app.setPath('userData', path.join(isolatedRoot, 'electron'))

const selectedChecks = (process.env.LINGTU_DESKTOP_CHECKS ?? '').split(',').filter(Boolean)
const output = path.resolve(
  '.local/artifacts',
  selectedChecks.length ? `desktop-selected-${Date.now()}` : 'desktop',
)
const routes = [
  ['login', '/login'],
  ['dashboard', '/'],
  ['settings', '/settings'],
  ['runtime-logs', '/logs'],
  ['shop-manage', '/shop/manage'],
  ['shop-recharge', '/shop/recharge'],
  ['shop-login', '/shop/login'],
  ['shop-forgot', '/shop/forgot-password'],
  ['shop-home', '/shop/home'],
  ['shop-aftersale', '/shop/aftersale-warning'],
  ['sim-console', '/sim'],
  ['hub', '/hub'],
  ['snap-overlay', '/snap-overlay'],
  ['float-assist', '/float/assist'],
  ['float-mascot', '/float/mascot'],
] as const
const panels = [
  'home',
  'shops',
  'goods',
  'desk',
  'transfer',
  'welcome',
  'auto',
  'image',
  'intent',
  'intent-doc',
  'intent-chat',
  'training',
  'kb',
  'banned',
  'workorder',
  'qc',
]
interface PageInfo {
  nodes: number
  text: string
  errors: unknown[]
}
interface CheckResult {
  name: string
  route: string
  pass: boolean
  error?: string
}
const report: CheckResult[] = []

app.commandLine.appendSwitch('disable-renderer-backgrounding')
// Windows CI may cover the host window while its attached login view still needs a compositor surface.
if (process.platform === 'win32')
  app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion')
app.commandLine.appendSwitch('force-device-scale-factor', '1')
app
  .whenReady()
  .then(async () => {
    fs.mkdirSync(output, { recursive: true })
    const dispose = registerDesktopIpc(),
      // WebContentsView 需要正常窗口的合成画面，离屏父窗口无法提供平台页截图。
      win = createWindow()
    const dataDir = path.join(isolatedRoot, 'backend')
    let runtime = createWorkspaceRuntime({
      factory: () => createLocalRuntime({ dataDir, getWindow: () => win }),
    })
    let disposeBusiness = registerBusinessIpc(runtime)
    let disposeFeatures = registerPlatformFeatureIpc({ runtime, authorize: requireAppFrame })
    const knowledgeWindow = createKnowledgeWindow({
      create: () => createWindow({ knowledge: true }),
      load: async (window) => {
        if (!(window instanceof BrowserWindow)) throw Error('知识库窗口不受信')
        await loadRenderer(window, '/knowledge')
      },
      workspace: () => runtime.snapshot().workspaceId,
      stores: () => runtime.snapshot().stores.map((store) => store.id),
      workArea: () => screen.getDisplayMatching(win.getBounds()).workArea,
    })
    const disposeKnowledge = registerKnowledgeIpc({
      ipc: {
        handle: (name, handler) => ipcMain.handle(name, handler),
        removeHandler: (name) => ipcMain.removeHandler(name),
      },
      authorize: (event) => requireAppFrame(event as Electron.IpcMainInvokeEvent),
      resolve: () => ({
        workspaceId: runtime.snapshot().workspaceId,
        request: (input) => runtime.knowledge().request(input),
      }),
      window: knowledgeWindow,
    })
    const disposeDeveloperDebug = registerDeveloperDebugIpc({
      enabled: !app.isPackaged,
      runtime: () => runtime,
    })
    let pageSequence = 0
    let consoleErrors: string[] = []
    win.webContents.on('console-message', (_event, level, message) => {
      if (level >= 3) consoleErrors.push(message)
    })
    const check = async (name: string, route: string, run: () => Promise<void>) => {
      // 日常只执行明确选择的受影响流程；未设置时保留Release全量验收。
      if (selectedChecks.length && !selectedChecks.includes(name)) return
      console.log(`[smoke] start ${name}`)
      const watchdog = setTimeout(() => {
        report.push({ name, route, pass: false, error: '单项桌面验收超过60秒' })
        fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify(report, null, 2))
        console.error(`[smoke] timeout ${name}`)
        app.exit(1)
      }, 60000)
      try {
        await run()
        report.push({ name, route, pass: true })
        console.log(`[smoke] pass ${name}`)
      } catch (error) {
        report.push({ name, route, pass: false, error: String(error) })
        console.log(`[smoke] fail ${name}: ${String(error)}`)
      } finally {
        clearTimeout(watchdog)
      }
      fs.writeFileSync(path.join(output, 'report-progress.json'), JSON.stringify(report, null, 2))
    }
    const waitFor = async (condition: () => Promise<boolean> | boolean, message: string) => {
      for (let attempt = 0; attempt < 400; attempt++) {
        if (await condition()) return
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      throw new Error(message)
    }
    const ready = (contents = win.webContents) =>
      contents.executeJavaScript(
        // 遮挡窗口可能停止合成帧；内容就绪仍由下方 DOM 和错误断言验证。
        `new Promise(resolve => {
          const timer = setTimeout(resolve, 250);
          requestAnimationFrame(() => requestAnimationFrame(() => {
            clearTimeout(timer);
            resolve();
          }));
        })`,
      )
    const load = async (route: string) => {
      consoleErrors = []
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
      // 相同 file URL 只改变 hash 时不会重载；每个用例使用独立文档，隔离弹窗和提示状态。
      await win.loadFile(rendererPath, { hash: route, query: { smoke: String(++pageSequence) } })
      await ready()
      await new Promise((resolve) => setTimeout(resolve, 150))
      const inspectPage = () =>
        win.webContents.executeJavaScript(
          `({ nodes: document.querySelectorAll('#app *').length, text: document.body.innerText, errors: window.__vueErrors || [] })`,
        ) as Promise<PageInfo>
      const expectsText = !['/snap-overlay', '/float/mascot'].includes(route)
      let info = await inspectPage()
      // The layout can mount before a redirected lazy route has any visible content.
      for (
        let attempt = 0;
        attempt < 100 && (info.nodes === 0 || (expectsText && info.text.trim().length <= 2));
        attempt++
      ) {
        await new Promise((resolve) => setTimeout(resolve, 50))
        await ready()
        info = await inspectPage()
      }
      assert.deepEqual(info.errors, [], `${route} Vue 渲染错误`)
      assert.deepEqual(consoleErrors, [], `${route} 控制台错误`)
      assert.ok(info.nodes > 0, `${route} 缺少主体`)
      if (expectsText) assert.ok(info.text.trim().length > 2, `${route} 空白页面`)
    }
    for (const [name, route] of routes)
      await check(name, route, async () => {
        await load(route)
        if (route === '/') {
          const brand = await win.webContents.executeJavaScript(
            `({ title: document.title, name: document.querySelector('.brand-mark-copy strong')?.textContent })`,
          )
          assert.equal(brand.title, '工作台 · 灵兔AI电商客服')
          assert.equal(brand.name, '灵兔AI电商客服')
        }
        if (route === '/login') {
          const artwork = await win.webContents.executeJavaScript(
            `(() => { const image = document.querySelector('.login-promo-artwork'); return { source: image?.getAttribute('src'), loaded: image?.complete && image?.naturalWidth > 0 }; })()`,
          )
          assert.ok(artwork.source?.includes('lingtu-ai-login-promo'))
          assert.equal(artwork.loaded, true)
        }
        if (route === '/shop/home') {
          // 旧营销首页已删除，只保留 URL 兼容；必须落到配置中心数据看板面板。
          const compat = (await win.webContents.executeJavaScript(
            `({ hash: location.hash, panels: document.querySelector('.shop-main-panel-host')?.children.length ?? 0 })`,
          )) as { hash: string; panels: number }
          assert.ok(compat.hash.includes('/shop/manage?panel=home'), '旧店铺首页未兼容跳转')
          assert.ok(compat.panels > 0, '旧店铺首页未落到数据看板面板')
        }
        const shot = await win.webContents.capturePage()
        assert.ok(!shot.isEmpty(), '截图为空')
        fs.writeFileSync(path.join(output, `${name}.png`), shot.toPNG())
      })
    for (const panel of panels)
      await check(`panel:${panel}`, '/shop/manage', async () => {
        await load(`/shop/manage?panel=${panel}`)
        const nodes = await win.webContents.executeJavaScript(
          `document.querySelector('.shop-main-panel-host')?.children.length`,
        )
        assert.ok(nodes > 0, `${panel} 面板未挂载`)
      })
    await check('config:consolidated-style', '/shop/manage', async () => {
      await load('/shop/manage')
      const nav = (await win.webContents.executeJavaScript(
        `document.querySelector('[aria-label="功能导航"]').innerText`,
      )) as string
      assert.ok(!nav.includes('AI训练场'), '训练场入口应位于知识库')
      assert.ok(!nav.includes('模拟客服台') && !nav.includes('模型定制'))
      for (const label of ['登录账号', '软件偏好', '团队管理', '我的订单', '算力消耗'])
        assert.ok(!nav.includes(label))
      assert.equal(
        await win.webContents.executeJavaScript(`Boolean(document.querySelector('.sider-cs'))`),
        false,
      )
      assert.equal(
        await win.webContents.executeJavaScript(
          `Boolean(document.querySelector('.sider-recharge'))`,
        ),
        false,
      )
      const fixture = await runtime.execute({
        workspaceId: runtime.snapshot().workspaceId,
        action: 'add-store',
        values: { platform: 'sim-local', storeName: '隔离风格测试店' },
      })
      const fixtureStoreId = String(fixture.data.id)
      try {
        await load('/shop/manage')
        for (let i = 0; i < 80; i++) {
          if (
            await win.webContents.executeJavaScript(
              `Boolean(document.querySelector('[data-action="basic-settings"]'))`,
            )
          )
            break
          await new Promise((resolve) => setTimeout(resolve, 50))
        }
        await win.webContents.executeJavaScript(
          `document.querySelector('[data-action="basic-settings"]').click()`,
        )
        for (let i = 0; i < 80; i++) {
          const started = await win.webContents.executeJavaScript(
            `(() => { const start = Array.from(document.querySelectorAll('.wizard-step:enabled')).find(el => el.lastElementChild?.textContent === '客服风格'); start?.click(); return Boolean(start) })()`,
          )
          if (started) break
          await new Promise((resolve) => setTimeout(resolve, 50))
        }
        for (let i = 0; i < 80; i++) {
          if (
            await win.webContents.executeJavaScript(
              `Boolean(document.querySelector('textarea[aria-label="客服回复要求"]'))`,
            )
          )
            break
          await new Promise((resolve) => setTimeout(resolve, 50))
        }
        assert.ok(
          await win.webContents.executeJavaScript(
            `Boolean(document.querySelector('textarea[aria-label="客服回复要求"]'))`,
          ),
        )
        assert.ok(
          await win.webContents.executeJavaScript(
            `document.querySelectorAll('[data-style]').length === 4 && !document.querySelector('[aria-label="回复字数上限"]')`,
          ),
        )
        assert.ok(runtime.snapshot().stores.every((store) => !store.aiEnabled))
        fs.writeFileSync(
          path.join(output, 'basic-settings-style.png'),
          (await win.webContents.capturePage()).toPNG(),
        )
      } finally {
        // This suite shares one isolated runtime; never leak this fixture into
        // subsequent business checks, even when a UI assertion fails.
        await runtime.execute({
          workspaceId: runtime.snapshot().workspaceId,
          action: 'remove-store',
          storeId: fixtureStoreId,
          values: { confirmed: true },
        })
        assert.ok(!runtime.snapshot().stores.some((store) => store.id === fixtureStoreId))
      }
    })
    await check('redirect', '/float/messages', async () => {
      await load('/float/messages')
      assert.equal(await win.webContents.executeJavaScript('location.hash'), '#/float/assist')
    })
    await check('unknown-route', '/unknown', async () => {
      await load('/unknown')
      assert.equal(await win.webContents.executeJavaScript('location.hash'), '#/')
    })
    await check('login-preview', '/login', async () => {
      await load('/login')
      assert.equal(
        await win.webContents.executeJavaScript(
          `document.querySelector('[data-testid="managed-login"]')?.textContent.trim()`,
        ),
        '浏览器登录',
      )
      assert.equal(
        await win.webContents.executeJavaScript(
          `document.querySelector('input[type="password"]') === null`,
        ),
        true,
      )
      await win.webContents.executeJavaScript(`document.querySelector('.local-workbench').click()`)
      await ready()
      assert.equal(await win.webContents.executeJavaScript('location.hash'), '#/')
    })
    await check('dialogs-and-navigation', '/', async () => {
      await load('/')
      assert.equal(
        await win.webContents.executeJavaScript(
          `document.querySelectorAll('.el-overlay:not([style*="display: none"])').length`,
        ),
        0,
      )
      await win.webContents.executeJavaScript(
        `document.querySelector('[aria-label="添加店铺"]').click()`,
      )
      await ready()
      const qianniuAvailability = runtime
        .snapshot()
        .capabilities.platforms.find((item) => item.id === 'qianniu')?.availability
      assert.ok(qianniuAvailability === 'ready' || qianniuAvailability === 'addon-missing')
      const qianniuStatus = qianniuAvailability === 'ready' ? '已开通' : '缺少加载项'
      assert.ok(
        await win.webContents.executeJavaScript(
          `(() => {
            const dialog = document.querySelector('.add-platform-dialog');
            const card = id => dialog?.querySelector('[data-platform="' + id + '"]');
            return dialog && dialog.querySelectorAll('[data-platform]').length === 9
              && card('pdd-web').textContent.includes('已开通') && !card('pdd-web').disabled
              && !card('doudian-client') && !card('pdd-client')
              && card('xianyu').textContent.includes('已开通') && !card('xianyu').disabled
              && card('qianniu').textContent.includes('千牛客户端')
              && card('qianniu').textContent.includes(${JSON.stringify(qianniuStatus)}) && !card('qianniu').disabled
              && card('doudian-web').textContent.includes('网页后台') && !card('doudian-web').disabled
              && dialog.querySelector('button[type="submit"]').disabled
              && !dialog.querySelector('[aria-pressed="true"]')
              && !dialog.querySelector('input[aria-label="店铺名称"]');
          })()`,
        ),
        '平台选择应准确显示接入状态，默认不选且禁止直接提交',
      )
      fs.writeFileSync(
        path.join(output, 'add-platform-dialog.png'),
        (await win.capturePage()).toPNG(),
      )
      await win.webContents.executeJavaScript(
        `document.querySelector('[aria-label="取消添加店铺"]').click()`,
      )
      await ready()
      for (let attempt = 0; attempt < 100; attempt++) {
        if (
          await win.webContents.executeJavaScript(
            `document.querySelectorAll('.el-overlay:not([style*="display: none"])').length === 0`,
          )
        )
          break
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      assert.equal(
        await win.webContents.executeJavaScript(
          `document.querySelectorAll('.el-overlay:not([style*="display: none"])').length`,
        ),
        0,
        '取消后弹窗应关闭且不执行添加',
      )
      await win.webContents.executeJavaScript(
        `Array.from(document.querySelectorAll('.top-navigation button')).find(b => b.textContent.includes('配置中心')).click()`,
      )
      await ready()
      assert.equal(await win.webContents.executeJavaScript('location.hash'), '#/shop/manage')
      assert.equal(
        await win.webContents.executeJavaScript(`document.querySelectorAll('.el-message').length`),
        0,
        '导航不应触发业务占位提示',
      )
    })
    await check('config:embedded-workbench', '/', async () => {
      await load('/')
      await win.webContents.executeJavaScript(
        `globalThis.__configHeader = document.querySelector('.workbench-titlebar'); document.querySelectorAll('.top-navigation button')[1].click()`,
      )
      await ready()
      await waitFor(
        () =>
          win.webContents.executeJavaScript(
            "Boolean(document.querySelector('.shop-manage .shell'))",
          ),
        '配置中心页面未挂载',
      )
      assert.equal(
        await win.webContents.executeJavaScript(`(() => {
        const header = document.querySelector('.workbench-titlebar');
        const configuration = document.querySelector('.shop-manage');
        const sidebar = document.querySelector('.store-sidebar');
        return header === globalThis.__configHeader && document.querySelectorAll('.workbench-titlebar').length === 1
          && configuration && !configuration.querySelector('.topbar')
          && !/返回工作台|商品自动学习|官网/.test(configuration.textContent)
          && getComputedStyle(sidebar).display === 'none'
          && document.querySelector('.top-navigation button.active').textContent.includes('配置中心')
          && configuration.getBoundingClientRect().top >= header.getBoundingClientRect().bottom - 1
          && configuration.getBoundingClientRect().bottom <= innerHeight + 1
          && configuration.querySelector('.shell').getBoundingClientRect().height > 300;
      })()`),
        true,
        '配置中心应共用原顶栏并适配剩余高度',
      )
      fs.writeFileSync(
        path.join(output, 'embedded-configuration.png'),
        (await win.capturePage()).toPNG(),
      )
      await win.webContents.executeJavaScript(
        `document.querySelectorAll('.top-navigation button')[0].click()`,
      )
      await waitFor(
        () => win.webContents.executeJavaScript("!document.querySelector('.shop-manage')"),
        '配置中心页面未退出',
      )
      assert.equal(
        await win.webContents.executeJavaScript(
          `document.querySelector('.workbench-titlebar') === globalThis.__configHeader && !document.querySelector('.shop-manage') && getComputedStyle(document.querySelector('.store-sidebar')).display !== 'none'`,
        ),
        true,
      )
      await load('/shop/manage?panel=shops')
      await waitFor(
        () =>
          win.webContents.executeJavaScript(
            "Boolean(document.querySelector('.shop-manage .sider'))",
          ),
        '配置中心侧栏未挂载',
      )
      assert.equal(
        await win.webContents.executeJavaScript(
          `document.querySelectorAll('.workbench-titlebar').length === 1 && Boolean(document.querySelector('.shop-manage .sider'))`,
        ),
        true,
        '直接配置链接也应使用工作台外壳',
      )
    })
    await check('add-store-direct-login', '/', async () => {
      await load('/')
      const sessions = new Set<Session>()
      let storeId = ''
      const onSession = (ses: Session) => {
        // 只在此隔离用例创建店铺时拦截新分区，所有 HTTPS 响应都留在本机。
        ses.protocol.handle(
          'https',
          () =>
            new Response(
              '<!doctype html><html><body><h1>离线平台登录夹具</h1><input aria-label="夹具登录账号"></body></html>',
              { headers: { 'content-type': 'text/html; charset=utf-8' } },
            ),
        )
        sessions.add(ses)
      }
      const snapshot = () =>
        win.webContents.executeJavaScript(
          'window.yunduoDesktop.backendSnapshot()',
        ) as Promise<BackendSnapshot>
      const execute = async (action: 'close-store' | 'remove-store') => {
        const s = await snapshot()
        await win.webContents.executeJavaScript(
          `window.yunduoDesktop.backendExecute(${JSON.stringify({ action, storeId, values: { confirmed: true }, workspaceId: s.workspaceId })})`,
        )
      }
      const before = new Set((await snapshot()).stores.map((store) => store.id))
      app.on('session-created', onSession)
      try {
        await win.webContents.executeJavaScript(
          `document.querySelector('[aria-label="添加店铺"]').click()`,
        )
        await ready()
        await win.webContents.executeJavaScript(
          `document.querySelector('[data-platform="pdd-web"]').click()`,
        )
        await waitFor(
          async () =>
            win.webContents.executeJavaScript(
              `!document.querySelector('.add-platform-dialog button[type="submit"]').disabled`,
            ),
          '选中平台后添加按钮未启用',
        )
        await win.webContents.executeJavaScript(
          `document.querySelector('.add-platform-dialog button[type="submit"]').click()`,
        )
        await waitFor(async () => {
          const added = (await snapshot()).stores.find((store) => !before.has(store.id))
          storeId = added?.id || ''
          return Boolean(added?.runtime.open)
        }, '添加后没有打开平台店铺')
        const store = (await snapshot()).stores.find((row) => row.id === storeId)
        assert.equal(store?.platform, 'pdd-web')
        assert.equal(store?.aiEnabled, false)
        await waitFor(
          async () =>
            win.webContents.executeJavaScript(
              `!Array.from(document.querySelectorAll('.add-platform-dialog')).some(el => el.getBoundingClientRect().width && el.getBoundingClientRect().height)`,
            ),
          '添加后弹窗未收起',
        )
        assert.equal(
          await win.webContents.executeJavaScript(
            `Boolean(document.querySelector('.shop-setup-page'))`,
          ),
          false,
          '登录完成前不能显示新手引导',
        )
        const view = win.contentView.children.find(
          (child) => child instanceof WebContentsView && child.webContents !== win.webContents,
        )
        assert.ok(view instanceof WebContentsView, '登录 WebContentsView 未建立')
        // 当前 Electron View 没有可见性 getter；平台呈现器只在显示时赋予这组布局尺寸。
        await waitFor(
          () => view.getBounds().width > 0 && view.getBounds().height > 0,
          '登录视图未铺排',
        )
        // 新店九步引导在顶栏下方固定预留 144px 步骤条；登录页顶边因此是 216 而不是旧的 72。
        const [contentWidth, contentHeight] = win.getContentSize()
        assert.deepEqual(
          view.getBounds(),
          { x: 300, y: 216, width: contentWidth - 300, height: contentHeight - 216 },
          '九步引导应为登录页让出步骤条高度',
        )
        assert.ok(view.webContents.getURL().startsWith('https://'), '平台入口地址未加载')
        assert.ok(
          (await view.webContents.executeJavaScript('document.body.innerText')).includes(
            '离线平台登录夹具',
          ),
          '应显示本机拦截的登录内容',
        )
        assert.ok(sessions.size > 0, '必须实际拦截独立店铺分区')
        const guide = (await win.webContents.executeJavaScript(`(() => {
          const header = document.querySelector('.new-store-header');
          if (!header) return null;
          const rect = header.getBoundingClientRect();
          const steps = Array.from(header.querySelectorAll('.new-store-steps .wizard-step'));
          return {
            rect: { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) },
            steps: steps.map((node) => node.textContent.replace(/[0-9✓—\\s]/g, '')),
            current: steps.findIndex((node) => node.getAttribute('aria-current') === 'step'),
            confirm: header.querySelector('.login-confirm')?.textContent || '',
            setupPage: Boolean(document.querySelector('.shop-setup-page')),
            sidebarActive: !document.querySelector('.store-sidebar').closest('[inert]'),
            headerActive: !document.querySelector('.workbench-titlebar').closest('[inert]'),
          };
        })()`)) as {
          rect: { x: number; y: number; width: number; height: number }
          steps: string[]
          current: number
          confirm: string
          setupPage: boolean
          sidebarActive: boolean
          headerActive: boolean
        }
        assert.ok(guide, '添加店铺后没有显示九步引导')
        assert.deepEqual(guide.rect, {
          x: 300,
          y: 72,
          width: contentWidth - 300,
          height: 144,
        })
        assert.deepEqual(guide.steps, [
          '登录',
          '导入商品与学习',
          '开始配置',
          '客服风格',
          '物流与发货',
          '接待设置',
          '售后政策',
          '确认信息',
          '完成',
        ])
        assert.equal(guide.current, 0, '登录应为当前步骤')
        assert.ok(guide.confirm.includes('请在下方完成平台登录'))
        assert.equal(guide.setupPage, false, '九步引导期间不能显示旧基础设置页')
        assert.equal(guide.sidebarActive, true, '引导应保留左侧店铺栏')
        assert.equal(guide.headerActive, true, '引导应保留顶部导航')
        await ready(view.webContents)
        fs.writeFileSync(
          path.join(output, 'add-store-login-view.png'),
          (await view.webContents.capturePage()).toPNG(),
        )
        fs.writeFileSync(
          path.join(output, 'add-store-direct-login.png'),
          (await win.capturePage()).toPNG(),
        )
        // “稍后继续”只收起引导，必须把原生登录页恢复到普通布局 72 顶边并保留继续入口。
        await win.webContents.executeJavaScript(
          `document.querySelector('.new-store-header .new-store-title button').click()`,
        )
        await waitFor(
          async () =>
            !(await win.webContents.executeJavaScript(
              `Boolean(document.querySelector('.new-store-header'))`,
            )),
          '稍后继续后步骤条未收起',
        )
        await waitFor(() => view.getBounds().y === 72, '退出引导后普通布局未恢复')
        assert.deepEqual(
          view.getBounds(),
          { x: 300, y: 72, width: contentWidth - 300, height: contentHeight - 72 },
          '退出引导后登录页应恢复普通布局',
        )
        const more = JSON.stringify(`[data-store="${storeId}"] .store-more`)
        await win.webContents.executeJavaScript(`document.querySelector(${more}).click()`)
        await waitFor(
          () =>
            win.webContents.executeJavaScript(
              `Boolean(Array.from(document.querySelectorAll('.el-dropdown__popper[aria-hidden="false"] [role="menuitem"]')).find(item => item.textContent.trim() === '基础设置'))`,
            ),
          '退出引导后店铺菜单应保留基础设置入口',
        )
        await win.webContents.executeJavaScript(
          `Array.from(document.querySelectorAll('.el-dropdown__popper[aria-hidden="false"] [role="menuitem"]')).find(item => item.textContent.trim() === '基础设置').click()`,
        )
        await waitFor(() => view.getBounds().y === 216, '继续引导后九步布局未恢复')
      } finally {
        app.removeListener('session-created', onSession)
        if (!storeId)
          storeId = (await snapshot()).stores.find((store) => !before.has(store.id))?.id || ''
        try {
          if (storeId) {
            await execute('close-store')
            await execute('remove-store')
          }
        } finally {
          for (const ses of sessions) ses.protocol.unhandle('https')
        }
      }
    })
    await check('reply-monitor:compact-window', '/reply-monitor', async () => {
      await load('/')
      await runtime.execute({
        workspaceId: runtime.snapshot().workspaceId,
        action: 'open-reply-monitor',
        values: {},
      })
      const monitor = BrowserWindow.getAllWindows().find((item) =>
        item.webContents.getURL().endsWith('#/reply-monitor'),
      )
      assert.ok(monitor, '必须打开小型回复监控')
      try {
        for (let i = 0; i < 80; i++) {
          if (
            (await monitor.webContents.executeJavaScript('document.body.innerText')).includes(
              '回复监控',
            )
          )
            break
          await new Promise((resolve) => setTimeout(resolve, 50))
        }
        const text = (await monitor.webContents.executeJavaScript(
          'document.body.innerText',
        )) as string
        assert.ok(text.includes('回复监控'))
        assert.ok(text.includes('高级日志'))
        assert.equal(monitor.getParentWindow(), win)
        assert.equal(monitor.isAlwaysOnTop(), false, '不可置顶覆盖其他应用')
        const bounds = monitor.getBounds(),
          parent = win.getContentBounds()
        assert.equal(bounds.width, 340)
        assert.equal(bounds.height, Math.min(600, parent.height - 24))
        assert.ok(Math.abs(bounds.x - parent.x - 12) <= 2)
        assert.ok(Math.abs(bounds.y + bounds.height - parent.y - parent.height + 12) <= 2)
        const image = await monitor.webContents.capturePage()
        fs.writeFileSync(path.join(output, 'reply-monitor.png'), image.toPNG())
      } finally {
        monitor.destroy()
      }
    })
    await check('desktop-ipc', '/', async () => {
      await load('/')
      win.setPosition(120, 120)
      const start = win.getPosition()
      assert.equal(
        await win.webContents.executeJavaScript(
          `window.yunduoDesktop.beginMove({screenX:NaN,screenY:10})`,
        ),
        false,
      )
      assert.equal(
        await win.webContents.executeJavaScript(
          `window.yunduoDesktop.beginMove({screenX:${start[0] + 200},screenY:${start[1] + 20}})`,
        ),
        true,
      )
      await win.webContents.executeJavaScript(
        `window.yunduoDesktop.move({screenX:${start[0] + 260},screenY:${start[1] + 80}})`,
      )
      await new Promise((resolve) => setTimeout(resolve, 100))
      assert.deepEqual(win.getPosition(), [start[0] + 60, start[1] + 60])
      await win.webContents.executeJavaScript('window.yunduoDesktop.endMove()')
      await win.webContents.executeJavaScript(
        `window.yunduoDesktop.move({screenX:800,screenY:800})`,
      )
      await new Promise((resolve) => setTimeout(resolve, 50))
      assert.deepEqual(win.getPosition(), [start[0] + 60, start[1] + 60], '结束拖动后不能继续移动')
      const rejected = await win.webContents.executeJavaScript(
        `window.yunduoDesktop.openExternal('javascript:alert(1)').then(() => false, () => true)`,
      )
      assert.equal(rejected, true)
      assert.equal(await win.webContents.executeJavaScript(`typeof window.require`), 'undefined')
    })
    await simulationOnboardingChecks({ win, runtime, load, check, outputDir: output })
    await genericPhraseChecks({ win, load, check })
    await simpleLoginChecks({ win, load, check })
    await businessChecks({
      win,
      dataDir,
      check,
      load,
      knowledge: (input) => runtime.knowledge().request(input),
      restart: async () => {
        disposeBusiness()
        disposeFeatures()
        await runtime.dispose()
        runtime = createWorkspaceRuntime({
          factory: () => createLocalRuntime({ dataDir, getWindow: () => win }),
        })
        disposeBusiness = registerBusinessIpc(runtime)
        disposeFeatures = registerPlatformFeatureIpc({ runtime, authorize: requireAppFrame })
        await load('/settings')
      },
    })
    if (!selectedChecks.length || selectedChecks.some((name) => name.startsWith('managed:')))
      await managedChecks({
        win,
        dataDir,
        outputDir: output,
        original: runtime,
        load,
        check,
        bind(next) {
          disposeBusiness()
          disposeFeatures()
          disposeBusiness = registerBusinessIpc(next)
          disposeFeatures = registerPlatformFeatureIpc({
            runtime: next,
            authorize: requireAppFrame,
          })
        },
      })
    await domSendChecks(check)
    await simChecks({ win, check, load })
    await check('product:training-and-approved-reply', '/shop/manage?panel=training', () =>
      productReplyCheck({
        win,
        load,
        knowledge: (input) => runtime.knowledge().request(input),
        repository: runtime.knowledge().repository,
      }),
    )
    if (!selectedChecks.length || selectedChecks.includes('business:developer-console'))
      await developerDebugChecks({ win, runtime, check, outputDir: output, load })
    for (const name of selectedChecks) {
      if (!report.some((result) => result.name === name))
        report.push({ name, route: '', pass: false, error: '指定验收项不存在或未运行' })
    }
    const failure = report.some((result) => !result.pass)
    fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify(report, null, 2))
    dispose()
    disposeBusiness()
    disposeFeatures()
    disposeDeveloperDebug()
    disposeKnowledge()
    knowledgeWindow.dispose()
    await runtime.dispose()
    win.destroy()
    console.log(
      `桌面验收：${report.filter((r) => r.pass).length}/${report.length} 通过；报告 ${output}`,
    )
    app.exit(failure ? 1 : 0)
  })
  .catch((error) => {
    fs.mkdirSync(output, { recursive: true })
    fs.writeFileSync(path.join(output, 'failure.txt'), String(error))
    console.error(error)
    app.exit(1)
  })
