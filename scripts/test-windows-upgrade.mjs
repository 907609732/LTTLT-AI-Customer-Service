import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:net'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const guestRoot = 'C:\\LingtuUpgrade'
const reportFile = 'report.json'
const storeName = '覆盖升级验收店'
const question = '覆盖升级后还能读取这条知识吗？'
const answer = '可以，读取的是旧版创建的内容。'

async function poll(action, timeout, message) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const result = await action()
    if (result) return result
    await delay(250)
  }
  throw Error(message)
}

async function cdp(target) {
  const socket = new WebSocket(target)
  await Promise.race([
    new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true })
      socket.addEventListener('error', () => reject(Error('无法连接验收进程')), { once: true })
    }),
    delay(5000, null, { ref: false }).then(() => {
      throw Error('验收连接超时')
    }),
  ])
  let sequence = 0
  const pending = new Map()
  const state = { callFrame: '' }
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data)
    if (message.method === 'Debugger.paused')
      state.callFrame = message.params.callFrames[0].callFrameId
    pending.get(message.id)?.(message)
  })
  function call(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++sequence
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(Error(`验收指令超时 ${method}`))
      }, 12000)
      pending.set(id, (message) => {
        clearTimeout(timer)
        pending.delete(id)
        if (message.error) reject(Error(message.error.message))
        else resolve(message.result)
      })
      socket.send(JSON.stringify({ id, method, params }))
    })
  }
  async function evaluate(expression, callFrameId) {
    const result = await call(callFrameId ? 'Debugger.evaluateOnCallFrame' : 'Runtime.evaluate', {
      expression,
      returnByValue: true,
      ...(callFrameId ? { callFrameId } : { awaitPromise: true }),
    })
    if (result.exceptionDetails)
      throw Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
    return result.result?.value
  }
  return { call, evaluate, state, close: () => socket.close() }
}

async function reservePort() {
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address()
  await new Promise((resolve) => server.close(resolve))
  return port
}

async function targets(port, endpoint) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/${endpoint}`, {
      signal: AbortSignal.timeout(1000),
    })
    return response.ok ? await response.json() : []
  } catch {
    return []
  }
}

async function openApp(exe, profile, image, version, inspect) {
  const mainPort = await reservePort()
  const rendererPort = await reservePort()
  const app = spawn(
    exe,
    [
      `--user-data-dir=${profile}`,
      `--remote-debugging-port=${rendererPort}`,
      `--inspect-brk=127.0.0.1:${mainPort}`,
    ],
    { stdio: 'ignore' },
  )
  let main, renderer
  try {
    const mainTarget = await poll(
      async () => (await targets(mainPort, 'json/list'))[0],
      25000,
      '安装后的程序主进程未启动',
    )
    main = await cdp(mainTarget.webSocketDebuggerUrl)
    await main.call('Debugger.enable')
    await main.call('Runtime.runIfWaitingForDebugger')
    const frame = await poll(() => main.state.callFrame, 10000, '未能准备隔离文件选择器')
    assert.equal(
      await main.evaluate(
        `(() => {
      const electron = require('electron');
      globalThis.__upgradeApp = electron.app;
      electron.dialog.showOpenDialog = async () => ({canceled:false,filePaths:[${JSON.stringify(image)}]});
      return electron.app.getVersion();
    })()`,
        frame,
      ),
      version,
    )
    await main.call('Debugger.resume')

    const ready = await poll(
      async () => {
        const pages = await targets(rendererPort, 'json/list')
        for (const page of pages.filter(
          ({ url, type }) =>
            type === 'page' && url.startsWith('file:') && url.includes('index.html'),
        )) {
          const client = await cdp(page.webSocketDebuggerUrl)
          if (
            await client.evaluate(`(() => {
          const consent = [...document.querySelectorAll('button')].find(button => button.textContent.trim() === '同意并继续');
          if (consent && !consent.disabled) consent.click();
          return !!window.yunduoDesktop?.knowledge && !!document.querySelector('#app')?.children.length && !location.hash.includes('startup-agreement');
        })()`)
          )
            return client
          client.close()
        }
        return null
      },
      35000,
      `v${version} 未进入工作台`,
    )
    renderer = ready
    return await inspect(renderer.evaluate)
  } finally {
    renderer?.close()
    if (main && app.exitCode === null) {
      await main
        .evaluate('setTimeout(() => globalThis.__upgradeApp.quit(), 100); true')
        .catch(() => {})
      await poll(() => app.exitCode !== null, 8000, '应用未退出').catch(() => app.kill())
    }
    main?.close()
    if (app.exitCode === null) app.kill()
  }
}

async function runGuest() {
  const config = JSON.parse(readFileSync(path.join(guestRoot, 'config.json'), 'utf8'))
  const installDir = path.join(process.env.LOCALAPPDATA, 'LingtuUpgradeInstall')
  const profile = path.join(process.env.LOCALAPPDATA, 'LingtuUpgradeProfile')
  const executable = path.join(installDir, 'LingtuAI.exe')
  const image = path.join(guestRoot, 'upgrade-fixture.png')
  let phase = '启动隔离环境'
  try {
    const install = (folder, setup) => {
      const result = spawnSync(path.join('C:\\', folder, setup), ['/S', `/D=${installDir}`], {
        timeout: 120000,
      })
      if (result.error) throw result.error
      assert.equal(result.status, 0, `安装程序 ${setup} 返回错误`)
      assert.ok(existsSync(executable), `未安装到指定目录 ${installDir}`)
    }
    phase = '安装旧版'
    install('LingtuOld', config.oldFile)
    phase = '通过旧版建立店铺、知识草稿和素材'
    const seed = await openApp(executable, profile, image, config.oldVersion, (evaluate) =>
      evaluate(`(async () => {
      const desktop = window.yunduoDesktop;
      const { workspaceId } = await desktop.backendSnapshot();
      const created = await desktop.backendExecute({workspaceId, action:'add-store', values:{platform:'sim-local',storeName:${JSON.stringify(storeName)}}});
      const storeId = created.data.id;
      const request = (value) => desktop.knowledge.request({workspaceId,...value});
      const entry = await request({operation:'command',command:{type:'save-draft',draft:{scope:{kind:'store',storeId},question:${JSON.stringify(question)},answer:${JSON.stringify(answer)}}}});
      await request({operation:'library-import'});
      const asset = (await request({operation:'library-list'})).find(({name}) => name === 'upgrade-fixture.png');
      return {storeId, entryId:entry.id, assetId:asset.id};
    })()`),
    )
    assert.ok(seed.storeId && seed.entryId && seed.assetId)
    phase = '覆盖安装新版'
    install('LingtuNew', config.newFile)
    phase = '通过新版读取旧版数据'
    const actual = await openApp(executable, profile, image, config.newVersion, (evaluate) =>
      evaluate(`(async () => {
      const desktop = window.yunduoDesktop;
      const current = await desktop.backendSnapshot();
      const seed = ${JSON.stringify(seed)};
      const request = (value) => desktop.knowledge.request({workspaceId:current.workspaceId,...value});
      const store = current.stores.find(({id}) => id === seed.storeId);
      const entries = await request({operation:'query',query:{type:'entries',page:{storeId:seed.storeId}}});
      const entry = entries.items.find(({draft}) => draft.id === seed.entryId);
      const asset = (await request({operation:'library-list'})).find(({id}) => id === seed.assetId);
      const data = await request({operation:'asset',assetId:seed.assetId});
      return {storeName:store?.storeName, platform:store?.platform, question:entry?.draft.question, answer:entry?.draft.answer, asset:asset?.name, data};
    })()`),
    )
    assert.deepEqual(actual, {
      storeName,
      platform: 'sim-local',
      question,
      answer,
      asset: 'upgrade-fixture.png',
      data: `data:image/png;base64,${readFileSync(image).toString('base64')}`,
    })
    writeFileSync(
      path.join(guestRoot, reportFile),
      JSON.stringify({ passed: true, from: config.oldVersion, to: config.newVersion }, null, 2),
    )
  } catch (error) {
    writeFileSync(
      path.join(guestRoot, reportFile),
      JSON.stringify({ passed: false, phase, error: String(error.stack ?? error) }, null, 2),
    )
    process.exitCode = 1
  }
}

const xml = (value) =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

async function runHost([oldSetup, newSetup]) {
  if (process.platform !== 'win32') throw Error('覆盖升级验收运行于 Windows Sandbox')
  const inputs = [oldSetup, newSetup].map((file) => {
    const resolved = path.resolve(file ?? '')
    const filename = path.basename(resolved)
    const version = /^LingtuAI-Setup-(.+)-win-x64\.exe$/i.exec(filename)?.[1]
    if (!version || !existsSync(resolved))
      throw Error(`需要两个现有的 x64 LingtuAI 安装包，找不到 ${resolved}`)
    return { directory: path.dirname(resolved), filename, version }
  })
  const [old, newer] = inputs
  assert.notEqual(old.version, newer.version, '旧版和新版必须是不同版本')
  const root = path.resolve('.local/artifacts/windows-upgrade')
  mkdirSync(root, { recursive: true })
  const work = mkdtempSync(path.join(root, 'run-'))
  copyFileSync(fileURLToPath(import.meta.url), path.join(work, 'upgrade.mjs'))
  copyFileSync(process.execPath, path.join(work, 'node.exe'))
  copyFileSync(
    'tests/fixtures/knowledge-ingestion/image.png',
    path.join(work, 'upgrade-fixture.png'),
  )
  writeFileSync(
    path.join(work, 'config.json'),
    JSON.stringify({
      oldFile: old.filename,
      newFile: newer.filename,
      oldVersion: old.version,
      newVersion: newer.version,
    }),
  )
  writeFileSync(
    path.join(work, 'Run.cmd'),
    `@echo off\r\n"${guestRoot}\\node.exe" "${guestRoot}\\upgrade.mjs" --guest > "${guestRoot}\\guest.log" 2>&1\r\nshutdown.exe /s /t 0\r\n`,
  )
  const mapping = (host, guest, readOnly) =>
    `<MappedFolder><HostFolder>${xml(host)}</HostFolder><SandboxFolder>${xml(guest)}</SandboxFolder><ReadOnly>${readOnly}</ReadOnly></MappedFolder>`
  const sandbox = path.join(work, 'upgrade.wsb')
  writeFileSync(
    sandbox,
    `<Configuration><Networking>Disable</Networking><MappedFolders>${mapping(old.directory, 'C:\\LingtuOld', true)}${mapping(newer.directory, 'C:\\LingtuNew', true)}${mapping(work, guestRoot, false)}</MappedFolders><LogonCommand><Command>${guestRoot}\\Run.cmd</Command></LogonCommand></Configuration>`,
  )
  const tool = spawn('WindowsSandbox.exe', [sandbox], { stdio: 'ignore' })
  let startupFailure
  tool.once('error', (error) => {
    startupFailure = error
  })
  const report = path.join(work, reportFile)
  console.log(`Windows Sandbox 验收报告将写入 ${report}`)
  const result = await poll(
    () => {
      if (startupFailure) throw startupFailure
      if (tool.exitCode && !existsSync(report))
        throw Error(`Windows Sandbox 退出码 ${tool.exitCode}`)
      if (!existsSync(report)) return null
      try {
        return JSON.parse(readFileSync(report, 'utf8'))
      } catch {
        return null
      }
    },
    360000,
    `Windows Sandbox 未返回结果。查看 ${path.join(work, 'guest.log')}`,
  )
  console.log(result)
  assert.equal(result.passed, true, `${result.phase}\n${result.error}`)
}

// The host entry only launches Windows Sandbox. The installer entry is staged in the guest.
if (process.argv[2] === '--guest') {
  assert.equal(path.dirname(fileURLToPath(import.meta.url)).toLowerCase(), guestRoot.toLowerCase())
  await runGuest()
} else {
  await runHost(process.argv.slice(2))
}
