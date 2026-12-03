import type { SendProposal } from './review-console'
import { pageReviewFingerprint, pageReviewSchema } from './conversation-review'
import type { WelcomeSetting } from '../src/shared/contracts/welcome'

export interface ReplyValidityGateOptions {
  /** Begin one synchronous state check; adapters may share one snapshot across the three readers. */
  beginRead?(): void
  readWelcome(storeId: string): WelcomeSetting | undefined
  readStore(storeId: string): { online: boolean; aiEnabled: boolean } | undefined
  conversation(storeId: string, uid: string): { fingerprint: string; lastFrom: string }
  /** 让复核窗口把已批准的候选标为未发送，避免界面一直停在“正在发送”。 */
  cancel(proposal: SendProposal, reason: string): void
  /** 候选被取消时同步释放 PDD 一次性发送租约。 */
  releaseSendAuthorization?(storeId: string, uid: string): void
  signal?: AbortSignal
  log?(reason: string): void
}

const attachmentIssue = (setting: WelcomeSetting | undefined, version: number): string => {
  if (!setting?.enabled) return '欢迎已停用，未发送。'
  if (setting.version !== version) return '欢迎配置已更新，未发送。'
  return ''
}

/** 在批准后核对当前会话，将核对延续到真正发送。回复间隔由 worker 统一执行。 */
export function createReplyValidityGate(
  options: ReplyValidityGateOptions,
): (proposal: SendProposal, approved: boolean) => Promise<boolean> {
  return async (proposal, approved) => {
    if (!approved) return false
    const attached = proposal.welcome
    const reject = (reason: string) => {
      options.cancel(proposal, reason)
      options.releaseSendAuthorization?.(proposal.storeId, proposal.uid)
      options.log?.(reason)
      return false
    }
    // 每次批准都必须先开启一次新的同步读取，再捕获 baseline；local-runtime 的
    // beginRead 会缓存 welcomeCheckSnapshot，若复用上一条回复的快照会把稳定回复误判为新消息。
    options.beginRead?.()
    // 绝不按正文前缀猜测欢迎语：只有厂商明确标记实际附加了欢迎才检查其版本。
    if (attached) {
      const setting = options.readWelcome(proposal.storeId)
      const issue = attachmentIssue(setting, attached.version)
      if (issue) return reject(issue)
    }
    // 所有批准候选都绑定批准时的目标会话；无欢迎的普通回复也必须在 worker 的
    // 排队/重新定位和适配器输入/点击阶段拒绝批准后到达的新买家消息。
    const baseline = options.conversation(proposal.storeId, proposal.uid)
    const originalCurrent = proposal.isCurrent.bind(proposal)
    const checkCurrent = () => {
      if (!originalCurrent()) return '会话或店铺状态已变化，未发送。'
      options.beginRead?.()
      const store = options.readStore(proposal.storeId)
      if (!store) return '发送前未找到当前店铺，未发送。'
      if (!store.online) return '发送前店铺连接状态为离线，未发送。'
      if (!store.aiEnabled) return '发送前店铺 AI 开关为关闭，未发送。'
      const latest = options.conversation(proposal.storeId, proposal.uid)
      if (latest.fingerprint !== baseline.fingerprint) {
        if (latest.lastFrom === 'buyer') proposal.retryNewMessage = true
        return '检测到该买家会话已有新消息，未发送。'
      }
      if (!attached) return ''
      const currentSetting = options.readWelcome(proposal.storeId)
      if (!currentSetting?.enabled) return '欢迎已停用，未发送。'
      if (currentSetting.version !== attached.version) return '欢迎配置已更新，未发送。'
      return ''
    }
    // Keep these checks attached through the worker's focus/read and adapter's input/click phases.
    // Capture the original predicate above so the wrapper never recursively calls itself.
    let invalidated = false
    const invalidate = (reason: string) => {
      // 已在发送中的旧候选一旦因新消息/停店失效，必须结束“正在发送”显示；只处理一次。
      if (!invalidated) {
        invalidated = true
        options.cancel(proposal, reason)
        options.releaseSendAuthorization?.(proposal.storeId, proposal.uid)
      }
      return false
    }
    proposal.isCurrent = () => {
      if (options.signal?.aborted) return invalidate('本地服务已关闭，未发送。')
      try {
        const reason = checkCurrent()
        return reason ? invalidate(reason) : true
      } catch {
        return invalidate('会话状态无法核对，未发送。')
      }
    }
    if (!attached) return true
    if (!proposal.isCurrent()) return false
    const pageBaseline = pageReviewFingerprint(proposal.pageReview)
    const verifyFresh =
      proposal.getPageReview && pageBaseline
        ? async () => {
            let latest: unknown
            try {
              latest = await proposal.getPageReview?.(false)
            } catch {
              return '暂时无法核对这位买家的网页消息，未发送。'
            }
            const current = pageReviewFingerprint(latest)
            if (!current) return '暂时无法核对这位买家的网页消息，未发送。'
            if (current === pageBaseline) return ''
            const parsed = pageReviewSchema.safeParse(latest)
            if (parsed.success && parsed.data.messages.at(-1)?.from === 'buyer')
              proposal.retryNewMessage = true
            return '检测到该买家网页消息已变化，未发送。'
          }
        : undefined
    const reason = await verifyFresh?.()
    if (reason) return reject(reason)
    return proposal.isCurrent()
  }
}
