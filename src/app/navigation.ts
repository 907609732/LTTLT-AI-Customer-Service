import type { Component } from 'vue'
import { ShopHomePanel, ShopGoodsPanel, ShopsListPanel } from '@/modules/shops'
import { ShopOpsPanel } from '@/modules/reception'
import {
  MediaLibrary,
  KnowledgeManagerView,
  ShopKbPanel,
  ShopIntentPanel,
  ShopIntentLearnPanel,
} from '@/modules/knowledge'
import { QcReplyPanel } from '@/modules/quality'

/** 标题、面板和菜单共用此注册表；不再维护三份相互漂移的映射。 */
export const panelRegistry = {
  media: { title: '素材库', component: MediaLibrary },
  knowledge: { title: '知识库', component: KnowledgeManagerView },
  home: { title: '数据看板', component: ShopHomePanel },
  shops: { title: '店铺与商品', component: ShopsListPanel },
  goods: { title: '店铺商品', component: ShopGoodsPanel },
  desk: { title: '店铺工作台', component: ShopGoodsPanel },
  auto: { title: '自动操作', component: ShopOpsPanel },
  image: { title: '图片识别', component: ShopOpsPanel },
  intent: { title: '意图问法', component: ShopIntentPanel },
  'intent-doc': { title: '文档转意图', component: ShopIntentLearnPanel },
  'intent-chat': { title: '聊天转意图', component: ShopIntentLearnPanel },
  kb: { title: '尺码规格', component: ShopKbPanel },
  qc: { title: '对话质检', component: QcReplyPanel },
} satisfies Record<string, { title: string; component: Component }>

export type PanelKey = keyof typeof panelRegistry
export interface NavItem {
  key: PanelKey
  title: string
  children?: NavItem[]
}
export function isPanelKey(value: unknown): value is PanelKey {
  return typeof value === 'string' && Object.hasOwn(panelRegistry, value)
}
/** 旧训练入口由配置中心兼容打开知识库训练场；旧模型页面回店铺列表。 */
export function resolvePanelKey(value: unknown): PanelKey {
  if (value === 'sim' || value === 'training') return 'shops'
  return isPanelKey(value) ? value : 'shops'
}
const item = (key: PanelKey, children?: PanelKey[]): NavItem => ({
  key,
  title: panelRegistry[key].title,
  children: children?.map((key) => item(key)),
})
export const navGroups: { label?: string; items: NavItem[] }[] = [
  { items: [item('home'), item('shops'), item('knowledge')] },
  { items: [item('media'), item('image')] },
  { label: '接待质量', items: [item('qc')] },
]
