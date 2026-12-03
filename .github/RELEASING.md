# GitHub Release 双人审批

只有 `main` 可以构建正式版。`trunk`、开发短分支及 PR 只构建测试版。公开发布时还要核对 Actions 的实际来源分支以及产物清单内的分支和渠道；旧清单缺少这些字段时须从 `main` 重新构建。

1. 选定已在 `main` 构建成功的版本，准备对应标签和 Release 草稿。下载该次构建的安装包、ZIP、清单和 `SHA256SUMS.txt`，核对内容。对 `SHA256SUMS.txt` 文件本身计算 SHA-256。
2. 在 `trunk` 新增或更新 `.github/release-approvals/<tag>.json`。其中 `tag`、`source_sha`、`run_id`（字符串）和 `checksums_sha256` 绑定版本、源码和构建产物。`title`、`notes`（字符串）及 `prerelease`（布尔值）指定将公开的标题、说明和预发布状态。
3. 发起包含这份记录的同仓 `trunk → main` PR，附上构建链接和验收结果。两位不同的有写权限的人员审批最终提交，PR 作者不能计票。代码晋级时取得的审批不能代替对发布记录的审批。任何发布内容变化都需要更新记录、重新审批。
4. 合并后手动运行 **Prepare or publish an approved Windows release**，选择 `main`，填写标签、构建运行 ID 和源码 SHA。普通运行只准备草稿附件。要公开版本，勾选 `publish` 并填写批准该记录的 PR 编号。
5. 工作流核对审批人、批准的提交、标签、构建及附件摘要，再按批准的标题和说明发布。审批不足或内容不符时停止。紧急发布和预发布遵循同一流程。

GitHub 的网页、CLI 和 Releases API 对仓库写入者开放。团队只通过上述工作流公开版本。当前个人仓库的分支规则无法对这些直接入口实施发布前的两票拦截。
