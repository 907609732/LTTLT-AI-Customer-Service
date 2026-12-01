# 拼多多商品抓包导出脚本约束

本目录中的脚本只读取用户已在拼多多商家页面产生、并由 Reqable 捕获的商品列表响应。脚本通过 Reqable MCP 查询 `goodsList` 记录，不发起拼多多 HTTP 请求、不重放私有接口、不读请求头、Cookie 或授权信息，也不点击商品编辑/发布等写入操作。

商品响应若由 Reqable 存为临时文件，只读取 `AppData/Roaming/Reqable/tmp` 中的已有文件。导出内容不含请求/响应头，默认写入项目忽略的 `.local/artifacts/pdd-products-capture.json`。记录分页总数与实际去重商品数，数量不足时明确标注为部分数据。

读取多条已捕获记录之间随机等待至少 3 秒。该等待限制脚本读取 Reqable 记录的节奏；页面请求由用户在商家后台操作产生，脚本不会自行翻页或修改页面设置。导出链接只收集商品响应中真实存在的 URL 字段，不猜造商品详情页地址。

## 浏览器商品采集器（2026-11-24）

### 文字、服务及配送补采

商品基本信息、属性、描述、服务承诺、配送规则分别记录 captured/empty/unavailable 与来源/原因。主响应属性 null、模板未加载时的“无”都不能代表明确为空。只读观察本次详情页面自身的属性、运费模板及地区补充响应，校验商品 ID、主响应模板 ID 和当前页面；不重放接口。页面只读取核对后的语义区块，不把整页和库存表格当作原料。收费地区和规则原文逐组保存，不假设计费单位。

Python category_path、service_commitments、shipping、collection_coverage 分别对应桌面 categoryPath、serviceCommitments、shipping、collectionCoverage；shipping 内 template_name/free_regions/paid_rules/excluded_regions 和 rule_text 对应驼峰字段。未知区域保留 null，不转成空数组。应采区域有 unavailable 时商品及批次报告部分完成。导入不调用模型或自动审核。

METADATA_DOM 由 `scripts/sync-pdd-metadata-dom.ts` 序列化桌面同一读取函数；更新源代码后先同步，再用 `node --experimental-strip-types scripts/sync-pdd-metadata-dom.ts --check` 校验固定来源清单，运行共用夹具的两端定向回归。脚本运行时不需要 Node。

`pdd_collect_products.py` 与 Reqable 清单解析是两条独立流程。新脚本在 `.local/artifacts/pdd-import/chrome-profile` 使用 Playwright 和本机 Chrome 的专用持久配置；登录由用户在该配置的可见浏览器中完成。禁止从普通 Chrome 复制 Cookie、导出凭据、重放私有接口、读取请求头、进入商品编辑并提交，或用抓包模板猜测不存在的商品详情链接。

单品只能接收 HTTPS `mms.pinduoduo.com/goods/goods_detail` 原链接，商品 ID、`page_num` 和原始链接按输入保留。整店必须通过平台列表页面切换“全部商品”、将分页控件切至 100、观察当前页原生列表请求并逐页核对 DOM 商品 ID、响应顺序、真实页码、总数、下一页按钮；任一数量/身份/页码矛盾即停止，不能拼接 API 参数继续尝试。导航后只接受当前页面原生请求成功、商品与 mall ID 同时一致的详情响应。

轮播、详情与 SKU 图按原始组和位置输出；SKU 图必须关联唯一 SKU ID。商品 ID/店铺 ID、详情响应成功状态、SKU 唯一性和价格单位均严格核验。库存及在售字段绝不落到 Python 商品 JSON、桌面静态资料、图片学习、知识问答素材或训练 JSONL；只有运行时库存工具从当前原生响应中临时读取。图片仅可下载详情响应里的 HTTPS 拼多多 CDN 位图，禁用重定向；MIME 与真实字节须匹配，单图≤10MB、单品≤50MB。每个图片位置分别记录，失败可继续其他图片；同一位置重采时以原子写入替换旧字节，不能留下旧图却报告新哈希。

错误码、验证码、登录失效、店铺变化、商品列表总数变化、响应结构冲突、缺失/重复 SKU 和文件写入失败均形成明确失败或部分完成报告，不静默改写来源。列表请求若返回 `54001/verifyAuthToken`，必须让用户在官方页面手动完成登录或安全校验，再由页面本身刷新；禁止构造、重放或修改认证请求。真实登录/平台数据只留在被 Git 忽略的 artifacts 目录；自动化测试使用隔离响应夹具，不连接用户账号或真实平台。
