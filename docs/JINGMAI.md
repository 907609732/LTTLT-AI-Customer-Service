# 京麦 Windows 客户端接入

京麦在本项目中是一个真实平台（平台 id `jingmai`，界面名「京麦客户端」）。接入分两条通道：

- **收消息**：京麦工作台里的 `JmMsg.dll` 作为 TCP 客户端连本机 `127.0.0.1:19995`，主进程监听并解析买家身份帧/正文帧。
- **发消息/业务**：主进程连工作台 CDP（端口 `10000 + 工作台PID % 10000`），在接待页执行 `JOnlineClientPluginApp.RequestDataByTypeEx('101','RequestSendRawMsg', ...)`。

两条通道都不建浏览器窗口：店铺是 `client-inject` 接入，原生登录和人工接待仍在京麦客户端内完成。资料基线见同级交付包 `F:\Setupgod\jingmai-delivery`（docs/00–10）；应用只读取本机已安装组件，不分发第三方文件。

## 添加与打开店铺

「添加店铺 → 京麦店铺」：

1. 点「连接京麦店铺」。若京麦未运行，主进程请求 Windows 提权（UAC），在管理员权限下运行本机 `C:\JM\Inject.exe`，把 `JmMsg.dll` 注入京东签名的账号中心 `JMAccountCenter.exe`（与交付包启动方式一致）。DLL 自行注入主外壳与咚咚工作台，并在工作台中 hook `cef_initialize`；软件本身保持普通权限，不直接启动工作台（京麦会拒绝“单独启动”）。若检测到京麦已在运行但未注入，连接会在同一次 UAC 确认后关闭当前京麦 UI 进程（不动 `JMCoreService` 等服务）并以注入方式重启。
2. 主进程等 DLL 绑定**咚咚工作台** PID（不是主外壳），连上接待页，读取/桥接 `pin/thor/flash`，再用商家网关读取店铺号与店名。
3. 弹窗展示「已连接：店名（店号）」，点「添加店铺」登记 `platform=jingmai`，店号写入 `mallId`，AI 默认关闭。

打开店铺时适配器会重新核对登录店铺与已绑定店号；不一致会拒绝打开，避免把另一家店的消息交给本店 AI。默认审核发送，右键店铺可切换自动发送，仍走统一确认门和模式版本租约。

## 收消息（19995）

- 端口与云朵客服互斥：同一时间只能有一个监听者；被占用时提示「端口 19995 已被占用」。
- 连接建立后立即发送 `{"method":"getprocessid"}\r\n\r\n`，DLL 返回的工作台 PID 用于后续 CDP；随后补发 `getusername` 记录客服 pin。
- 帧按 `\r\n\r\n` 与花括号计数解析，使用 `StringDecoder` 跨 TCP 分片解码 UTF-8；超过 4 MiB 仍未闭合时判定失步并丢弃。
- `onRecvMessage`（身份）与 `onRecvNotifyMessage`（正文）按 `(pid, sessionId, msgId)` 多槽缓存，800ms 合并；同会话多条消息不互相覆盖。
- 正文解码：文本优先 `chat_message`/`texts[]`/`content`，数字 type 1/2/3/4/5/6/7/8/256 按交付包标签；商品/订单卡片保留 goodsId/skuId/orderId。
- 去重键 `venderId|msgId`（上限 5000，插入顺序淘汰），空 msgId 只做会话内去重。
- 待回复队列按 uid 多槽，认领带 60 秒租约和水位；`discard` 只清理水位以内的消息，新到的买家消息保留到下一轮。
- `onSendMessage` 只用于识别卖家方向：15 秒内同文本（或 8 秒内泛化正文）判为 AI 回声，不产生人工回复；其余作为 merchant-message 交给引擎做人工接管关键词判断。**任何情况都不自动回复 onSendMessage。**

已知边界：

- 接收队列里的历史只覆盖本次进程收到并观察过的消息；未实现从接待页读取完整历史，软件重启后 AI 上下文从新消息开始。
- 一个工作台挂多个不同登录 pin 的店铺时，Cookie 桥只使用一套登录态；当前按单店/同 pin 使用验收。
- 语音、红包等未枚举类型显示为 `[消息 type=N]`，媒体只作为占位文本，视觉链路不读取京麦图片。

## 发消息

- `venderId` 必须来自当前会话（本实现取店铺绑定店号），发送前页面校验 `sessionStorage.waiter` 与适配器记录的客服 pin；不一致返回 `waiter_mismatch` 并停止。
- 先记 outgoing，再提交页面桥；`onSendMessage` 回显按同文本且不早于发送时刻确认，返回 `msgId` 才算成功。
- 页面桥返回 ok 不等于送达；没有确认到回显返回 `send_unconfirmed`，不自动重发。调试端口在提交后失去响应也标记未知，同样不重发。
- 图片/视频发送未接入，适配器明确返回不可用，不伪造成功。

## 登录态桥

京麦原生登录不会把 `pin/thor/flash` 写进工作台 CEF；这三个 Cookie 在主外壳 `JMWorkStation` 的 CEF 库里：

- 位置：`%LOCALAPPDATA%\JDM\JMWorkStation\<base64(pin)>\.cefcache\Network\Cookies`（以及 `JMAccountCenter`）。
- 复制 Cookie 库后用系统 PowerShell 通过 DPAPI 解出主密钥，Node `AES-256-GCM` 解密 v10 记录，再经 CDP `Network.setCookie` 写入接待页。
- Cookie 值和主密钥只在内存/临时文件里出现，临时目录处理完即删；不写日志、不进渲染层、不落业务数据。工作台重启后内存 Cookie 丢失，下次打开店铺会重新桥接。

## 店铺与商品查询

商家网关 `sff.jd.com` 分两族请求头：

- portal（`findAccountInfo` / `getShopInfo`）：Cookie 即可，`dsm-lang: zh-CN`、`jm-platform: web`，不带 h5st；用于店铺号与店名。
- wares（`queryValidProductList`）：需要 `h5st`、`wares-jdm.jd.com` origin/referer、`x-rp-client: h5_1.0.0`；混用返回 `code 321`。

`h5st` 由本机云朵签名组件生成，路径优先级 `LINGTU_JINGMAI_COMPUTE_DIR` → `YUNDUO_COMPUTE_DIR` → 同级 `YunDuoAi/resources/yunduo-js-compute/compute`。组件缺失时商品查询明确不可用，不伪造签名。订单查询封装的接待页 `getCustomerOrders(pin, type)` 目前只作为服务能力，未接入界面；返回空数组不等于买家无订单。

## 本机组件与版本

| 组件     | 路径                                                      | 说明                                                            |
| -------- | --------------------------------------------------------- | --------------------------------------------------------------- |
| 注入器   | `C:\JM\Inject.exe`                                        | 用法 `Inject.exe <目标exe> <JmMsg.dll>`，需管理员权限           |
| 注入 DLL | `C:\JM\JmMsg.dll`                                         | 自注入主外壳与工作台，MinHook hook `jdwb_core`/`cef_initialize` |
| 主外壳   | `C:\JMWorkStation\<版本>\JMWorkStation.exe`               | requireAdministrator；登录窗口与 CEF Cookie 库，由 DLL 自注入   |
| 账号中心 | `C:\JMWorkStation\<版本>\JMAccountCenter.exe`             | 注入目标（requireAdministrator）；登录入口                      |
| 工作台   | `C:\JMWorkStation\<版本>\DongDong64\jdm_dd_workbench.exe` | 由京麦启动；DLL 自注入后连接 19995 并开放 CDP                   |

注入器和 DLL 的 SHA-256 与交付包基线比对结果只在 `componentStatus()` 中展示，不作为拦截条件；文件缺失时不注册京麦平台。注入目标必须通过京东发布者签名校验。京麦升级后 hook 符号可能变化，需要重新验证；当前验收版本 13.4.6.0。

Windows 窗口入口（打开官方客户端、刷新京麦/咚咚窗口状态、切到咚咚接待）继续保留；这些入口只处理窗口，不代表已注入或已登录。

## 验证

- 离线：`npm run verify:jingmai-offline`（原生分帧/合并/解码、队列租约与水位、适配器发送回显与不重发、19995 握手绑定、签名入口）。
- 实机：`npm run verify:jingmai-live`（默认要求工作台已被注入并登录；追加 `-- --launch --products` 可先注入启动再验证商品）。`-- --cookies` 只验证 CEF 库/DPAPI/AES-GCM 解密；`-- --shop --products` 用已解密 Cookie 直查店铺与商品，不启动端口。输出只包含组件状态、店号/店名、客服 pin、桥接事实和商品数量，不打印 Cookie 值。
- 已实测（2026-11-21）：组件哈希与交付包一致；提权注入账号中心后，工作台 PID 32748 开放 CDP，`/json` 可见 receptionHtml/chathtml；DLL 连接并绑定该 PID；connect 返回 authenticated=true、店号 279216267、店名「店口五金工作室」、waiterPin diankowujing；页面 Cookie 含 pin/thor/flash；`queryValidProductList` code 200，总数 5。UI 已完成一次真实添加，快照显示 runtime open/online/authenticated 均为 true；应用重启后再次 open-store 仍为 online=true，侧栏标签显示「京麦」。
- 仍需：真实买家入站消息、一条批准回复的咚咚回显；真实买家侧送达/已读与多媒体上传仍未验证。

## 故障处理

| 现象                     | 原因                                      | 处理                                                      |
| ------------------------ | ----------------------------------------- | --------------------------------------------------------- |
| 端口 19995 被占用        | 云朵客服或另一个接入端在监听              | 退出占用程序后重试；本软件不杀进程                        |
| 有监听但无连接           | 工作台未注入或 DLL 版本不匹配             | 退出京麦，用「连接京麦店铺」重新注入启动                  |
| 启动接入需要管理员确认   | 京麦主外壳要求管理员权限                  | 在 Windows 提权提示中允许后重试                           |
| 京麦已在运行但未注入     | 当前实例不是由本软件注入启动的            | 点「连接京麦店铺」允许 UAC 后自动关闭并重启；也可手动退出 |
| 京麦已启动，请完成登录   | 主外壳已注入，咚咚工作台尚未被 DLL 接管   | 完成登录并打开咚咚接待，再点「连接京麦店铺」              |
| 工作台运行但 CDP 拒绝    | 未 hook 的旧工作台                        | 退出京麦后重新接入；不要单独启动 `jdm_dd_workbench.exe`   |
| `waiter_mismatch`        | 页面客服与绑定记录不一致                  | 在京麦切到正确客服会话，或重新连接刷新身份                |
| `missing pin/thor/flash` | 京麦未登录或 Cookie 库找不到              | 在京麦完成登录后重新连接；不读取其它账号目录              |
| `code 1001`              | 网关未登录                                | 重新桥接登录态                                            |
| `code 321`               | 请求头族混用                              | 代码内已按 portal/wares 分族，检查是否被外部代理改写      |
| `send_unconfirmed`       | 页面桥返回 ok 但没有咚咚回显/调试端口失联 | 人工核对会话，不自动重发                                  |
| 商品查询不可用           | 缺少 `yunduo-js-compute`                  | 配置 `LINGTU_JINGMAI_COMPUTE_DIR` 或恢复本机组件          |

## 安全边界

- 19995 与 CDP 都只监听/连接 `127.0.0.1`，不接受外部地址；页面桥表达式只做固定调用，不执行外部脚本。
- Cookie、主密钥、客服 pin 不写日志、不提交仓库、不返回渲染层的敏感值。
- 注入器与 DLL 是高权限第三方组件：主外壳要求管理员权限，软件通过 Windows 提权提示由用户确认，不自行提权。仅在用户显式点「连接京麦店铺」并确认 UAC 后，重启接入时关闭当前京麦 UI 进程（不动 `JMCoreService` 等服务）；软件退出时只关闭接收端口和 CDP。
