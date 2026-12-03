const supportHint = '请点击左下角「添加客服」，联系客服人员处理。'

export function managedIssueNeedsSupport(code: string): boolean {
  return ['daily_limit', 'trial_exhausted', 'model_unavailable'].includes(code)
}

/** modelIssue 是持久保存的上次失败，不是当前模型服务的健康检查结果。 */
export function managedIssueMessage(issue: { code: string; message: string } | null): string {
  if (!issue) return ''
  if (issue.code === 'daily_limit')
    return `今日服务试用次数已达上限。${supportHint}重启软件可清除本次提示。`
  if (issue.code === 'trial_exhausted') return `当前账号的 AI 调用次数已用完。${supportHint}`
  return issue.code === 'model_unavailable'
    ? `上次托管请求失败，AI 已暂停。${supportHint}`
    : issue.message
}
