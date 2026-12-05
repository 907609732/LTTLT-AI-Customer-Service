# 云端构建与发布附件

本目录位于灵兔 AI 独立仓库根目录，与 `package.json`、`src/`、`electron/` 同级。工作流从仓库根执行，不依赖旧工作区路径。

## 工作流

| 工作流                                                    | 触发方式                                          | 作用                                                                                   |
| --------------------------------------------------------- | ------------------------------------------------- | -------------------------------------------------------------------------------------- |
| [Windows 桌面构建](workflows/lingtu-ai-desktop.yml)       | 手动、Pull Request、推送 `cyc`、`trunk` 或 `main` | 测试版按影响选择验证，正式版全量验证；Windows NSIS/ZIP 打包、成品验收及 Artifacts 上传 |
| [已验证发布附件上传](workflows/lingtu-release-assets.yml) | 仅手动                                            | 校验已有草稿 Release、成功构建记录和确切源码，再上传已验证附件                         |

## 桌面构建

在默认分支 `trunk` 开发，或将短分支 PR 合回 `trunk`。推送后从对应提交的 Actions 运行下载测试版。测试版验收通过后发起同仓 `trunk → main` 的 PR，在 PR 中记录验收的提交 SHA、构建链接和实际测试结果。新增提交后重新核对候选版本。合并时使用 merge commit 保留两条长期分支的共同历史。紧急修复也走同一流程，可单独作为一个交付批次。

`main` 收录通过检查和验收的批次。合并后以该次 `main` 构建验证稳定版，正式交付时再给对应提交打版本标签。构建完成不会自动公开发布。

`lingtu-ai-desktop.yml` 使用 Windows 与 Node.js 24，执行以下步骤。

1. `npm ci` 安装锁定依赖，并检查构建范围规则。
2. 选择验证范围。合入 `main` 的 PR 与 `main` 构建执行全量验证；其他构建从同仓的成功测试构建选取可核验的基线，根据文件差异选择验证范围。缺少可靠基线、遇到未知路径、文件删除或重命名时，执行全量验证。文件与测试的映射见 [desktop-impact.mjs](desktop-impact.mjs)。
3. 全量验证并行运行源码检查（类型、lint、格式、vendor 与上游测试）、Vitest 和 Windows 桌面验收。Vitest 将客户端测试文件分到三台 Windows 运行器，每台上传自己的测试报告。三组均通过，Vitest 矩阵才算成功。桌面任务构建源码后运行 Electron、知识库、辅助窗口及声音专项。定向验证运行选定用例和所需桌面专项；所属用例缺失或无法解析时回退全量。
4. `windows` 汇总本次运行的任务结果。所需任务全部成功后，在独立打包机安装锁定版本的 Electron，检查可执行文件和版本，暂存私有依赖，按目标通道构建源码。electron-builder 使用已验证的 Electron 目录生成 NSIS 安装程序和 ZIP。
5. 使用 `npm run test:packaged` 启动成品，核对实际版本、构建通道和归档内容。
6. 从 `package.json` 读取版本，生成 `RELEASE-MANIFEST.json` 与 `SHA256SUMS.txt`。清单记录源码提交、源码分支、构建通道、验证范围和运行地址；校验值覆盖安装程序、ZIP 和清单。

基线选择、验证范围与打包门禁可用 `node --test .github/desktop-baseline.test.mjs .github/desktop-impact.test.mjs .github/desktop-ci.test.mjs` 复核。

| 产物                                                                     | 内容                                   |
| ------------------------------------------------------------------------ | -------------------------------------- |
| `lingtu-ai-windows-<commit>`                                             | NSIS 安装程序、ZIP、版本清单及 SHA-256 |
| `lingtu-ai-verification-<commit>`                                        | 构建范围与成品验收记录                 |
| `lingtu-ai-desktop-checks-<commit>`                                      | Electron 桌面与专项验收证据            |
| `lingtu-ai-vitest-<commit>-<shard>-of-3` / `lingtu-ai-targeted-<commit>` | 全量分片或定向测试的 JSON 报告         |

产物位于对应 Actions 运行记录的 **Artifacts**，保留 30 天。下载与本机校验方法见[打包说明](../docs/打包指南.md)。

该工作流使用只读 `contents` 和 `actions` 权限，打包参数为 `--publish never`。安装包和校验文件保存在对应运行的 Artifacts 中。

## 已验证附件上传

`lingtu-release-assets.yml` 只允许手动触发，必须输入已有草稿 Release 的 tag、成功的桌面构建 run ID 和确切源码 SHA。工作流仅在 `main` 上运行并校验：

- tag 格式、源码提交与 tag 指向一致。
- 指定构建为 `main` 的 push 或手动桌面构建，运行成功且提交 SHA 一致。
- 目标 Release 已存在且仍为草稿。
- 发布附件清单的通道为 `stable`、验证范围为 `full`，并对应受保护 `main` 的成功构建及同一提交的标签。缺少这些字段的旧包须重新构建。
- 下载的附件集合、`RELEASE-MANIFEST.json` 版本/源码/构建地址与 tag、源码 SHA 一致。
- `SHA256SUMS.txt` 中的每一项都与实际文件重新计算的 SHA-256 匹配。

默认运行只把安装程序、ZIP、清单和校验文件上传到已有草稿。公开发布（含预发布）需要单独的发布记录、两位审查者批准和维护者手动执行，详见[发布审批流程](RELEASING.md)。

## 权限与数据边界

- 桌面构建为只读 `contents` 和 `actions`；发布附件上传只为读取 Actions、写入指定草稿 Release 使用短期 `GITHUB_TOKEN`，不新增长期密钥。
- 托管服务工作流为只读，只产出 Windows 本机预览构建和验证证据，不随桌面安装包分发。
- 不要在工作流、产物或日志中写入仓库账号、服务端管理员密码、模型 Key、Cookie 或业务数据。
- GitHub Actions 产物是开发构建；已发布版本的源码、附件与验收边界以[发布验收记录](https://github.com/907609732/LTTLT-AI-Customer-Service/blob/494637d006b7504e668845d500ad26b88e5ad126/docs/RELEASE_V1.0.37.md)为准。
