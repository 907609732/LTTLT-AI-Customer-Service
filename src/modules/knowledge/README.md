# knowledge 模块

2026-11-29 图片弹窗工具栏「批量应用」改为「批量开始训练」（用户指定）：批量填说明输入框与 `applyBatch` 一并移除；新按钮一次确认后逐张调用单图理解并写入草稿，单张失败只记在该行并继续其余图片，结束提示“批量训练完成 X / N 张”。训练期间互止单图训练与保存修改；单图确认式训练与整件训练入口不变。

2026-11-29 界面入口精简（用户指定）：删除商品卡与「编辑图片与AI训练内容」弹窗里的「商品训练」按钮（弹窗内保留「开始训练→训练资料预览→继续商品训练」路径，商品训练面板仍可从商品编辑区「商品训练 / 综合知识包」页签进入）；商品卡「编辑」按钮改为主色蓝色填充并更名「整理知识库」，行为不变（打开图片与AI训练说明弹层）。图片卡片的「AI训练状态」快捷标签行（暂未进行AI训练/已人工标注/图片理解完成/忽略不训练）整行删除：该状态仅是弹窗内界面预览、从不写库，卡片缩略图下的真实状态标签继续来自 `sourceSummary.imageTraining` 投影，不受影响。随删清理 `QUICK_STATUSES`、状态写入与 `.kie-tag` 样式，弹窗内 `DraftImage` 不再含 status；文案同步去掉“状态标签”表述。

2026-11-29 “训练完成的 AI 知识库”显示 `ai_empty_content`：整件训练入口此前漏传 learning 用途，且4096输出额度可能被模型默认思考消耗。用户追加要求后改为 `purpose=learning`、`localLearningThinking=provider-default` 与32768总输出 token（思考＋正文），保留服务商默认思考。`source-pipeline` 读取安全完成元数据，对空正文、输出截断和过滤返回中文错误，不保存不完整训练稿、不把推理当知识或自动重试。输入仍完整发送、等待完整响应，成功只保存待审核稿。本次用户要求不跑测试，仅编译与重启核对。

2026-11-29 整件商品训练 JSON 的图片 `text` 之前始终为空：图片说明以知识条目保存在 `entries`（已审核），不写回原始图片来源，而 `buildProductTrainingInput` 只读来源自带的 `image.description`。现在 `buildProductTrainingInput(sources, descriptions)` 支持按 `imagePath` 合并已审核说明，优先用数据库说明补 `carousel/detail/sku` 的 `text`，来源自带描述仅作兜底；主进程 `train-product-knowledge` 用 `listImageTrainingDescriptions` 汇总传入，界面预览用最新商品卡 `sourceSummary.imageTraining`（保存说明后 `refresh` 会更新 `products`）传入，保证预览与实际发给模型的文本一致。未审核的模型草稿不进入训练输入。

2026-11-29 整件商品“训练资料”弹窗按用户要求取消本地输入预算：本机 `train-product-knowledge` 通过主进程私有 `localInputBudget=unlimited` 跳过 token 计量的60秒截止及本地窗口拦截，完整提交已预览资料。服务商容量错误如实反馈，单次4096输出请求和无响应超时保持；本次不改普通试问/综合学习/托管预算，不自动提交模型或通过审核。

2026-11-29 “开始整理知识库”右侧新增思考范围选择（高/最大/关闭，默认关闭）：选择随 `product-review-organize.thinking` 传入主进程并冻结在整理子任务 `payload.organizeThinking`，重试/继续沿同一档位，“重新整理”沿用上次冻结档位。本机模式 high/max 只下发标准 `reasoning_effort`，不再附加禁思考字段；off 沿用已核验禁思考协议；托管模式剥除。vendor 仅可选透传 `reasoningEffort → reasoning_effort`，不选择档位。`KnowledgeJobProgress` 用 `aria-label="思考范围"` 的 select 显示三档，选择经 `organizeState.thinking` 与 `startOrganize(thinking)` 传递，未接入整理能力时不显示入口与选择；活动/未就绪时与按钮一同禁用。

2026-11-29 修复“通过审核/发布整理稿后，已落盘的AI补齐建议消失、再点尝试自动补齐报知识包已变化”：人工补充视图不再用整份学习计划CAS判断建议能否显示，来自自动补齐子任务的建议只核验自身问题、未回答状态、真实原料当前性、图片SKU范围与上下文指纹；父计划模型配置或本任务整理发布版本推进不再隐藏真实保存的建议。新增 `humanReviewPlan`：仅当商品包版本等于本任务整理发布/撤回后的 `product-organize-baseline` 且本任务确有已审核整理子任务时，把冻结计划重定位到当前版本；读取、免费保存回答、自动补齐和提交补全都适用，其他知识包改动仍拒绝。没有已落盘建议时点击“尝试自动补齐”会按当前版本真实创建并执行；已有建议且上下文未变仍复用原建议，不重复计费。来源/图片/问题真实变化仍会隐藏建议，建议仍须逐条采用后才进入回答草稿，不会自动保存或发布。

2026-11-27 “资料处理完成，待人工补充”按钮行在“尝试自动补齐”右侧新增蓝色实心“开始整理知识库”：仅集中问题已加载、回答可编辑、无未保存回答、无活动AI建议/整理任务且本机接入整理动作时启用，点击即调用模型并计费。product-review-organize把当前图片理解、来源输入、逐批综合候选、冲突/未知、人工问题与已保存回答、自动补齐建议投影成精简JSON（不含内部ID/证据/指纹）；输入先按已核验窗口核验，超限在创建任务前停止，不截断或分批。子任务正常只调用一次，未知结果不自动重发，暂停/取消/明确重试复用原jobAction。

KnowledgeProductQuestions显示独立“知识库整理任务”状态块（仅非succeeded），活动期间禁止采用建议、保存回答、提交补全与再次整理并给出明确提示；product-review-organize-read按需返回AI原文及approved/publishedVersionId，失败或未完成时正文为空、只显示真实错误。KnowledgeProductPackage把面板正文整体切换为可编辑大输入框（标题“商品知识库整理结果”与“返回知识包”），编辑先经“保存修改”写入organizeEditedText（AI原稿保留、CAS校验），有未保存修改时不能通过审核，关闭/页签切换会先保存；右上角“通过审核”把当前正文发布为该商品正式知识（程序结构/来源校验＋本次人工确认，策略quick、证书manual），按钮随即变“撤回审核”，已审核时正文只读、需先撤回再改，撤回只撤本次正式包；替换既有正式包或触及人工保护知识时按仓储规则提示或被拒绝。同一整理任务不再自动弹回输入框并保留本次会话编辑，重新打开面板按真实保存内容显示，存在结果时原面板提供“查看整理结果”。整理子任务不投影为整商品学习进度，商品卡learningJob、面板currentJob/reviewJob均排除payload.organize。

2026-11-27 待人工补充的“取消”右侧新增“尝试自动补齐”：仅问题已加载、本机能力已接入、无未保存回答和未完成建议子任务时启用，明确调用模型计费。product-review-auto-fill生成独立AI建议草稿，不替代人工回答或正式发布；已有人工回答和新输入都不覆盖，真实未知继续保留。逐条点击“采用此建议”才进入普通回答草稿，再按原免费保存（关闭保护也仅保存已明确采用的草稿）。建议子任务未结束时禁止采用、保存或提交人工补全，避免改变回答版本中止付费结果。

自动建议状态从按需review-read轮询及任务修订读取，区分自动补齐累计提交与本子任务提交，显示真实完成批数和错误；暂停、继续、取消和未知结果确认复用该子任务原jobAction。主综合面板、问题面板选择及商品卡learningJob均排除payload.automaticFill，建议子任务成功不能冒充整件训练成功或压掉待人工主任务。未接API能力不展示入口，未知建立任务响应保留同一requestId，UI不自动重发付费任务。

自动补齐按主进程真实结果分列有效补齐建议、建议保留未知、未取得合格建议；旧记录无分类计数显示未记录，不按请求数推测。部分批次已取得的合格建议按需可见，逐题autoFillIssue保留原因并供人工填写，不自动替商家选择保留未知。子任务succeeded只表示尝试处理结束，有未解决问题明确显示部分待人工；主任务继续待人工补充，不能声称整包知识通过。旧已收到的引用错误恢复先本机重验，合格返回不重发，不合格时仅明确提交一次带具体引用约束的纠正请求并计费；网络未知仍不自动重发。有效建议、采用、免费保存和人工发布边界保持。

2026-11-27 人工问题图片对照：KnowledgeProductQuestions按问题分栏，左侧直接显示本地来源图片、路径和全部原文，右侧填写补充/未知备注；输入正文自动选中补充回答。同图同来源重复描述合并显示，图片可放大，读图失败保留输入并可重读；不同问题共用最多64项表单内资产读取。只读view由主进程基于原输入证据补imageAssetId，旧问题无需重建，换图、移除及外店来源不猜配。loadAsset由ManagerView→Package→Questions经既有client.asset传入。付费补全的真实user消息带humanAnswerReferences逐项关联回答input、原问题、图片来源/路径及SKU，问题本身不能作能力依据；免费保存和发布规则不变。

2026-11-27 集中人工补充：新版商品面板的product-estimate显式冻结collectQuestions=true，先处理全部资料，普通知识疑问汇总数量，技术故障与未知提交仍真实停止。旧失败任务只能由用户明确选择“继续处理剩余资料，最后统一补充”并携带任务修订升级，不自动重试原候选。进度按batchIndex/唯一batchResults计资料处理批次，cp.batches仍只计独立校验通过批次；资料处理完与正式知识可用分开。

集中问题通过product-review-read按需读取，KnowledgeProductQuestions显示问题、SKU、来源原文与“查看来源”，机器校验细节折叠。product-review-save只免费保存questionId/decision/text，回答可选择keep-unknown；源指纹/回答修订冲突保留页面输入。关闭、切页和查看来源只走同一免费保存保护，绝不触发AI补全。全部问题明确回答或保留未知并保存后，单独“提交已保存回答并AI补全（会计费）”才发送product-review-complete，使用同一请求ID防止不确定响应后重复建立付费任务；不自动重试或发布。补全任务展示本轮、此前及累计真实提交，不能把子任务从0开始当作旧费用消失；用量仍由主进程真实记录。

常驻query.jobs的只读productLearningJobView使用原始任务计算安全进度，再公开副本。所有商品任务剥离checkpoint.humanReview与batchResults；新集中/补全子任务进一步去掉payload.inputs、completionContexts、resolvedUnknowns以及检查点中的候选、原响应、纠错正文和图片原响应，保留控制字段、计数与图片/来源ID。safe humanReview仅含phase/questionCount/answeredCount，问题和回答通过按需接口读取；仓储原数据与未进入新流程的旧公开字段不变。旧升级仅追加checkpoint.collectQuestions，进度同时识别payload标记、检查点标记和humanReview存在，不改旧payload即可准确区分已处理批与通过批。UI调用复用manager-service泛型pipeline及manager-controller原有店铺/工作区租约，不新增网络、IPC或组件直连桌面能力。

2026-11-27 批次进度区分已生成候选与已通过独立校验：fusion.completed保持当前已生成候选口径，不能以此宣称已通过；validation.passedBatches只从标准/高精度任务实际checkpoint.batches数组计数，旧记录缺依据显示未记录，快速模式不宣称独立校验。最后一批即使候选数已到总量，校验失败仍保留当前批并显示已停止。independentChecks仅标已记录检查次数，不代表通过次数或模型请求总数，旧失败计数不据提交量反推；实际提交/usage历史保持原样。

2026-11-27 旧图片待核实限制错误的只读恢复入口：仅整件任务failed/received、当前批存在、fusion或repair阶段且错误精确以前缀“图片待核实限制未按unclear保留：”开头时，安全retryTarget为received，按钮显示“使用已返回结果继续”。沿用retry-received动作，由主进程重新核验当前来源和旧返回后本机整理，不重复生成本批；核验不通过明确拒绝，后续独立校验及剩余批次仍可能计费，不能预告成功或发布。未知submitted、图片only与其他错误继续原流程。

2026-11-26 手动恢复按实际范围说明：整件学习当前批的已收到失败显示“修正并重新生成本批（会计费）”，保留已完成图片和此前批次，说明生成、独立校验及格式重试都可能计费，不承诺一次通过或自动发布。图片片段与无当前批的跨批校验分别标注，旧非商品学习文案保持兼容。manualRegenerations显示为“新版手动修正”，只计新纠错协议真正提交的手动生成次数，与submittedCalls、totalRetries分列；按钮点击不预增计数，旧任务缺字段显示0不代表历史上没有点击过旧版重试。旧提交历史与usage保留，不据此反推旧版无反馈retry次数；未知提交继续走原确认流程。

2026-11-26 综合页滚动修复：商品知识包是固定高度knowledge-workspace的直接flex子项，必须在剩余高度内flex:1、min-height:0并启用纵向滚动；保留标题与页签固定，不改整个弹层的overflow。问答、原始资料和试问仍使用原滚动容器。界面验收需用真实mouseWheel验证下方图片与底部可达，scrollIntoView能移动被裁剪内容，不能据此认定鼠标滚动可用。

2026-11-26 商品训练进度按真实阶段拆开：独立图片/来源位置/重复位置、当前图像片段、综合批次、独立校验和人工审核分别显示；图片27/27不代表整包完成，失败时保留的图片结果按轮播/详情/SKU路径命名、折叠查看正文与完整响应。实际提交/重试与累计模型等待继续独立计数，当前输出预算只显示安全数字。KnowledgeJob.productLearningProgress是query.jobs主进程只读投影：按当前本店root/SKU来源、路径、实际资产SHA与plan各像素cacheKey核验complete/stop，不用已遍历图片或请求数假定完成，不公开内部逻辑hash/输入资料。images受信查询仅给原像素结果附displaySources，不写入像素缓存或任务；旧图同路径换字节、SKU范围变化不能冒充当前完成。异常旧checkpoint在展示DTO归一为未知对象，不修写数据库、不重放模型。

2026-11-27 本机拼多多商品综合学习新UI显式选择unlimitedCalls/autoRetry：JSON语法或字段schema错误带具体约束自动纠正1次，再错停止并反馈；已知length截断保留最多3次安全扩容，无空间不原样重复；空正文或外层协议等其他明确返回异常按既有安全策略最多3次，连接中断和结果未知不自动重发。进入一次JSON约束纠正后，仍有格式、空正文或截断均停止，不追加循环。旧已收到schema/JSON错误手动恢复沿retry-received直接提交1个带约束纠正请求，不先普通生成；对应界面只按主进程已知错误前缀说明本次1请求，其他批次保留生成和校验说明。这取代旧“所有格式错误最多3次”的界面说明；集中人工语义补充、手动按钮路由、实际提交和历史重试计数不变，不把一次结构纠正当作整个多批任务只有一次调用。非流式请求无60秒截止，可暂停或取消；maxCalls仍为估算而非无限任务硬上限，旧有限调用默认false，正式发布仍须独立人工整包审核。详见PRODUCT_KNOWLEDGE_PACKAGES。

商品综合知识包首期新增详情内知识包页签，复用商品卡、任务进度、来源查看及受信知识桥。KnowledgeProductPackage展示图片理解、草稿差异、异常、实际注入文本和人工整包发布；编辑只保存新草稿，关闭/切页前保存失败保留人工内容。标准学习为默认，快速/高精度和强制重学先估算确认；托管及其他平台不启用新学习。技术及验收边界见../../../docs/PRODUCT_KNOWLEDGE_PACKAGES.md。

知识包保存期间禁用事实编辑与其他请求操作；关闭保护等待同一在途保存，不重复提交修订校验。保存失败保留人工草稿。未保存时撤回、历史恢复入口和处理函数均阻止切换正式指针，提示先保存。

商品训练状态与进度优先显示“学习等待确认／学习已暂停／学习失败”；只有排队或运行中的任务显示图片、综合、校验等阶段，历史检查点不能遮盖实际停机状态。旧问答学习任务不影响商品知识包状态，正式包有效性判断沿用原规则。

单图复看任务（imagesOnly=true）只刷新图片结果列表，不覆盖综合页选中的整件商品任务；单图succeeded不能把旧整包失败/取消改成待审核。图片complete/stop仅表示模型返回完成，真实文字、品牌及适配语义仍须审核，不能将它当作识图正确证书。

2026-11-25 恢复可见的商品训练导航：每张商品卡提供主色「商品训练」按钮，详情提供「商品训练 / 综合知识包」页签，与「试问」分开。图片编辑弹窗也可前往商品训练；未保存的说明须先保存，避免跳转丢失。三个入口只打开本店根商品的知识包面板，不估算、不调用模型、不发布；面板首次显示「开始商品训练…」，已有包显示「重新训练…」，先估算并确认预算后才请求。本机 Key＋拼多多可训练，其他通道保留查看并明确提示限制。这是新的综合学习入口，不恢复旧卡片直接发起问答学习的行为；详见 [KNOWLEDGE_CARD_ACTIONS.md](../../../docs/KNOWLEDGE_CARD_ACTIONS.md)。

2026-11-25 来源三库与分组导出：原始资料页的当前、其他、历史三组共用 shared/knowledge/source-group 分类，分别提供导出 JSON。沿用既有 knowledge export 受限请求，新增三个 source-\*-json 格式。存储迁移与备份恢复在主进程 knowledge/storage 装配，见 [KNOWLEDGE_STORAGE.md](../../../docs/KNOWLEDGE_STORAGE.md)。

2026-11-25 原始资料页整理：当前有效商品快照优先，其他来源和历史/已移除资料分别折叠。每份来源的原料 JSON 默认折叠，仍经原有入口查询版本记录。`KnowledgeManagerView` 仅做现有 sources 的分组排序和展示，数据读取契约见 KNOWLEDGE_CARD_ACTIONS。

2026-11-24 商品文字原料：原始资料内的完整平台快照使用 KnowledgeProductRawMetadata 分组展示基本信息、属性、描述、服务承诺、配送规则和覆盖状态，旧记录显示未采集，JSON及版本查看保留。只使用既有受限知识库服务；商品卡图片编辑/单图训练入口不变。服务配送来源仅绑定本店商品，导入不发模型请求或自动审核，详见PDD_COLLECTION.md。

2026-11-24 商品卡「编辑」改为图片与AI训练说明弹窗：新增 `KnowledgeImageEditorDialog.vue`，按用户给的样式实现头部/工具条/图片行/底部；数据来自卡片的 `imageTraining` 投影，缩略图仍走 `client().asset`。训练说明「保存修改」经新 pipeline 命令写入知识库（直接已审核），单图「开始训练」需确认后调用一次视觉模型，按固定训练指令返回严格 JSON 再写库；错误或路径不一致不写。图片上传/文件名修改/状态标签仍为界面预览。详见 [KNOWLEDGE_CARD_ACTIONS.md](../../../docs/KNOWLEDGE_CARD_ACTIONS.md)。

2026-11-25 商品卡新增「通过审核」主按钮：复用单商品“审核所选草稿”+原 publish 命令发布该商品全部草稿，超20条确认，完成刷新计数，无新接口；详见 KNOWLEDGE_CARD_ACTIONS.md。

2026-11-25 商品卡新增“原始资料”按钮：直接打开商品编辑区并定位到“原始资料 / 来源版本”页签，省去先点“编辑”再切页签；复用 `openProduct(row, 'sources')`，无新 IPC/服务调用。

2026-11-24 按用户要求精简商品卡片：删除“识别图片文字”“开始学习”“解除关联”三个按钮，卡片只保留“同款备份”“原始资料”和“编辑”。主进程 OCR/学习/解除关联能力与数据不变，OCR 预览组件暂无界面入口；学习改从商品编辑区“原始资料”或通用问答整店学习发起，解除关联仍可用批量操作条。变更范围、保留代码及恢复方法见 [KNOWLEDGE_CARD_ACTIONS.md](../../../docs/KNOWLEDGE_CARD_ACTIONS.md)。

2026-11-29 整件商品「开始训练」先弹训练资料预览：新增纯函数 `src/shared/knowledge/product-training-input.ts`，把已采集的静态资料、服务与配送、单图说明和 SKU 动态价格合并成 productId/title/attributes/categoryPath/serviceCommitments/shipping/carousel/detail/sku/notes 结构的 JSON，只读投影、不发模型、不写库；占位描述「暂未进行AI训练」不进入文本，缺静态资料返回 null。弹窗内新预览层展示该 JSON，「继续商品训练」再导航原学习工作区；「商品训练」按钮保持直接导航。

2026-11-24 采集排障：`KnowledgeJobProgress` 对 collect/daily-check 在任务下方显示“查看采集诊断日志”，使用共享受限schema解析已有checkpoint.diagnostics，纯文本渲染最近80条；旧任务没有记录时明确提示继续后生成新日志。日志由主进程采集器产生并脱敏后随任务保存，不由组件读取平台网页或文件。无新IPC和依赖，详见 [PDD_COLLECTION.md](../../../docs/PDD_COLLECTION.md)。

文字接待和训练场按需从已审核知识查询单品与 SKU。工具只读和快照有效期约束见 [PRODUCT_REPLY_TOOLS.md](../../../docs/PRODUCT_REPLY_TOOLS.md)。

2026-11-15：新增独立 `#/knowledge` 管理窗口及SQLite统一审核知识接线，见 [KNOWLEDGE_LIBRARY.md](../../../docs/KNOWLEDGE_LIBRARY.md)。`KnowledgeManagerView` 组合商品卡、草稿编辑器与审核对话框，模块状态在 `manager-controller.ts`；服务经共享窄桥调用。下文旧页面的“启用并保存”不再发布：兼容保存/导入生成草稿，必须进入独立知识库审核。目录优先的拼多多只读采集已注册；专用KnowledgeCatalogDialog显示跨页数量并禁用未核对范围全选。文件导入、图片/扫描件及当前模型学习已通过同一dispatcher接入；每日09:00安静检查、待学箱、CSV/JSON兼容导出以及全库/同款备份恢复已接入；平台采集和导入只记录原料/待审稿，不发布答案。商品内“原始资料”明确提供本商品导入/学习入口；归档聊天选择日期范围、预览实际记录后导入，详见KNOWLEDGE_LIBRARY的当前功能章节。

职责：意图、知识、训练、模型与禁用词界面。

公开入口：index.ts。跨模块必须从该入口引用，禁止访问 components 或 demo 的内部路径。

界面入口：ShopIntentPanel、ShopIntentLearnPanel、ShopTrainingPanel、TrainingCorrectModal、ShopKbPanel、ShopBannedWordPanel、IntentEditorModal、ExampleDialog、ModelSwitchModal。模型定制独立页面与公开导出已移除，店铺提示词/字数上限统一在店铺基础设置的“客服风格”维护；规则存储和历史方案保留。

当前业务状态：ShopIntentPanel、ShopBannedWordPanel、ShopTrainingPanel 已接意图知识、规则方案、禁用词和训练。ShopIntentLearnPanel 可选择本机已有资料、平台商品和平台聊天；本机来源仍复用商品规格、当前会话快照及明确“问：/答：”文本。平台来源经过可注入端口读取实际平台资料，任务、范围、游标、候选和审核记录持久化。两类来源均需人工确认后新增停用知识包。ShopKbPanel 录入本店指定商品的尺码规格，经过相同预览确认入库。来源审计以停用条目随包持久化并随 JSON 导出，不参与检索；意图编辑器只读展示并强制保持该条目停用。审核后在意图知识页显式启用知识包。

候选只整理已实际取得的文字，不运行模型，不证明事实正确。本机商品仅预览第一页最多 100 条，本机聊天最多 100 组相邻买家/客服纯文字，这些快照不能冒充平台主动采集。平台来源逐页记录实际可访问范围，达到上限、平台总数未覆盖或分页失败均明确为部分范围；读完平台声明范围也不代表平台全部资料。聊天必须显式选择北京时间起止日期，媒体和非相邻买家/客服回复不会被猜成问答。上述旧页面不具备PDF/Word/OCR；新独立知识库已接入文件解析/当前视觉模型及同款共享审核，详见KNOWLEDGE_LIBRARY。无人审核自动启用仍不提供。来源容量受上游 4000 字答案限制，超限拒绝而不截断。原文与人工修改结果同时保留；来源审计是可维护的本机记录，不是防篡改日志。

本机领域逻辑见 learning.ts，现有命令适配与重复检查见 services.ts。平台契约见 `src/shared/contracts/platform-learning.ts`，主进程工厂见 `electron/platform-learning-service.ts`。传入当前账号业务目录后，服务以临时文件、flush 和 rename 保存 `platform-learning.json`，最多保留 100 个任务和 10000 个候选，不静默淘汰审核来源。任务与去重指纹绑定本地店铺、平台账号及平台店铺身份；每次采集和入库前后均检查当前工作区租约和平台身份。重启未完成任务暂停，关闭服务取消在途读取并保留暂停进度，恢复必须人工操作；取消或切换后的迟到页面不会入库。磁盘写入失败停止任务，游标留在上次成功页。

主进程 `PlatformLearningPort` 提供 `assertActive/identity/collectProducts/collectChats/listPacks/savePack`。采集端口只接受已验证身份、范围、游标和 AbortSignal，必须返回真实页面身份、资料、下一游标、耗尽标识、采集时间及准确范围；不能用本机历史快照实现平台端口。知识写入复用上游意图包服务，不新增检索实现。审核前写入意图，保存后才记为已入库；提交后响应中断时，下次重试先核对停用来源审计，避免重复创建。

app 从公开 index 导入 `platformLearningTransportKey` 与 `PlatformLearningTransport` 并注入受限适配器。组件只调用该 transport，不读 Electron、网络或文件；固定 IPC、发送来源校验及 workspace 生命周期由公共装配维护。可选 `openSource` 只允许本店平台商品/聊天这两个来源，页面提供“打开平台原页”供人工验证和范围核对，不接受 URL。没有注入时明确显示服务未就绪。页面恢复任务不会自动继续，进度刷新保留人工编辑草稿；账号或店铺变化立即清理页面候选。此模块没有新增依赖。

拼多多采集实现见 `electron/pdd-learning-provider.ts`：复用 `assistPartition` 与已登录分区，独立窗口仅允许拼多多商家同源导航，阻止任意弹窗；身份读取复用固定 vendor 的 `readIdentity`/身份脚本，软件账号和真实客服 ID 共同构成任务账号指纹。商品列表的 TAB、goods-name/goods-id、分离表头/数据表和 PGT 结构已按实页核对，原生查询、状态切换和翻页复用共享 `createAssistQueryMonitor`，不猜私有 HTTP，不读取 Cookie、请求头或整页业务状态。只整理列表实际可见名称、价格、库存和状态，不填造详情或规格。尚不可读的结构、分页和验证码均停止并保留错误，错误时显示独立采集窗口供核对。

聊天来源读取真实 `/mms-chat/search` 后台，使用原生 RPR 日历确认起止日期和“全部”客服后查询。当前实页只允许近30天有效日期，超出平台禁用范围明确拒绝，不回退待回会话或本机归档。一次采集页对应后台消费者列表的一页；消费者列表的左侧分页与每个会话消息的右侧分页分别核对和点击，消息按真实 ID 合并，不把首次20条当成全部历史。`electron/platform-learning-chat.ts` 复用 [Electron Debugger 官方接口](https://www.electronjs.org/docs/latest/api/debugger) 在自有学习窗口观察已验证的 `getMessagesUsers/getMessages` 原生响应，仅允许相同源与固定路径，限制响应为 1 MiB，投影店铺/消费者 ID、消息 ID、时间、角色方向与平台总数。正文只从实际消息 DOM 读取，不重放平台 HTTP、读取请求头或持久化原始响应。每行 DOM 消息 ID 与原生元数据逐条核对，并按平台 `total` 检查消息覆盖和末页控制；每会话最多确认50次后续消息页，仍有未覆盖消息或原页无法继续加载时保留部分范围，不冒充完整历史。每页原始范围随候选保存，较早页的限制不会被末页成功掩盖；未单独记录原始页码的旧候选不冒用任务的最后页面作为来源。系统事件和媒体只参与范围核对，不被编造为问答。

本轮增量验证覆盖 platform-learning-service、platform-learning-provider、platform-learning-chat、platform-learning-chat-dom、platform-learning-ui 及既有 knowledge-learning 三个文件。夹具验证持久化、原生观察边界和交互，不能作为真实平台采集验收。实页已核对商品 DOM/分页、聊天日期/消费者分页及原生消息总数/ID 的对应结构；工厂、IPC 和 UI 的实际采集仍须在整合后的原生应用验收。原生验收需从实店平台读取新资料，暂停/退出重启、核对来源及范围，保存为停用包，再显式启用并在训练场验证召回；同店切换平台账号后旧任务应拒绝继续和入库。当前交接与隔离验收以Task5报告和HANDOFF为准。

接入流程见根目录 docs/LOCAL_INTEGRATION.md。demo 是旧视图数据，不是 API DTO；新增能力在所属模块建立服务与类型，经过本地运行时契约，不直接访问 IPC、网络或文件系统。

修改前阅读根目录 AGENTS.md 和 docs/CONSTRAINTS.md。修改后运行相关类型、构建、单元与桌面检查，并更新 docs/HANDOFF.md。

Task4 review: `KnowledgeVisualEvidence.vue` renders persisted `modelEvidence` and delegates image loading through the existing client asset callback. `KnowledgeUncertainCall.vue` only offers explicit retry/skip for the nonterminal uncertain state. Removed source positions remain visible as history but main excludes them from learning/publication. Manager integration only forwards evidence and the asset loader; evidence validation and lifecycle logic remain in focused main modules.

管理组件新增实际SKU/规格/动态有效期、同款建议（人工确认）、知识历史、独立全库移除范围、待学原因/上下文和恢复预览。`manager-service` 只提交不透明恢复token；重建后的新workspace由owner返回并重绑窗口，清空旧店铺弹层和异步租约。复用项目、许可与验证范围见 [KNOWLEDGE_LIBRARY.md](../../../docs/KNOWLEDGE_LIBRARY.md)。

最终审查修正：商品编辑器保留完整家族绑定供影响/关联预览，但可编辑条目与scope选项仅为共享canonical及当前店铺当前商品/SKU；来源按可编辑条目的依赖投影并标记原店铺。历史载入受entry/session约束，部分collect/daily-check任务的“继续”与付费学习不确定重试分开。主进程恢复意图、历史长键兼容及维护步骤见KNOWLEDGE_LIBRARY；不新增IPC或依赖。

2026-11-16：知识库已删除独立任务入口/页面。商品学习进度由 KnowledgeJobProgress 内嵌商品卡，按店铺及根绑定精确关联，资料步数明确区别商品数量；暂停/取消/付费重试和不确定调用确认仍可在卡片处理。采集/通用资料的未完成状态留在原页面，后台持久任务和审核门保持原样。专项原生验收使用 `node scripts/verify-knowledge-manager.mjs --inline-progress-only`，隔离合成数据，不调用付费模型。

2026-11-17：待学问题默认进入“待处理（open）”，页面提供待处理/已解决/已忽略三个查询入口；状态、搜索、店铺和页码都在仓储查询层组合，仍按20项分页，不再只读取前100项。顶栏“待学问题”计数只算 open。标记解决/忽略只更新处理状态并给出成功或失败反馈，成功后从当前状态列表消失；已解决/已忽略历史可查看中文状态并重新打开。“补充答案”仍走原有草稿自动保存与人工审核发布，标记解决不会生成或发布答案。换店或换账号会清理状态筛选和旧反馈，异步响应按账号/店铺租约丢弃。`misses` 查询的 `status` 为可选字段，旧调用不指定状态时仍返回全部，运行时按问题 ID 查历史不受分页影响。相关测试见 `tests/knowledge-miss-feedback.test.ts`、`tests/knowledge-runtime.test.ts`。

2026-11-18 控制器职责拆分：`manager-controller.ts` 继续唯一持有草稿/审核生命周期、跨视图协调、租约与工作区上下文交接，并保持 `useKnowledgeManager()` 返回对象、页面布局/交互/文案不变。目录采集/筛选/选择/缩略图抽到 `catalog-controller.ts`，翻页继续要求同一 `identityVersion`/`scopeToken`，未知总数不自动全选，缩略图两次异步读取后重新核对 scope；备份/恢复/清空抽到 `maintenance-controller.ts`，自持预览与 restoreLease，普通读取仍走 manager 注入的受租约保护 `client()`，恢复/清空成功后替换工作区，故意使用未套旧租约 guard 的 `createKnowledgeClient` 并由 owner 应用新 context；商品学习/识图抽到 `product-learning-controller.ts`，只交回选择范围与编辑器所需来源。均复用现有 Vue composable 与普通 refs，无新依赖、无新 IPC。

2026-11-25 知识库界面整理：顶栏「当前店铺」下拉按店铺名估算宽度（150–320px，窄屏降到 260/200px），超长省略并以 title 显示全名，标签不折行。「编辑图片与AI训练内容」弹窗在图片区上方新增只读的 `KnowledgeProductRawPanel.vue`，数据由 `product-raw-material.ts` 从现有 `detail` 查询返回的平台来源（同店铺同商品绑定）投影：完整快照按 `platformProductDetailSchema` 解析，目录快照等旧格式按同名字段宽松读取，缺失字段显示「未采集」，原始 JSON 默认折叠；不新增接口或 IPC。弹窗工具栏按「添加/上传」「批量说明+应用」「已编辑计数」分组，卡片更紧凑，首张「上移」禁用态加虚线灰底，1366/1536 宽无横向溢出。横向偏移 Bug 根因：商品卡图片条 `.knowledge-card-image-training` 是 overflow-x:auto，在其空白处按住拖动时 Chromium 为扩展文本选区自动横滚该容器（实测 scrollLeft 达 2835）；修复为该条 `user-select:none`、图片 `-webkit-user-drag:none`，并把 `.knowledge-content` 等滚动面板改为只纵向滚动。测试见 `tests/knowledge-product-raw-material.test.ts`。

2026-11-25 子窗口改原生标题栏：`createWindow({ native: true })` 用于知识库、AI辅助中心、实时日志窗口（frame: true、去菜单，标题取路由 title，如「知识库 · 灵兔AI电商客服」）；页面去掉自绘最小化/最大化/关闭与 `data-window-drag` / `app-region: drag`。系统关闭按钮仍经原有 `knowledge:close-request` / `assist:request-close` 走保存或确认流程。主进程 `win:begin-move` 对原生窗口一律拒绝。根因：自绘拖动是渲染端 pointermove → 主进程逐帧 `setPosition`，Windows 缩放非 100%（如 125%）时 Electron 对无边框窗口反复 setPosition 会累积改变窗口尺寸，表现为「拖一下窗口往旁边扩展」。主窗口仍为无边框，未改。
