export function collectionIssueLabel(reason: string) {
  return reason
    .replace(/^0个SKU动态字段未完整核对；缺失值不补零；/, '')
    .replace('attributes：页面属性与本轮原生属性响应冲突', '商品页面与平台返回的属性不一致')
}
