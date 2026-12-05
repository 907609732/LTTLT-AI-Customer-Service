import { isolatePlatformCases } from './helpers/platform-isolation'
import { expect, it } from 'vitest'
import { createReplyValidityGate } from '../electron/welcome-delay'
import type { SendProposal } from '../electron/review-console'

function fixture() {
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
  return { setting, proposal, gate }
}

it.each(['version', 'disabled'] as const)(
  'approved welcome is invalidated by %s before send',
  async (change) => {
    const { setting, proposal, gate } = fixture()
    expect(await gate(proposal, true)).toBe(true)
    expect(proposal.isCurrent()).toBe(true)
    if (change === 'version') setting.version += 1
    else setting.enabled = false
    expect(proposal.isCurrent()).toBe(false)
  },
)

it('configuration changing during the final asynchronous page read cancels send', async () => {
  const { setting, proposal, gate } = fixture()
  const page = {
    known: true,
    uid: 'buyer',
    page: 'p1',
    messages: [{ from: 'buyer', content: 'question' }],
  }
  const next = {
    ...proposal,
    pageReview: page,
    getPageReview: async () => {
      setting.enabled = false
      return page
    },
  }
  expect(await gate(next, true)).toBe(false)
  expect(next.isCurrent()).toBe(false)
})

isolatePlatformCases()
