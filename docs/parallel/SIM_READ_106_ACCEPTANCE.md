# 1.0.106 模拟新店读取复核

- Codex 复核：模拟读取仅允许源码模式、实际 sim-local、GM 元数据登记三项同时满足；真实平台原有分流保持不变。
- 独立回归：3 文件 24 项通过，覆盖四平台开始读取/跳过、预览导入、实际 JSON/CSV 文件导出、去重、失败重试、跨店及迟到结果隔离。执行者另有 6 文件 45 项相关测试通过。
- 原生 Electron 隔离验收：`LINGTU_DESKTOP_CHECKS=business:simulation-onboarding node scripts/run-desktop.mjs`。四平台均实际从主窗口点击模拟店 → 继续导入 → 开始读取 → 确认导入，检查 3 条问答的 JSON 与 CSV 文件，再重新进入并跳过到客服风格；全程文件选择调用次数为 0。
- 首次原生报告：`artifacts/desktop-selected-1795352601702/report.json`，通过；其中含四平台截图及导出文件。后续主目录最终版本报告作为交付依据。
- 保留原 userData、本机/托管账号、真实店铺及知识数据，不调用真实平台、模型或发送买家消息。不构建安装包、不发布。
