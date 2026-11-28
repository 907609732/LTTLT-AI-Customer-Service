# Isolated parser fixtures

- `text.docx`: unchanged `mammoth@1.13.0/test/test-data/single-paragraph.docx`.
- `image.docx`: unchanged `mammoth@1.13.0/test/test-data/tiny-picture.docx`.
- The two DOCX fixtures retain Mammoth's BSD-2-Clause copyright/license in `MAMMOTH-LICENSE.txt`. Source: https://github.com/mwilliamson/mammoth.js/tree/1.13.0/test/test-data . No framework application source was copied.
- `text.pdf`, `scan.pdf`, `sheets.xlsx`, `image.png` are generated synthetic, non-customer test materials. The PDF scan contains an actual embedded RGB raster with no text layer. The workbook has two worksheets, Chinese labels and separate row/cell positions. They contain no platform data or credentials.

These files exercise installed real parsers, not OCR semantic quality. Model tests use deterministic local responses and do not claim provider recognition accuracy.

- `pdd-product-metadata.json` 是 2026-11-24 用户授权样本 994052849469 的脱敏语义区块与期望字段，仅保留商品资料；不包含 Cookie、请求头、账号或买家信息。库存表格为刻意加入的隔离夹具，验证读取器不会把它混入文字区块。桌面 DOM 测试与 Python 路由浏览器测试共用此文件；实际店铺验收单独记录。

The native ingestion check supplies a deterministic empty OCR result through the runtime's explicit dependency injection. It verifies that real PNG tiles reach that boundary and that actual image bytes reach the loopback model. It does not require optional OCR language packs on hosted runners or claim to validate the Windows recognition engine; production keeps the default Windows recognizer.
