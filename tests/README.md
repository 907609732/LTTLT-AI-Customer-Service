# 客户端自动化验证

`npm test` 运行 `首页打开.test.ts`，构建桌面应用并使用临时资料目录启动 Electron，确认工作台首页正常渲染。

全量 Vitest 入口自动发现以下业务用例，在 GitHub Actions 的全量验证中运行。本机可直接运行：

```powershell
$tests = Get-ChildItem tests -File -Filter *.test.ts | Where-Object Name -ne '首页打开.test.ts' | ForEach-Object { "tests/$($_.Name)" }
node node_modules/vitest/vitest.mjs run @tests
```

- **自动回复与发送确认**覆盖一次性人工放行、取消、新消息导致候选失效，以及退出自动模式撤销发送许可。
- **店铺与账号隔离**覆盖店铺发送模式的独立读写，以及账号切换后拒绝旧工作区命令和迟到结果。
- **知识库保存与恢复**使用隔离 SQLite，覆盖草稿保留和版本冲突、全库与单店恢复、附件还原和损坏备份拒绝。
- **计费与支付**使用模拟传输层，覆盖重复建单防护、付款状态与账本同步、切账号后的迟到响应和收银台地址校验。
- **平台登录与断线重连**覆盖等待重新登录与身份核验、同一会话只恢复一次、断线废弃在途核验以及切换平台账号后阻止恢复。
- **Electron 权限与打包边界**覆盖业务 IPC 来源、模拟打包环境的 preload 与调试通道限制，以及源码版调试日志脱敏。
- **商品导入与 AI 学习异常**覆盖重复导入、写入中断后从进度继续、模型请求结果不明时要求明确重试，以及学习草稿审核前不可引用。
- **升级与本地数据迁移**覆盖旧店铺记录、知识数据与图片引用保留、重开不重复迁移，以及迁移失败时的只读保护和修复后恢复。
- **素材文件夹可用性**通过素材库的打开文件夹请求导出 102 张合成 PNG 和 JPEG，逐张解码并比对原始字节，验证同名文件、重复打开和副本编辑。
- **无人值守图文接待**用合成买家消息驱动回复引擎，检查文字和图片进入同一次模型请求、固定的测试候选被自动确认、发送回执被记录，以及回执缺失时不重复发送。

这些用例使用临时资料和模拟网络。需要完整桌面验收时可运行 `npm run test:desktop`。

## 无人值守入口

传入两个已有的 Windows 安装包，一条命令依次跑业务回归、全新隔离构建上的桌面收发检查，以及 Windows Sandbox 覆盖升级。可同时传入原素材副本目录和预期的 PNG/JPEG 张数，逐张只读核对。该入口使用合成买家和模型响应，验收过程中无须登录或人工点击确认。

```powershell
node scripts/test-unattended-acceptance.ts '旧版安装包路径' '新版安装包路径' '素材副本目录' 102
```

省略最后两个参数时，仍会跑素材库的 102 张合成图用例。汇总报告保存在 `.local/artifacts/unattended-acceptance/`。任何一项失败都会返回非零退出码。

## 隔离桌面验收

只运行本机收发相关检查：

```powershell
$env:LINGTU_DESKTOP_CHECKS = 'dom-receive:buyer-text-and-image,dom-send:no-echo-no-retry,product:training-and-approved-reply'
npm run test:desktop
Remove-Item Env:LINGTU_DESKTOP_CHECKS
```

测试使用离线平台页面验证文字与图片收取、缺少发送回显时不重复点击，通过本机模拟店和回环模型验证生成候选、人工确认和买家会话回显。真实平台验收使用专用测试店及测试买家，由操作人核实店铺、会话、问题和发送原文后执行。记录文字和图片是否到达、候选是否属于同一会话、平台回执与最终消息条数。遇到回执不明，检查平台会话和日志确认是否已发送。

## Windows 覆盖升级

在启用 Windows Sandbox 的 Windows 上，传入两个 x64 安装包。命令会在禁用网络的 Sandbox 内安装旧版，用隔离资料目录建立模拟店、知识草稿及图片，再原地安装新版并按原 ID 和图片字节核对结果。安装包所在目录以只读映射提供，验收报告保存在 `.local/artifacts/windows-upgrade/`。

```powershell
node scripts/test-windows-upgrade.mjs '旧版安装包路径' '新版安装包路径'
```

`fixtures/knowledge-ingestion/` 是知识导入解析器、安装包检查和桌面验收脚本共用的合成输入，保留其来源与许可说明；它们不是产品数据。
