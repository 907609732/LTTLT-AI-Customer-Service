// 店铺网页使用 Chromium 网络栈，后台 SDK 和子进程还可能读取环境代理。
import { app } from 'electron'

// 旧 NS_NLA 查询在部分 Windows 上返回 WSASERVICE_NOT_FOUND (10108)。
// 使用 Chromium 内置的新接口，保留网络变化检测；旧 Windows 由 Chromium 回退。
if (process.platform === 'win32') {
  const features = new Set(
    app.commandLine.getSwitchValue('enable-features').split(',').filter(Boolean),
  )
  features.add('EnableGetNetworkConnectivityHintAPI')
  app.commandLine.appendSwitch('enable-features', [...features].join(','))
}

app.commandLine.appendSwitch('no-proxy-server')
for (const key of Object.keys(process.env)) {
  if (/^(?:(?:http|https|all)_proxy|npm_config_(?:(?:http|https)_)?proxy)$/i.test(key))
    delete process.env[key]
}
process.env.NO_PROXY = '*'
process.env.NODE_USE_ENV_PROXY = '0'
