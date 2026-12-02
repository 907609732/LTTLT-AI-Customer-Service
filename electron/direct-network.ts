// 店铺网页使用 Chromium 网络栈，后台 SDK 和子进程还可能读取环境代理。
import { app } from 'electron'

app.commandLine.appendSwitch('no-proxy-server')
for (const key of Object.keys(process.env)) {
  if (/^(?:(?:http|https|all)_proxy|npm_config_(?:(?:http|https)_)?proxy)$/i.test(key))
    delete process.env[key]
}
process.env.NO_PROXY = '*'
process.env.NODE_USE_ENV_PROXY = '0'
