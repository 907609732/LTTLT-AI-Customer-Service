# AOCI-CODE 开发索引

本项目使用 [aoci-spec/aoci-code](https://github.com/aoci-spec/aoci-code) 维护供编码助手阅读的仓库索引。索引记录文件职责（F）、必须一并阅读的关系（R）、公共契约（A）及非显然的维护约束（S）。它是源码导航资料；业务规则、测试结果和实际运行状态仍以本项目约束及直接证据为准。

## 工具与安装证据

- 官方版本：`0.2.0-rc5`，发布提交 `10d5b89fee565576d7c3e29046902f78f4ed7cd6`，Windows amd64。
- 本机稳定路径：`F:/Setupgod/yunduo-ui/artifacts/tools/aoci/0.2.0-rc5/extracted/aoci.exe`。该工具目录保留，清理普通验收产物时不要误删。
- ZIP SHA-256：`9cff0cc1bae37228f3d31cc8b7151962d41090a0e19114b376ff219692b31127`。
- EXE SHA-256：`0eb1e8ce2dc9f65ca5d79b9f3f61f70115a5f2e952ad3501a8fd88999022df3e`。
- 已完成官方基本安装核验：ZIP 与同一 Release 的 `SHA256SUMS` 及 GitHub 资产摘要一致，EXE 返回上述版本及提交。未执行 Cosign 发布者签名或完整 provenance 核验，不将基本校验称为完整供应链认证。
- 当前工具随附许可为 `FSL-1.1-MIT`；许可及第三方声明保留在下载包内。它只作为本机开发工具使用，不加入 npm 依赖、桌面运行时或安装包。

## 文件边界

| 路径                                       | 职责与维护方式                                         |
| ------------------------------------------ | ------------------------------------------------------ |
| `aoci.txt`                                 | 根清单与全局概览；由当前治理流程维护                   |
| `aoci.meta.txt`                            | 标签字典与条目创作规则                                 |
| `aoci.code.txt`                            | 模型阅读实际源码后编写的逐文件条目                     |
| `.aoci/.gitignore`                         | 正式资产与本机运行状态的边界                           |
| `.aoci/config.json`、`.aoci/baseline.json` | 受治理配置及源码基线，可与索引版本化                   |
| `.aoci/` 的其他运行资产                    | 按该目录白名单保持本机状态，不批量提交                 |
| `.codex/config.toml`                       | 本机 MCP 的 EXE 及项目绝对路径，由根 `.gitignore` 排除 |
| `artifacts/aoci-integration/`              | 接入前副本、实际扫描及检查证据，不提交                 |

不要将三个根索引文件、`AGENTS.md` 或正式基线加入 Git 忽略。其他电脑应自行下载并核验工具，再运行 `init --agent codex` 生成自己的绝对路径配置，不能复制本机 MCP 配置。

## 管理范围

首次接入选择 `full` profile，覆盖安全清单允许的源码、测试、配置和文档。默认被视为依赖目录的根 `vendor/` 在首次扫描前从 `exclude_root_dirs` 移除：本项目固定维护的 `vendor/lingtu-runtime` 和 `vendor/xianyu-bridge` 是实际运行依赖，阅读索引不能遗漏其来源及兼容约束；这不授权修改第三方源码。

`full` profile 可以越过 Git 忽略，不能仅靠 `.gitignore` 排除私有资料。首次扫描暴露了这一区别，随后通过正式 Scope Change 激活九条项目排除：`dist-electron/**`、`dist-electron.previous/**`、`release/**`、`server/.upstream/**`、`server/artifacts/**`、`server/runtime/**`、`server/bin/**`、`.superpowers/**`、`.codex/**`。扫描阶段涉及文件元数据，未将私有运行资料创作为语义条目；不能将此次过程表述为从未扫描私有目录。`node_modules`、根 `dist`、`artifacts` 等还受工具内置目录排除。敏感名称规则保持启用。三个现有本机一次性脚本 `.graceful-close.mjs`、`.preserve-after.cjs`、`.preserve-check.cjs` 用精确路径规则排除，原文件保持。未连接实际业务数据库，不创作账号资料、聊天或密钥条目，也不创建数据库结构索引。

首次 `scan` 冻结管理范围。之后范围变化按实时 Guide 的 Scope Change 流程执行，不使用 `scan --force` 重置基线，不为减少批次数而删除待索引对象。

## 使用与验收

```powershell
$AociTool = 'F:/Setupgod/yunduo-ui/artifacts/tools/aoci/0.2.0-rc5/extracted/aoci.exe'
& $AociTool --version
& $AociTool --repo 'F:/Setupgod/yunduo-ui' doctor
& $AociTool --repo 'F:/Setupgod/yunduo-ui' index agent guide --agent codex --json
```

项目 MCP 已配置 `aoci`。先检查当前会话是否实际列出九个 AOCI 工具；只有没有载入时才刷新项目会话。新建或不完整索引先读取 `aoci_rules`，严格按实时 Guide 执行；索引可用后按其完整 Overview 交付与校验流程建立当前认知。工具连接成功、初始化或扫描成功均不等于已完成语义索引。

每批必须阅读绑定源码再创作完整条目，不能用文件名、AST 或固定模板生成语义。普通代码维护在本轮改动与检查稳定后执行一次 `aoci_maintain`，按机器签发的完整批次更新，直至实际返回对齐证明。Root、Meta、首次建立、审批及恢复均以实时机器契约为准，不在脚本中硬编码状态机。最终用 `verify`、`check` 及实际 `terminal_proof` 验收；结构校验通过也不代表所有业务语义已正确。

Windows 沙箱曾使 AOCI 的临时锁原子重命名失败；应保留实际错误，使用已授权的本机执行环境重试相同治理命令，不修改 CAS 实现、不删除锁或手改基线。该开发工具接入不触发真实学习、审核发布、买家发送或生产部署。

## 首次整理结果与可视化面板

2026-11-28 已完成 1159 个文本对象的模型语义条目；1210 个 Code 来源中另有 51 个二进制等技术跳过对象，不以空模板补齐。首次完整批次返回 `terminal-proof/v1`：`aligned=true`、`check_passed=true`、`guide_complete=true`、待办为零。文件职责、关系、公共契约与维护约束均按绑定证据创作；关系存在性复核发现的三处错误路径已通过正式完整修订批次更正。当前规模约 12.2 万工具估算 tokens，不宣称截图中的压缩率或准确率收益已在本仓库复现。

官方只读面板可展示仓库身份、Header、Code/Database 卷、预算与分块计划、漂移及宿主接入状态。首次已用下列命令后台启动并打开；实际端口和临时访问片段由工具返回，不写入共享文档。后续重复执行会复用同版本实例：

```powershell
& $AociTool --repo 'F:/Setupgod/yunduo-ui' ui --detach --open --json
```

面板只监听回环地址，不是公网发布，也不替代 MCP。若需停止，仅对本仓库执行 `ui --stop`。日常修改只维护受影响条目，不重新扫描或整仓生成。此轮只验证开发索引与文档，没有运行应用全量测试或重启业务实例。
