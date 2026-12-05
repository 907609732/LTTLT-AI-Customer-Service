import { createApp } from 'vue'
import { PRODUCT_NAME } from '@/shared/brand'
import { getDesktop } from '@/shared/platform/desktop'
import StartupAgreement from './StartupAgreement.vue'

document.title = '使用前请阅读 · ' + PRODUCT_NAME
document.documentElement.style.cssText =
  'height:100%;background:#fff;font:14px system-ui,"Microsoft YaHei",sans-serif'
document.body.style.cssText = 'height:100%;margin:0'
const root = document.querySelector<HTMLElement>('#app')!
root.style.height = '100%'
const decide = getDesktop().decideStartupAgreement
createApp(StartupAgreement, {
  decide: decide ?? (() => Promise.reject(new Error('协议确认需要在桌面版启动时完成'))),
}).mount(root)
