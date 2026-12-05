import { bundledProjectRoot } from './bundled-project-root'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { BrowserWindow } from 'electron'
import type { BackendSnapshot, BackendCommand } from '../src/shared/contracts/backend'

interface CheckRuntime {
  snapshot(): BackendSnapshot
  execute(command: BackendCommand): Promise<unknown>
}
interface CheckOptions {
  win: BrowserWindow
  runtime: CheckRuntime
  check(name: string, route: string, run: () => Promise<void>): Promise<void>
  outputDir: string
  load(route: string): Promise<void>
}
const sleep = (milliseconds: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, milliseconds))
async function waitFor<T>(
  read: () => Promise<T> | T,
  accept: (value: T) => boolean,
  label: string,
) {
  const deadline = Date.now() + 8000
  let value = await read()
  while (!accept(value)) {
    if (Date.now() > deadline) throw new Error(`等待超时：${label}`)
    await sleep(80)
    value = await read()
  }
  return value
}
const windowsAt = (win: BrowserWindow, route: string) =>
  BrowserWindow.getAllWindows().filter(
    (candidate) =>
      !candidate.isDestroyed() &&
      candidate !== win &&
      candidate.webContents.getURL().endsWith('#' + route),
  )

export async function developerDebugChecks(options: CheckOptions) {
  await options.check('business:developer-console', '/logs', async () => {
    const created: BrowserWindow[] = []
    try {
      await options.load('/')
      const mainBridge = await options.win.webContents.executeJavaScript(
        'typeof window.yunduoDesktop.developerDebug',
      )
      assert.equal(mainBridge, 'undefined', '主工作台 preload 不得暴露源码调试桥')
      const workspaceId = options.runtime.snapshot().workspaceId
      const open = (action: 'open-reply-monitor' | 'open-runtime-logs') =>
        options.runtime.execute({ workspaceId, action, values: {} })
      await open('open-reply-monitor')
      const monitor = await waitFor(
        () => windowsAt(options.win, '/reply-monitor')[0],
        Boolean,
        '回复监控窗口',
      )
      created.push(monitor!)
      assert.equal(monitor!.getBounds().width, 340)
      assert.equal(monitor!.getParentWindow(), options.win)
      assert.equal(
        await monitor!.webContents.executeJavaScript('typeof window.yunduoDesktop.developerDebug'),
        'undefined',
      )
      assert.equal(
        await monitor!.webContents.executeJavaScript(
          'Boolean(document.querySelector(\'[data-action="developer-toggle"]\'))',
        ),
        false,
      )
      await open('open-runtime-logs')
      let logs = await waitFor(() => windowsAt(options.win, '/logs')[0], Boolean, '高级日志窗口')
      created.push(logs!)
      assert.equal(
        await logs!.webContents.executeJavaScript('typeof window.yunduoDesktop.developerDebug'),
        'object',
      )
      await waitFor(
        () =>
          logs!.webContents.executeJavaScript("Boolean(document.querySelector('#tab-commands'))"),
        Boolean,
        '高级日志 GM / CMD 标签',
      )
      await logs!.webContents.executeJavaScript("document.querySelector('#tab-commands').click()")
      await waitFor(
        () =>
          logs!.webContents.executeJavaScript("Boolean(document.querySelector('[data-gm-input]'))"),
        Boolean,
        'GM 面板',
      )
      await logs!.webContents.executeJavaScript(`(() => {
        const input = document.querySelector('[data-gm-input]');
        input.value = 'help';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      })()`)
      await waitFor(
        () =>
          logs!.webContents.executeJavaScript(
            "document.querySelector('[data-gm-output]').innerText.includes('pdd-popup')",
          ),
        Boolean,
        'GM help 输出',
      )
      assert.equal(
        await logs!.webContents.executeJavaScript(
          "document.querySelector('[data-gm-output]').innerText.includes('不提供任意 JS')",
        ),
        true,
      )
      const help = await logs!.webContents.executeJavaScript(
        "document.querySelector('[data-gm-output]').innerText",
      )
      assert.match(help, /不提供任意 JS、exec 或发送买家消息/)

      await logs!.webContents.executeJavaScript(
        'document.querySelector(\'[data-debug-tab="cmd"]\').click()',
      )
      await waitFor(
        () =>
          logs!.webContents.executeJavaScript(
            "Boolean(document.querySelector('.terminal-toolbar button'))",
          ),
        Boolean,
        'CMD 连接按钮',
      )
      await logs!.webContents.executeJavaScript(
        "document.querySelector('.terminal-toolbar button').click()",
      )
      await waitFor(
        () =>
          logs!.webContents.executeJavaScript(
            "document.querySelector('[data-terminal-status]')?.dataset.terminalStatus",
          ),
        (value) => value === 'connected',
        'CMD 连接',
      )
      await waitFor(
        () =>
          logs!.webContents.executeJavaScript(
            "Boolean(document.querySelector('.xterm-helper-textarea'))",
          ),
        Boolean,
        'xterm 输入区域',
      )
      // Exercise xterm's actual input -> renderer bridge -> ConPTY path, not only direct IPC.
      await logs!.webContents.executeJavaScript(`(() => {
        window.__lingtuKeyboardText = '';
        window.__lingtuKeyboardOff = window.yunduoDesktop.developerDebug.onPtyData(
          (event) => { window.__lingtuKeyboardText += event.data; },
        );
        document.querySelector('.xterm-helper-textarea').focus();
      })()`)
      await logs!.webContents.insertText('echo LINGTU_KEYBOARD_OK')
      logs!.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Return' })
      logs!.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Return' })
      await waitFor(
        () =>
          logs!.webContents.executeJavaScript(
            "window.__lingtuKeyboardText.split('LINGTU_KEYBOARD_OK').length",
          ),
        (value) => value >= 3,
        'xterm 键盘输入与真实 CMD 回显',
      )
      await logs!.webContents.executeJavaScript('void window.__lingtuKeyboardOff()')
      const result = await logs!.webContents.executeJavaScript(`(async () => {
        const api = window.yunduoDesktop.developerDebug;
        const snapshot = await window.yunduoDesktop.backendSnapshot();
        const session = await api.ptyConnect({ workspaceId: snapshot.workspaceId, cols: 100, rows: 30 });
        window.__lingtuPtyText = '';
        const off = api.onPtyData((event) => {
          if (event.sessionId === session.sessionId) window.__lingtuPtyText += event.data;
        });
        await api.ptyWrite({ workspaceId: snapshot.workspaceId, sessionId: session.sessionId, data: 'chcp 65001>nul & echo LINGTU_CMD_OK & echo 中文测试\\r' });
        await new Promise((resolve) => setTimeout(resolve, 1200));
        await api.ptyWrite({ workspaceId: snapshot.workspaceId, sessionId: session.sessionId, data: 'echo arrow-one\\r' });
        await new Promise((resolve) => setTimeout(resolve, 350));
        await api.ptyWrite({ workspaceId: snapshot.workspaceId, sessionId: session.sessionId, data: '\\x1b[A\\r' });
        await new Promise((resolve) => setTimeout(resolve, 550));
        await api.ptyResize({ workspaceId: snapshot.workspaceId, sessionId: session.sessionId, cols: 120, rows: 40 });
        await api.ptyWrite({ workspaceId: snapshot.workspaceId, sessionId: session.sessionId, data: 'ping -n 20 127.0.0.1 >nul\\r' });
        await new Promise((resolve) => setTimeout(resolve, 350));
        await api.ptyWrite({ workspaceId: snapshot.workspaceId, sessionId: session.sessionId, data: '\\x03' });
        await new Promise((resolve) => setTimeout(resolve, 350));
        await api.ptyWrite({ workspaceId: snapshot.workspaceId, sessionId: session.sessionId, data: 'echo CTRL_C_OK\\r' });
        await new Promise((resolve) => setTimeout(resolve, 700));
        const text = window.__lingtuPtyText;
        off();
        return { sessionId: session.sessionId, text, cwd: session.cwd };
      })()`)
      assert.ok(result.text.includes('LINGTU_CMD_OK'), '真实 CMD 输出缺失')
      assert.ok(result.text.includes('中文测试'), '中文输出缺失')
      assert.ok(result.text.split('arrow-one').length >= 3, '方向键历史未回放')
      assert.ok(result.text.includes('CTRL_C_OK'), 'Ctrl+C 后命令未继续')
      assert.equal(
        path.resolve(result.cwd).toLowerCase(),
        bundledProjectRoot.toLowerCase(),
        'CMD 默认目录不是源码项目根',
      )
      assert.equal(
        result.cwd.toLowerCase().includes('dist-electron'),
        false,
        'CMD 默认目录不能是构建输出目录',
      )
      fs.writeFileSync(
        path.join(options.outputDir, 'developer-console.png'),
        (await logs!.capturePage()).toPNG(),
      )
      await logs!.webContents.executeJavaScript("document.querySelector('#tab-logs').click()")
      await logs!.webContents.executeJavaScript("document.querySelector('#tab-commands').click()")
      const preserved = await logs!.webContents.executeJavaScript(`(async () => {
        const api = window.yunduoDesktop.developerDebug;
        const snapshot = await window.yunduoDesktop.backendSnapshot();
        const session = await api.ptyConnect({ workspaceId: snapshot.workspaceId, cols: 100, rows: 30 });
        return session.sessionId;
      })()`)
      assert.equal(preserved, result.sessionId, '切换日志标签不能重新创建 CMD shell')
      const oldSession = result.sessionId as string
      const oldId = logs!.id
      logs!.destroy()
      created.pop()
      await waitFor(
        () => windowsAt(options.win, '/logs').every((window) => window.id !== oldId),
        Boolean,
        '关闭高级日志',
      )
      await open('open-runtime-logs')
      logs = await waitFor(() => windowsAt(options.win, '/logs')[0], Boolean, '重新打开高级日志')
      created.push(logs!)
      const reopened = await logs!.webContents.executeJavaScript(`(async () => {
        const api = window.yunduoDesktop.developerDebug;
        const snapshot = await window.yunduoDesktop.backendSnapshot();
        const session = await api.ptyConnect({ workspaceId: snapshot.workspaceId, cols: 80, rows: 24 });
        const stale = await api.ptyWrite({ workspaceId: snapshot.workspaceId, sessionId: ${JSON.stringify(
          oldSession,
        )}, data: 'echo stale\\r' }).then(() => 'accepted', (error) => String(error.message || error));
        return { sessionId: session.sessionId, stale };
      })()`)
      assert.notEqual(reopened.sessionId, oldSession, '新窗口不能复用旧终端会话')
      assert.match(reopened.stale, /会话/, '旧会话输入必须被拒绝')
    } finally {
      for (const window of created) if (!window.isDestroyed()) window.destroy()
      for (const window of windowsAt(options.win, '/logs'))
        if (!window.isDestroyed()) window.destroy()
    }
  })
}
