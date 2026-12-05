## 2026-11-19 欢迎自动保存（1.0.72，主目录专项）

> 2026-12-05 测试精简：本文已完成的验证命令和数量保留为历史记录，部分测试文件现已删除。当前测试范围及回退方式见 [TEST_REDUCTION.md](TEST_REDUCTION.md)，历史命令不作为现行运行清单。

- 独立8文件34项：欢迎文字/延迟/开关、媒体规则回执、旧欢迎回执兼容、加载冲突、删除期间替换、失败后重试、工作区A-B-A/卸载租约、复用模式媒体独立保存，均 exit 0。日志在本机协作目录 welcome-autosave-20261119/main-tests.log。
- Vue/Electron类型、改动范围ESLint/格式和依赖边界通过；主目录npm run build通过，保留既有bundle体积提示。
- `LINGTU_DESKTOP_CHECKS=business:welcome-timing-settings node scripts/run-desktop.mjs`：1/1、exit 0，主目录报告 artifacts/desktop-selected-1795022435495/report.json，截图 artifacts/desktop/welcome-timing-settings.png已查看，版本1.0.72。断言真实隔离配置写入、成功提示、媒体新增及最后项删除、欢迎延迟与媒体左右布局和控件不越界。检查结束的清理阶段存在原有business:snapshot已移除handler日志；报告及退出状态通过。
- 日常资料路径源码已正常重启，Windows可访问树确认v1.0.72。真实配置/买家消息未改。本批未本机运行全量check或全量桌面套件，未发布/部署；云端与产物检查以后续回执为准。

## 2026-11-19：迁移原生验收接线与冷启动修正（同批1.0.71）

首轮CI 44353252685全量源码检查通过，原生92/94；两失败为旧sidebar训练断言及未装配knowledge IPC的旧训练路由验收。验收harness现复用生产createKnowledgeWindow/registerKnowledgeIpc/loadRenderer，验证真实知识库训练标签、问答表单和临时店铺选择。定向原生首次1/2另复现旧链接冷启动快照竞态，配置页现等待runtime.refresh后取店铺，并拒绝已离开路由的晚到打开。最终原生2/2、相关单元14/14、Electron TypeScript检查通过，界面构建退出0；未改正式知识库数据或发送消息。新版源码此前本机已显示1.0.71并验过商品行预选与切店；最终云端结果随后补充。

## 2026-11-19：训练场知识库迁移整合（1.0.71）

已保留主线 accbcc3 的关键词配置和 AI 配置接口，训练入口迁入知识库“商品”右侧，并在商品行加入自动预选入口。Codex 独立审查补充修正：普通快照刷新保持训练组件挂载；隐藏/新窗口上下文更新训练会话代次，拒绝迟到回复；失效商品保留明确预选并禁止提交，不静默退为通用问答，用户可显式选择“不指定商品”。仅复用现有训练与知识库服务，无新增依赖。

独立验证：将 backend.snapshot 模拟为每次返回新对象后，新增回归先 RED（4失败/7通过），修复后 11/11 通过；与最新主线整合后 9 文件 98 项通过（含关键词自动保存与 AI 配置读取），完整 typecheck 与改动范围 ESLint 退出0。首轮 DeepSeek 退出0且 final.reason.kind=completed，其相关既有131项及build通过记录保留。未将合成回答当作真实模型验收，未调用付费模型或发送买家消息。最终主目录构建与桌面窗口验收结果随后追加。

## 2026-11-19：AI 配置接口最终验收（1.0.70 / accbcc3）

定向 8 文件 50 项、完整 typecheck/build、改动 ESLint/Prettier、边界检查通过；合并关键词主线 be1755c 后再次通过相同 50 项及 typecheck/build。CI [44350540091](https://github.com/907609732/LTTLT-AI-Customer-Service/actions/runs/44350540091) 对 accbcc32526ff8405b92eff972d7d71447dd8a89 成功：181 文件/1408 单元与 242 上游，全部实际 Electron、知识/学习和打包步骤成功。

installer、ZIP、manifest 三个 SHA256 核对通过，manifest version/sourceCommit/workflow 精确。下载包 package-smoke exit 0（10 项），resources/ai-interface 下 MCP、CLI 均存在并与本机 main 构建逐字节一致；打包 CLI help/status 通过。真实源码实例 PID 142636、界面 v1.0.70；MCP 14 工具、三配置组读取及 CLI status/stores/get 只读验收通过，两家原店铺保留且 AI 全关闭，真实配置写入 0。日志和元数据在 `artifacts/ai-configuration/`，下载产物在 `release/ci-accbcc3-ai-interface/`。没有公开 Release、部署或真实买家发送。本回执不声称后续 1.0.71 训练迁移包已由本任务验收。

## 2026-11-19：AI配置接口 MCP+CLI（初始源码 1.0.69，定向验证）

范围：`src/shared/contracts/agent.ts`、新增 `agent-settings.ts`、`electron/agent/settings.ts`、`service.ts`、`mcp-server.ts`、新增 `cli.ts`/`connection-file.ts`、`scripts/build-electron.mjs`、`config/electron-builder.json`、`package.json`/`package-lock.json`（1.0.68→1.0.69，无依赖变化）及相关契约/服务/适配器/测试文档。未改 vendor、node_modules、真实 userData、真实配置、AI启停/发送/调试能力。

RED：`artifacts/ai-configuration/logs/red-task1.log`，新配置测试 **13 failed / 1 passed**，失败均为 `lingtu_*_config` 未在 `agentCallSchema` 注册；`red-task2.log` 中 CLI suite 因 `electron/agent/cli.ts` 不存在无法构建，标准 MCP Client 断言 apply 注解失败（实际仍 `readOnlyHint:true`、`destructiveHint:false`）。连接文件泄露防护用例在修复前记录 **1 failed / 8 passed**（`green-task2-cli-debug.log`），失败原因为JSON解析错误回显了损坏文件内容。

GREEN：`green-final-agent-suite.log`，5文件 **35项通过**，exit 0。覆盖：

- `agent-settings`：三组schema/读取/预览/保存；未知/空字段；全局与店铺作用域；缺失欢迎记录默认1～3秒；未修改字段保留；旧workspace/store/version；并发界面保存不丢失；重复requestId不重复写、同ID改参数拒绝；识图能力拒绝；输出不含凭据/提示词。
- `agent-config-persistence`：真实 `vendor/lingtu-runtime/electron/backend.cjs` + 真实 `ReplyPacingStore` 临时目录，三组保存后重建 backend/repository 再读一致，AI开关保持关闭，三类CAS冲突均拒绝并保留界面值。
- `agent-config-cli`：真实子进程覆盖 help/status/stores/schema/get（参数与stdin）/preview/apply、失败stale版本、非法JSON/缺少JSON/未知命令/未知选项、缺失连接文件；apply同requestId重复返回同结果且仅写一次；损坏连接文件内容与token不回显。
- `agent-interface`：原8项基线保留并扩展，标准MCP Client列出14工具，apply注解为 `readOnlyHint:false`/`destructiveHint:true`，config schema/get/preview/apply端到端；preview不触发execute，apply仅执行一次。

静态/构建：`tsc -p config/tsconfig.electron.json` exit 0（首次2个 `Record` 索引签名错误见 `typecheck-electron-task2.log`，修复后通过）；`vue-tsc --noEmit` exit 0；改动文件 ESLint exit 0；Prettier check exit 0；`node scripts/check-boundaries.mjs` exit 0；`npm run build:desktop` exit 0，生成 `dist-electron/lingtu-mcp.cjs`/`lingtu-cli.cjs`。未运行全量 `npm run check`、`test:desktop`、安装包或真实应用重启。

限制：验证只用临时目录与本地夹具；未做真实账号/店铺配置写入、真实模型调用、买家发送、MCP宿主实际配置界面、安装器资源落盘或云端CI。安装版 `resources/ai-interface` 仅更新打包白名单，需打包验收。最终提交、重启与集成由 Codex 负责。

# 客户端与独立服务端验证

## 2026-11-19：AI训练场迁入知识库（1.0.69，隔离 worktree）

范围：知识库商品 tab 右侧训练 tab、当前店铺分页商品选择、商品行预选、知识库店铺租约与迟到回复/商品列表隔离、旧 `?panel=training/sim` 和 ShopOpsPanel/店铺设置入口兼容。未改共享 runtime/backend、发送审批、模型请求参数、vendor 或真实数据。

RED：先执行 `npx vitest run tests/knowledge-training.test.ts tests/configuration-navigation.test.ts tests/training-legacy-route.test.ts tests/shop-setup.test.ts tests/knowledge-window.test.ts`，exit 1，5 文件 13 失败/12 通过，失败断言均落在迁移行为。

GREEN：新增 `tests/knowledge-training.test.ts` 7/7；相关既有 11 文件 131/131；`npm run typecheck` exit 0；改动 ESLint 与 Prettier check 通过；`npm run build` exit 0（仅既有依赖注释/chunk 警告）。一次 12 文件合并运行遇到 Vitest 临时目录 `EBUSY` unhandled error，拆分后两条命令均 exit 0，未将该次异常计为通过。未跑全量 check/desktop、打包、真实店铺/模型/买家，也未提交/推送/部署。版本冲突：开工时主树 1.0.68，任务中先由 `be1755c` 到 1.0.69、后由 `accbcc3` 到 1.0.70；本分支按指定保留 1.0.69，现低于主树，整合前须处理。详细设计、HANDOFF 与验收范围见 `docs/superpowers/plans/2026-11-19-training-knowledge.md`。

## 2026-11-19：关键词双栏/开关/失焦自动保存（1.0.69，局部验证）

范围：仅验证本次隔离工作树中的接待关键词设置、自动保存竞态、关键词开关持久化/运行时过滤，以及受影响的店铺向导与复用向导。未改店铺/账号/Key/AI 开关/发送审批，未连接真实平台或发送消息。

- `npx vitest run tests/reception-keyword-autosave-races.test.ts tests/reception-keyword-settings.test.ts tests/shop-setup-wizard.test.ts tests/shop-setup-reuse-wizard.test.ts tests/shop-ops-panel.test.ts --maxWorkers=1 --no-file-parallelism`：5 文件 **59 项通过**，exit 0。覆盖双栏/3 行等高、无三个保存按钮、失焦保存与未修改不保存、`ElMessage('保存成功')` 仅在成功且租约有效后出现、失败保留草稿、开关即时保存且原文保留、保存中再次失焦的最新草稿排队、快速关/开与自定义/继承的最终状态、切店/卸载迟到结果、全局与客服接管 CAS 基线重挂保留、复用模式仍延后保存。
- `tests/reception-keyword-settings.test.ts` 另用真实 `createBackend` + `ReplyEngine` 验证 `resolveKeywordSafety` 注入点：关闭后继承全局/卖家接管匹配为空，但 ConfigStore 原始关键词仍保留；本店自定义 handoff 关键词在全局开关关闭时仍优先生效。
- `npx vue-tsc --noEmit`、`npx tsc -p config/tsconfig.electron.json --noEmit`：exit 0。
- 改动文件 `npx eslint --config config/eslint.config.mjs ...`：exit 0；Prettier check 全部通过。
- `node scripts/check-boundaries.mjs`：模块依赖方向与组件环境 API 检查通过。
- `npm run check:vendor`：vendor 80 文件、server 97 文件完整性通过，exit 0。
- `npm run build`：renderer + Electron 构建 exit 0；保留既有 Zod 滚动注释和主包 >500kB 警告。

未运行全量 `npm run check`、全量桌面套件、受真实 Electron 启动/重启验收、截图对比、安装包/发布/部署；未启动或结束任何现有应用进程，未访问真实业务数据/凭据。开关跨进程恢复由原子 JSON 存储单测和初始化组合覆盖，仍需主管在主目录正常重启后目视确认。

## 2026-11-18：主干整合验收（源码 1.0.68，设备授权注册回跳；已合入 main 并实际启动）

范围与保留：`07a2ac6` + `a28750d` 真实两父 merge `b3a5f69`；只重放 redirect 网页补丁（`server/patches.json` 新增 3 键、2 键追加 hunks）、3 个新增自有 auth suite、`admin-login-hint.test.tsx` 更新、`server/source-files.json`（94→97，全部 hash 匹配）与 `server/PROVENANCE.md`；`server/scripts/verify.ts` 仅追加 3 份 suite 与 3 个实际改动 lint 输入（CI 3 suite 接线）。原 95 hunks / 94 条旧 manifest 条目 0 丢失；`package.json`/`package-lock.json` 仅 1.0.67→1.0.68，无依赖变化；`src`/`electron`/`vendor`/`.github`/Go 零差异。

实际执行（真实退出码与计数）：server 4 目标 suite **4 文件 9 项通过**、既有 `auth-redirect.test.ts` **6 项通过**；`prepare.mjs` exit 0、`preparation.test.mjs` **2/2**（upstream `48a6c87`）；网页 typecheck（先跑生成路由）、变更范围 oxlint、oxfmt、网页 build 全部 **exit 0**；根目录独立 **5 文件 15 项通过**；隔离 `07a2ac6` baseline 先跑 **8 项失败 / 7 项通过**；根桌面 build **exit 0**、server-tools TypeScript **exit 0**；`check:vendor` 80/97、`git diff --check` exit 0。E 缓存 5 个生成文件与 C 源逐字节一致。

CI（均 exact `121fffbfd4e2062cf80b71fcfabc670496618f21`，success）：desktop `44335250367`——175 文件/1366 单元、上游 242、native 94、知识 18+7、packaged 10 项通过；server `44335249564`——13 文件 72 网页测试、11 个 verify 步骤全 0、隔离 SQLite/MySQL/PostgreSQL 通过。证据由同 run 下载核对，未发布 Release、未部署。

提交与历史：auth merge `b3a5f69`（父 `07a2ac6` + `a28750d`）；5 个已证明覆盖的 ref 以 `-s ours` 登记为 `121fffb`，tree 与 auth merge 相同（`5f46ae2c…`）；全部 named 本地/远端分支均为祖先；5 个未吸收 `codex/snapshots` 为已审计备份（无独有完成代码）；87 个原 dirty 文件 hash 不变、3 份 stash、30 个工作树保留；功能整合时 `main`/`origin/main` 指向 `121fffb`；最终主干另含同批文档回执，相对该 CI/build 源码基线仅四份文档变化。

启动与边界：主目录源码 build 0 并实际打开 1.0.68（PID 18076，原 profile、2 店、AI 关闭、店铺页未开、无 debug flags/安全弹窗）。旧 1.0.67 Alt+F4 后窗口消失但后台未退，按路径只结束已知旧进程，不记为正常退出。未新增实店消息、未做真实账号注册/设备确认 E2E、未部署、未发布 Release；尺码结构化模块（2 项 RED 未完成）与视觉独立配置（仅设计）未作为功能交付。

## 2026-11-18：1.0.67 最终整合（1c221df + 00a7ec6；云验收与正常启动通过，main 已整合）

范围：仅 `ShopOpsPanel` 欢迎成功分支消费 `save-welcome` 经 `welcomeSettingSchema` 校验的权威 `result.data`，更新本欢迎 baseline/cache/版本，并写入现有按 workspace/store 隔离的 scoped draft-cache（只覆盖该店欢迎权威记录，供嵌入区卸载重建回读）；不写回共享 snapshot，不 reload 其他字段，不改共享 runtime/backend/CAS。保存期间新输入保留；确认版本高于迟到快照时不误报冲突，真正更高版本仍冲突/阻止覆盖。

来源与保留：1.0.66 实店验收代码 `1c221df` + `origin/main` `00a7ec6`（PR39 商品主图采集修复），保留双方代码。`electron/platform-product-dom.ts`、`tests/platform-product-dom.test.ts` 与 00a7ec6 逐字节相同；hook/reply-engine/shop-window/DOM 发送/授权/monitor 源码与 1c221df 逐字节相同；package.json/package-lock.json 统一 1.0.67。逐文件哈希见 `artifacts/pdd-1067-integration-20261118/source-equivalence.json`。

首次云 CI 失败与局部修复：`44299800997`（head `080392d`）桌面验收 `93/94`，唯一失败 `business:welcome-timing-settings`；失败日志 `artifacts/pdd-1067-integration-20261118/logs/ci-080392d-complete.log`（`[smoke] fail business:welcome-timing-settings`、`桌面验收：93/94 通过`、exit 1）。仅按该失败局部修复欢迎保存回执并新增 `tests/shop-ops-welcome-receipt.test.ts`；未改共享 runtime/backend/CAS、PDD 发送/授权/hook/collector、CI 脚本或原生断言。修复后本机定向/native 复验通过，推送 `fb9bcb28acbe56f13c7e2c1b96f04e3f80e02427` 后云端全量（含 `94/94` 桌面）通过。

本机有界验证：最终 7 用例在 0803 baseline RED 5 fail / 2 pass，修复后 GREEN 7/7；合并前 `platform-product-dom` + `pdd-product-source` 31/31；合并后 7 文件 92/92；root 独立 43/43（4 文件）及完整 native 94/94；typecheck、改动 ESLint/边界/Prettier、check:vendor（runtime 80 / server 94）、完整 build 均 exit 0；真实 Electron 五项 5/5（`dom-send:pdd-product-source`、`v15-real-middle-row`、`wrong-buyer-no-send`、`no-echo-no-retry`、`pdd-background-raf`），使用临时 userData、合成 data: HTML/Vuex 与离线夹具，无真实店铺、网络、模型或买家发送。本机未重复跑无变化全量；云端同次全量已通过。

最终云验收：[44306942021](https://github.com/907609732/LTTLT-AI-Customer-Service/actions/runs/44306942021) 对 commit `fb9bcb28acbe56f13c7e2c1b96f04e3f80e02427` 成功；Unit `175` 文件/`1366` 测试、上游 `242/242`、native `94/94`、knowledge manager `18`/ingestion `7`、packaged `10` 项均通过；installer/ZIP/manifest 三项 SHA256 匹配，manifest version/sourceCommit/workflow 精确；解压版 package-smoke exit 0；ASAR 的 hook/reply-engine/shop-window 与当前源码及 1c221df 已验收源逐字节相同，`main.cjs` 含 PR39 三个 ASCII 标记。

启动验收（实测，2026-11-18 20:59:14）：从 `release/ci-fb9bcb2/unpacked/LingtuAI.exe` 启动，PID `115308`，`diagnosticFlags=false`，界面版本 `1.0.67`；原 profile `yunduo-ui-restored`，`configuredStores=2` 全部保留，目标店（米配匠）`targetStoreConnected=true`，A/B 历史画面 `buyersAandBHistoryVisible=true`，两店 `aiBothOff=true`；旧 1.0.66 `old66ClosedNormally=true` 且 `oldDiagnosticListeners=0`。启动时的 Windows 网络安全弹窗已由用户手动关闭，Codex 复核 `windowsNetworkPermissionPrompt=closed-by-user-and-visually-confirmed`、`windowUsable=true`、`targetStoreConnected=true`、A/B 历史与历史商品卡可见、`targetAiOff=true`、`diagnosticListeners=0`、`buyerMessagesSentThisCheck=0`，第二家店铺窗口未打开。启动证据 `artifacts/pdd-1067-integration-20261118/codex-normal-startup.json`，关闭后复核 `codex-post-firewall-final.json`。

状态边界：1.0.66 实店用户已确认 A/B/A 与 3 个不同商品，6 条 app candidates 均 sent，trace/card/source title 一致，native 自身回复唯一、另一买家 0；A→B 19:42:26.294、B→A 19:43:54.994，3 个不同商品短哈希 9B3213594CBA/FD05E46B5441/F8A9D9BEF823。最后一次 A 实际是第三件，不能写成原商品回切；.66 三轮实店归属复核通过并已正常启动。**1.0.67 没有新增买家发送**，实店证据仍只对应 .66。

main 整合回执（本次）：本分支已快进并入 `main` 并推送，`main` 最终提交即本轮文档回执提交；打包与云验收代码固定为 `fb9bcb28acbe56f13c7e2c1b96f04e3f80e02427`，其后仅 `docs/HANDOFF.md`、`docs/VALIDATION.md` 两份文档跟进，产品源码与该 SHA 逐字节相同，故不重新打包、不升版本（仍 1.0.67）。Windows 网络安全弹窗已由用户手动处理并经 Codex 画面复核通过，启动验收无剩余待办。日志与报告在 ignored `artifacts/pdd-1067-integration-20261118/`。

## 2026-11-18：PDD 新商品卡来源修复（1.0.66 / hook v15，Codex 独立预审可进入 CI；实店新卡待测）

**结论先行：离线 GREEN 只证明合成输入下的字段提取、队列/认领/事件/上下文透传和同 UID/同 msgId 归属。** 实店验收侧后续报告 1.0.65 A/B 真实收发通过，已覆盖下方 1.0.65 诊断节的旧未通过状态；本隔离树未访问现场、Inspector、正式用户数据或旧工作树，不能独立复述送达。新商品卡在实店到达、进入正确候选并显示仍待实测；当前纯文字 turn 的 product 为空是 expected unknown，不能用历史卡补成当前咨询。

范围：`vendor/lingtu-runtime/desk-v1/src/injections/pdd-web-hook.js`（v15）只增加有界 `productOf` 和统一透传，新增 native `tests/pdd-product-source.test.ts`；`electron/dom-send-checks.ts` 增加真实 `ShopWindowManager` + 真实 hook 的合成商品来源检查。未改发送适配器、授权、节奏、窗口、知识业务、平台配置、`panelMatchesUid`、`reviewHistory`、`sellerEcho` 或批准/新消息作废逻辑。

RED（先失败，使用未修改 v14）：

- `logs/red-targeted-v14-final.log`（exit 1）：9 项中 6 失败、3 通过。失败直接落在新路径空商品、A/B 归属、DOM 同 ID 和 event `goodsId`；type41/type0 显式字段、legacy 顶层字符串优先、历史卡+新文字不回填和角色冲突负例仍通过。更早两次夹具自检失败日志 `red-targeted-v14.log`、`red-targeted-v14-attempt2.log` 保留，不计为行为 RED。
- Codex 独立边界预审 `artifacts/pdd-product-fix-20261118/codex-boundaries.test.ts` + `logs/codex-boundaries-red.log`（exit 1）：6 例中 5 失败，覆盖跨来源 ID/标题拼接、旧标题残留、同占位正文新卡被吞、type41 info-only 丢失。Codex 后续补普通 legacy 文字去重反例后共 7 例；这些均纳入正式 21 项测试。
- 新增 native 检查在最终构建后的 Electron 上 2/2 通过；没有把首次旧 hook 的 native 运行伪称为 RED。

GREEN（当前文件）：

- `logs/green-product-source.log`：`tests/pdd-product-source.test.ts` 21/21，exit 0。覆盖 type41/type0 正例、来源原子配对、info-only store、新 ID 清旧标题、title-only 不拼旧 ID、同占位正文不同 native 卡、普通 legacy 文字仍去重、顶层 legacy 优先、store/WS 入队、`popPending` claim、release/discard、`drainEvents`、`goodsContext`、A/B 不同商品交替、B 先于 A claim、后续同 UID 新卡替换、纯文字保留同 row 绑定、DOM 同 UID 同 native msgId 归属、外 UID/未知 ID/角色冲突不借商品、历史卡+新文字不回填、旧卡去重不污染、畸形/非数字/错误 type/泛文本不推断。
- `logs/green-targeted-13files.log`：13 文件 189 项通过，exit 0；包含原 PDD 归属/面板/定位、DOM 发送适配器、发送协调、review-engine/review-console、回复监控以及 operation-pdd-native/provider。
- `logs/native-product-and-middle-final.log`：真实 Electron `dom-send:pdd-product-source` + `dom-send:v15-real-middle-row` 2/2 通过，报告 `artifacts/desktop-selected-1795000022298/report.json`。商品检查使用真实 `ShopWindowManager`、独立 partitionNamespace、真实 hook/adapter 和 data: HTML 合成 Vuex（info-only type41）；无真实店铺、网络或模型。
- `logs/typecheck-final.log`、`logs/lint-final.log`、`logs/format-check-final.log`、`logs/check-vendor.log`：均 exit 0。格式检查首轮失败日志 `logs/format-check-targeted.log` 保留（测试文件待格式化，exit 1）；仅执行 Prettier 后复跑通过，未改业务断言。
- `logs/upstream.log`：上游 242/242，exit 0。`logs/build-final.log`：renderer + desktop 构建通过，exit 0；仅保留既有 chunk 大小警告。
- `logs/codex-boundaries-green.log`：Codex 独立 7/7 通过。
- `source-files.json` 中 hook 实际 sha256 为 `39cada660756f6e85703102c6c0fd8eebe289210ceb5571552781ff23b827af1`，保留 `upstreamGitBlob/upstreamSha256`；`npm run check:vendor` runtime 80 / server 94 通过。完整日志与 diff 见 ignored `artifacts/pdd-product-fix-20261118/`。

**未验证 / 不得冒充**：未访问实店进程 91888、未操作 Inspector、真实店铺/买家、AI 开关、队列、模型或发送；未打包、commit、push、发布。未运行全量 `npm run check` 或全量 `npm run test:desktop`；新商品卡实店行为、真实 A/B 商品隔离和送达仍需 实店独立验收（CI 由 Codex 安排）。本修复的保证范围仅限：受支持的 Store/DOM/有正文 WS 通道中，新显式 type0/41 卡透传商品；info-only WS 仍不支持，需同 nativeId 的 Store/DOM 承接；仅有 ID 但正文与同源标题都为空的卡仍 unknown/不入队。若只有历史 schema、没有 baseline 之后的新卡，不能承诺实店商品来源通过。

**历史状态标注**：本节“实店新卡待测”的历史待测状态已被上方 1.0.67 节的实店记录覆盖（.66 实店 A/B/A 三件不同商品、6 条 candidates 均 sent）；本节只保留当时的离线 RED/GREEN 与未验证边界，不回改实店结论。

## 2026-11-18：PDD 发送诊断修复（1.0.65 / hook v14，待 Codex 独立验收）

**结论先行：1.0.64 的 A/B 实店发送验收未通过，本节不把离线测试、headless 或本地 Electron 检查写成实店已修复。** 已证事实：

- 真实 B 在平台自带机器人回复后从 `todayChatFilter` 待回复分组消失；`conversationsOf` 在 getter 分组已有其它 A 时提前返回，`conversationFor(B)` 为 null，即使 `currentUserInfo`、原始 `state.chatList/todayChatList/searchChatList` 有 B 且 `middlePanel_list_*` native msgID 正确。旧树证据 `artifacts/pdd-send-B-diagnosis-20261118/progress.md`、`probe-b-output.json`、`rows-audit.json`。
- A/B 底层发送均返回 `input_busy`；17:15 的 B 候选哈希与草稿哈希相同、`sends=0`、无 app 卖家回显。真实环境同时存在全屏 leave 弹窗覆盖发送按钮，但当时 detail 未落日志，无法回溯成 `send_button_obscured` 的唯一历史证明，不武断归因。平台自带机器人回复不是本软件送达。
- 现场探针：PDD 子视图 `backgroundThrottlingLive=true`、`document.hidden=true`、rAF 输给 1000ms timeout（1119ms）；受控实验仅对 wc2 临时 `setBackgroundThrottling(false)` 后 rAF 8ms 完成，finally 恢复 true、`restoreOk=true`、草稿哈希不变、A/B 仍 failed/handoff、无发送。该实验只证明后台 rAF 可恢复，不证明它是 16:57/17:15 的唯一根因，也未证明清掉 overlay。

本轮三项修复与验证：

1. **hook v14 精确 UID fallback**：`conversationFor` 先原样走 `conversationsOf`；仅目标 UID 缺失时只读扫描 `state.todayChatList/chatList/searchChatList`。同 UID 多份候选的 latestMessageId **冲突**（含一份有 ID、一份无 ID）返回 null；若单份或所有候选都没有 ID，`conversationFor` 不会仅因“缺失”直接返回 null，而由后续 current/listed 最新 ID、已知行 ID 与 DOM/Vuex role 校验决定是否 fail closed。无冲突时按 `convMarked` → 原始列表顺序选择。fallback 不扩大 `scanStore`/`conversationsOf` 的采集范围，但补到 `listed` 并全部通过归属验证后，当前目标的 DOM 采集/pending 可以恢复；不是“所有采集范围完全不受影响”。`panelMatchesUid` 的 current/listed latestID、行 ID、DOM/Vuex role 检查全部保留；同 latestID 也不跳过。`currentUserInfo` 不单独作为归属证据。
2. **发送 detail 安全分类**：reply-engine 在 `reply:review-result` 与发送失败 `reply:failed` 发 event 前，用 exact allowlist 过滤 detail；未知/任意原文只传固定 `unclassified`。ReviewConsole 再做同样的 20 项 allowlist 边界防御，日志只在既有失败行追加 `发送分类: <code>`，不持久化错误原文、买家文本、Key、URL 或 HTTP body。reason、候选状态、授权、点击次数与不重发语义不变。
3. **PDD 后台节流**：`shop-window.js` 只对 `pdd-web` WebContentsView 设 `backgroundThrottling:false`；其它平台不传该键，保留默认 true。未加全局 CLI flag，不改 style/opacity/弹窗/发送 guard。

RED/GREEN 证据（全部为隔离合成数据，不含真实客户 ID）：

- `logs/red-v13-before-fix.log`（exit 1）：原 hook v13 上 B 的 getter-only-A 用例 `known=false`；原 review-console/engine 日志无安全分类。
- `logs/green-engine-sanitized-v14.log` 与 `logs/green-targeted-9files.log`（exit 0）：9 文件 106 项通过，其中 hook 17 项、review-engine 14 项、review-console 23 项，另含 PDD 归属/面板/定位、DOM 适配器、协调器与发送授权。
- `logs/red-background-throttling-true.log`：早期仅镜像字段断言失败，**不作为行为 RED**。`logs/green-background-throttling-false-failed-attempt.txt`：`show:false` 从未显示的 host 上 false 仍 timeout 1016ms，是失败尝试，**不能称 GREEN**。该次原始完整 log 后来被同路径新形态运行覆盖，因此保留终端实际输出摘录并明确标注“非重跑”；`logs/green-background-raf-covered-old-shape.log` 是后续 old-shape 通过记录，不能倒推首次尝试成功。
- `logs/red-background-raf-covered-original-true.log`（exit 1，早期有效行为 RED）：真实 `ShopWindowManager` 合成视图、覆盖窗模拟后台，原 PDD true 时 rAF `timeout` 1775ms。其后按复核建议将 host 偏好改为与 `windows.ts` 一致（`backgroundThrottling:false`）、简化非 PDD 负对照并在断言前输出脱敏测量值，使用 `logs/red-background-raf-final-original-true.log` 重跑：`hostVisible=true, hostThrottling=false, pddThrottling=true, otherThrottling=true`，原 PDD true rAF `timeout` 1829ms、`hidden=true`。
- `logs/green-background-raf-final.log`（exit 0，2/2）：PDD 视图 `backgroundThrottling=false`，`hostVisible=true`、`hostThrottling=false`、`pddThrottling=false`、`otherThrottling=true`；后台 rAF 在 0ms 胜出、`document.hidden=false`（构造时关闭节流可使 PageVisibility 变 visible，符合复核意见），非 PDD 只断言属性默认 true。同窗 frame 会联动，不再把非 PDD 的 rAF/timeout 当独立行为对照。报告见 `logs/desktop-selected-final-report.json`，同一组脱敏测量值已写入控制台日志。

静态与完整性：`npm run typecheck`、`npm run check:vendor`（runtime 80 / server 94）、`npm run test:upstream`（242/242）、`npm run build` 均 exit 0；版本统一 1.0.65，`source-files.json` 更新 hook/reply-engine/shop-window 三个实际 SHA 并保留 upstream。详细日志、diff 与权限范围见 ignored `artifacts/pdd-send-fix-20261118/worker-report.md`。

**未验证 / 不得冒充**：未操作实店、Inspector、平台消息、用户数据或 AI 开关；未发送、未重启、未打包、未提交/推送。新 hook 在真实 A/B 的 UID/role 归属、真实覆盖弹窗期间的 hit/回显、A/B 实际送达、后台节流对真实 leave 过渡的效果仍待 Codex 独立复核与实店验收。本机 headless 退出码和 final 事件只代表实现任务，不替代 Codex 验收。

## 2026-11-18：1.0.62 实店基线失败与 PDD 真实消息行投影（1.0.64 / hook v13）

**结论先行：1.0.62 实店基线未通过，1.0.64 仍待 Codex 独立复核与实店新消息/商品/发送验收。本节不把离线红绿或只读采样表述为实店已修复。**

实店只读复核（冻结 1.0.62 树，原 userData，PID 97928 保留；临时 node inspector 49431/49432 由 Codex 启动，本轮只读复用）：绑定目标店 wcId=2，A（buyerHash `3FCC038EE043`）、B（buyerHash `7D12F84224DF`）均 `known:false`，首个 false 为 `dom_text_not_in_known_texts`（pdd-web-hook.js:952）。`BUBBLE_SEL` 的 56 个命中全部在左侧 `.chat-item-box[data-random]`，可见 5 个是联系人预览，0 个在中间 `middlePanel_list_*` 行；真实消息行内部没有 `p.chat-message-content`。旧的“右侧残留旧气泡/面板未切完”归因撤销。

同店最后只读结构采样（同 wcId=2，当前 UID B，不切会话、不发送、不调用模型）：19 条 `LI#middlePanel_list_<msgId>.clearfix.onemsg` 与 `currentUserInfo.messageList` 19 条按 msgId 一一对应；`DIV.merchantMessage` 在 19 行全部存在，是包裹层而非卖家标记；方向为 `DIV.cs-item`（`from.role=mall_cs`）与 `DIV.buyer-item`（`from.role=user`）；正文/卡片叶子含 `DIV.floor_item.text`、`P.msg-content-box`、`.good-name`、`.good-price`、`.title`、`.content`、`img`，装饰含 `P.message-time`、昵称、`robot-text`、`menu_item`、`.btn`。原始长度/hash 证据：ignored `artifacts/pdd-live-fix-20261118/raw/middle-roles.json`、`middle-tree.json`、`middle-roles.mjs`、`middle-tree.mjs`。

RED（先失败）：新增 `tests/pdd-middle-panel-projection.test.ts`，用真实结构合成夹具（左侧多买家预览+隐藏缓存；中间 ID 行 + cs-item/buyer-item + msg-content-box），不含客户原文。对未修改的 hook 运行：

```text
node node_modules/vitest/vitest.mjs run tests/pdd-middle-panel-projection.test.ts --reporter=basic
→ 1 failed | 2 passed (3)，exit 1
→ “中间消息行按 ID/正文归属当前买家时 known=true…” expected false to be true
```

失败原因与实店一致：`panelMatchesUid` 把左侧预览文本当成气泡，`known=false`；旧 `merchantMessage` 判定会把买卖双方都当卖家。

GREEN（最小修正后）：hook 升至 v13，`messageRows()/rowMessageId()/rowDomRole()/rowRole()/rowText()/rowContent()` 统一真实行投影，`BUBBLE_SEL` 删除；`panelMatchesUid`/`scanBubbles`/`reviewHistory`/`sellerEchoCount+waitForEcho`/`prepareNativeTextSend`/`confirmNativeTextSend` 同口径。有 ID 行按 `middlePanel_list_<msgId>` 归属，角色只认同一 msgId 的 Vuex `from.role`（`merchantMessage` 是所有行的公共包裹层，不作卖家证据）；正文优先用同一 ID 的 Vuex 普通文本，图片/视频 URL 与 JSON 卡片载荷不写进正文，退回已核实正文节点；无 ID 历史 `.chatMessage` 行保留严格文本兜底；未知方向的行令 `reviewHistory` 整体 `known:false`（reason `role_unconfirmed`），不静默忽略；真实行 ID 区分同文新消息。首轮 GREEN 后按独立复核意见做了收敛：`reviewHistory` 对任一可见但角色无法证明的行整体 `known:false`（不再静默忽略），正文优先同一 ID 的权威普通文本并排除隐藏/菜单/价格/按钮，`sellerEchoCount` 同时要求三路身份与 `panelMatchesUid` 归属（其他买家的 cs-item 同文行不能提前确认），DOM 行复用原生 msgId 与 store/WS 去重同身份，`knownMessageIndex` 时间口径与 `normalizeNode` 的 ts/time/create_time 一致。新增回归 10 项：真实结构归属、混合 ID、未知角色、已知+新未知、装饰文本指纹、预览/买家/旧卖家同文、B 会话同文回显拒绝、Vuex 角色晚到等待、隐藏菜单、原生 ID 去重。定向单 worker（`--poolOptions.threads.singleThread`）12 文件/162 项通过，exit 0：pdd-middle-panel-projection 10、pdd-panel-ownership 6、pdd-conversation-attribution 9、pdd-conversation-focus 3、dom-text-adapter 17、platform-write-coordinator 5、review-engine 11、review-console 22、reply-monitor 12、send-mode-authorizations 12、operation-pdd-native 19、operation-pdd-provider 36（含原 15 项 PDD 断言与发送/取消/单次点击/人工草稿/未知方向负例，未删断言、未加特殊 case）。格式化后复跑通过。

独立复核提出的 P1 已用同一合成夹具做旧路径/新路径对照（ignored `artifacts/pdd-live-fix-20261118/logs/red-before-review-fixes.log`，退出 0）：旧路径“已有已知+新未知”返回 `known:true` 且只含已知行，新路径 `known:false/role_unconfirmed`；旧路径其他买家 cs-item 同文可确认回显 `ok:true`，新路径 `send_unconfirmed`；旧路径隐藏 `floor_item` 文本进入正文 `question copy`，新路径仅 `question`。该对照通过回退当前修复生成旧路径，不冒充 f998d9a7 原始 SHA 的实店/事件证据；原始 v12 首轮 RED 记录仍以 `logs/deepseek-red-captured.log` 为准。

静态与完整性：`npm run typecheck` exit 0；变更 TS `tests/pdd-middle-panel-projection.test.ts` ESLint exit 0；Prettier `--check` exit 0（先 `--write` 仅格式化该新测试）；`node scripts/check-boundaries.mjs` 通过；`node scripts/check-vendor.mjs` runtime 80/server 94 通过（hook 实际 sha256 `e098b4e1…` 已写入 source-files.json，upstreamGitBlob/upstreamSha256 保留）。上游 `node --test vendor/lingtu-runtime/tests/*.test.mjs vendor/lingtu-runtime/desk-v1/test/*.test.js` 242/242 通过、exit 0；`npm run build`（vite + build:desktop）exit 0。

未验证：真实网页新消息、真实商品上下文、真实发送/回显；未重启实店、未注入新 hook、未调用模型、未改 AI 模式、未转接、未发送。1.0.62 的既有 CI/产物回执只对应旧基线，不覆盖 v13/1.0.64；标准 CI 由 Codex 决定。本地提交已完成（分支 `codex/pdd-live-fix-20261118`，父 `c11bd6b`），未推送/发布/部署；确切提交号见 ignored worker-report。

CI 44267374589 首次桌面 83/91：8 项失败均在离线 `electron/dom-send-checks.ts`，原因是旧夹具没有真实 `middlePanel_list_`/Vuex，也未声明 `.chatMessage` 消息区边界，v13 legacy 兜底因此读到 0 行、`reviewHistory known:false`。这是夹具假阴性，不是产品回归；hook 保持 v13 未改。修正仅为夹具：两处消息容器补 `.chatMessage` 边界（保留全部整段/逐字/改写/新消息/切买家/无 echo/单次点击断言），并新增 `dom-send:v13-real-middle-row` 真实结构正例（`middlePanel_list_` 行 + 同 UID Vuex 角色 + 点击后新增 seller 行/角色）。本机仅运行相关原生：8 项+新正例 9/9、全部 dom-\* 18/18，退出 0；typecheck、变更 TS ESLint/Prettier、build:desktop 通过；未跑本机全量，云端由 Codex 复核后重跑。诊断见 ignored `artifacts/pdd-live-fix-20261118/fixture-diagnosis.md`。

## 2026-11-18：1.0.62 最终组合、云端/同次产物与正常主目录验收

在已验收 cbd1d89 / 1.0.61 上合并 bc6a863（父 aaef4df）的回复监控会话视图。DeepSeek 使用 artifacts/integration-pdd-20261118/monitor-input 的 21 文件原始快照在隔离树执行；实现阶段未操作正式 userData、业务、密钥或运行进程。Codex 后续正常更新/重启主目录的实际结果如下。版本 1.0.62。

- 定向 Vitest（`--maxWorkers=1 --minWorkers=1`）15 文件/129 项通过，退出 0：review-engine 11（原 10 项发送门 + 新增 goodsTitle 1）、review-console 22、dom-text-adapter 17、reply-monitor 12、reply-monitor-conversation 7、reply-monitor-window 3、reply-monitor-developer 2、两个 PDD hook 15、welcome 系列 23、send-mode-authorizations 12、platform-write-coordinator 5。日志 `artifacts/integration-pdd-20261118/logs/monitor-merge-vitest.log`。
- 合并冲突仅 HANDOFF/package/package-lock：HANDOFF 保留 1.0.61、1.0.60 与主目录监控历史，新增 1.0.62 状态；package/lock 取 1.0.61 后统一递增 1.0.62，依赖不变。VERSIONING 人工区分主目录 1.0.60 监控副本与已验收 1.0.60 维护整理。
- 三份发送 TS（dom-text-adapter、send-mode-authorizations、welcome-delay）与 cbd1d89 blob 逐字节一致；主目录 11 个监控单方文件与 bc6a863 快照 SHA256 一致；source-files 同时保留 hook v12 的 `98d5b9c5...` 与 reply-engine 监控的 `1337b47c...`，PROVENANCE 两边记录并存。
- typecheck、变更 TS/Vue ESLint/Prettier、`node scripts/check-boundaries.mjs`、`node scripts/check-vendor.mjs`（runtime 80 / server 94）、上游 242/242、`npm run build` 均退出 0。日志在 `logs/monitor-merge-*.log`。
- 原生仅 `reply-monitor:compact-window,business:developer-console`：2/2 通过，报告 `artifacts/desktop-selected-1794981028351/report.json`；临时 userData，未真实店铺。未发现独立监控会话原生脚本，会话投影由 reply-monitor-conversation 及组件测试覆盖。
- 本机只运行受影响检查，完整 check/test:desktop 由标准 CI 执行；1.0.61 产物不覆盖新增监控，最终证据使用 1.0.62 的同次提交/产物。

Codex 最终回执：源码 28b0103 同时保留 cbd1d89 与 bc6a863 父历史、原始 PDD aaef4df。独立定向 15 文件/129 项退出 0，日志 codex-final-1062-targeted.log；独立保留核对见 codex-final-retention.json，63 个已删除项未复活，知识库目录与整理版相同。只读复核无确证 P1/P2。

[CI 44247222353](https://github.com/907609732/LTTLT-AI-Customer-Service/actions/runs/44247222353) 对精确提交 28b0103 首次成功：完整源码 172 文件/1311 项、上游 242 项、类型/静态/格式/边界/来源、构建，真实 Electron 桌面 91/91，知识库与来源学习，以及 NSIS/ZIP 和真实打包程序 10 项全部通过。日志 ci-1062-final.log，报告 cloud-1062-evidence/。安装器、ZIP、RELEASE-MANIFEST 的三份 SHA256 均匹配；清单 version=1.0.62、sourceCommit=28b0103cd1bfa83e3ae0b4990f442c11d97bd847。

同一下载 ZIP 位于 release/ci-28b0103，首次本机打包程序 10 项退出 0：ASAR 9124 成员、解析 8 部分。日志 local-packaged-1062.log 与 local-packaged-1062-report.json。未修改测试、超时或图形参数促成通过。

主目录正常关闭旧实例、快进并构建后打开；2026-11-18 14:07:09 实测 PID 117784，appPath 为原 client 目录、版本 1.0.62、可见 UI v1.0.62，userData 仍为 C:\Users\90760\AppData\Roaming\yunduo-ui-restored。临时回环 inspector 16326 已关闭；source-runtime-1062.json、inspector-1062-closed.json 和 main-build-1062.log 为回执。两份无关视觉模型文档原 SHA256 不变且保持未跟踪。文档回执提交仅更新三份非打包文档，不改已验收产品源码。

先前 1.0.61 CI 44243394560 首次因既有 knowledge-model-learning 的单项 5000ms 超时失败（170/171 文件、1295/1296 项通过），无错误断言；该测试与相关实现相对已通过 1.0.60 未变。原样定向三次通过后，未改代码/测试/时限，同提交仅重跑失败 job 并全绿，下载哈希及本机同 ZIP 10 项也通过。负载原因仅为推断，保留 ci-first-failed.log 与 ci-timeout-diagnosis/ 原始证据，不把首轮记作通过。最终 1.0.62 使用新增监控后的独立 CI，首次通过。

本次未主动执行真实店铺、付费模型或真实买家发送作为验收，未公开发布 Release 或部署生产；真实 PDD 双买家送达与商品显示仍待实店确认。自动化范围内未发现整合引入的回归。

## 2026-11-18：1.0.60 与 PDD 修复组合阶段（1.0.61 已验收，后续 1.0.62 交付）

隔离树基线 b3ed1b6 / 1.0.60；只使用 artifacts/integration-pdd-20261118/ 的主目录授权快照，未读取或操作主目录运行资料、真实账号/店铺、浏览器或平台。详细证据索引见 artifacts/integration-pdd-20261118/worker-summary.md，完整日志与退出码同目录 logs/。

- 7 个授权文件先按快照原字节迁入，逐一 SHA256 匹配；之后为复核反馈修改 PDD hook、两个 PDD 测试、PROVENANCE、source-files 实际哈希，并按页面基线修正更新 dom-text-adapter.ts；platform-write-coordinator.test.ts 仍与快照逐字节一致。
- 组合前复核两条 PDD 归属遗漏，均以权威 hook + 内存 JSDOM 离线复现。先补负向用例在未修正 v11 上运行：2 文件 12 项中 4 项失败、8 项通过，退出 1，日志 vitest-pdd-red-v11.log；修正为 v12 后同 2 文件 12 项通过，退出 0。无原型字典补 `constructor`/`toString`/`__proto__` 3 项继承属性用例，先在 v12 得 3 项失败（exit 1），改用无原型字典后面板 6 项通过。覆盖晚到 buyer/seller 角色、持续未知不抬高水位、无 ID 混合旧气泡与相同文本的 pending/reviewHistory；原有正例和发送保护断言未改。
- 第三条批准后当前性用真实 StoreWorker/ReviewConsole/SendModeAuthorizations/PlatformWriteCoordinator/configureDomTextAdapter/欢迎门离线复现：无欢迎普通回复批准后等待重新定位时新买家到达，旧 HEAD 发送门仍 prepare=1 并点击，review-engine 1 项失败/8 项通过（exit 1，日志 vitest-approval-red-head-gate.log）。`electron/welcome-delay.ts` 统一发送门为所有批准候选绑定批准时会话指纹并保留到定位/输入/点击，新消息使旧候选失效并结束“正在发送”；修正后 review-engine 9/9，无欢迎稳定回复仍单次点击。
- 缓存回归：真实 gate + 与 local-runtime 等价的 `beginRead`/`welcomeCheckSnapshot` 端口，连续两次无欢迎普通回复；未修正实现第二条 `isCurrent=false` 并误取消，1 failed / 4 passed（exit 1，日志 vitest-welcome-cache-red.log）。每次批准前无条件开启新同步读取后 5/5 通过（exit 0，日志 vitest-welcome-cache-green.log）；补两条普通回复对照，稳定第二条不误取消，已批准后新消息仍取消旧候选。
- 网页先到、归档未同步：真实组合 harness 只向 pageMessages 加新 buyer、不改 snap，未修正 review-engine 1 failed / 9 passed（旧正文 prepare=1，exit 1，page-approval-red-review-engine.log）；adapter 4 failed / 11 passed（页面/指纹变化实际发出，page-approval-red-dom-adapter.log）。发送许可现携带批准 `pageReview` 指纹，sendText 锁内 focus 后用原始 `_callHook('reviewHistory')` 比较；网页未知、uid/page 不符或指纹变化均零 prepare/零点击。
- 异步取消边界：typingInterval=0/50 时，网页复核 await 期间把授权置 false；旧检查只在 interval=0 内，50ms 用例 1 failed / 16 passed（prepare=1，page-approval-cancel-during-read-red.log）。任何 prepare 前共用 current/cancelRequested 后 17/17（green log）。
- 生产失败回调：组合 harness 加入真实 `onDeliveryFailure`；`conversation_not_found` 版本被 worker 转 send_unconfirmed，1 failed / 9 passed（deliveryFailures=[send_unconfirmed]）。页面安全拒绝改为合法 `hook_not_ready` + `throttled:true`，走 release/归还队列，不触发 delivery failure/quality；review-engine 10/10（production-callback-red/green.log），同条消息随后入档可生成新的待批准候选。
- 修正后 dom adapter 17/17、授权 12/12；最终受影响 8 文件 67 项通过（page-approval-callback-combo-final.log）。
- 最终页面/回调修正后原生 12 项发送/导航/监控组再次 12/12 通过，报告 artifacts/desktop-selected-1794978725889/report.json；缓存修正后的 3 项发送检查（1794977726604）和更早全量 12/12、知识 18+2+5 证据保留，本轮未重跑 knowledge 25/15 文件/242 上游。
- 组合定向 Vitest（--maxWorkers=1 --minWorkers=1）15 文件 156 项通过，退出 0：PDD 归属/面板/定位、platform-write-coordinator、dom-text-adapter、review-engine/review-console/send-mode-authorizations/store-send-modes、knowledge-manager/miss-feedback/durable-learning-ui/store-backup、boundaries/configuration-navigation。此前长验证被中止的日志 vitest-targeted-1.log 保留，不计为完成。缓存修正后未重跑这 156 项，只跑直接受影响 8 文件 58 项（welcome/review-engine/send-mode/dom adapter/协调器），退出 0。
- npm run typecheck、7 个自有 TS 文件 ESLint/Prettier、npm run build、node scripts/check-vendor.mjs（runtime 80 / server 94）均退出 0；上游 node --test 242/242 通过，退出 0。
- 原生隔离检查 12/12（artifacts/desktop-selected-1794977290000/report.json）：9 项 PDD DOM 整段/逐字填写、确认、单次点击、取消、错误买家与无回显不重试，旧首页兼容、紧凑回复监控、开发者控制台。知识库主专项 18 项、待学问题 2 项、内嵌学习进度 5 项通过；模型请求为本机模拟/零真实模型，使用临时 userData 与离线夹具。缓存修正后仅补选 3 项发送原生检查（确认基线、单次点击、错误买家不发送），3/3 通过，报告 artifacts/desktop-selected-1794977726604/report.json。
- package.json/package-lock.json 未改（仍 1.0.60），未 commit/push/重启；1.0.61 由 Codex 定版并独立复核。未运行本机全量 check/test:desktop，未做真实平台、真实买家或付费调用；1.0.59 实店双买家验收仍未完成，不声明实店通过。
- 1.0.60 的 63 项删除、product-family/miss 两个知识控制器和 126 项公开返回契约未回退（src 相对 b3ed1b6 无改动，公开契约计数复用 artifacts/maintenance-round2/manager-public-after.json）。

## 2026-11-18：第二轮维护整理（1.0.60）

范围及证据索引见 [维护计划](superpowers/plans/2026-11-18-maintenance-round2.md)、HANDOFF 本轮条目和 artifacts/maintenance-round2/worker-summary.md。本机 DeepSeek 执行与修正文档两轮均退出 0、final.reason.kind=completed，Codex 核对实际文件与原生报告。63 项删除与审查清单精确匹配；现有 TypeScript/Vue 引用分析排除构建和动态入口误报。公开 126 属性及顺序、10 个迁出方法体与保留的生命周期方法均已独立对照；没有新增依赖、IPC 或持久化格式。

- 相关 6 文件/81 项及删除涉及领域 4 文件/27 项通过，合计 10 文件/108 项。首次 Vitest 临时 web 文件 EBUSY、第二次仅 --maxWorkers 导致 min/max 冲突均有原文记录；串行重跑原 81 项通过，未改测试断言。
- Codex 独立核心 2 文件/56 项、原生旧首页/紧凑监控/真实 CMD 3/3 通过；与上项重叠，不相加当新增覆盖数。
- 类型检查、变更文件 ESLint/Prettier、模块边界、构建通过；知识库原生主专项 18 项、待学问题 2 项、内嵌进度 5 项通过。只使用临时数据和本机模拟模型，未触发真实平台/付费模型/买家发送。
- 后置 Knip 6.39.0 的文件候选为空（按明确 entry 排除 preload、MCP、fixture 误报），日志 knip-files-after.json；不等于对全部动态行为的证明。

最终独立分支验收基线 1.0.60 / f89f186，[CI 44148308838](https://github.com/907609732/LTTLT-AI-Customer-Service/actions/runs/44148308838) 全部成功：169 文件/1268 项、原生桌面 91/91、知识库与来源学习、真实打包程序 10 项通过。release/ci-f89f186 的版本/源码清单和三份 SHA256 匹配；同一便携 ZIP 本机首次验收 10 项退出 0（9124 ASAR 成员、解析 8 部分），报告 artifacts/packaged/report.json，日志 artifacts/maintenance-round2/local-packaged.log。最终源码构建后旧首页1/1通过，已目视核对隔离截图 v1.0.60。

尚未合入主目录/远端 main、未重启日常应用：主目录另有 PDD 修复的 1.0.59 实店验收现场，未提交改动与运行实例均保留；当前成果位于 codex/maintenance-cleanup-20261117。用户尚未选择结束该现场时，不把独立验收写成主目录整合成功。未发布 GitHub Release、未部署生产。

## 2026-11-18：1.0.58 最终回归与产物验收

验收基线 fadc03d，详见 [1.0.58-acceptance.md](https://github.com/907609732/LTTLT-AI-Customer-Service/blob/494637d006b7504e668845d500ad26b88e5ad126/docs/1.0.58-acceptance.md)。本机 DeepSeek 执行并提交退出 0/completed 证据，Codex 独立复核代码、报告和实际应用。[CI 44137539038](https://github.com/907609732/LTTLT-AI-Customer-Service/actions/runs/44137539038) 全部成功：169 文件/1268 项、原生桌面 91/91、知识库与来源学习、打包程序 10 项检查。主目录独立原生检查 3/3（自定义 PROMPT），真实键盘/ConPTY、旧首页与紧凑回复监控通过。初次 cwd 测试误报及未采用的备选补丁保留为历史，不冒充最终产品修复。

下载的 release/ci-fadc03d 清单版本/提交与三份 SHA256 匹配，同一便携 ZIP 本机首次 10 项验收通过，报告 artifacts/packaged/report.json。正常主目录实例已重开，实际版本 1.0.58、可见 UI v1.0.58，原 userData 不变，临时调试端口已关闭。没有发现该整理范围内的功能回归；真实平台操作、付费模型、真实买家发送不在此次自动化范围，未公开发布或部署。

## 2026-11-18 维护性清理与职责拆分（1.0.56，分阶段验证）

本批由本机 DeepSeek 在两个独立工作树分别完成清理/知识拆分和主进程装配拆分，Codex 独立复验并整合；以下为各阶段实际执行证据，合计 26 文件 229 项，不表示整合后全量回归通过。本机未运行全量 `npm run check`、全量桌面或上游套件；云端全量结果见下方最终回执。自动验收未启动真实店铺、未调用真实付费模型、未向买家发送。

- 第一批（清理与文档）：基线三文件 10 项、修改后 3 文件 15 项通过；`npm run typecheck`、`npm run build:desktop`、`node scripts/check-boundaries.mjs`、`git diff --check` 退出 0。原生仅运行旧 `/shop/home` 兼容检查 1/1 通过，报告与截图在 `artifacts/desktop-selected-1794931660094/shop-home.png`，Codex 已目视核对跳转后的数据看板面板。首次并发 Vitest 遇 Windows 临时文件 EBUSY，单 worker 重跑通过；一次漏 `.mjs` 导出声明导致 TS 失败，补充 `checkVueSource` 声明后 typecheck 通过。
- 第二批（知识控制器）：`tests/knowledge-manager.test.ts` 等 6 文件 72 项通过（`--maxWorkers=1 --minWorkers=1`）；知识拆分前基线 6 文件 80 项为改前证据，不叠加为最终回归项数。Codex 用 TS AST 核对 `useKnowledgeManager()` 公开返回对象 126 项、顺序一致；typecheck、边界检查与变更文件 ESLint/Prettier 通过。
- 第三批（主进程装配）：运行时 17 文件 142 项通过；新增 factory 测试覆盖注册、惰性、限速与详情发布；typecheck、边界检查通过。
- 两处独立只读审查均未发现新的 P1/P2。

整合后补验：最新主线自定义模型 API 保留，登录/导航等 4 文件 31 项与 typecheck 通过；构建、变更文件 ESLint、边界检查通过，AST 核对主进程 22 项公开方法及顺序不变。原生桌面定向 15/15 通过，证据在 artifacts/desktop-selected-1794932859415/；知识库主专项 18 项、待学问题 2 项、内嵌学习进度 5 项通过，报告在 artifacts/knowledge-manager-check/evidence/，执行日志在 artifacts/maintenance-20261118/。

待学问题原生脚本首次因 loading 期间筛选区卸载而过早点击失败。同版本重跑及未拆控制器对照、模板与刷新逻辑核对定位为既存验收时序窗口；只增加目标筛选按钮已挂载且可交互的有界等待，原状态持久化、记录消失、跨店隔离和重新打开/忽略断言全部保留。修复后 DeepSeek 多次验证及 Codex 独立重跑通过；首次失败证据保存在 artifacts/maintenance-20261118/misses-first-failure/，不把初次失败记为通过。

最终回执：整理版本 1.0.56 随并行 README 更新进入 1.0.57，验收提交 beddc49。[CI 44128396327](https://github.com/907609732/LTTLT-AI-Customer-Service/actions/runs/44128396327) 全绿，完成源码全量检查、完整桌面、知识学习、云端打包和打包程序检查。下载后的 release/ci-beddc49/ 清单版本/提交、安装器/便携 ZIP/清单三份 SHA256 均匹配；本机便携包验收 8 项通过（9119 个 ASAR 成员、8 个解析部分），详见 artifacts/packaged/report.json。首轮隐藏截图 UnknownVizError 后，同包原脚本复测通过，未改产品或图形参数；记录在 artifacts/maintenance-20261118/packaged-first-failure.txt 与 packaged-rerun.log。

主目录源码构建并打开，运行元数据与界面均为 1.0.57，原 userData 路径保留，临时调试端口关闭，回执见 artifacts/maintenance-20261118/source-runtime.json。其后另一个任务合入 1.0.58 开发调试功能，本条只证明 1.0.57 验收基线，不覆盖该任务的后续结果。未发布公开 Release、未部署生产。

## 2026-11-17：进店欢迎随机延迟与开关布局（1.0.52）

独立 worktree 内只使用临时数据、本机模拟店铺和合成文字；未打开真实店铺、未调用真实付费模型、未向买家发送消息，也未修改真实 userData。日常定向验证，不表述为全量通过。

- 定向 vitest（单 worker，12 文件/106 项）通过：欢迎延迟校验/抽样/等待/取消、真实厂商 claim/decorate 元数据与普通回复直通、批准拒绝、停店与人工接管取消、PDD 租约释放、异步最终复核竞态与发送前 guard 保持、店铺同步延迟字段与旧记录默认、Vue 标题开关/默认 1～3/冲突重新载入/Enter 非法范围。
- vendor `node --test tests/store-welcome.test.mjs`：7/7；`desk-v1/test/reply-engine.test.js` + `tests/managed-backend.test.mjs`：82/82；`tests/backend-integration.test.mjs`：7/7。未运行全量上游套件。
- `npm run typecheck`、`npm run lint`（含模块边界检查）、`npm run format:check`、`npm run check:vendor`（vendor 80、server 94）、`npm run build` 均退出 0。
- 原生仅运行 `LINGTU_DESKTOP_CHECKS=business:welcome-timing-settings`：1/1 通过，报告 `artifacts/desktop-selected-1794926409120/report.json`，截图 `artifacts/desktop/welcome-timing-settings.png`；复用 Wizard 接待设置，断言标题右侧启用开关、无冗余说明/普通载入按钮、默认 1～3、保存后同一记录、外部更新保留草稿并仅经“重新载入”替换、延迟 5～9 回读。临时 store 在 finally 删除。
- 限制：取消的同步状态检查每档≤100ms；网页消息异步复核沿用既有 hook 超时，不能声称包含异步读取在内的硬 100ms。延迟只作用于实际附加欢迎文字的首次 AI 正文，且欢迎认领已在装饰时消费，取消后不会自动重发欢迎。未运行完整桌面或上游套件，未打包发布、部署、提交或推送。

版本 package.json/package-lock.json=1.0.52。来源清单保留上游原始摘要并刷新 store-welcome/backend/reply-engine 与欢迎测试的实际 sha256；vendor 业务逻辑仍只做声明与元数据，抽样和等待在自有 TypeScript。

## 2026-11-17：文字 DeepSeek / 图片 Qwen3-VL（1.0.48，生产未部署）

隔离 SQLite、合成渠道、假 relay；不调用付费模型，不发送买家消息。固定上游提交 48a6c87f9e7757fdc58e5be9bcb4f8281ad0dfd0，复用已有库和账本。陈旧回环代理造成的 GitHub 连接问题通过仅本次进程移除代理变量解决，系统配置未改。

- RED：旧 JSON 被新默认污染、文字错误回退视觉、/me 错报文字默认的回归用例先失败；修正后定向通过。前端“视觉已配置但未授权”回归在旧判断下失败，恢复授权过滤后通过。
- 独立验收 3 项通过：文字/纯图/图文实际目标、文字/图片学习用途、重放无重复调用/扣次；98→99（文字）→100（图片），第101次两类均拒绝。已用唯一测试会话 ID 避免共享数据库碰撞。
- `go test ./lingtu ./lingtuhost -run 'TestTrial(Default|Saved|NoSaved)|TestLingtu(ModelPolicy|Vision|TextVisionAcceptance)' -count=1 -timeout=300s`：两个包退出0（0.701s/32.147s）。
- 完整 lingtu/lingtuhost 一次运行发现旧单模型/20次测试夹具假设（完整运行未通过）；仅修正相关夹具，不削弱授权/账本断言。所有失败项及独立验收重跑退出0（63.175s），日志 server/text-vision-compatibility.log。未重复无关全量测试。
- `bun run test src/features/lingtu/admin-page.test.tsx --maxWorkers=2`：28/28通过；授权状态修正另做单例红绿验证。
- `bun run typecheck`：1436文件/2项目通过；改动两文件 oxlint通过。
- `node --test server/tests/preparation.test.mjs`：翻译/生成2项通过。
- 原生网页以 http://127.0.0.1:3000 作为本机 API 构建通过；Windows amd64服务端编译通过，不将此本机页面包用于生产。
- 第一轮 GitHub MySQL：托管路由包通过，但新默认策略测试遗留加密 trial_policy 行，造成后续用例污染。仅在该测试夹具进入与退出时清理其拥有的策略行；本机默认/旧策略/身份定向重跑通过（1.360s），云端矩阵继续复跑。生产代码与数据库未变。
- 未运行完整桌面测试、完整 server:verify 或本机MySQL/PostgreSQL；GitHub CI与Linux构建结果另行记录，不冒充已经通过。

版本 package.json/package-lock.json=1.0.48。来源清单保留上游原始摘要并刷新实际哈希。生产未部署、未保存线上策略；仅升级不覆盖已有策略，新账号100次与指定双模型须在部署后明确保存。

## 2026-11-17：托管模型上下文策略（源码 1.0.44）

本轮在独立 Git 工作树用合成知识、隔离 SQLite 和本机模型夹具验证，不读取真实店铺资料、不调用付费模型或发送买家消息。管理员策略加密保存/CAS、客户端安全投影、桌面用途/版本/来源白名单、服务端学习准入与隐藏接待规则、知识引用预算均有针对性用例。接待知识预算 3 文件 46 项通过；固定桌面运行时 235 项通过；桌面 `typecheck`、生产构建与两份固定来源清单校验通过。服务端 `lingtuhost` 完整包一次 177.878 秒通过；合并后的策略/免费摘要专项通过；固定上游与自有计费重试、旧收据迁移专项通过。原生管理页策略编辑测试 7 项、翻译生成检查 2 项通过。

验证过程中先发现固定上游与本地自有测试同名，后发现新库无旧收据时计费迁移仍访问不存在的试用额度表；改名保留双侧测试，并仅在存在旧收据时执行回填。`server:verify` 原 180 秒的本机 Go 包期限因迁移夹具耗时接近上限，调整为与云端完整回归一致的 300 秒；未删除或跳过断言。随后新增的管理页提示使一次已准备的生成目录缺少新翻译，重新准备后翻译覆盖和该页测试均通过。最终 `npm run server:verify` 返回 0，`server/artifacts/verification.json` 为 passed，11 个步骤全部为 0：9 个目标 Go 包、完整 service 包、冻结依赖、翻译、路由、原生网页类型/lint、10 文件 62 项网页测试、网页构建及 Linux amd64 服务构建。

另把同一固定源码的网页构建为 `http://127.0.0.1:3001` 并构建 Windows 本机服务，在独立回环 SQLite 和随机管理员账户中实测原生管理页。登录后在“托管模型上下文”保存一条合成规则：运行时启用、检索预算 2048、单商品预配置 12，revision 由 0 增至 1；重新加载页面后提示词、预算与版本仍正确。页面明确显示学习接口不会写知识库、详情页采集未接入及次数限制未生效。已查看 `artifacts/managed-context-policy/admin-context-policy.png` 与 `admin-learning-policy.png`，布局和提示正常；现有 3000 端口服务及真实店铺配置未触碰。

桌面端启动前实际查看旧窗口：版本 v1.0.42、在线店铺 0，关闭后用同版本 Electron 运行本工作树构建；新窗口可访问性树确认页面从本工作树 `dist/index.html` 加载，版本显示 v1.0.44，在线店铺仍为 0。没有开启 AI 接待或修改店铺配置。

PR #34 首轮云端验证发现两处跨环境测试夹具问题：MySQL 共用测试库残留 `context_policy` 策略行及固定会话 ID，使新增策略测试发生 revision/主键冲突；已限定在自有测试中按策略键清理，并由测试名生成受长度约束的会话 ID。Windows 原生知识导入验收仍查找旧版“导入商品”菜单和旧选择栏；验收脚本改为当前“导入 → 导入资料文件”及卡片逐条勾选。修复后本机针对性 SQLite Go 两包通过，原生知识导入 7 项检查通过，桌面类型检查、lint、格式与固定来源清单校验通过。云端 MySQL/PostgreSQL 和 Windows 完整复跑仍以 PR 检查结果为准。

边界：`max_calls_per_product` 当前只保存和下发，没有可信商品身份可用于服务端限流；详情页自动采集、视频/语音解析及知识自动写入均未接通。检索预算使用 cl100k_base 估算完整引用，供应商实际 token 可能不同。未运行 MySQL/PostgreSQL、生产迁移、真实模型费用与买家发送验收；生产服务未部署。

## 2026-11-14：产品统一为灵兔 AI（本机改名）

产品、窗口/网页、模拟顾客页、登录宣传图、后台中英文名称、npm/安装包/云端产物和当前维护文档已改名，规则见 BRANDING.md。实际主目录与日常用户数据保持原位置；没有提交、推送、发布、部署或重启用户日常服务。官网与联系方式未配置时不继续冒用原产品地址或二维码，旧图片备份到 artifacts/branding-before-20261114。

本轮 npm run check 通过：16 文件 / 83 项单元（新增 2 项数据目录兼容用例）、229 项上游回归、类型/静态/格式、80 个客户端与 92 个服务端来源 SHA256，以及 Vue/Electron 构建。最后联系方式调整另跑单项测试 1/1、Vue 类型与改动范围 lint，并再次完整构建和桌面复验。最终桌面 78/78 通过，包含新标题/标识及宣传图加载断言；日志 artifacts/lingtu-brand-check.log、lingtu-brand-contact-test.log、lingtu-brand-desktop-complete.log。

本机内存和提交量偏紧，早期并行构建时桌面工具两次超过默认 180 秒；保留全部原有断言，改为顺序验证，并仅在本次工具子进程设置 LINGTU_DESKTOP_TIMEOUT_MS=600000 后通过。工具默认仍为 180 秒，新增有界参数不改变单项断言、业务/模型时限或生产程序。原生 F/E 跨盘字体引用也曾导致打包错误；最终使用既有物理工具缓存与正常原生入口完成，没有改字体解析或业务源码掩盖问题。

server:verify 实际完成固定上游准备、9 个目标 Go 包 SQLite 回归、2 项生成检查、1,428 文件/2 项目类型检查、聚焦 lint、7 文件/36 项原生前端测试及管理网页构建。Windows 串行回写产物较慢，在此阶段中止自动编排，改用 robocopy /MT:16 回写，原生返回码 1 表示成功复制；逐文件核对 1,846 个产物 SHA256 和成员完全一致，并单独完成相同 Linux amd64 go build 与许可复制。不能将该自动编排进程记为全程返回 0；本轮独立汇总在 server/artifacts/branding-verification.json，旧 verification.json 是历史执行结果。证据：artifacts/lingtu-brand-server-verify.log、lingtu-brand-native-copy.log、lingtu-brand-linux-build.log，以及 server/artifacts/branding-web-copy.json。

除 smoke 外，用正式 main.cjs 入口、全新显式 user-data-dir 实际启动，核对空店铺/无 Key 的真实业务快照、首次资料目录创建、网页名称和本地图片解码。artifacts/lingtu-ai-preview/{dashboard,login}.png 已查看，新名称和图像正常；报告在同目录 report.json。早期 smoke 截图可能在图片完成前捕获，本轮没有用覆盖基准来掩盖问题，另保留正式入口解码后的截图作为视觉证据。

没有生成新 Windows 安装包、替换已运行的 Windows 后端、使用真实模型 Key 或发买家消息；Linux 构建不等于 Windows 本机运行验收。历史安装包、来源名称、固定协议和内部兼容标识按原记录保留。

## 2026-11-14：主项目目录与云端配置收回（仅本机）

用户确认 F:\Setupgod\yunduo-ui 为唯一主项目，本轮只在此目录整理，其他文件夹保持原样，未初始化 Git、设置远程、提交、推送、合并或发布。代码目录、依赖、应用标识与运行数据没有迁移或改写；更新主入口、目录地图、约束、架构、运维、迁移和历史说明。

.github/workflows/yunduo-desktop.yml 已收回主工程，改为从独立仓库根运行，使用根 package-lock.json、根 release/artifacts 路径和动态 package 版本；移除旧分支、外层目录前缀、写入权限和自动 Release 发布。实际完成 YAML 解析、根路径/锁文件/只读权限检查、6 个 PowerShell 步骤静态语法检查与维护文档相对链接核对。当前未上传该配置或运行新云端任务，不将此前旧仓库构建结果冒充本轮独立根目录云端验收。

本轮实际 npm run check 通过：15 文件 / 81 项单元、229 项上游回归、类型/静态/格式、80 个固定客户端与 92 个服务端来源文件 SHA256，以及 Vue/Electron 构建。npm run test:desktop 最终 78/78 全部通过。证据为 artifacts/project-layout-check.log、project-layout-desktop.log 与 artifacts/desktop/report.json。未改界面或业务实现，未重建服务端、重打安装包、重启日常服务、调用真实模型或向买家发送。

目录与审阅入口为 PROJECT_LAYOUT.md、README.md、PACKAGING.md、.github/README.md；旧文件备份在 artifacts/project-layout-before-20261114，改动清单在 artifacts/project-layout-changes.json。下一步等待用户审阅，再确认版本管理和推送范围。

## 2026-11-14：本机 HTTP 实际启动

按用户要求不生成、不导入证书。原生管理网页重新构建为 http://127.0.0.1:3000，生成 Windows amd64 可执行文件并实际运行，监听地址已核对为 127.0.0.1。独立 SQLite 位于 server/runtime/local-http；原生 setup API 创建随机密码管理员，未访问生产数据库。

实际账号密码登录成功（管理员 role=100）；使用真实短期令牌读取 self、admin/config、accounts、usage-daily 均返回 200；外部浏览器 Origin 被拒绝 403。用独立 Edge 资料目录实际登录管理网页，概览及每日用量渲染完成，截图 artifacts/local-http-admin.png 已查看。没有配置供应商 Key、发起真实模型请求或发送买家消息。第二次启动实际验证沿用原进程与账号，不重置密码。

完整 npm run check 再次通过（81 项单元、229 项上游回归、类型/静态/格式/来源与构建）；桌面 78/78 再次通过。Go 9 个目标包回归通过；补充本机 HTTP 来源、开关、监听、peer/Host/Origin 边界测试，最终 lingtuhost/middleware 复验通过（同一命令中的 router 正则无匹配，不计作新测试）。日志 local-http-check.log、local-http-desktop.log、server-local-http-go.log、server-local-http-final-go.log、server-local-http-web.log 与 server-local-http-build.log 在 artifacts；真实服务鉴权记录 server/artifacts/local-http-runtime.json。

旧版桌面窗口关闭后后台未在 15 秒内退出，核对 PID/可执行路径后结束该旧进程并启动当前构建；实际窗口标题“工作台 · 云朵客服”，进程响应正常、启动错误日志为空，原有用户数据目录保留。D 盘构建缓存空间不足时，本次 GOCACHE/GOTMPDIR 切到 E 盘专用目录，未删除其他项目文件。前一节 Linux 二进制和网页 SHA 是当时产物；本次 Windows 程序与 HTTP 网页为新构建，不能混用旧摘要。

## 2026-11-13：PR #21 服务端合并及双模式自测

本轮实际执行，不用源分支历史 CI 替代本机结果：

- `npm run check` 通过：15 文件 / 81 项项目单元、229 项上游回归、Vue/主进程/服务端工具 TypeScript、ESLint/模块边界、格式、80 个运行时与 92 个服务端来源文件 SHA256 校验，以及 Vue/Electron 构建。
- `npm run test:desktop` 最终 78/78 通过。新增 3 项走真实 Electron/safeStorage、临时工作区和回环 HTTP 协议夹具：设备授权后要求切换账号工作区、重启恢复加密会话、托管训练实际请求与 trace、通用话术仍入上下文、真实刷新后的已用 1/剩余 19、请求结果不确定不重发、原请求编号与服务端账本请求一致、必须明确核对才清除提示、退出后隐藏旧 trace。已有逐条确认与模拟台检查继续通过。
- `npm run server:verify` 本机通过：固定 New API 源码重新准备；9 个目标 Go 包在隔离 SQLite 中回归；2 项生成/翻译覆盖检查；原生网页 1,428 文件 / 2 项目类型检查、改动范围 lint、7 文件 / 36 项托管与认证前端测试；管理网页与 Linux amd64 服务构建成功。
- 原生网页 1,846 个产物逐文件 SHA256 校验，物理构建缓存与 `server/.upstream/web/dist` 内容一致。二进制 `server/bin/lingtu-managed` 为 ELF64 / amd64，163,482,260 字节，SHA256 `7b6eca049fa3dfb35f24cf994d23bcd593729a77d5329e76bf72ffa477cb34ae`；附 `NEW-API-LICENSE`。

截图已查看：`artifacts/desktop/managed-account-settings.png`、`managed-request-review.png`。最终发现并修正验收的异步路由时序：did-finish-load 不代表 Vue 已挂载，在有界时间内等待真实节点，保留原有空页/错误断言；最终完整桌面复跑通过，没有覆盖基准来掩盖差异。

Windows 工具链适配：本机旧 Bun 1.3.14 出现安装崩溃，改用固定 1.4.4；加密目录/跨盘连接使 bin 链接失败，改在专用未加密物理缓存构建；为子进程显式加入同一个 Bun 的 PATH，避免 typecheck 脚本误用旧全局版本。使用 `YUNDUO_SERVER_BUILD_DIR` 与 `BUN_INSTALL_CACHE_DIR` 指定可再生构建目录，最终产物回写 server；不修改全局工具配置或生产服务。

证据：`artifacts/managed-full-check.log`、`managed-desktop.log`、`server-verification-complete.log`；`server/artifacts/verification.json`、`web-copy.json`、`binary.json`。服务端 JSON 仅在实际步骤全部返回 0 后写 passed。测试不使用生产账号、真实模型 Key 或买家会话，不发邮件/真实买家消息、不部署线上。没有在本机运行 MySQL/PostgreSQL 或 -race，不声称完成 28 家厂商与线上 OAuth/SMTP 验收；Linux 二进制已构建，未在本机 Windows 上运行该 Linux 服务。完整范围与运行约束见 MANAGED_SERVICE.md、server/README.md。

## 2026-11-13：内置通用客服话术

完整 `npm run check` 通过：14 个测试文件、77 项单元、229 项上游回归，TypeScript、ESLint/模块边界、Prettier、80 个固定上游源码完整性和 Vue/Electron 构建均通过。新增 7 项单元覆盖精选来源/字段、文字召回、实际 AiClient 请求与 trace 一致、原店铺知识保留、买家文字不升级为系统指令、图片/无匹配不沿用旧参考、16K/8K 压缩计量、已知 ID 复制及失败呈现、界面搜索与复制交互。

`npm run test:desktop` 75/75 通过。新增桌面检查实际打开「快捷回复」并确认 80 条、10 场景中的筛选结果、搜索单条、适用条件、空态和未知复制 ID 拒绝；使用同一本机运行时执行「物流不动了」训练，核对实际本机 HTTP 请求及 trace 含 `[通用客服表达参考]`，短上下文仅产生原有的一次模型调用。不可信窗口复制同样拒绝，原有确认/取消/过期/发送回归保持通过。

截图：`artifacts/desktop/generic-phrases.png`、`generic-phrases-search.png`，均已查看。截图检查发现多卡片会被 flex 列表压缩，已将卡片设为不收缩、由列表独立滚动；最终桌面检查同时断言首卡正文/适用条件不超出卡片边界、列表实际可滚动。截图等待弹窗进入动画结束。日志：`artifacts/generic-phrases-check.log`、`generic-phrases-desktop.log`。自动验证只使用临时数据和合成对话，不修改日常店铺数据、不读取或改动系统剪贴板、不调用真实付费模型、不向真实买家发送。剪贴板成功/失败的界面单元使用受控测试替身；桌面只验证未知 ID 与不可信窗口拒绝，不把这项说成真实用户剪贴板成功验收。真实语义匹配效果和本店业务结论仍需用户在训练场核对。

维护及约束见 GENERIC_PHRASES.md。本次未更改 vendor、模型凭据、店铺 AI 开关或审批发送策略。

2026-11-13 本机模拟店铺与模拟顾客页：npm run check 通过（13 个测试文件 70 项单元、229 项上游回归、类型/静态与依赖边界/格式、80 个上游文件完整性及渲染层与 Electron 构建）；基于本次构建的真实 Electron 验收 73/73 通过（基线 63），其中新增 9 项模拟店铺检查加 1 项模拟客服台路由截图。覆盖「添加店铺」里可选「本机模拟店铺」且必须填店名、未打开前不报告模拟服务已运行、打开后只监听 127.0.0.1 且带一次性口令（无口令页面 403、接口 401、错误口令 401、CSP 为 default-src 'none'）、顾客页以顾客身份发的消息经真实采集监控进入供应商会话、桌面端确认后 send-reply 一次写入线程且 data.confirmed 为 true、关闭店铺后回复被拒绝并重新打开恢复、`/sim` 客服台显示店铺与已确认回复、侧栏「开店准备 → 模拟客服台」入口（`/shop/manage?panel=sim`）与 `/sim` 两条路径都能打开同一界面。模拟顾客页默认三人设（小雨／阿哲／陈女士）与完整问答在截图里可见。截图 artifacts/desktop/sim-customer-page.png、sim-console-ready.png；日志 artifacts/check.log、artifacts/desktop-run.log。顾客页截图先等到默认顾客和会话真的渲染完再截取，而且聊天记录必须在 role="log" 区域核对，不用左侧会话摘要冒充已打开会话。全部使用本机合成数据与临时工作区：没有真实平台登录、没有向真实买家发送，页面自身写明「不代表真实平台」。新增单元 tests/simulator.test.ts 覆盖中枢认领/持久化、适配器失败枚举、模拟管理器状态、服务口令与参数校验、顾客资料增改删、以及顾客页在店铺尚未打开时也能看到默认顾客（避免页面显示「还没有顾客」误导用户）。

2026-11-12 聊天上下文修复：完整检查通过，新增最后一项请求正文回归后复查类型、改动文件静态/格式并运行全量单元 46/46；上游回归 229/229，Electron 63/63。覆盖平台历史失败仍读取归档、35 条旧聊天不被 20 条窗口截断、买家和客服双方参与、同用户不同店铺隔离、最新归档更新、跨来源去重排序且不修改原归档、不同真实 ID 同文保留，以及实际 AiClient HTTP 正文与调试 messages 一致。真实 StoreWorker 生成前零发送和既有确认门继续通过。日志 artifacts/context-history-check.txt、context-history-unit.txt、context-history-desktop.txt；均为合成数据和本机模型夹具，真实平台尚未重新发送验收。上下文上限与后续采集任务见 CONTEXT_COMPRESSION.md。

2026-11-12 买家消息 AI 诊断与回复间隔：npm run check 通过（41 项单元、229 项上游回归、类型/静态/格式/来源完整性及构建）；本次构建 Electron 63/63 通过。新单元验证未开启 AI、60 秒等待及改 0、人工接管来源、历史未知、真实请求先于日志、相同文字不同真实消息 ID 隔离、原地更新不刷屏、准备与实际提交/生成/确认/发送阶段，以及新消息替代旧候选后继续生成的漏回复回归。桌面验证真实设置表单 60→15→0、越界/旧值拒绝、恢复值及重新加载，买家日志历史未知状态和截图；后端重建检查继续通过。截图 reply-pacing-settings.png、message-ai-diagnostics.png 已查看，分别展示可见表单及消息下的状态说明。日志 artifacts/message-ai-check.txt、message-ai-desktop.txt。自动测试没有给真实买家发送；本机只读排查确认存在 60 秒设置，不从历史缺失 trace 推断过去一定未调用模型。

2026-11-12 日志降噪与 AI 计时：npm run check 通过（34 项单元、229 项上游回归、类型/静态/格式/源码完整性及构建），真实 Electron 61/61 通过。单元验证 100 条正常轮询限流事件不进入用户日志、实际异常仍保留；耗时完成后不随发送结果变化，真实 AiClient 用延迟夹具验证计入上下文准备和模型响应。桌面验证 startedAt/completedAt/durationMs 随实际后端结果返回，日志上下文区显示 AI 回复耗时；已查看 context-compression.png 中回复与摘要的分别计时。日志 artifacts/log-timing-check.txt、log-timing-desktop.txt；未增加真实付费调用或买家发送。

2026-11-12 逐字输入：npm run check 通过（31 项单元、229 项上游回归、类型/静态/格式/完整性及构建）。最终构建 Electron 61/61 通过，新增 4 项验证输入事件的逐字前缀、组合 emoji 完整、输入期间切换买家/新增消息/停止 AI 不点击发送；原人工草稿、人工改字、长正文完整回显和单次可信点击测试继续通过。夹具显式加速至 1ms，生产仍为 50ms/字素，未使用真实店铺发送。日志 artifacts/typing-check.txt、typing-desktop.txt；计时与草稿边界见 RUNTIME_LOGS.md。

2026-11-12 确认误拦截修复：npm run check 通过（31 项单元、229 项上游回归、类型/静态/格式/完整性及构建）。最终构建 Electron 57/57 通过。新增复现覆盖历史接口不可用仍按生成前网页基线确认、归档消息 ID/时间补全不失效、临时不可读保留候选待重试、真实新增/重复同句/页面或买家变化拒绝、原引擎记录网页基线且确认后一次发送。离线真实 PDD hook v7 与适配器还验证网页重绘不误判、禁用历史 fetch 后仍可明确确认并点击发送一次。最初测试夹具赋值返回函数导致 Electron 无法克隆，已修正为返回 undefined 并重跑全桌面验收通过；没有通过跳过生产检查修复。日志 artifacts/approval-fix-check.txt、approval-fix-desktop.txt；没有向真实买家发送消息。用户实店需重启、恢复会话 AI 后生成新候选再验收。

2026-11-12 上下文压缩：npm run check 通过，27 项单元、229 项上游回归及构建完成；基于该构建的 Electron 56/56 通过。新增单元覆盖 16,383 不触发、16,384 触发，系统/最近原文/图片保留，长摘要收紧至不超过 8,192，保护内容过大及摘要失败时停止，任务取消，真实 AiClient 先摘要后回复及实际 trace 对应。新增桌面用本机 HTTP 检查真实后端长训练请求恰产生摘要及最终回复两次调用，最终正文不超过 8K 估算，并在日志 UI 展示压缩统计。日志 artifacts/compression-check.txt、compression-desktop.txt；截图 artifacts/desktop/context-compression.png。未调用付费模型或发送买家消息；不同模型 tokenizer、图片成本及摘要准确性按 CONTEXT_COMPRESSION.md 的边界验收。

2026-11-12 拼多多网页按钮发送：npm run check 通过（21 项单元、229 项上游回归、类型/静态/格式/源码完整性检查与构建）。构建后 Electron 验收 55/55 通过，包含新增 6 项离线真实网页测试：浏览器内部可信按钮点击仅一次、超过 900 字正文完整回显、无键盘发送事件、缺少按钮不发、人工草稿不覆盖、输入被改写不发、错误买家不发、无回显不重试。实际执行 PddWebAdapter、云朵 TypeScript 发送策略和 v6 页面 hook，未使用真实店铺或买家。日志见 artifacts/dom-check-final.txt、artifacts/dom-desktop.txt，详细报告仍在 artifacts/desktop/report.json。真实平台权限及页面版本需另行验收。

2026-11-12 实时日志与人工确认：npm run check 通过，21 项单元、229 项上游回归及构建通过；随后运行本次构建的 Electron 验收，49/49 通过。新增检查覆盖 /logs、标题栏入口创建实际置顶窗口、重复打开复用、关窗保留记录、未知候选拒绝，以及实际模型请求上下文与知识/模型名/返回值的对应关系和密钥隔离。真实 StoreWorker 单元验证欢迎语装饰后的正文确认前零发送、确认一次发送一次、拒绝及等待时停 AI 不发送；协调器还验证新消息、人工回复、不可读历史、重复批准和退出作废。

本轮日志：artifacts/review-check.txt、artifacts/review-desktop.txt；截图：artifacts/desktop/dashboard.png、logs-floating.png。截图确认日志入口位于“模型”左侧，独立窗口显示确认、日志和上下文标签，蓝白布局正常。全部使用合成消息及本机模型，没有登录实店或给真实买家发送；真实消息采集与平台发送仍由用户测试店铺验收。使用和维护规则见 RUNTIME_LOGS.md。

2026-11-12 识图兼容修订：已取消本机模式的特定模型名称白名单。npm run check 通过（12 项单元、229 项上游回归及构建）；基于该构建的 Electron 验收 47/47 通过。桌面用自定义 fixture-custom-multimodal 模型名完成配置、开启每店识图与图片训练，断言实际模型名和 image_url 输入，验证页面无 Qwen 专用提示。已检查 artifacts/desktop/image-current-model.png，布局保持原样，提示改为使用当前模型。日志见 artifacts/vision-check.txt 和 artifacts/vision-desktop.txt；未使用真实凭据或付费模型。

日期：2026-11-12。最终本机接入验证已通过：npm run check 完成类型、静态与依赖边界、格式、80 个上游文件完整性、项目单元测试 10 项、上游回归 229 项及构建；随后基于本次构建运行真实 Electron 桌面验收，47/47 通过。汇总检查输出在 artifacts/local-check.txt，最终桌面日志在 artifacts/local-desktop-final.txt，桌面报告在 artifacts/desktop/report.json。

新增桌面检查从真实 Vue 界面添加店铺、保存商品、配置本机模拟模型并测试，验证 CSV 预览不写入与版本冲突、分店隔离、训练知识上下文与图像 parts、规则绑定、欢迎/识图设置、本机工单、服务重建回读、AI 启动关闭、离线草稿、纠错保存和不可信窗口拒绝。全部使用临时工作区和合成数据，没有真实店铺登录、付费模型请求或买家发送。

上游源码完整性通过固定 source-files 清单检查；保留第三方原始测试与许可证。未接入能力和真实验收边界见 LOCAL_INTEGRATION、HANDOFF。

## 初始架构基线（此前记录）

日期：2026-11-12。环境：本机 Windows，Node.js 26.7.0、npm 11.19.0、Electron 33.4.11。

## 检查结果

- `npm run check`：类型、静态与架构边界、格式、单元测试、渲染层及 Electron 构建通过。
- 收尾交互修改后，再次运行 `npm run typecheck`、`npm run lint` 与 `npm test`。
- 单元测试：3 个测试文件、7 个用例，覆盖坐标与链接校验、演示服务隔离、模块边界和二维码弹窗。
- 桌面验收：39/39 通过，使用实际窗口工厂、preload 和 IPC 处理器。

桌面检查覆盖 13 个原有路由、21 个配置视图、旧路由与未知路由重定向、登录输入与模式切换、未接入登录不跳转、弹窗默认关闭与打开关闭、导航不触发占位提示、真实窗口拖动、非法参数、外链拒绝及渲染层无法访问 require。

每个桌面用例通过独立文档隔离；避免仅修改 hash 时沿用上一用例的弹窗和提示状态。测试失败返回非零退出码。非法外链负向用例会在 Electron 主进程打印预期拒绝信息，报告仍以断言结果为准。

报告：`artifacts/desktop/report.json`。截图：同目录各路由 PNG。汇总检查输出：`artifacts/check.txt`。这些为本机忽略产物，不替代本记录或版本提交。

## 界面检查与限制

已查看工作台和配置中心截图：保留蓝白主题、标题栏、侧栏、工作台卡片与配置面板布局；将原“示例文本”等内容调整为明确的演示或未接入状态；店铺列表展示空状态，品牌与二维码可见。

不声称已逐像素验证全部深层弹窗；后续修改具体业务时继续检查相应界面。还原 CSS 继续保留，原 CSS 语法警告已修复。构建仍有现有依赖主包超过 500 kB 的体积提示，属于后续按需加载和样式拆分任务，构建正常通过。

未验证真实业务接口、生产后端、真实平台授权、消息收发、支付、生产安装包、签名和自动更新；这些功能未接入。

## 2026-11-16 多模型与人民币整合（1.0.18）

server:verify 已通过全部 10 个编排步骤（SQLite 的 9 个目标 Go 包、依赖锁、翻译、路由、类型、lint、8 文件 41 项前端测试、管理网页和 Linux 构建）。额外价格保存交互覆盖后 admin-page 22 项通过。无 MySQL/PostgreSQL 实例验收、供应商真实金额对账、生产迁移或部署声明。新增字段只做本机临时 SQLite 迁移验证。桌面 build 通过，1.0.18 源码已打开、版本及米配匠账号/AI关闭状态目视验收。

## 2026-11-17 同一买家随机回复节奏（1.0.49，局部验证）

- `tests/reply-pacing.test.ts`（10 项，exit 0）：首次迁移默认 1～3 秒随机并记录旧值、已保存模式不被覆盖、1～3600 整数秒与 min<=max 校验、CAS 必填与旧值拒绝、坏 JSON/反序/缺字段明确报错且原文件不变、首次迁移写失败报错、共享契约拒绝反序、按“店铺+买家+上次发送时间+策略指纹”每轮只抽一次且保存后当前等待立即重算、至少 1 秒。
- `tests/reply-pacing-factory.test.ts`（7 项，审查者新增，保留原文件，exit 0）：真实 `ReplyEngine → startStore → StoreWorker` 链路收到 resolver；不再有旧 60 秒与旧抖动；每买家独立抽样；保存后当前等待立即生效；未注入路径动态读取固定值并保留原抖动；审批仍必需；停止后旧批准不发送；单店分钟上限保留。
- `tests/message-diagnostics.test.ts`（6 项）与 `tests/simple-login.test.ts`（12 项）：等待原因读取本次已确定间隔；“未保存”草稿、快照刷新不丢草稿、CAS 冲突保留草稿并可重新载入。
- 其余直接相关：`tests/backend-contract.test.ts`、`tests/manual-reply-keywords.test.ts`、`tests/review-engine.test.ts` 通过；合计 7 文件 60 项（`--maxWorkers=1 --no-file-parallelism`，exit 0，无未处理错误）。
- 上游针对性套件 `desk-v1/test/reply-engine.test.js`、`tests/managed-backend.test.mjs`、`tests/backend-integration.test.mjs` 共 89 项通过（`--test-concurrency=1`，exit 0）。
- `npm run typecheck`、变更文件 ESLint（exit 0，仅 package\*.json 无匹配配置警告）、Prettier check、`npm run check:vendor`（vendor 80 / server 94 文件）、`npm run build` 均通过。
- 隔离桌面验收：`LINGTU_DESKTOP_CHECKS=business:reply-pacing-settings npm run test:desktop` 1/1 通过（exit 0）。用例先加载应用页面以启用 preload，再验证默认 1～3 秒、保存自定义 5～9 秒、旧固定值未被改写、反序与 3601 被拒绝、自定义输入按条件出现；截图 `artifacts/desktop/reply-pacing-settings.png` 已查看，1440 宽下无溢出。

未运行全量 `npm run check`、全量桌面检查、真实买家发送、安装包或发布；未改动店铺/账号/Key/AI 开关/发送审批。首次并行 Vitest 出现 Windows 临时目录 EBUSY，随后按要求用单 worker 重跑，全部通过。

整合复验（1.0.51）：保留主线 Apache 许可范围及知识库缺口反馈修改；8 个相关 Vitest 文件 90 项通过，含店铺向导 30 项（四选项、自定义、固定 1 秒、非法范围提交、冲突保留草稿）。非法范围回车提交已做红绿验证。合并后 typecheck、build 和隔离原生节奏检查 1/1 通过。
