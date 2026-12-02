import { expect, it } from 'vitest'
import { createReplyValidityGate } from '../electron/welcome-delay'
import type { SendProposal } from '../electron/review-console'

it('welcome validity remains in the proposal guard until the actual platform send', async () => {
  const setting = { enabled: true, text: '欢迎', version: 1 }
  const proposal: SendProposal = {
    storeId: 'shop',
    uid: 'buyer',
    text: '欢迎\n正文',
    thread: [],
    welcome: { version: 1 },
    isCurrent: () => true,
    getHistory: async () => ({ known: true, messages: [] }),
  }
  const gate = createReplyValidityGate({
    readWelcome: () => setting,
    readStore: () => ({ online: true, aiEnabled: true }),
    conversation: () => ({ fingerprint: 'same', lastFrom: 'buyer' }),
    cancel: () => {},
  })
  expect(await gate(proposal, true)).toBe(true)
  expect(proposal.isCurrent()).toBe(true)
  setting.version += 1
  expect(proposal.isCurrent()).toBe(false)

  // Configuration changes during the last asynchronous page read must still cancel.
  const page = {
    known: true,
    uid: 'buyer',
    page: 'p1',
    messages: [{ from: 'buyer', content: '在吗' }],
  }
  const next = {
    ...proposal,
    isCurrent: () => true,
    welcome: { version: setting.version },
    pageReview: page,
    getPageReview: async () => {
      setting.enabled = false
      return page
    },
  }
  expect(await gate(next, true)).toBe(false)
})
