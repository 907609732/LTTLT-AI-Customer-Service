# 本机 Key 与独立托管服务

托管服务返回 `daily_limit` 时，工作台显示「AI 接待已暂停」。正常重启桌面软件时，在恢复店铺前清除上一次的这条本机提示。工作区重建、切换页面不清除暂停，待核对的请求仍按原流程处理。服务端继续按实际额度校验每次请求。

## 2026-11-17 托管文字/图片分流（本机实现，未部署）

用户已确定：托管文字请求走 DeepSeek，含图片的请求自动走 Qwen3-VL，新账号默认只允许这两个模型、额度 100 次。实现只在本机工作树，未部署生产、未修改真实账号数据库、未调用付费模型。

- **出厂默认**：没有保存过 `trial_policy` 行时，`DefaultTrialPolicy()` 返回 `calls=100`、`model_scope="selected"`、`allowed_models=["deepseek-flash","qwen3-vl-plus"]`、`default_model="deepseek-flash"`。新账号首次登录按该额度发放。
- **已有策略不覆盖**：已保存的策略（包括旧的无 scope 单模型策略、`all`、仅 `deepseek-flash` 的 selected）按旧默认基底解码，不补齐 scope/allowed，不迁移、不改写已发放额度。旧策略继续原有的单模型/回退语义。
- **文字路由**：客户端不发送 `model`；文字请求与免费摘要使用策略默认模型（新装为 DeepSeek）、其次账号指定偏好。出厂双模型策略下，若 DeepSeek 不可用，文字与摘要返回 `503 model_not_ready`，在预留额度前中止且不转发上游，不会静默改用视觉模型；显式指定并获准的文字模型仍可使用。
- **图片路由**：未显式指定 `model` 且消息含 `image_url` 时，服务端在“当前允许且就绪”的模型中选择第一个视觉模型（按模型 ID 稳定排序，即 Qwen3-VL），再按该模型准入、计费与记录。允许范围内没有就绪视觉模型时返回 `400 vision_unavailable`，不预留额度。客户端显式指定非视觉模型又带图片仍返回同一错误，不静默替换。
- **能力投影**：`GET /api/client/me` 的 `capabilities.vision` 表示“当前能发含图片请求”，即存在就绪视觉路由；`model` 仍为文字默认模型，`max_images` 仍为 4。桌面 `managed-session.cjs` 原有的图片前置门因此可用，无需改协议、vendor 或渲染层。
- **计费**：文字与图片请求都按一次试用调用计（图片不另计倍率）；免费内部摘要仍免扣回复额度。
- **后台设置**：原生管理页“试用设置”顶部说明“次数只影响新发放额度、模型路由由范围控制，文字 DeepSeek、含图片自动 Qwen3-VL、每次扣 1 次”；范围已设置但无就绪视觉模型时显示琥珀色提示。未新增视觉模型字段或重设计页面。
- **上线条件**：本轮未部署，也未在服务端保存新策略。现有线上服务要获得该行为，需另行授权部署新二进制并在后台保存 `model_scope=selected`、`allowed_models=[deepseek-flash,qwen3-vl-plus]`、`default_model=deepseek-flash`、`calls=100`；仅升级程序不会改写已保存策略。

## 使用

设置 → 模型来源与托管账号，可选择本机自带 Key 或托管服务。现有用户默认保持本机，不读取开发者密钥，不自动登录或开启 AI。按用户 2026-11-16 明确要求，本机模式与所有托管账号共用同一个本机业务目录和平台登录分区：登录不再切换到空工作区，原有店铺、知识、会话和平台登录态继续可见。旧版 `managed-workspaces/<来源>/<账号>/` 目录保留在磁盘上，但不再读取或自动合并。

远程托管 API 和账号网站必须为 HTTPS 来源，不包含路径、查询参数或账号密码。按用户明确要求，本机预览例外允许带端口的 http://127.0.0.1，后台与 API 同源；启动见 独立服务端项目的 README.md。只有点击登录才打开所配置网站的设备授权页；用户在浏览器完成登录和授权，客户端显示确认码、实际账号及分配的额度。可以先在当前来源下登录，再保存托管模式并重启。改变地址后必须先重启，不能把旧来源的凭据发到新来源。

保存来源或切换托管账号后，AI 停止；账号改变后需重启恢复 AI。共用工作区不随登录状态隐藏，登录只决定托管 AI、团队和计费资格；未登录时仍可查看和编辑本机店铺数据。退出会停 AI 并移除本机凭据；服务端撤销不确定时明确提示，不假称已撤销。同一台机器上的不同托管账号会看到同一份本机业务数据，这是取消隔离后的已知取舍。

托管调用固定使用服务端分配模型与额度，不使用或回退本机服务商 Key。设置显示总次数、已用、占用、剩余、到期和模型能力，数值来自最近一次服务端同步，点击刷新更新；实际请求仍由服务端做最终资格校验。微信/钉钉/SMTP 及 28 类模型连接配置在独立管理网页中，不在桌面保存供应商凭据。

请求结果不确定、额度不足、账号停用等保留原生暂停与对账提示。用户需核对原会话和服务端用量，再明确勾选清除；清除不会重新请求或自动发消息。AI 正文（含合并的进店欢迎文字与转人工提示）默认逐条确认；店铺显式开启自动发送后，只对该店之后的新候选经同一会话复核门自动放行，临时无法复核保留候选供人工核对、不循环重试。旧候选不因来源或账号切换自动放行。

## 代码与数据

- 托管服务在独立 Git 仓库 `AI电商客服软件服务端` 中，保存固定上游、Go/React 覆盖层和相应许可。客户端通过已配置的 API 来源连接。
- shared/contracts/managed.ts 只定义无密钥 DTO；已有业务命令白名单增加来源/登录/退出/刷新/后台入口及明确清除提示，不增加任意网络或文件 IPC。
- electron/managed-controller.ts 复用固定 managed-session.cjs：设备授权、短期访问令牌、加密刷新令牌、刷新轮换和终止会话；凭据不返回渲染层。
- model-source.json 保存模式与公开来源；managed-auth/<来源哈希>/session.enc 保存系统加密凭据，last-account.json 仅为账号定位标识。业务数据统一保存在共用 `local-runtime` 目录和 `yunduo-local` 平台分区，不再按来源/账号建立业务目录；旧 managed-workspaces/<来源哈希>/<账号哈希>/ 仅作为历史文件保留，不读取、不自动合并。身份标识本身不提供授权，必须与实际恢复的服务端账号相符才放行。
- local-runtime 继续在统一工厂注入平台、完整会话、通用话术、压缩、trace 和确认门；托管 complete 走受限客户端 API。traceId 只在本机 options 转发，不发送给服务端；只有实际聊天 fetch 前发出提交证据，刷新令牌不冒充 AI 请求。
- 托管正文消耗回复额度，内部摘要通过受限 /api/client/chat/summaries 免扣回复次数，但仍记录实际供应商成本并受服务端限流；使用服务端的输出/消息限制，失败继续拒绝超限请求，不退回本机 Key、收费聊天接口或重发。调试区的模型来自实际账号能力，而不是残留的本机模型配置。

## 验证与运维

在独立服务项目运行 `npm run verify`，本机 Windows 预览可运行 `npm run build:windows` 与 `npm start`。客户端项目独立运行 `npm run check` 或针对性检查。桌面协议回归使用隔离回环夹具。

桌面测试入口通过 createLocalRuntime 的显式依赖注入。服务端构建、来源校验和测试由独立仓库负责。

切回本机模式并重启可继续使用同一份本机资料和密钥；旧 managed-workspaces 目录保留在磁盘但不读取、不自动合并，也不复制或覆盖。生产服务部署、DNS、证书及既有线上数据不由合并和本机测试自动修改。维护修改前必须读 独立服务端 CONSTRAINTS.md，禁止将生产初始化脚本用作测试。

## 2026-11-16 服务端模型范围

管理后台“试用设置”新增可用模型范围：全部已启用模型、指定多个模型。全部指当前托管连接目录中 ready 的连接，新启用连接自动纳入；不包含未配置的服务商。指定模式至少选择一个模型，默认模型必须在范围内。账号指定模型仅作为默认偏好：不可用或不在范围时，依次使用可用的全局默认、按模型 ID 排序的首个可用模型。没有可用模型时接口明确返回 model_not_ready。

策略字段为 `model_scope: "all" | "selected"`、`allowed_models: string[]`；原 `default_model` 保留。旧策略未设置范围时继续单模型行为，旧管理接口省略范围时保留已保存范围。管理员可保留临时失效的历史默认并修改额度；范围中引用的连接须先移出范围、解除默认和账号引用后才能删除。

客户端配置接口返回安全的 `models: [{id,name}]` 和有效 `default_model`。聊天接口新增可选 `model`，只能选列表中的模型；未传使用默认，显式选范围外或已失效模型拒绝，不静默换模型。同一 `client_request_id` 改选模型会返回 request_conflict，旧无模型请求的摘要保持兼容。渠道绑定、计费和限流仍使用原流程。

此次只交付服务端、原生管理后台和接口契约。现有桌面 `managed-session.cjs` 不转发 model、没有托管模型切换入口，仍调用服务端默认模型；桌面多选交互需后续接入，不能将此次接口测试当作桌面切换验收。识图能力仍受现有托管能力约束。未部署生产服务或修改本机实际策略。

## 1.0.18 人民币估算与多模型整合（2026-11-16）

沿用现有 New API / Gin / GORM 管理入口、二次验证与审计；金额计算复用固定上游已有 shopspring/decimal v1.4.0，不引入计费平台或另起钱包。

- 模型配置中每个 API 可填写输入与输出单价，单位人民币元/百万 Token；两项同时留空表示未配置，两项显式 0 表示免费。非负、最多 6 位小数、最大 999999.999999。
- 新调用接纳时冻结价格和实际模型，包括“未配置价格”的状态。后续调价不改旧快照。修改单价不重新检测供应商，不修改密钥、额度和余额。
- 既有调用有实际渠道和模型且与当前配置价格完全匹配时，可按当前价格回算，显示“按当前单价回算”；渠道未知、模型不符、没有价格或没有供应商返回用量均不计价。未知不当成零元。
- 概览、每日明细、账号汇总、逐次记录显示人民币估算、已计价/未计价调用和回算数量。使用精确十进制字符串传输；显示到 6 位小数，微小正金额显示 < ¥0.000001。
- 固定单价估算没有实现供应商缓存折扣、分时/阶梯、优惠券或税费，不等同于供应商账单，也不扣用户余额。DeepSeek/Qwen 的实际费率须由管理员依据采购方案填写。既有按次账本与原生钱包保留。
- 数据库仅新增模型价格与调用快照字段，既有行保留；无数据清除、密钥迁移、知识审核或消息发送。
- 整合已完成的多模型权限范围迁移，同时保留受限 PNG / OCR 兼容。生产更新仍按 独立服务端 AGENTS.md 单独授权，不因源码合入而自动部署。

参考核查：[New API 定价](https://docs.newapi.pro/zh/docs/guide/feature-guide/user/pricing)、[DeepSeek 定价](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/)、[Qwen3-VL-Plus](https://help.aliyun.com/zh/model-studio/qwen3-vl-plus)。原生定价是配额/售价用途，本功能分离为管理成本估算，避免把钱包金额误认作供应商成本。

## 2026-11-17 托管上下文策略读取

- `/api/client/config` 的 `policy_version`、`runtime_context`、`learning` 及原有 `default_model`/`models`/`max_tokens` 由 `electron/managed-context-policy.ts` 的严格 Zod 契约校验。隐藏 `system_prompt`、未知服务端字段、畸形顺序/预算/来源或关闭人工审核都使新学习不可用；不会用本地默认值伪造启用状态。
- `ManagedController.contextPolicy()` 只在主进程读取；vendor `managed-session.cjs` 的 `config()` 仅执行固定鉴权 `GET /api/client/config`，不接受调用方 URL。缓存最多 60 秒并绑定当前 `apiOrigin` + 已登录 `userId`，账号变化、来源保存、注销、过期/需重启状态立即清除；等待响应前后复核账号，晚到结果直接丢弃。
- 聊天正文只允许类型化 `purpose=reply|learning`、非负整数 `policy_version` 和 `learning_source=pdd_detail_text|pdd_detail_image`。vendor 按白名单重建正文，客户端 `max_tokens` 或其他任意字段不会发出；旧正文保持原语义并省略新字段。`backend.cjs` 仅从显式标记的 `KnowledgeModelPort.complete` 输入转发用途/版本/来源，现有回复和试问调用保持省略。
- 旧服务端缺少策略字段或配置读取失败时，新学习显示未开通，既有聊天继续由服务端约束；不会停用或伪造本机 Key 路径。`serviceRequest` 仍只允许既有团队/计费端点。2026-11-17 当时没有获批的直接详情页学习调用方；2026-11-19 起桌面已验证详情页学习调用的源码接线，仍需兼容的线上服务端，见下节。
- 接待知识预算只在当前托管账号安全投影的 `runtime_context.enabled=true` 时生效：先由本机已审核 resolver 以 50 条 / 60,000 字符候选窗口确定冲突胜出、范围和有效期，再按 `retrieval_order` 用 `retrieval_budget` 选取完整 citation；binding 固定最前、template 固定最后，store/canonical 仅交换预算填充顺序。超预算条目整条省略并累计 omitted，不裁剪问题/答案/来源引用。
- 预算按现有 cl100k_base tokenizer 对完整序列化 citation（含元数据）在独立 worker 中批量计量，不按字符估算，也不在主线程逐条长文本分词。最终引用继续走 resolutionId→trace 与 `validateCitations` 发送前复核；撤回、过期、跨店或范围变化会阻止发送。本机 Key、策略停用、旧服务端缺字段或配置读取失败回退既有 10 条 / 24,000 字符路径，不中断已允许的旧回复流程；16K/8K 压缩与人工确认门不变。

## 2026-11-17 服务端上下文策略执行

托管聊天接口在原请求体上增加三个可选字段：`purpose` 只接受 `reply`/`learning`，`policy_version` 只接受非负整数，学习调用必须携带 `learning_source`（`pdd_detail_text` 或 `pdd_detail_image`）。`null`、字符串、小数、负数、未知 purpose 或未知来源均按无效请求拒绝，不会进入额度预留。省略全部新字段的旧调用保持原请求摘要和回复行为；显式 purpose/version/source 参与请求摘要，因此同一 `client_request_id` 不能改用途、版本或来源后复用旧结果。

显式 `policy_version` 与服务端当前策略 revision 不一致时，在预留额度前返回 409 `policy_version_stale`。已成功请求的原样重放在策略更新后仍按原摘要返回缓存结果，不重复扣减试用次数。学习调用还要求 `learning.enabled=true`、来源在 `allowed_sources` 内、账号已启用，并受策略视觉开关和获准通道真实上游模型能力约束；图片 parts 必须与声明的文字/图片来源一致，否则返回 400 `learning_source_mismatch`。关闭时返回 403 `learning_disabled`，来源未允许返回 403 `learning_source_not_allowed`，策略禁用图片学习返回 403 `vision_disabled`，非视觉上游模型沿用 400 `vision_unavailable`。客户端声明的来源只是声明，服务端不能证明商品页面的真实来源，也不宣称已抓取或验证买家页面。

当前模型学习接口不会自动写入知识库，也没有可信的商品身份字段，因此 `max_calls_per_product` 只保存和下发配置，尚未执行单商品限流。`requires_review` 固定为 true 代表后续知识写入必须走审核；管理页明确显示这些边界。2026-11-19 桌面只把已采集的拼多多商品详情资料接入该学习接口，仍不会自动写入或发布知识。

客户端提交的 `max_tokens` 不参与上游请求。回复沿用试用策略的 `MaxTokens`；学习使用策略 `max_output_tokens`（512..4096，可高于旧的 512），但不会突破策略上限。接待新规则启用时，服务端把 `runtime_context.system_prompt` 作为首条 system 消息只发给上游，客户端配置、错误和调试日志都不返回该文本；固定上游 logger 的 `lingtu_internal` 替换保证 DebugEnabled 时请求字节被替换为 `managed relay event`，未修改生成的上游源码。模型完整回显规则或较长直接片段时，响应清洗失败关闭；语义改写不能可靠识别，管理员不得把密钥或凭据放入提示词。

显式 policy-aware 调用，以及已启用隐藏接待规则的旧调用，按获准通道实际上游模型使用既有 tokenkit 估算文字输入，包含隐藏 system prompt、排除 base64 图片，超过 16384 token 在预留前返回 400 `context_too_large`；未启用规则的旧调用保留既有上限。图片仍沿用既有 PNG/尺寸/数量校验。策略记录损坏时所有调用返回 503 `configuration_unavailable`，避免默默绕过管理员已保存的接待规则。`managedUsage` 增量 `purpose` 列由现有 AutoMigrate 迁移，账号日额度、并发、结算、成本、不确定结果和模型准入不变。

本机隔离测试覆盖上述分支及既有 chat/idempotency、vision、client projection 回归；未部署生产、未调用付费模型，也未验证真实商品页面来源或供应商实际计费。

## 2026-11-19 桌面商品详情学习接入

- `electron/knowledge/learning.ts` 不再把学习请求当作普通 reply 发送。托管模式下，`electron/managed-learning.ts` 只接受当前店铺为 `pdd-web`、商品关联有效、并由知识采集器生成的静态/动态详情文字或图片资料；其他平台、普通文档/聊天导入、未知标签、非拼多多 URL 都明确拒绝，不能自行声明为 `pdd_detail_text`/`pdd_detail_image`。
- 每次学习任务启动前和每个实际调用前都会严格读取 `/api/client/config`：学习不复用接待路径最多 60 秒的策略缓存。只采用返回的当前 `policy_version`、`learning.enabled`、`allowed_sources`、`vision_enabled`、`max_output_tokens` 与 `max_calls_per_product`；不会在旧服务端上伪造启用、revision 或来源。普通 reply/trial 仍省略新字段。
- `electron/runtime/knowledge-pipeline-assembly.ts` 动态转发 `prepareLearning`：托管模型安装后真实 learner 能获得该能力，local Key 仍没有该属性，不会被误标为托管。
- 付费调用继续复用现有托管 `chat` 传输、当前账号、原生请求编号、60 秒超时、取消信号、owner 与错误处理；没有新增 URL、Key、IPC 或摘要绕计费路径。submitted checkpoint 只在 vendor managed queue 的 `isCurrent` 边界触发；本地 runtime 在该边界同时检查来源、持久暂停/`modelIssue`、账号和取消。已知计费前拒绝落为 `failed` + ready checkpoint；未知结果仍进入人工 `needs-confirmation`，不自动重试。
- 启动预估的消费在单个 repo 事务内复读、建任务和清空 estimate；并发启动同一 estimate 只创建一个任务。单商品调用上限按真实 `storeId + productId` 汇总根商品、SKU、文本分段和图片分块，在建任务和提交前拒绝，不截断批次。
- 旧 submitted/`needs-confirmation` 任务不自动重放；旧 local Key 估算仍可继续，旧托管估算要求重新估算。估算、单件/批量、OCR、视觉路由、草稿审核与 uncertain 人工重试门保持不变。
- 部署前置：线上托管服务必须提供“2026-11-17 服务端上下文策略执行”一节所述的当前策略投影和学习校验。旧服务端会收到桌面明确的“需要服务端支持、学习请求未发送”错误；本文不表示线上服务已升级或已修复。

## 2026-12-04 桌面商品学习限流与并发

- 仅当前托管学习请求返回 HTTP 429，且响应同时包含 `error=learning_rate_limited`、`rate_limit_source=lingtu`、`charged=false`，才把对应请求恢复为待提交并保留已完成进度。
- `Retry-After` 支持秒数与 HTTP 日期。到期只重试对应请求；再次收到明确未扣费的限流响应时，按新等待时间处理。缺少有效等待时间时暂停并等待手动继续；暂停、取消可停止自动重试。
- 上游 429、计费状态不明的 429 或已提交但结果未知的请求，保留人工确认。历史待确认任务不自动重放。
- 并发上限取托管预检批准的 `maxConcurrency`，客户端接受整数 1 至 4；省略时按 1 处理。提交前发现额度下降时收紧并发，已收到的响应按任务顺序推进进度。服务端实际配额以当前账号返回的策略为准。
