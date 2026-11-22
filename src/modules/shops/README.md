# shops 模块

职责：店铺、商品与配置中心界面。

新添加店铺通过 `ShopOnboardingGuide` 显示登录、导入商品与学习、客服风格、物流与发货、接待设置、售后政策、确认信息、完成八步。导入页默认只有“开始读取/跳过”两个大按钮：拼多多读取在售目录，其他真实平台选择资料文件；源码 GM 登记过的 `developerSimulation` 模拟店读取本店固定样例，不弹本地文件选择。读取后仍保留原商品/文件选择、任务进度、学习估算和错误状态；“跳过”复用原设置流程，不在默认页自动调用模型。登录须用户点击“我已登录”并经真实快照核验；导入/学习可跳过或明确转后台执行，顶部区分稍后补充与完成。政策表单复用原助手，在确认页统一保存后才显示完成；已有店铺单独打开基础设置保留原流程。退出本次引导可继续，切目标重建租约；不自动开启AI。

源码 GM 的模拟验收店实际平台仍为 `sim-local`，首次点击侧栏或店铺列表时按 `developerSimulation` 标记复用 `queueAfterLogin` 进入同一新店流程；模拟店没有平台登录，界面明确显示“模拟通道打开后继续”，不伪造 `authenticated`。开始读取对所有 `sim-local` 进入模拟分支，不再调用本地文件选择；主进程只对带 `developerSimulation` 且仍有 GM 登记的店铺返回固定样例，未登记模拟店、真实店铺和打包版都明确拒绝。样例由 GM seed 或本店开始读取写入未审核草稿，不自动发布或启用 AI；真实店铺没有该标记，也不进入测试。

添加店铺只展示真实平台选择，不再显示闲鱼内嵌机制说明、店名输入或模拟店铺入口。闲鱼使用注册表既有占位名“闲鱼店铺”，扫码认证回调走完整 open-store 流程，经 SimStoreManager 从登录身份回填名称和卖家 ID；不把打开页面视为登录成功。旧自定义店名保持既有覆盖规则，账号改变仍先关闭 AI。

基础设置现为六步整页店铺信息助手：客服风格/物流与发货/接待设置/售后/摘要，由setup-store管理当前工作区草稿，setup-rules复用模型方案命令保存为本店专用规则，保留其他店铺/全局及原字数上限。关闭暂存本次未保存内容，保存后回读；具体范围及限制见docs/SHOP_SETUP_WIZARD.md。

店铺工作台侧栏使用`StoreSidebarCard`，整行打开工作台，AI开关独立操作，右键基础设置/导入知识/店铺设置/店铺后台/关闭；导入知识和店铺设置当前仅提示预留。`ShopSetupGuide`与`useShopSetupStore`通过公开入口导出，由App全局装配；新增店铺成功自动引导，配置页可继续。引导不自动开启AI、不将访问配置页视为已配置。详见`docs/SHOP_SIDEBAR_SETUP.md`。

公开入口：index.ts。跨模块必须从该入口引用，禁止访问 components 或 demo 的内部路径。

界面入口：ShopGoodsPanel、ShopsListPanel、GoodsDetailDialog、GoodsEditDialog、GoodsLearnDialog、ShopPicker、ShopHomePanel。`/shop/home` 仅为兼容跳转到 `/shop/manage?panel=home`，原 ShopHomeView 营销假数据组件及其独占样式已删除；GoodsListPanel、ShopDeskPanel、ShopSyncConfigDialog 三个未接线还原子组件也已删除（2026-11-17 维护清理）。2026-11-18 第二轮又删除无消费者的 ShopHomePanel/ShopsListPanel demo 工厂，以及仅由自身导出的 `contracts.ts`/`GoodsRow`；组件入口和真实数据路径不变，跨店同步仍由主进程服务、共享契约和 IPC 保留。

当前业务状态：ShopGoodsPanel、AddShopDialog 和 ShopHomePanel 已接本机店铺/商品知识与真实计数。旧 GoodsDetailDialog 等还原子组件仍只保留还原结构、未承担新的领域服务；真实 DTO 以共享 backend 契约为准。平台能力仍需实际店铺验收。

接入流程见根目录 docs/LOCAL_INTEGRATION.md。demo 是旧视图数据，不是 API DTO；新增能力在所属模块建立服务与类型，经过本地运行时契约，不直接访问 IPC、网络或文件系统。

数据看板沿用 ShopHomePanel 入口；dashboard.ts 负责真实快照的纯统计与汇总导出，局部 dashboard 样式恢复实时值守、概况、积压与风险区域。意图覆盖只统计明确绑定店铺的有效包，商品限定包不冒充整店覆盖。周期区只统计本机已采集保留记录，完整 AI 日报与平台售后明确未接入；不使用 demo 或引擎累计值伪装完整经营数据。

修改前阅读根目录 AGENTS.md 和 docs/CONSTRAINTS.md。修改后运行相关类型、构建、单元与桌面检查，并更新 docs/HANDOFF.md。

## 2026-11-21 移除店铺可选彻底清理

`ShopsListPanel` 的“移除”打开 `RemoveShopDialog`，默认不勾选“同时彻底删除本店知识库和配置”，不勾选时继续发送原 `remove-store`（保留移除备份、撤销知识应用）。勾选后弹窗列出不可恢复范围，提交前再做一次独立最终确认，并向主进程发送 `purge:true`。浏览器预览禁用写入；实际删除、跨店保护和失败重试由主进程 `store-purge` 与 knowledge repository 负责，组件不直接访问文件或 IPC。详见 `docs/DECISIONS.md` 与 `docs/HANDOFF.md`。

## 2026-11-14 店铺列表排版恢复

配置中心 shops 入口恢复 ShopsListPanel 横向店铺卡片，使用 runtime 真实快照，不再引用 demo。接通状态/平台/分组搜索与分页、添加、打开登录、分组保存、确认移除及按店导航至现有接待与商品功能。商品页新增返回列表入口，原编辑、CSV 预览导入/导出与服务接口保留。连接与登录认证分开显示，自动操作注明全局范围；平台自动学习与跨店同步缺少现有契约，明确未接入。

仅修改页面、路由注册、局部样式及相关测试；不新增依赖、IPC，不修改 vendor、数据目录或真实发送机制。使用 Node 24 和现有 Vue/Element Plus。旧 F 盘目录不存在，本轮实际工程为 E:/~1awucheng/Plastic SCM/AI电商客服软件/client。未提交的数据看板任务文件由另一任务维护。

## 商品知识管理优化（2026-11-14）

goods/desk现为独立单店商品知识页：双搜索、勾选当前页、逐条版本化批量修改/删除、平台商家编码只读、可选分页容量、CSV弹窗。移除大标题和店铺选择行，返回按钮在内容顶栏；采集按钮紧邻新增按钮左侧，直接启动任务并显示进度及错误，终态刷新列表。商品来源新增停用本地商品、已有平台编号跳过，问答候选及审核意图包仍独立，enabled称启用/停用。平台编码和SKU资料由账号/店铺隔离的platform-products原子档案提供；全店查询复用原始list-products分页，核对修订/总数后搜索，最多10000条。详情见docs/PRODUCT_KNOWLEDGE.md。

平台详情/SKU补充后，商家编码列只读使用platform-products来源档案，旧本机设编码入口移除，原product-codes档案保留。PlatformProductDetailsDialog展示详情、属性、图片来源及独立SKU编码/ID/条形码/价格/库存；未提供不代填。商品启用说明明确检索用途；重新采集更新平台来源，不覆盖手工知识或启用状态。CSV和跨店同步仍只支持原商品知识结构，不冒称已包含平台来源档案。

店铺侧栏右键保留原五项功能，新增审核发送/自动发送。卡片只发出 sendMode 事件，MainLayout 通过 set-store-send-mode 保存本店模式；快照回读前不伪造模式成功，切换不同时开启 AI。

## 2026-11-17 复用其他店铺配置

引导首页在其他店铺存在时提供“复用其他店铺配置”。`setup-reuse.ts` 提供四类选择、策略字段映射和“来源缺项保留目标值”的纯逻辑；`setup-rules.readSource` 只读来源规则且不改目标保存基线；`setup-store` 用工作区/目标店/来源店租约协调来源读取、替换确认、撤销和统一保存，导入内容只在本窗口内存草稿中，工作区切换清空。重复导入只替换本次勾选类别，未重新选择的既有接待草稿、保存状态与冲突基线继续保留；保存中或任一项目开始写入后禁止撤销。接待草稿与最终保存经 reception 公开入口的 typed draft/事件传递，不访问其内部文件。统一保存按政策、欢迎语、转人工逐项记录成功/失败，只重试未完成项；欢迎语使用目标版本，冲突需用户显式更新基线。详见 docs/SHOP_SETUP_WIZARD.md。
