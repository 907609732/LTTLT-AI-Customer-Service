import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { BrowserWindow } from 'electron'
import { bundledProjectRoot } from './bundled-project-root'
import { observePddManualReplies } from './pdd-manual-reply-source'
import { PlatformWriteCoordinator } from './platform-write-coordinator'
import { ReplySources } from './reply-sources'

/** A local merchant-page fixture exercises the real hook without opening a shop. */
export async function pddManualReplyCheck(output: string) {
  const win = new BrowserWindow({
    show: false,
    webPreferences: { offscreen: true, sandbox: true, backgroundThrottling: false },
  })
  const page = win.webContents
  const execute = (code: string): Promise<unknown> => page.executeJavaScript(code)
  const coordinator = new PlatformWriteCoordinator()
  const sources = new ReplySources(output)
  const serverHistory = new Set<string>()
  let historyReads = 0
  const adapter = {
    drainEvents: () => execute('window.__pddWeb.drainEvents({ sinceSeq: 0 })'),
    conversationHistory(uid: string) {
      assert.equal(uid, 'buyer')
      historyReads++
      return Promise.resolve({
        ok: true,
        messages: [...serverHistory].map((msgId) => ({ msgId, from: 'seller' })),
      })
    },
  }
  // Only this test shim reports the production origin. The browser loads a data URL.
  const fixturePage = {
    executeJavaScript: execute,
    isDestroyed: () => page.isDestroyed(),
    getURL: () => 'https://mms.pinduoduo.com/chat-merchant/index.html',
  } as typeof page
  observePddManualReplies(
    adapter,
    () => fixturePage,
    ({ startedAt }) => coordinator.canAttributeManualReply('fixture-shop', startedAt),
    ({ uid, msgId, ts }) => sources.recordConfirmedManualReply('fixture-shop', uid, msgId, ts),
  )
  const source = (msgId: string, uid = 'buyer', storeId = 'fixture-shop') =>
    sources.attach([
      {
        uid,
        storeId,
        status: 'closed',
        name: '测试会话',
        messages: [{ from: 'seller', content: '测试', ts: Date.now(), msgId }],
      },
    ])[0].messages[0].replySource
  const click = async () => {
    const previous = await execute('window.lastSubmissionCount')
    page.focus()
    for (const type of ['mouseDown', 'mouseUp'] as const)
      page.sendInputEvent({ type, x: 40, y: 92, button: 'left', clickCount: 1 })
    let count = previous
    for (let index = 0; index < 30 && count === previous; index++) {
      await delay(20)
      count = await execute('window.lastSubmissionCount')
    }
    assert.notEqual(count, previous)
    assert.equal(await execute('window.lastInputTrusted'), true)
  }
  const waitForSource = async (id: string) => {
    for (let index = 0; index < 40; index++) {
      await adapter.drainEvents()
      if (source(id) === 'human') return
      await delay(100)
    }
    assert.equal(source(id), 'human', `确认卖家消息 ${id}`)
  }
  try {
    const html = `<!doctype html><html><body>
      <div id="app"><div class="chat-item-box active" data-random="buyer-1">买家</div></div>
      <textarea style="position:fixed;top:40px;left:20px"></textarea>
      <button style="position:fixed;top:80px;left:20px;width:80px;height:24px">发送</button>
      <div class="middlePanel"><ul class="message-list" style="margin-top:105px"></ul></div>
      <script>
        const input = document.querySelector('textarea');
        const conv = {userInfo:{uid:'buyer'},messageList:[]};
        document.querySelector('#app').__vue__ = {$store:{state:{selectingChatUid:'buyer',
          currentUserInfo:conv,chatList:[conv]},getters:{}}};
        window.echo = (id, role, content, status) => {
          const row = document.createElement('li');
          row.id = 'middlePanel_list_' + id;
          row.className = 'clearfix onemsg';
          row.innerHTML = '<div class="merchantMessage"><div class="' +
            (role === 'user' ? 'buyer-item' : 'cs-item') +
            '"><p class="msg-content-box"></p></div></div>';
          row.querySelector('p').textContent = content;
          if (status) {
            const receipt = document.createElement('span');
            receipt.textContent = status;
            row.querySelector('.merchantMessage').append(receipt);
          }
          document.querySelector('.message-list').append(row);
          conv.messageList.push({msg_id:id,from:{role},content,ts:Date.now()});
        };
        const submit = (event) => {
          window.lastSubmissionCount = (window.lastSubmissionCount || 0) + 1;
          window.lastInputTrusted = event.isTrusted;
          window.submittedText = input.value;
          input.value = '';
        };
        document.querySelector('button').addEventListener('click', submit);
        input.addEventListener('keydown', (event) => {
          if (event.key === 'Enter') {event.preventDefault();submit(event);}
        });
        window.echo('9001', 'user', '买家问题');
      </script></body></html>`
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
    await execute(
      readFileSync(
        path.join(
          bundledProjectRoot,
          'vendor/lingtu-runtime/desk-v1/src/injections/pdd-web-hook.js',
        ),
        'utf8',
      ),
    )
    assert.equal(await execute('window.__pddWeb.reviewHistory("buyer").known'), true)
    await adapter.drainEvents()

    await execute('input.value = "人工点击回复"')
    await click()
    await adapter.drainEvents()
    assert.equal(source('9002'), 'unknown', '点击后没有平台回显')
    await execute('window.echo("9002", "mall_cs", window.submittedText)')
    serverHistory.add('9002')
    await waitForSource('9002')
    assert.equal(source('9002', 'other'), 'unknown', '不同买家')
    assert.equal(source('9002', 'buyer', 'other-shop'), 'unknown', '不同店铺')

    await execute('input.value = "人工回车回复"; input.focus()')
    page.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' })
    page.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' })
    assert.equal(await execute('window.submittedText'), '人工回车回复')
    await execute('window.echo("9003", "mall_cs", window.submittedText)')
    serverHistory.add('9003')
    await waitForSource('9003')

    await execute('input.value = "脚本点击"; document.querySelector("button").click()')
    await execute('window.echo("9004", "mall_cs", window.submittedText)')
    await coordinator.exclusive('fixture-shop', async () => {
      await execute('input.value = "灵兔模拟点击"')
      await click()
      await execute('window.echo("9005", "mall_cs", window.submittedText, "未读")')
    })
    await execute('input.value = "发送失败"')
    await click()
    await execute('window.echo("ui-9006", "mall_cs", window.submittedText)')
    await execute('input.value = "重复回显"')
    await click()
    await execute('window.echo("9007", "mall_cs", window.submittedText)')
    await execute('window.echo("9008", "mall_cs", window.submittedText)')
    serverHistory.add('9007')
    serverHistory.add('9008')
    await execute('input.value = "平台未确认的数字消息"')
    await click()
    await execute('window.echo("9009", "mall_cs", window.submittedText)')
    await delay(1100)
    await adapter.drainEvents()
    for (const id of ['9004', '9005', 'ui-9006', '9007', '9008', '9009'])
      assert.equal(source(id), 'unknown', id)
    assert.equal(historyReads, 3, '仅人工候选发起平台历史核验')

    // The actual chat can include platform notices outside the chat store and a second editor.
    await execute(`
      const notice = document.createElement('li');
      notice.id = 'middlePanel_list_9010';
      notice.innerHTML = '<p class="msg-content-box">机器人未找到对应的回复，点击添加</p>';
      document.querySelector('.message-list').append(notice);
      const extraEditor = document.createElement('textarea');
      extraEditor.value = '右侧备注草稿';
      document.body.append(extraEditor);
      document.querySelector('button').innerHTML = '<span class="btn-icon" aria-hidden="true" style="position:absolute;inset:0"></span>发送';
      input.value = '';
      input.focus();
      window.__pddWeb.reviewHistory('buyer').reason
    `).then((reason) => assert.equal(reason, 'conversation_identity_unconfirmed'))
    await page.insertText('客服手动确认')
    assert.equal(await execute('input.value'), '客服手动确认')
    await click()
    await execute('window.echo("9011", "mall_cs", window.submittedText, "未读")')
    await waitForSource('9011')
    assert.equal(historyReads, 3, '平台已显示未读回执，无需读取历史接口')

    sources.observe({
      type: 'reply:sent',
      storeId: 'fixture-shop',
      uid: 'buyer',
      msgId: '9005',
      ts: Date.now(),
    })
    assert.equal(source('9005'), 'ai')
    assert.equal(source('9001'), 'unknown', '历史消息')
    assert.equal(source('9002'), 'human')
  } finally {
    coordinator.dispose()
    win.destroy()
  }
}
