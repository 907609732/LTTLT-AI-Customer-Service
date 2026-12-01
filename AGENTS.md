# AI 开发入口

## 本地生成物

构建、验收、覆盖率和打包产物统一写入仓库根的 `.local/`，该目录由 Git 忽略。新克隆直接运行正常命令即可。已有工作区拉取后，若构建提示发现旧目录，运行 `npm run migrate:local` 将旧生成物归档到 `.local/archive/`。依赖继续由 npm 安装到 `node_modules/`。托管服务位于同级独立仓库 `managed-server`，本仓库通过 API 接入。

知识来源三库结构及旧单库迁移先读 [KNOWLEDGE_STORAGE.md](docs/KNOWLEDGE_STORAGE.md)，运行资料的三个文件必须按同一仓储事务与恢复生命周期维护。

Windows本机构建环境：主目录曾因可执行文件继承Low完整性标签，导致esbuild无法删除正常TEMP文件、Electron无法正常启动。已恢复本项目主目录的可继承Medium标签并验证直接build/start。写入型DeepSeek任务使用独立Git worktree，避免再次污染日常主目录；诊断及修复证据见docs/WINDOWS_BUILD.md。

## 版本识别（用户于2026-11-15指定）

每次修改并完成相关验证后，自动重启并打开最新版源码供用户查看，不再等待用户重复要求。先核对运行进程和源码工作树，只重启本项目，保留原账号资料；确认实际运行版本后再报告。清除知识库等破坏性功能只展示入口，不替用户执行。发布安装包仍需单独授权。

2026-11-21 起：日常小幅修改不必递增版本号（用户指定），只在构建安装包、发布或用户明确要求时递增；递增时同步package-lock.json，同一批交付只递增一次。主工作台和配置中心左下角显示从package.json构建注入的实际版本，禁止单独硬编码界面版本。构建、安装包和发布tag使用同一版本；保留已发布附件，新版本另建tag。尚未重新启动的实例继续显示其原构建版本，不把源码版本冒充当前进程版本。版本说明见docs/VERSIONING.md。

2026-11-14：原整合与窗口修正已合入main基线3e159e2。当前在隔离分支codex/remaining-platform-features-20261114补齐平台学习、原生接待操作、平台订单及充值/计费，再统一源码验收；设计与最新状态见docs/REMAINING_FEATURES.md、docs/HANDOFF.md。保留Git历史和许可，安装包公开发布、生产部署和真实买家发送仍按既有授权边界执行。

产品名称为“灵兔AI电商客服”，名称与数据兼容规则先读 docs/BRANDING.md。本机品牌改名已获用户授权，包含界面、图片、打包、后台和文档；主目录不移动，既有 userData、安装 appId、登录分区与 IPC 标识按兼容规则保留。本轮提交、推送与 main 合并按最新授权执行，公开发布仍未授权。

当前客户端项目根为 `E:\~1awucheng\Plastic SCM\AI电商客服软件\client`；先读 `docs/PROJECT_LAYOUT.md`。`.github`、package.json、src、electron、vendor 属于同一个独立工程。不要再将整个 F:\Setupgod 或旧 React 仓库当作本工程，也不要把主工程嵌到旧推送工作区。本轮允许本机维护、品牌改名及已授权的独立根目录交付；后续其他仓库、生产部署和公开发布仍须另行指令。兄弟目录保持原样。

修改前依次阅读 `docs/CONSTRAINTS.md`、`docs/ARCHITECTURE.md`、`docs/HANDOFF.md`、`docs/LOCAL_INTEGRATION.md` 和相关模块 README；搜索已有实现，检查工作区改动。桌面支持默认本机 Key 和显式托管模式，本机与所有托管账号共用 `local-runtime` 业务目录和 `yunduo-local` 平台分区；托管改动先读 MANAGED_SERVICE.md，服务端维护约束与原生检查见独立仓库的 AGENTS.md 与 CONSTRAINTS.md。浏览器保持业务只读预览。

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
- vendor/lingtu-runtime 是固定提交的第三方源码例外；升级先核对 PROVENANCE 与哈希清单，运行 npm run check:vendor 和 npm run test:upstream。自有新代码仍必须使用 TypeScript。
- 密钥由用户在桌面设置填写，只在主进程加密保存；自动验证仅使用临时数据与本机模拟模型。平台实店验收与自动测试分开记录。
- AI 发送及日志相关变更先读 docs/RUNTIME_LOGS.md；本机 AI 回复必须逐条明确批准，禁止绕过统一确认门或恢复自动兜底发送。模型上下文调试只保留有界内存，不记请求头或密钥。
- 模型上下文修改先读 docs/CONTEXT_COMPRESSION.md；16K 触发、目标 8K 按明确估算口径执行，禁止静默裁剪系统/受保护近期原文、混用不同店铺摘要或在压缩失败时发送原始超限请求。

商品接待工具、托管扣次与知识证据规则见 [PRODUCT_REPLY_TOOLS.md](docs/PRODUCT_REPLY_TOOLS.md)。

## 店铺AI状态记忆（用户于2026-11-16指定）

正常软件启动/账号登录后，按共用本机业务目录（所有模式与账号同一 `local-runtime` 目录）内保存的每店AI开关恢复；仅对有明确开启记录且当前平台登录身份重新验证一致的店铺启用，其他保持关闭。上次审核/自动发送模式沿用原规则，旧批准/候选不恢复。主动关闭/全部关闭取消恢复；退出、断线等临时停机不覆盖用户意愿。知识库清除/恢复维护重建不自动恢复AI。本条替代旧的正常新会话一律关闭AI约束，细节见docs/AI_STATE_RESTORE.md。

2026-11-17 共用工作区整合：按用户新要求，本机/托管模式和账号共用本机 local-runtime 业务目录与 yunduo-local 平台分区，AI 开关记忆也随该本机目录保存。账号改变仍停止当前 AI 并要求重启；恢复仍核对当前平台身份，旧候选/批准不恢复。旧 managed-workspaces 保留、不自动合并。此条更新早先按账号/来源分别保存业务目录的描述；托管认证、计费和团队资格仍由当前账号校验。

千牛真实接入使用用户提供的 SDK 与本机 qnpy 运行时，接线和本机目录见 [QIANNIU.md](docs/QIANNIU.md)。默认审核发送；用户于2026-11-19要求支持按店显式自动发送，复用统一复核门和模式版本租约，不追认旧审核候选。禁止运行时自测发送或以 HTTP 受理代替送达；离线验证仍作为独立回归，不能当作实店验收。

京麦 Windows 入口由用户显式打开具有有效京东签名的已安装客户端，可按系统证据刷新京麦、咚咚窗口状态和切到已有接待工作台。店铺绑定、消息收发和订单商品查询需京东授权接口及相应测试店权限。接线、运维和验收条件见 [JINGMAI.md](docs/JINGMAI.md)。

AOCI-CODE 的本机工具、正式索引与私有运行状态边界见 [AOCI_CODE.md](docs/AOCI_CODE.md)。首次建索引和后续维护必须区分初始化、扫描、语义创作与最终对齐，固定 vendor 的索引范围不改变其许可及修改约束。

<!-- aoci:begin -->
## AOCI 仓库认知

AOCI 为本仓库维护一个稳定、可版本化、可增量更新的仓库级认知层，供模型跨任务复用对系统的理解。

`aoci.txt` 是面向模型的结构化认知索引。它以每个受管理文件、数据库表或其他受管理对象一条独立 Entry 的方式，用符号标签与 F/R/A/S 语义表达对象的核心职责、重要关系、对外契约，以及理解或修改系统时必须知道的非显然约束和设计决策。

Header、目录段和全部 Entry 共同组成完整仓库索引，可以覆盖前端、后端、配置、数据库结构及其他受管理内容。受管理内容发生变化时，通常只需维护受影响的认知条目，不需要重新生成整个索引。

AOCI 提供系统架构、对象职责、重要关系、对外契约和关键约束的高密度视图。

### 工作原理

AOCI 采用“模型生成、模型读取”的认知闭环。

Header、Entry 和 Curation 语义的创作只按当前机器签发的 Plan 与实时 Guide 执行；由 Host 模型基于当前绑定证据独立完成。

Entry 的语义必须来自模型对真实证据的理解。不得仅依据路径、文件名、扩展名、AST、符号列表、依赖扫描、正则、固定模板或规则引擎推导、预填、拼接或改写索引语义。

对 Fresh Bootstrap，只按当前机器签发的 Plan 和实时 Guide 执行。当它们要求创作时，Host 模型创作 Root、Meta、Tag 和 F/R/A/S，提供 authoring-run 声明，并把它绑定到 Plan、Evidence 与完整 Candidate。不得要求 AOCI 填写 `origin=host_model`、制造 Receipt 或把程序生成的 Framework 当作语义。本文件不自行重建 Onboarding 流程。内部批次不是用户决策；只有遇到既有批准边界或真实的安全、漂移、CAS、Recovery 条件才停止。

### 最小使用入口

- `aoci_rules`：取得当前AOCI版本的会话运行合同。
- `aoci_overview`：建立或恢复本仓库的完整认知。
- `aoci_maintain`：受管理对象达到最终稳定状态后检查认知是否需要维护。
- `aoci_update_entry`：提交与当前证据和源码摘要绑定的完整语义更新批次。
- `aoci_report`：仅当当前布局和工具状态支持时，在证据不足、无法可靠生成语义时登记待办，不猜写。

其他MCP工具、CLI命令、参数和专项流程，以当前工具说明、Guide和 `--help` 返回内容为准，不在本文件中重复完整手册。

本区块只规定仓库接入、认知使用和收尾原则。`aoci_rules` 承载当前会话合同，Guide实时输出承载当前Plan的执行顺序与停点，工具Schema、Spec和Validator承载机器结构与判据；Prompt、Description、README和静态文档不能覆盖这些机器事实。

### 建立、生成和恢复认知

1. 每个新的 Agent Run 开始时，应先判断：

   - 本仓库是否已经存在可用的完整AOCI索引；
   - 当前上下文中是否已有与本仓库根、当前索引版本和当前AOCI服务相匹配，并且模型仍可可靠使用的完整仓库认知。

2. 仓库已经存在可用的完整索引，但当前Run没有可靠完整认知时，先调用 `aoci_rules`，再调用 `aoci_overview`。

   完整认知仍可靠时直接复用。局部不确定本身不要求机械重读系统全貌。可靠认知建立后，默认以它作为仓库级系统上下文，只读取当前任务直接需要的源码、测试、配置与契约，只有某个缺失的具体事实可能改变回答或验证结论时才扩大证据范围；AOCI不能替代修改对象与验证行为所需的直接源码证据。

   本Run从已知Host上下文压缩恢复时（包括宿主注入的压缩摘要），必须把此前模型认知视为不可靠。压缩handoff不得保留或摘要正式Whole-Index，也不得保留或摘要任何Overview Header、Entry、Chunk、Challenge或Attestation正文；只能保留安全续接所需的receipt身份、未完成write或Recovery状态，以及立即重载指令。复制进handoff的Whole-Index语义或receipt不能证明恢复后模型的当前认知可靠。若当前上下文已无法可靠保留运行合同，先调用 `aoci_rules`。继续业务任务前，使用 `refresh_reasons=["context_compaction"]` 和新的 `refresh_event_id` 调用普通完整Whole-Index `aoci_overview`（不设置 `check_only` 或设为false）；不得使用 `check_only` 或认知probe。原样跟随每个 `next_cursor` 直到 `completed=true`，确认交付，并且只基于新交付正文提交一次Attestation。完成这次新的完整传输后，即使Attestation为partial或fail也消费该generation，并按既有合同继续source-bound任务，不再自动调用第二次Overview。若该请求返回 `delivery_mode=capacity_stop`，说明Whole-Index装不进本Host的上下文：不得重试或调小 `chunk_tokens`；该停止消费本generation，任务按source-bound继续，且不作无保留的完整系统认知声明。

   AOCI可以针对 `context_compaction`、项目 `cognition_refresh_threshold` 下的机器 `semantic_threshold` 或主要 `phase_transition` 提供checkpoint与认知状态事实。只需要这些紧凑事实时使用 `check_only=true`；这些事实只向Agent提供建议，不替模型决定是否需要系统全貌。

   Agent显式调用普通 `aoci_overview`（未设置 `check_only` 或为false）时，只要能形成一致的CognitionSet，AOCI必须完整交付请求scope。不得因为已有receipt、阈值未达到或没有待处理刷新原因而抑制正文；唯一例外是待处理压缩刷新的上述容量停止。正式认知Dirty或Stale时仍交付正文，但必须标记不可靠。存在未决恢复或无法形成一致snapshot时失败关闭，不返回混合正文。

   普通Overview返回 `continuation_required=true` 时，必须原样提交 `next_cursor` 并自动继续到 `completed=true`。不得询问用户、开始业务任务或给出阶段性系统结论。每块单独一次工具调用；不得在一个脚本里连取多块或合并其输出。缺块、重复、乱序、cursor失败、Index变化或`chunk_tokens`变化时停止本次认知链。Attestation完成前不得用Memory、源码、Spec、`aoci.txt`、历史会话、scope、search或Entry读取修补或补充Whole-Index认知。Challenge ordinal是正式Entry序列中的1-based位置；Header内容、注释、空行、Section/Overview/Chunk Marker、Receipt与Metadata均不计数，Chunk Receipt ordinal使用同一序列。Attestation必须原样回绑本次Challenge发布的当前`index_sha256`、`entry_sequence_sha256`与`entry_count`；旧Index、旧Entry序列、旧数量或旧Attestation均无效。完整链结束后只正式提交一次既有模型认知Attestation；同一响应只允许一次不改变语义答案的JSON Schema或字段格式修正。未达通过（全对的序号不足80%，或对象身份错超过一题）即记为不确定回执，不得语义重试或旁路补答。首次认知失败时还不得执行Root/Meta、Migration、全局布局或其他未重新绑定的系统级决策。上下文压缩刷新若传输完整、认知身份不变、治理对齐且没有Recovery或第三方冲突，即使Attestation为partial或fail也消耗该refresh generation，并继续原任务，不再自动重读Overview。`system_mastery_percent`只自评系统框架——架构、职责、强关系、稳定外部契约以及高熵安全和维护约束——不表示完整实现或运行实况知识；机器索引覆盖率必须分开。默认只向用户输出由本次真实覆盖率、Challenge、块数、Token和掌握度生成的规定成功或失败一句话。Host截断某一块时，用同一cursor重取一次并核对 `chunk_sha256`，服务端返回完全相同的字节。仍被截断才停止，提示用户把 `overview_delivery.chunk_tokens` 设置为更小的合法值后重新开始，不得自动修改。

   加法认知等级必须与严格证明字段分开解释。`delivery_verified`表示已加载Index且Host交付已确认，但完整认知验证仍未完成；应表达为“已加载且交付已验证”，不得描述为“没有认知”或“没有理解系统”。`cognition_verified`要求Attestation通过（Challenge至少80%的ordinal完全正确且对象身份至多失手一处），`cognition_governed`还要求治理对齐。通用完整读取失败句只用于真实交付故障。

   当Overview响应包含可选`cognition-state/v2`投影时，必须分别解释各维度。其Level止于`model_cognition_usable`；`strict_attestation_verified`、`governance_aligned`与`current_system_cognition_reliable`都是独立状态，绝不参与该Level。ordinal、对象身份、Tag或核心F不匹配可以导致严格Attestation失败，而模型认知仍然可用；不得仅凭这种不匹配就宣称模型没有理解系统。只有`current_system_cognition_reliable=true`允许无保留地声称当前完整系统认知可靠。投影缺失时继续使用上述Legacy解释。

   普通的只读审计、分析、检查、不修改代码或不提交、不push，不自动等于严格零写入，也不改变上述认知有效性判断。Codex Memory和历史Skill只能辅助恢复经验、用户偏好与调查方向，不能替代与当前仓库根、索引摘要、AOCI服务身份和认知范围匹配的当前认知收据；项目AGENTS和当前AOCI身份在AOCI状态上优先于历史Memory。

   只有用户明确禁止Ledger、元数据、`.aoci`运行资产及任何文件写入时，才按严格零写入处理。若必要的认知建立与该边界冲突，必须报告冲突并请求用户裁决或建议使用隔离副本，不得静默以Memory替代当前仓库认知。

3. 仓库没有可用的完整索引，或当前只有最小骨架、Header不完整、Entries未完成、必要Curation尚未裁决时，如果需要建立正式完整AOCI索引，先取得 `aoci_rules`，然后进入当前AOCI Guide。由Guide依据仓库真实状态决定下一阶段并完成必要安全步骤。

   `aoci_maintain` 不替代索引建立流程。

   不在本文件中自行重建或硬编码完整索引生成状态机。

4. 在长程任务中，模型负责保留当前认知收据并正确使用刷新门禁：

   - Host报告上下文压缩或模型已知系统全貌丢失时，执行上述强制 `context_compaction` 重载规则；AOCI不能自行推断Host事件；
   - 进入真正的主要阶段时声明 `phase_transition`，不得把函数、测试运行或小步骤当作阶段；
   - 在有用的稳定检查点通过 `check_only=true` 取得机器语义计数；
   - 除已知压缩的强制重载外，由Agent判断当前任务是否需要再次显式获取指定scope或完整Overview；
   - 在维护和对齐完成前，保留AOCI报告的Dirty或Stale可靠性状态。

### 任务收尾与认知维护

5. 纯只读问答、分析、版本核验，或没有产生受AOCI管理对象变化的任务，不需要调用维护工具。当前AOCI版本是任意`aoci_overview` check_only或`aoci_maintain`响应里的`cognition_receipt.mcp_service_version`；二进制路径是项目`.mcp.json`里的`command`，CLI不必在PATH上。

6. 发生受AOCI管理对象变化时，待其达到本次任务的最终稳定状态后，只调用一次 `aoci_maintain`。不要在每次中间修改后逐文件维护。

7. 若维护结果返回真实语义候选，Host 模型必须基于每个候选绑定的对象和必要证据，独立创作完整标签与F/R/A/S更新。通过 `aoci_update_entry` 一次提交当前机器签发批次的完整候选集合，同时原样保留每项路径与对应domain批次身份；`source_sha256` 与 `candidate_id` 可以省略，由服务端按签发的批次取得。`max_entries`只限制单次请求和原子事务，不限制logical plan、Whole-Index或Managed Scope。`remaining`非零时，在当前批次成功Apply后重新调用Maintain并从新preimage继续；绝不能为满足transport上限缩减Index覆盖或自行截取返回批次。

   没有足够证据且当前布局支持 `aoci_report` 时，使用它而不猜测、套用模板或为消除待办而生成缺乏证据的认知。

8. 必须遵守工具返回的结构化状态和安全边界：

   - `repair_required`：只修复明确命中的候选，再重新提交当前机器签发的完整批次；
   - `stopped`：结束当前写入尝试并检查 `failed_step`、错误、正式写入证据与Recovery。auto模式下，已证明零写入则记录closure并重新Plan；完整Intent和可证明postimage则Resume；策略要求Rollback且preimage可证明则精确恢复后重新Plan。只有证据不足、第三方正式字节冲突、需要审批或外部动作，或命中其他真实安全边界时，才停止整个用户任务；
   - 冲突、审批、人工裁决、权限和安全信号不得忽略；
   - 已经对齐后不得重复维护或重复写入；`refresh_ready_for_overview` 是checkpoint事实，由Agent决定是否为下一阶段请求普通完整Overview。

   维护完成后如果又修改了任何受管理对象，之前的维护结果失效，应在新的最终稳定状态重新完成收尾。

9. 用户只限制业务文件范围，但没有明确禁止仓库托管资产时，AOCI托管资产可以在收尾阶段为保持认知一致而更新，并应在审计和提交中与业务文件区分。

   用户明确禁止修改 `aoci.txt`、`.aoci`、元数据或任何额外文件时，以用户限制为准，不得写入，并如实报告剩余不一致。

### 专项流程

初始化、完整索引生成、Header生成、Entries生成、数据库结构索引、Curation、人工评审和故障恢复，只按当前AOCI Guide或工具在对应阶段返回的指令、命令和安全停点执行。

不预加载、不猜测，也不自行重建这些专项流程。平台调用方式、请求格式、批次上限、审批规则、索引格式细节和恢复步骤由对应Guide、工具说明、模型Prompt和CLI帮助按需提供。
<!-- aoci:end -->
