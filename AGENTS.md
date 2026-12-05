# AI 开发入口

## 客户端分支与交付

修改分支保护、审批人数、绕过权限、正式版打包或 Release 发布规则时，先在 PR 列出当前值、拟改值及影响。两位不同的有审批权限的人员须对同一版方案分别点 Approve，提案人不能计票；方案变更后重新取得两票。达到两票并合入后，维护者才可把获批设置应用到 GitHub，并在该 PR 记录核对结果。所有者、管理员和自动化执行者均遵守；停用、删除、恢复旧规则以及修改本约定本身也走此流程。个人仓库的 GitHub Settings 和 API 仍允许管理员直接修改，执行者须主动核验审批记录。

公开 GitHub Release（含预发布）须单独审批该版本的发布记录。两位不同的有写权限的审查者批准最终版本后，才可由维护者运行正式发布工作流。详见[发布审批流程](.github/RELEASING.md)。网页、CLI 和 API 手动发布也适用这条团队规则。

普通 PR 合入 `main` 前，须由 PR 作者之外至少一位具有写入或更高权限的审查者批准。新增提交使原批准失效，须针对更新后的提交重新取得至少一票。管理员和紧急修复同样适用，必需检查须全部通过。分支保护、审批规则变更和公开 Release 仍按本节对应的双人审批流程执行。

日常开发使用默认分支 `trunk`。并行任务从最新 `origin/trunk` 建短分支，完成后合回 `trunk`。推送 `trunk` 自动构建 Windows 测试版。每个交付批次由整合聊天核对测试版的提交、构建结果及本机验收，再发起同仓 `trunk → main` 的 PR。候选提交变化后复核新增改动。稳定分支 `main` 要求 PR 和通过必需检查。正式标签和发布附件取自已通过构建的 `main` 提交，公开发布沿用单独授权。详见 [构建与晋级](.github/BUILDING.md)。

## 本地生成物

构建、验收、覆盖率和打包产物统一写入仓库根的 `.local/`，该目录由 Git 忽略。新克隆直接运行正常命令即可。已有工作区拉取后，若构建提示发现旧目录，运行 `npm run migrate:local` 将旧生成物归档到 `.local/archive/`。依赖继续由 npm 安装到 `node_modules/`。托管服务在独立的 `AI电商客服软件服务端` 项目运行，客户端通过 API 接入。

Windows本机构建环境：主目录曾因可执行文件继承Low完整性标签，导致esbuild无法删除正常TEMP文件、Electron无法正常启动。已恢复本项目主目录的可继承Medium标签并验证直接build/start。写入型DeepSeek任务使用独立Git worktree，避免再次污染日常主目录；诊断及修复证据见docs/WINDOWS_BUILD.md。

## 拼多多真实店铺验收

拼多多模块连接真实店铺时必须正常启动。源码版在客户端项目目录运行 `npm start`，沿用原店铺登录资料，禁用调试启动和远程调试连接。登录、人工验证及商品读取的验收步骤见[拼多多商品采集约束与排障](docs/PDD_COLLECTION.md)。

## 正式包的平台接入要求

今后打 Windows 正式包前，必须确认淘宝通过千牛客户端接入，京麦通过网页端接入。此要求也适用于仅安装到本机的正式包。使用对应入口已登录的真实店铺，分别从「添加店铺」验证店铺身份识别、添加和连接成功，并在打包产物中复核。任一平台仍显示「待就绪」「缺少加载项」或未完成上述验证时，暂停正式出包并说明缺项。仅检查加载项文件或覆盖安装成功，不能作为平台接入验收。

## 版本识别（用户于2026-11-15指定）

每次修改并完成相关验证后，自动重启并打开最新版源码供用户查看，不再等待用户重复要求。先核对运行进程和源码工作树，只重启本项目，保留原账号资料；确认实际运行版本后再报告。清除知识库等破坏性功能只展示入口，不替用户执行。发布安装包仍需单独授权。

每次交付修改或更新均递增package.json版本号（常规修正递增patch），同步package-lock.json；同一批交付只递增一次。主工作台和配置中心左下角显示从package.json构建注入的实际版本，禁止单独硬编码界面版本。构建、安装包和发布tag使用同一版本；保留已发布附件，新版本另建tag。尚未重新启动的实例继续显示其原构建版本，不把源码版本冒充当前进程版本。版本说明见docs/VERSIONING.md。

2026-11-14 历史记录：原整合与窗口修正已合入 main 基线 3e159e2；当时在隔离分支 codex/remaining-platform-features-20261114 补齐平台学习、原生接待操作、平台订单及充值/计费，再统一源码验收。该分支描述仅为历史，不代表当前任务或交付状态；当前状态以 docs/HANDOFF.md 为准。设计与历史状态见 docs/REMAINING_FEATURES.md、docs/HANDOFF.md。保留 Git 历史和许可，安装包公开发布、生产部署和真实买家发送仍按既有授权边界执行。

产品名称为“灵兔AI电商客服”，名称与数据兼容规则先读 docs/BRANDING.md。本机品牌改名已获用户授权，包含界面、图片、打包、后台和文档；主目录不移动，既有 userData、安装 appId、登录分区与 IPC 标识按兼容规则保留。本轮提交、推送与 main 合并按最新授权执行，公开发布仍未授权。

当前工作区的实际独立项目根为 `E:\~1awucheng\Plastic SCM\AI电商客服软件\client`；先读 `docs/PROJECT_LAYOUT.md`。`.github`、package.json、src、electron、vendor 属于同一个独立工程。不要再将整个 F:\Setupgod 或旧 React 仓库当作本工程，也不要把主工程嵌到旧推送工作区。本轮允许本机维护、品牌改名及已授权的独立根目录交付；后续其他仓库、生产部署和公开发布仍须另行指令。兄弟目录保持原样。

修改前依次阅读 `docs/CONSTRAINTS.md`、`docs/ARCHITECTURE.md`、`docs/HANDOFF.md`、`docs/LOCAL_INTEGRATION.md` 和相关模块 README；搜索已有实现，检查工作区改动。桌面支持默认本机 Key 和显式托管模式，本机与所有托管账号共用 `local-runtime` 业务目录和 `yunduo-local` 平台分区；托管改动先读 MANAGED_SERVICE.md，服务端原生检查见独立仓库的 AGENTS.md 和 CONSTRAINTS.md。浏览器保持业务只读预览。

- 依赖方向：app → modules → shared。跨模块只引用 index.ts；禁止 shared 引用上层。
- Vue 使用 script setup lang="ts"；不得用 any、ts-ignore、跳过类型检查解决错误。
- 组件不得直接访问网络、持久化、Electron 或 window.yunduoDesktop。使用模块服务与平台适配器。
- 未接入能力必须明确提示，不伪造成功、余额、授权或后台执行状态。
- 注释解释业务约束、公共契约、安全边界和兼容原因；保留旧 CSS 对应的 data-v 属性。
- 新增模块、依赖、IPC、环境变量或架构例外，必须同步更新文档；重要取舍记入 docs/DECISIONS.md。
- 验证规则（用户于 2026-11-14 指定）：日常开发只验证本次改动及其直接影响的流程，选择相关测试、检查或截图，不验证未修改且不受影响的部分，不默认运行全量 npm run check、npm run test:desktop 或全量上游测试。界面修改只检查受影响界面；不得通过覆盖基准图掩盖差异。
- 只有打包 Release 时才执行全量验证，包括 npm run check、npm run test:desktop，以及对应 Release 打包和产物验收。日常交接写明实际验证范围与结果，不把局部验证表述为全量通过。此规则优先于项目其他文档中日常开发必须全量验证的旧要求。
- 交接必须记录实际完成范围、验证结果、未解决问题、下一项任务和验收条件。
- 不运行历史还原生成器覆盖维护中的源码。不修改项目之外的原软件或工具。
- vendor/lingtu-runtime 是固定提交的上游源码例外；升级先核对 PROVENANCE 与哈希清单，运行 npm run check:vendor 和 npm run test:upstream。该目录自 2026-12-04 起按 Apache-2.0 提供（此前版本为 AGPL-3.0-only），改许可文本或元数据须同步更新 source-files.json 的 sha256 与 PROVENANCE 记录。自有新代码仍必须使用 TypeScript。
- 密钥由用户在桌面设置填写，只在主进程加密保存；自动验证仅使用临时数据与本机模拟模型。平台实店验收与自动测试分开记录。
- AI 发送及日志相关变更先读 docs/RUNTIME_LOGS.md；本机 AI 回复必须逐条明确批准，禁止绕过统一确认门或恢复自动兜底发送。模型上下文调试只保留有界内存，不记请求头或密钥。
- 模型上下文修改先读 docs/CONTEXT_COMPRESSION.md；16K 触发、目标 8K 按明确估算口径执行，禁止静默裁剪系统/受保护近期原文、混用不同店铺摘要或在压缩失败时发送原始超限请求。

## 店铺AI状态记忆（用户于2026-11-16指定）

正常软件启动/账号登录后，按共用本机业务目录（所有模式与账号同一 `local-runtime` 目录）内保存的每店AI开关恢复；仅对有明确开启记录且当前平台登录身份重新验证一致的店铺启用，其他保持关闭。上次审核/自动发送模式沿用原规则，旧批准/候选不恢复。主动关闭/全部关闭取消恢复；退出、断线等临时停机不覆盖用户意愿。知识库清除/恢复维护重建不自动恢复AI。本条替代旧的正常新会话一律关闭AI约束，细节见docs/AI_STATE_RESTORE.md。

2026-11-17 共用工作区整合：按用户新要求，本机/托管模式和账号共用本机 local-runtime 业务目录与 yunduo-local 平台分区，AI 开关记忆也随该本机目录保存。账号改变仍停止当前 AI 并要求重启；恢复仍核对当前平台身份，旧候选/批准不恢复。旧 managed-workspaces 保留、不自动合并。此条更新早先按账号/来源分别保存业务目录的描述；托管认证、计费和团队资格仍由当前账号校验。

## 源码开发调试（2026-12-03）

工作台和配置中心左下的「回复监控」通往「高级日志」。源码版 GM/CMD 仅在高级日志的 GM / CMD 标签中可用，不得另开任意命令窗口或把调试能力暴露给平台网页、其他渲染窗、agent 网关或远端。`app.isPackaged` 是唯一 gate：打包版不创建 `electron/developer-debug` controller、不注册 `developer-debug:*` IPC、不让普通 preload 暴露 `developerDebug`，`developer-preload.cjs` 也不进入安装包 files 白名单；禁止用环境变量、命令行或渲染层开关绕过。IPC 必须核对当前高级日志窗口的服务主 frame、实际窗口/owner、当前 workspace；关闭窗口、切换工作区或退出必须结束终端进程树，旧会话输出不得投递新窗口。

新增 GM 命令时只扩展 `electron/developer-debug/gm.ts` 的固定注册表，先做输入/有界输出/脱敏/owner 失败测试，再实现；不恢复任意 JS eval 或单行 exec。PDD 弹窗策略沿用实际 store WebContents（不能以 `BrowserWindow.fromWebContents(...)===null` 判断内嵌页，WebContentsView 会返回父窗口），不改 vendor，正常重启恢复默认。CMD 继续使用真实 node-pty/ConPTY、动态加载 xterm，不降级为假终端。完整边界、文件入口和验收命令见 [docs/DEVELOPER_DEBUG.md](docs/DEVELOPER_DEBUG.md)，相关改动必须同步更新该文档与架构/运行日志说明。

## 平台消息加载项（2026-12-02）

京麦与千牛的消息接入实现不在本仓库。它们以「消息加载项」的形式放在 `message-addons/`（`jingmai-message-addon/`、`qianniu-message-addon/`），该目录被 `.gitignore` 忽略，只从私有仓库 `LTTLT-AI-Customer-Service-Private-Deps` 恢复。

- 读取或修改前先读 `message-addons/AGENTS.md`；没有该私有仓库时不得修改，也不得替它编造实现。
- 组件与源码由 `config/private-deps.json` 声明，`npm run deps:check` / `deps:stage` 负责校验与暂存；`pack:win` / `dist:win` 缺件即中止，不产出半成品包。
- 当前工作树未启用加载项（没有 `message-addons/`）时，校验脚本直接跳过，打包流程不受影响。
- 本仓库不再保留这两个平台的实现文档；需要对接细节走私有仓库。

### 已知组件版本约束（2026-12-02）

- **京麦**：通过京东商家网页接入。正式包只随附千牛客户端所需加载项。
- **千牛**：组件与 qnpy 服务契约已实测（`control.health` / `control.accounts` 通过），运行时接线仍待真实登录后验收。
