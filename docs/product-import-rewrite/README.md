# 拼多多商品列表抓取验证

2026-11-24文字补齐：浏览器采集同时等待本商品属性、运费模板、地区补充请求，并读取固定页面区块。product_info 新增 category_path、列表式 service_commitments、shipping（template_name/free_regions/paid_rules/excluded_regions）和 collection_coverage；未知为null/未取得，不能根据主详情null或过渡“无”宣告完整。每件报告的sections记录五区结果，任何未取得均为partial。服务与配送原文不含库存，也不根据样本默认运费。DOM表达式由同版TS函数序列化内嵌，Python运行只需原Playwright/Chrome，不增加Node运行要求。回归含同一DOM样本与延迟补充请求的隔离Chrome浏览器，实店认证与采集另记交接。

## 内容

`pdd_capture_products.py` 读取 Reqable 已捕获的拼多多商品列表响应，按商品 ID 去重，将原商品记录导出到项目忽略的 `.local/artifacts/pdd-products-capture.json`，并把实际响应中出现的 URL 字段导出到 `.local/artifacts/pdd-product-links.csv`。默认尝试启动本机 `E:\Reqable\mcp-server.exe` 并通过 MCP 读取当前捕获；也可用 `--capture-records` 处理从 MCP 导出的无请求头 JSON 记录清单。

脚本不读取请求头、Cookie 或授权信息，不重放拼多多私有接口，也不修改商品。多条捕获记录之间默认随机等待 3–4.5 秒。它读取已发生的页面请求，不会替用户点击分页或改变每页数量。

## 本轮结果

2026-11-23 从当前 Reqable MCP 捕获到 `/vodka/v2/mms/query/display/mall/goodsList` 的成功响应。请求为第 1 页、每页 100 条；响应声明总数 26，实际返回 26 条。Python 脚本从该响应文件解析出 26 个唯一商品，完整性检查通过，并导出 361 个响应中真实存在的 URL 字段，结果写入 `.local/artifacts/pdd-products-capture.json`。

商品记录包含平台响应中的 SKU、规格、价格、库存、商品图片和操作链接等字段。361 个 URL 字段包括商品/SKU 图片地址和平台操作入口；列表响应没有提供每个商品独立的详情页链接。当前抓包另有一个 `/goods.html?goods_id=…` 详情页请求，只能对应到一个商品，尚不足以验证其余 25 个链接，因此脚本不会按模板猜造链接。

## 执行与限制

```powershell
py docs\product-import-rewrite\pdd_capture_products.py
```

本轮通过 `--capture-records` 将已捕获的 100 条响应交给 Python 完成解析和完整性核验。当前环境中单独启动本机 Reqable MCP 后，`capture_live_filter` 返回空错误，因此直接 MCP 连接模式尚未验证通过。若默认命令仍报连接错误，应先从可用 Reqable MCP 导出无请求头的捕获记录，再使用 `--capture-records <文件>`。

这次只捕获到一页，因为每页 100 条已覆盖全部 26 件商品；没有第二页请求需要等待或再抓取。该脚本验证的是已捕获商品数据的解析与去重，不代表它能控制浏览器分页。

## 已登录 Chrome 的只读商品采集器

`pdd_collect_products.py` 是独立的浏览器采集入口，使用 Playwright 驱动本机 Chrome 的隔离持久配置目录。它观察拼多多后台自己发出的列表和商品详情请求，不自行拼接/重放私有 API，不读取或导出 Cookie、请求头、登录凭据，不打开商品编辑页或保存商品。首次运行若尚未登录，会在专用窗口打开后暂停终端，等用户手动登录并回到商品后台，再继续；后续复用 `.local/artifacts/pdd-import/chrome-profile/` 的登录会话。

准备本机已安装的 Chrome 与 Playwright：

```powershell
py -m pip install playwright
```

按用户给的单品详情原链接采集：

```powershell
py docs\product-import-rewrite\pdd_collect_products.py --url "https://mms.pinduoduo.com/goods/goods_detail?goods_id=994052849469&page_num=12" --mall-id 786642609
```

整店采集必须在平台“全部商品”列表，将每页设置为 100 条；脚本通过页面控件选择并观察每次页面请求，校验当前页码、原生响应中的商品 ID 和排序、页面 DOM 链接、平台总数与下一页状态。每页详情按页面顺序采集，页与详情之间随机等待 3–4.5 秒。初始列表若返回 `54001/verifyAuthToken`，脚本会暂停等待用户在专用 Chrome 完成平台登录或安全验证，再由页面自身刷新；不会绕过验证或构造认证请求。总数变化、重复页、页码不前进、验证码、登录失效或店铺不符会停止并把已有结果标为部分完成。

```powershell
py docs\product-import-rewrite\pdd_collect_products.py --all --mall-id 786642609
```

所有输出写入 Git 忽略的 `.local/artifacts/pdd-import/<mall_id>/<product_id>/`：每件商品包含 `product.json` 与 `images/`。只保存原生详情响应的轮播图、详情图与 SKU 图，图片按 HTTPS 平台 CDN、MIME、真实图片字节、10MB/张和50MB/商品核对；文件先临时写入后原子替换。每个位置保存序号、相对路径、下载状态和“暂未进行AI训练”；失败图保留位置与原因，不丢失其他图。JSON 记录商品/SKU 标识、规格、时间戳和平台分值换算价格，不包含库存字段。全批 `run-report.json` 记录平台总数、唯一商品数、各组声明/保存/失败数、页码与完成状态。

样本 `994052849469` 现有抓包证明详情包含 10 张轮播图、20 张详情图、3 个 SKU 图片引用；这些只是夹具和采集前依据，实际浏览器运行以本次详情响应为准。旧 Reqable 清单解析由 `pdd_capture_products.py` 单独负责，不能代替自动控制分页和详情页的验证。

### 当前机器验证结果（2026-11-24）

文字补采定向回归已扩展至 15 项：Chrome 路由夹具实际运行与桌面同源的 DOM 表达式，并模拟延迟的属性、模板及地区响应，核对五区字段和覆盖状态、冲突/真实空值以及商品身份。该结果不是本轮真实账号的 Python 重采；本轮真实详情读取和补采在桌面同店分区单独验收，见 `docs/HANDOFF.md`。旧单品采集记录如下，旧 JSON 未带新字段时应显示未采集。

```powershell
py -m unittest discover -s docs/product-import-rewrite -p 'test_*.py' -v
py -m py_compile docs/product-import-rewrite/pdd_collect_products.py
py docs/product-import-rewrite/pdd_collect_products.py --test --mall-id 786642609
```

隔离回归10项通过，覆盖商品/店铺身份、10/20/3 样本投影、库存字段排除、价格换算、冲突页码/总数、图片签名、等待范围和 `100 + 7` 分页余数。Playwright 已安装在当前 Windows 用户 Python 环境，专用 Chrome 登录后实际采集商品 `994052849469`，并核对平台店铺 ID `786642609`：轮播10张、详情20张、SKU图3张共33张均下载成功，失败0；`run-report.json` 状态为 `complete`，商品 JSON 不包含库存字段。产物位于 Git 忽略的 `.local/artifacts/pdd-import/786642609/994052849469/`。

本轮已尝试整店 `--all`，但后台列表原生请求返回 `54001/verifyAuthToken`，没有采集任何整店商品；脚本现会在隔离 Chrome 中等待官方身份/安全验证，再由页面刷新列表。完整整店 `--all` 仍未验收。本轮也没有用训练模型生成/审核图片描述或通过客服接待工具查询实时库存。后续运行前仍应核对专用 Chrome 当前登录身份与 `--mall-id` 一致；若认证不通过，报告保留失败原因和已有商品。
