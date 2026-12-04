/** modelIssue 是持久保存的上次失败，不是当前模型服务的健康检查结果。 */
export function managedIssueMessage(issue: { code: string; message: string } | null): string {
  if (!issue) return ''
  return issue.code === 'model_unavailable'
    ? '上次托管请求失败，AI 已暂停；请核对原请求后清除提示。'
    : issue.message
}
