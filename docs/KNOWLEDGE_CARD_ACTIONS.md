# 知识库商品卡片操作

有草稿的商品在「编辑」旁显示「通过审核」，可审核这件商品的草稿。整理商品知识从「编辑」进入。「更多」里可以选择「同款备份」，保存方式见[备份与恢复](KNOWLEDGE_STORAGE.md#备份恢复及导出)。知识库顶部可切换商品、AI训练场和通用问答；右侧提供待审核、待学问题和设置入口。

## 界面入口精简（2026-11-29 历史记录）

- 商品卡「商品训练」按钮删除；商品卡「编辑」按钮改为主色蓝底并更名「整理知识库」，行为不变（`images` → 图片与AI训练说明弹层）。
- 图片弹窗里的「商品训练」直接导航按钮删除；「开始训练 → 训练资料预览 → 继续商品训练」路径与未保存说明先保存的禁用保护保留。
- 图片卡片的「AI训练状态」快捷标签行（暂未进行AI训练/已人工标注/图片理解完成/忽略不训练）整行删除：该状态只是弹窗内界面预览、从不写库；卡片缩略图下的真实状态标签继续来自 `sourceSummary.imageTraining` 投影，不受影响。
- 商品训练面板仍可从商品编辑区「商品训练 / 综合知识包」页签进入；无 IPC、持久数据或迁移变化。

## 商品训练入口恢复（2026-11-25，最新行为）

按用户反馈补回显式导航，以下说明优先于本文历史“开始学习已移除”的入口描述：

- 商品卡按钮组最前提供主色「商品训练」，`train` → `openProduct(row, 'package')`，直接打开本店根商品的综合知识包面板。按钮组允许整颗换行，窄屏不隐藏入口。
- 商品详情提供主色「商品训练 / 综合知识包」页签，与仅测试问答的「试问」分开；图片编辑弹窗提供「商品训练」导航，存在未保存说明时提示先保存并禁用跳转。
- 打开上述入口只读取既有详情和知识包，不估算、不提交模型请求、不发布。知识包面板首次显示「开始商品训练…」，已有草稿或正式包显示「重新训练…」；点击后先估算请求预算，明确确认预算后才开始，结果仍需人工审核整包发布。
- 新训练目前仅支持本机 Key 模式的拼多多商品；托管及其他平台可查看已有包，并明确显示当前通道不能训练或发布。换商品继续复用人工编辑保存保护，保存失败保留原页面。
- 卡片现有「通过审核／无草稿／已审核」「同款备份」「原始资料」「编辑」保留；未恢复旧问答学习、OCR 或解除关联的卡片入口，无新增 IPC、依赖或迁移。

直接验证覆盖卡片事件、同店根商品导航、托管禁用说明、图片弹窗导航及未保存说明保护、首次/已有训练文案与预算确认。原生隔离检查脚本使用卡片训练入口并断言模型调用数不变；本次是否执行原生检查以当前交接记录为准。

2026-11-25 原始资料页默认先展示当前有效商品快照，其他来源及历史/已移除资料按组折叠。来源按更新时间从新到旧排列，组内每项可展开，原料 JSON 由独立折叠区查看。「查看版本历史」沿用现有来源查询。

用户要求去掉知识库「商品」列表卡片右侧红框标出的三个入口：**识别图片文字**、**开始学习**、**解除关联**。本轮只移除界面入口，主进程能力、持久数据与其他入口保持原样，没有新增 IPC、依赖或数据迁移。

## 移除的入口

| 原入口       | 原位置                                       | 原行为                                                                                                                                             | 主进程/服务能力                              | 当前仍可用的入口                                                                                 |
| ------------ | -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| 识别图片文字 | `KnowledgeProductCards.vue` 卡片按钮组第一个 | `emit('ocr')` → `manager-controller.recognizeProduct(binding)` → `pipeline({ action: 'recognize-images' })`，结果在 `KnowledgeOcrPreview` 弹层预览 | `'recognize-images'` 管线与 OCR 预览组件保留 | 暂无界面入口（能力保留，未删除）                                                                 |
| 开始学习     | 卡片按钮组主按钮                             | `emit('learn')` → `learnProduct(binding)`，先取估算再经确认框执行 `start-learn`                                                                    | 估算、`start-learn` 与图片/资料学习管线保留  | 商品编辑区「原始资料」页的「学习本商品资料」；「通用问答」页的整店资料学习；目录采集后的学习流程 |
| 解除关联     | 卡片按钮组危险按钮                           | `emit('remove')` → 打开「解除当前店铺关联」弹层 → `unlink` 命令                                                                                    | `unlink` 与解除关联弹层保留                  | 列表上方批量操作条勾选商品后的「解除关联」（带确认）                                             |

卡片按钮组现在为：**同款备份**、**原始资料**、**编辑**。商品卡图片行里的已审核训练描述默认折叠为 3 行，超过 36 字显示「展开/收起」，避免长文案把整张卡片撑高。

2026-11-25 补充：卡片新增「原始资料」按钮，`emit('sources')` → `openProduct(row, 'sources')`，打开商品编辑工作区并直接定位到「原始资料 / 来源版本」页签，省去先点「编辑」再切页签；复用既有 detail 查询与 `detailTab`，无新增 IPC、服务调用或持久化。

## 「编辑」改为图片与AI训练说明编辑（2026-11-24，UI 先行）

用户提供新版编辑弹窗样式，要求先完成界面、稍后再接功能。现在商品卡「编辑」打开新的 `KnowledgeImageEditorDialog.vue`；原来打开审核/草稿编辑工作区的入口改为卡片中部「N 条已审核 · M 条草稿 ›」（`emit('edit')` 保留）。

弹窗按示例样式实现（品牌蓝 `#2563EB`、12px 圆角、浅灰分区、自定义滚动条）：

- 头部：标题「编辑图片与AI训练内容」、商品标题与图片张数、关闭按钮；
- 工具条：「+ 添加图片」「上传本地图片」「批量设置所有图片说明文字…」+「批量应用」「全部恢复暂未进行AI训练」，右侧「已编辑 X / Y 张」；
- 列表：每张图片的缩略图（可点“更换图片”）、文件名输入、`↑ 上移` / `↓ 下移` / `删除`、`开始训练`、快捷训练状态标签、训练说明预览；
- 训练说明：行内文本默认只读，点击后在**整个弹窗范围内展开**大文本编辑器（头部右上角「保存」/「取消」，底部显示字数），保存后回填到该行，再点弹窗底部「保存修改」才写入知识库。Esc 先关展开编辑器，再关弹窗。
- 底部：「取消」「保存修改」，以及当前状态提示。

数据来自卡片已有的 `sourceSummary.imageTraining`（`imagePath`、`status`、`description`、`assetId`），缩略图仍经 `client().asset` 加载，不新增 IPC 或依赖。

**已接入（2026-11-24）**：

- **保存修改**：新增主进程 pipeline 命令 `save-image-descriptions`，逐张校验来源仍属于当前商品、图片已保存、路径与资产与来源一致，然后以仓储 `saveImageTrainingDescription` 直接写成**已审核**的图片描述（evidence `kind: 'pdd-image-description'`，审核记录为 `manual-correction`），不进入待审队列。写入后商品卡图片行显示「已审核」，并会进入「导出 → 图片训练 JSONL」。
- **开始训练**：每张图先弹出确认「将调用模型 1 次描述这张图片，可能产生费用」；确认后主进程命令 `train-image-description` 只提交一张图。系统提示使用固定训练指令（与图片训练 JSONL 导出共用 `IMAGE_TRAINING_INSTRUCTION`），最多附上本商品 5 条已审核描述作为 `input`/`output` 示例，图片以 data URL 一起发送。模型必须返回严格 JSON；返回 `{"error": ...}`、格式不符或 `image_path` 与来源不一致时明确报错，均不写库。托管账号会带上学习策略元数据，本机 Key 模式不附策略。模型服务连不上（如本机代理未启动）时提示「模型请求失败：连接不上当前模型服务…」，不再直接暴露 `fetch failed`；界面也会去掉 Electron 的 `invoking remote method` 前缀。
- **仍为界面预览**：图片上传/更换、新增图片、文件名修改、快捷状态标签（不持久化）。点击上传类按钮只提示尚未接入；保存时若文件名被改过，会提示「文件名修改尚未接入，未保存」。

测试：新增 `tests/knowledge-image-editor.test.ts`（4 项）验证行渲染、保存调用参数、单图训练的确认与成功/失败反馈（含去 IPC 前缀），以及草稿级排序/批量/快捷标签；新增 `tests/knowledge-image-training.test.ts`（5 项）验证人工描述写成已审核知识并进入 JSONL、模型只调用一次且带示例与图片、错误或路径不一致时不写库、两个命令经 source pipeline 路由、模型服务连不上时给出可读提示。`tests/knowledge-manager.test.ts` 中三处原本点击卡片「编辑」打开工作区的用例改为点击「条已审核」胶囊。

## 代码变更

- `src/modules/knowledge/components/KnowledgeProductCards.vue`
  - 删除三颗按钮；删除 `ocr`、`learn`、`remove` 三个 emit；
  - 删除仅供「开始学习」禁用态使用的 `canLearn` prop 和 `learningActive()`；
  - 「编辑」改为 `emit('images', row)`，新增 `images` emit；中部「N 条已审核 · M 条草稿 ›」继续 `emit('edit', row)`；
  - `pending`、`learningJob()`、`KnowledgeJobProgress` 等学习进度展示保持不变。
- `src/modules/knowledge/components/KnowledgeManagerView.vue`
  - 删除卡片的 `@learn`、`@ocr`、`@remove` 监听与 `:can-learn` 绑定；
  - 删除 `KnowledgeOcrPreview` 的渲染和 `ocrPreview`、`recognizeProduct` 的解构（OCR 入口随之不可达）；
  - 新增 `imageEditor` 状态与 `@images` 监听，换店时关闭弹窗；挂载 `KnowledgeImageEditorDialog`。
- 有意保留、仅入口不可达的代码
  - `KnowledgeOcrPreview.vue`、`product-learning-controller` 的 `recognizeProduct`/`ocrPreview`/`reset`；
  - `removeBinding` 以及「解除当前店铺关联」「从全库移除此同款」两个弹层。全库移除家族流程依赖这个弹层，删除弹层会连带移除该能力，因此本轮只移除商品卡片入口，不删除流程与主进程命令。

## 测试调整

- `tests/knowledge-manager.test.ts`：删除针对卡片「开始学习」禁用态的断言，改为断言该按钮不再出现；新增用例「offers only backup and edit actions on product cards」，固定卡片按钮组只含「同款备份」「编辑」。
- 批量解除关联用例（勾选后操作条出现「解除关联」）保持通过，确认该能力仍可用。

## 恢复方法

需要重新提供入口时，在上述两个文件恢复原按钮与 emit/监听即可（组件与控制器函数都还在）：

1. `KnowledgeProductCards.vue` 的 `.knowledge-card-actions` 中重新加入「识别图片文字」「开始学习」「解除关联」按钮，并在 `defineEmits` 中恢复 `ocr`、`learn`、`remove`；「开始学习」的禁用态需要同时恢复 `canLearn` prop 与 `learningActive()`。
2. `KnowledgeManagerView.vue` 恢复 `:can-learn="Boolean(capabilities?.learn)"`、`@learn`、`@ocr`、`@remove` 绑定，以及 `recognizeProduct`、`ocrPreview` 解构和 `<KnowledgeOcrPreview>` 渲染。

## 验证范围

- `npx vitest run tests/knowledge-manager.test.ts`：55 项通过。
- `npx vitest run tests/knowledge-image-editor.test.ts`：4 项通过。
- `npx vitest run tests/knowledge-image-training.test.ts`：5 项通过。
- `npx vitest run tests/knowledge-pipeline-factory.test.ts tests/knowledge-runtime.test.ts`：32 项通过。
- `npm run typecheck`、改动文件 ESLint 与 Prettier 通过。
- 未使用真实店铺/真实模型调用做验收；以上均为隔离夹具。
- 未运行 Release 全量测试，未打包、未发布，未改动店铺 AI 开关、审核记录或买家发送。

## 「通过审核」按钮（2026-11-25）

- 位置：商品卡右上角操作排最左，主色（蓝底白字）。该商品有草稿时显示「通过审核」，点击中显示「审核中…」；没有草稿时禁用，已有已审核条目显示绿色「已审核」，否则灰色「无草稿」。四个按钮 `nowrap` 保持一行（1366/1280 在右上，≤1100px 整排移到卡片下方）。
- 行为：`manager-controller.approveProduct(row)` 等价于只勾选这一件商品后「审核所选草稿」并全部确认：读本店 `detail`，取全部 `status=draft` 条目（问答、资料整理、图片说明都是知识条目），逐条调用原有 `publish` 命令（`publishKnowledgeBatch`），来源版本/过期/绑定校验不变。没有新增接口或 IPC。
- 超过 20 条先弹「通过审核」确认框；结果提示「已通过 N 条」，有失败时提示失败数并打开逐条结果，失败条目保留草稿。完成后 `refresh()` 刷新卡片计数和顶部「待审核」。
- AI 可用性：接待检索（`resolutionRows`）只读条目的 `approved` 版本，发布成功即可被检索；商品原始资料/图片本身不参与检索，未生成草稿（如「暂未进行AI训练」的图片）的内容点此按钮不会变成知识，需先学习或编辑训练说明。
- 测试：`tests/knowledge-manager.test.ts` 的卡片按钮、`product card approve …` 两条。
