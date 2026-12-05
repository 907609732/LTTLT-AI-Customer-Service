# 测试减半记录（2026-12-05）

用户明确要求在当前基础上删除一半测试。本批按 **tests 目录中实际存在的 .test.ts 文件数**计算：306 个减为 153 个，移除 153 个。未追踪但已存在的 direct-network.test.ts 纳入基线；其他任务此前删除的 account-login.test.ts 不纳入基线，不计入本次删除数。fixtures 与 agent-settings-fixture.ts 是数据/辅助模块，不计为测试文件。

## 选择依据

保留真实发送确认、单项操作审批、可信 frame/IPC、店铺与账号隔离、密钥与错误脱敏、压缩保护、数据清除/备份/迁移/恢复、计费/支付、GM/CMD 与打包边界、主要平台和商品学习组合测试。独立审查指出的 GM 回车不触发回复审批、操作审批面板、外链策略、模型能力、恢复中断以及 CSV 公式转义均保留。

优先移除界面布局/文字/导航等细节检查、较细粒度单元测试和已由保留组合测试覆盖主要流程的专门文件。**这不表示所有移除用例都是无用或完全重复；减半主动减少了细节、边缘条件和 UI 状态回归覆盖。** 例如侧栏、引导向导、图片编辑、部分解析/格式化和来源处理专门测试不再逐项运行；后续改到这些流程时须按影响重新加有意义的回归或本机界面验收。未将删除测试当作修复已有失败的方法。

未修改运行功能，不减少 vendor 的上游测试、桌面 smoke、打包检查或发布审批约束，不跳过 Vitest 收集、不以改后缀/移动目录继续暗中运行旧套件。

## 当前运行入口

- 客户端测试：`npm test`，由 Vite 的 `tests/**/*.test.ts` 收集现存文件。
- 上游测试：`npm run test:upstream`，保持独立。
- 桌面/打包验收：原有脚本保留，按修改影响和 Release 要求执行。
- 当前领域文档命令已移除被删文件；历史验收命令与当时数量保留并标记为历史。

## 恢复与审计

待删文件先完整打包，再通过 Windows 回收站删除，不永久删除。最终原件备份为 [removed-tests-final-v2.zip](../.local/artifacts/test-reduction-20261205/removed-tests-final-v2.zip)，包含本批选中的 153 个完整文件，保留本聊天此前对三个测试文件的修改。完整删除/保留清单、每个文件的 SHA-256 与操作回执位于 [本批记录](../.local/artifacts/test-reduction-20261205/)。

回退优先从回收站恢复；也可先核对目标文件均不存在，再将备份展开至 tests。遇同名现存文件先比较差异，不覆盖其他任务的修改。未请求提交或推送，本批不会暂存 direct-network.test.ts 或其他任务文件。

最终选择清单 SHA-256：`035cca9ce79381413e51d35e18246a286f84baf67bb5163d96405a50ce00837c`。

并行保护：回收前检测到 initial-product-learning 与 shop-onboarding-import 的新改动，均完整保留；前者替换出 reporting-pipeline，保留数仍为 153。

## 验证结果

Windows 回收站操作完成：153 个文件已移入回收站，实际剩余 153 个测试文件。回收前逐一核对备份 SHA-256，回收后 153 个保留文件与回收前哈希一致。

验证分批覆盖最终保留的全部 153 个文件，并对失败项及并行更新文件定向复核。去重结果：1783 项通过，1 项失败，1 项跳过。原批次 4 项失败中，两个超时定向重跑通过，商品导入文字断言在其他任务更新后的整文件复核通过；知识图片关系学习用例依旧超过默认 5 秒，保留失败测试及诊断，不修改业务代码、超时阈值或跳过配置。该批次不能称为全绿。验证来自当时共用的未提交工作区；本次仅提交测试精简与文档，未隔离重跑仅含本提交的源码状态。

独立 DeepSeek 只读复审反馈已逐项核对；复审进程 exit 0，final.reason.kind=completed。复审后检测到的并行改动另行保留并复核。未运行 Release、桌面全量或上游测试。实际运行版本、版本号与源码重启由当前项目整合批次统一处理；本批只改变测试和文档，不重启或改写用户业务会话。

## 本次移除文件（153）

```text
agent-config-cli.test.ts
agent-config-persistence.test.ts
app-update-ui.test.ts
assist-conversation.test.ts
assist-location.test.ts
assist-model.test.ts
assist-runtime.test.ts
assist-window.test.ts
billing-cashier-dialog.test.ts
billing-plan-value.test.ts
configuration-navigation.test.ts
custom-phrases-ui.test.ts
daily-compute-chart.test.ts
dashboard-panel.test.ts
developer-onboarding.test.ts
dialog.test.ts
first-responses.test.ts
handoff-times.test.ts
reporting-pipeline.test.ts
knowledge-batch-learning.test.ts
knowledge-batch-review.test.ts
knowledge-budget.test.ts
knowledge-chat-ingestion.test.ts
knowledge-daily.test.ts
knowledge-durable-learning-ui.test.ts
knowledge-embedded.test.ts
knowledge-image-editor.test.ts
knowledge-image-ocr.test.ts
knowledge-image-training.test.ts
knowledge-learning-service.test.ts
knowledge-learning-ui.test.ts
knowledge-learning-window.test.ts
knowledge-learning.test.ts
knowledge-miss-feedback.test.ts
knowledge-model-completion.test.ts
knowledge-model-output.test.ts
knowledge-navigation.test.ts
knowledge-ocr.test.ts
knowledge-onboarding-simulation.test.ts
knowledge-onboarding.test.ts
knowledge-pipeline-factory.test.ts
knowledge-product-editor.test.ts
knowledge-product-profile.test.ts
knowledge-product-raw-material.test.ts
knowledge-raw-metadata.test.ts
knowledge-settings-client.test.ts
knowledge-sources.test.ts
knowledge-store-select.test.ts
knowledge-title-pairs.test.ts
knowledge-toolbar.test.ts
knowledge-training.test.ts
knowledge-wait-response.test.ts
learning-image-layout.test.ts
learning-rate-limit-wait.test.ts
main-sidebar.test.ts
managed-issue-ui.test.ts
managed-knowledge-images.test.ts
managed-learning-call-limit.test.ts
managed-summary-envelope.test.ts
managed-vision-alias.test.ts
manual-reply-keywords.test.ts
message-diagnostics.test.ts
onboarding-layout.test.ts
operation-snapshot-contract.test.ts
pdd-collection-diagnostics.test.ts
pdd-conversation-focus.test.ts
pdd-order-date.test.ts
pdd-order-dom.test.ts
pdd-pages.test.ts
pdd-product-metadata.test.ts
pdd-ticket-query.test.ts
platform-items-pdd.test.ts
platform-items-reader.test.ts
platform-items.test.ts
platform-learning-chat-dom.test.ts
platform-learning-chat.test.ts
platform-learning-ui.test.ts
platform-order-panel.test.ts
platform-product-dom.test.ts
platform-product-merge.test.ts
product-auto-fill-batch-context.test.ts
product-auto-fill-references.test.ts
product-auto-fill.test.ts
product-catalog.test.ts
product-diagnostics.test.ts
product-evidence-links.test.ts
product-fact-anchors.test.ts
product-fusion-coverage.test.ts
product-fusion-groups.test.ts
product-fusion-scoped.test.ts
product-fusion-wire.test.ts
product-human-contract.test.ts
product-human-review-ui.test.ts
product-image-preprocessing.test.ts
product-image-projection.test.ts
product-knowledge-panel.test.ts
product-learning-progress.test.ts
product-literal-citations.test.ts
product-package-ui.test.ts
product-reuse-progress-ui.test.ts
product-reuse-progress.test.ts
product-spec-context.test.ts
product-training-input.test.ts
product-window-settings.test.ts
qc-evidence.test.ts
qc-filters.test.ts
qc-panel-integration.test.ts
qc-priority.test.ts
qc-products.test.ts
qc-reviewed.test.ts
qc-signals.test.ts
qc-turns.test.ts
reception-keyword-settings.test.ts
reception-rules-panel.test.ts
reception-scheduler-dialog.test.ts
reception-scheduler-storage.test.ts
reception-setup.test.ts
reply-monitor-window.test.ts
reply-pacing.test.ts
reply-sources.test.ts
reply-timing.test.ts
reporting-ledger.test.ts
setup-answer-images.test.ts
setup-topic-save.test.ts
shop-manage-footer.test.ts
shop-manage-monitor.test.ts
shop-ops-panel.test.ts
shop-ops-welcome.test.ts
shop-setup-reuse-review.test.ts
shop-setup-reuse-wizard.test.ts
shop-setup-reuse.test.ts
shop-setup-wizard.test.ts
shops-list.test.ts
sidebar-footer-service.test.ts
sidebar-footer.test.ts
sim-onboarding-store.test.ts
sim-page.test.ts
size-rules-runtime.test.ts
size-rules-ui.test.ts
store-sidebar-card.test.ts
store-zoom.test.ts
team-workspace.test.ts
top-compute-login.test.ts
training-legacy-route.test.ts
vision-model-ui.test.ts
welcome-autosave-retry.test.ts
welcome-deferred-media.test.ts
welcome-delay-reuse.test.ts
welcome-delay.test.ts
welcome-media-loading.test.ts
window-startup.test.ts
windows-icon.test.ts
xianyu-initial-viewport.test.ts
```

## 本次保留文件（153）

```text
add-shop.test.ts
agent-config-lifecycle.test.ts
agent-interface.test.ts
agent-settings.test.ts
ai-state-restore.test.ts
app-identity.test.ts
app-update-page.test.ts
app-update.test.ts
assist-center.test.ts
assist-platform-query.test.ts
assist-reader-pages.test.ts
backend-contract.test.ts
billing-layout.test.ts
billing-payments.test.ts
billing-retry-compatibility.test.ts
billing.test.ts
boundaries.test.ts
collected-products.test.ts
context-compression.test.ts
conversation-context.test.ts
custom-phrases-ipc.test.ts
custom-phrases.test.ts
dashboard.test.ts
desktop-build-channel.test.ts
developer-debug-bridge.test.ts
developer-debug-gm.test.ts
developer-debug-packaging.test.ts
developer-debug-pty.test.ts
developer-debug-review.test.ts
developer-terminal-lifecycle.test.ts
direct-network.test.ts
dom-text-adapter.test.ts
generic-phrases.test.ts
handoff-alerts.test.ts
knowledge-answer-group-delivery.test.ts
knowledge-asset-recovery.test.ts
knowledge-backup.test.ts
knowledge-clear.test.ts
knowledge-close.test.ts
knowledge-collector.test.ts
knowledge-imports.test.ts
knowledge-manager.test.ts
knowledge-migration.test.ts
knowledge-model-learning.test.ts
knowledge-repository.test.ts
knowledge-restore-crash.test.ts
knowledge-restore-startup.test.ts
knowledge-runtime.test.ts
knowledge-storage.test.ts
knowledge-store-backup.test.ts
knowledge-store-purge.test.ts
knowledge-vision-routing.test.ts
knowledge-window.test.ts
managed-billing-integration.test.ts
managed-business-ipc.test.ts
managed-business-response.test.ts
managed-context-policy.test.ts
managed-context-transport.test.ts
managed-context.test.ts
managed-controller.test.ts
managed-knowledge-budget.test.ts
managed-knowledge-learning.test.ts
managed-service-error.test.ts
managed-service-request.test.ts
model-capabilities.test.ts
operation-approval-panel.test.ts
operation-approval.test.ts
operation-pdd-native.test.ts
operation-pdd-provider.test.ts
operation-pdd-video.test.ts
pdd-answer-group-inbox.test.ts
pdd-conversation-attribution.test.ts
pdd-middle-panel-projection.test.ts
pdd-panel-ownership.test.ts
pdd-product-source.test.ts
platform-feature-ipc.test.ts
platform-items-collector.test.ts
platform-learning-provider.test.ts
platform-learning-service.test.ts
platform-order-service.test.ts
platform-orders.test.ts
platform-product-observer.test.ts
platform-product-store.test.ts
platform-write-coordinator.test.ts
policy.test.ts
prepare-private-deps.test.ts
private-deps.test.ts
product-auto-fill-integration.test.ts
product-human-review.test.ts
product-image-view-backup.test.ts
product-knowledge-repository.test.ts
product-learning.test.ts
product-organize-integration.test.ts
product-package-reply.test.ts
product-reply.test.ts
product-scope.test.ts
product-spec-integration.test.ts
reception-automation.test.ts
reception-keyword-autosave-races.test.ts
reception-operations.test.ts
reception-rules-media-autosave.test.ts
reception-scheduler-ipc.test.ts
reception-scheduler.test.ts
renderer-origin.test.ts
reply-monitor-conversation.test.ts
reply-monitor-developer.test.ts
reply-monitor.test.ts
reply-pacing-factory.test.ts
initial-product-learning.test.ts
review-console.test.ts
review-engine.test.ts
runtime-disposal.test.ts
runtime-logs-ipc.test.ts
runtime-logs-ui.test.ts
send-mode-authorizations.test.ts
setup-rules.test.ts
shop-onboarding-import.test.ts
shop-ops-welcome-autosave.test.ts
shop-ops-welcome-receipt.test.ts
shop-policy-answers.test.ts
shop-setup.test.ts
simple-login.test.ts
simulation-onboarding-pipeline.test.ts
simulator.test.ts
size-rules-candidate.test.ts
size-rules-compression.test.ts
size-rules-context.test.ts
size-rules-reply.test.ts
size-rules-runtime-startup.test.ts
size-rules-store.test.ts
size-rules-table.test.ts
size-rules-trial.test.ts
stock-reply-guard.test.ts
store-backend.test.ts
store-browser.test.ts
store-purge.test.ts
store-send-modes.test.ts
store-sync-integration.test.ts
store-sync-ipc.test.ts
store-sync.test.ts
team-service.test.ts
vision-model-integration.test.ts
vision-model-settings.test.ts
welcome-delay-factory.test.ts
welcome-delay-race.test.ts
welcome-media-queue-lease.test.ts
workspace-runtime.test.ts
xianyu-adapter.test.ts
xianyu-bridge-client.test.ts
xianyu-bridge-guards.test.ts
xianyu-catalog.test.ts
xianyu-knowledge-catalog.test.ts
xianyu-knowledge-port.test.ts
```
