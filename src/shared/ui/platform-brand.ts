import pddWeb from '@/assets/figma-add-img00.png'
import pddClient from '@/assets/figma-add-img01.png'
import doudianWeb from '@/assets/figma-add-img1.png'
import doudianClient from '@/assets/figma-add-img5.png'
import dewu from '@/assets/figma-add-img2.png'
import qianniu from '@/assets/figma-add-img3.png'
import qianfan from '@/assets/figma-add-img4.png'
import kuaishou from '@/assets/figma-add-img6.png'
import jd from '@/assets/figma-add-img7.png'
import wechat from '@/assets/figma-add-img30.png'
import xianyu from '@/assets/figma-add-img31.png'
import { SIM_PLATFORM_ID, SIM_PLATFORM_LABEL } from '@/shared/contracts/simulation'

export interface PlatformBrand {
  label: string
  icon?: string
}

/** One display mapping for store platform ids; unknown ids stay visible instead of being mislabeled. */
const brands: Record<string, PlatformBrand> = {
  'pdd-web': { label: '拼多多', icon: pddWeb },
  'pdd-client': { label: '拼多多客户端', icon: pddClient },
  'doudian-web': { label: '抖店', icon: doudianWeb },
  'doudian-client': { label: '抖店客户端', icon: doudianClient },
  dewu: { label: '得物', icon: dewu },
  qianniu: { label: '千牛', icon: qianniu },
  qianfan: { label: '千帆', icon: qianfan },
  kuaishou: { label: '快手', icon: kuaishou },
  jd: { label: '京麦', icon: jd },
  jingmai: { label: '京麦', icon: jd },
  wechat: { label: '微信', icon: wechat },
  xianyu: { label: '闲鱼', icon: xianyu },
  [SIM_PLATFORM_ID]: { label: SIM_PLATFORM_LABEL },
}

export const platformBrand = (platform: string): PlatformBrand =>
  brands[platform] ?? { label: platform }
