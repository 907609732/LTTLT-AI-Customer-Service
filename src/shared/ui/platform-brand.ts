import pdd from '@/UI/images/workbench-platform-pdd.png'
import doudian from '@/UI/images/workbench-platform-doudian.png'
import dewu from '@/UI/images/workbench-platform-dewu.png'
import qianniu from '@/UI/images/workbench-platform-qianniu.png'
import qianfan from '@/UI/images/workbench-platform-qianfan.png'
import kuaishou from '@/UI/images/workbench-platform-kuaishou.png'
import jd from '@/UI/images/workbench-platform-jingmai.png'
import wechat from '@/UI/images/workbench-platform-wechat.png'
import xianyu from '@/UI/images/workbench-platform-xianyu.png'
import { SIM_PLATFORM_ID, SIM_PLATFORM_LABEL } from '@/shared/contracts/simulation'

export interface PlatformBrand {
  label: string
  icon?: string
}

/** One display mapping for store platform ids; unknown ids stay visible instead of being mislabeled. */
const brands: Record<string, PlatformBrand> = {
  'pdd-web': { label: '拼多多', icon: pdd },
  'pdd-client': { label: '拼多多客户端', icon: pdd },
  'doudian-web': { label: '抖店', icon: doudian },
  'doudian-client': { label: '抖店客户端', icon: doudian },
  dewu: { label: '得物', icon: dewu },
  qianniu: { label: '千牛', icon: qianniu },
  qianfan: { label: '小红书', icon: qianfan },
  kuaishou: { label: '快手', icon: kuaishou },
  jd: { label: '京麦', icon: jd },
  jingmai: { label: '京麦', icon: jd },
  wechat: { label: '微信', icon: wechat },
  xianyu: { label: '闲鱼', icon: xianyu },
  [SIM_PLATFORM_ID]: { label: SIM_PLATFORM_LABEL },
}

export const platformBrand = (platform: string): PlatformBrand =>
  brands[platform] ?? { label: platform }
