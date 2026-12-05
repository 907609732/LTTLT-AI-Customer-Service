# 主项目目录与文件边界

当前实际主项目根目录为 E:\~1awucheng\Plastic SCM\AI电商客服软件\client。所有相对路径和npm命令均从这里计算，package.json与.github位于仓库根。当前基线与任务结果见HANDOFF.md。

## 源码与维护文件

```text
client/
├─ .github/                 云端工作流与构建说明
├─ config/                  TypeScript、ESLint、Prettier 与 electron-builder 配置
├─ src/                     Vue 页面、模块、共享契约、样式
├─ src/UI/                  图片、图标组件与前端静态资源
├─ electron/                主进程、preload、本地服务与平台适配
├─ vendor/lingtu-runtime/   客户端实际依赖的固定运行时（2026-12-04 起 Apache-2.0，此前为 AGPL-3.0-only）
├─ vendor/xianyu-bridge/    闲鱼页面桥接维护副本、来源记录与本地 Apache 许可
├─ scripts/                 构建、边界检查与验收工具
├─ tests/                   客户端单元与交互测试
├─ docs/                    项目约束、架构、运维、交接和历史记录
│  └─ legal/                Apache 范围矩阵、混合许可、企业服务与第三方权利说明
├─ AGENTS.md                AI 维护入口
├─ README.md                项目入口、启动命令与许可边界
├─ CONTRIBUTING.md          贡献来源与入库许可规则
├─ LICENSE                  Apache-2.0 标准条款（仅限范围矩阵列明的原创材料）
├─ NOTICE                   混合许可、许可变更记录与权利边界
├─ package.json             命令和依赖声明
├─ package-lock.json        固定依赖版本
└─ 其余根配置               TypeScript 基础配置、Vite、入口页、Git 忽略规则
```

根 `tsconfig.json` 是共享基础配置；`config/` 内两个项目配置通过相对路径继承它，并由 `npm run typecheck` 调用。迁移配置只改变路径，不改变编译文件范围。`npm run lint`、`npm run format` 与 `npm run format:check` 分别显式使用 `config/eslint.config.mjs`、`config/prettier.json` 和 `config/prettier.ignore`；`npm run pack:win`、`npm run dist:win` 与云端构建使用 `config/electron-builder.json`，路径参数仍以仓库根解析。

Go 服务端及 React 管理后台由独立 Git 仓库维护。客户端通过托管 HTTP API 接入。桌面安装包不内嵌 Go 服务或私有运行数据。

`vendor/lingtu-runtime/` 是客户端运行依赖。`vendor/xianyu-bridge/` 保存原始桥接脚本、来源哈希和独立许可。

2026-11-18 第二轮清理后，`src/modules/sync/` 不再有前端源码，只保留本目录说明；跨店同步的共享契约、`shared/platform/store-sync.ts` 平台客户端、preload/主进程固定 IPC 及本机服务/备份回滚仍在。其余清理职责与保留边界见 [ARCHITECTURE.md](ARCHITECTURE.md)，逐项清单见维护计划与最终验收回执。

## 生成文件与私有数据

构建、验收、覆盖率和打包产物统一写入仓库根的 `.local/`，该目录由 Git 忽略。新克隆直接运行正常命令即可。已有工作区拉取后，若构建提示发现旧目录，运行 `npm run migrate:local` 将旧生成物归档到 `.local/archive/`。依赖继续由 npm 安装到 `node_modules/`，服务运行数据仍位于 `server/runtime/`。

| 路径                                            | 用途                             | 提交要求                 |
| ----------------------------------------------- | -------------------------------- | ------------------------ |
| node_modules/                                   | npm 安装的依赖                   | 不提交，可用 npm ci 重建 |
| .local/build/dist/、.local/build/dist-electron/ | 网页与桌面构建产物               | 不提交，可重建           |
| .local/release/                                 | 安装程序、ZIP、本机下载产物      | 不提交 Git，发布另行授权 |
| .local/artifacts/、其下的 coverage/             | 检查日志、截图、临时备份、覆盖率 | 不提交，保留现场供核对   |

桌面日常数据仍在 app.getPath('userData')/local-runtime；详情见 LOCAL_INTEGRATION.md。整理目录不迁移、重置或覆盖这些数据。

日常用 `npm run electron:dev` 或 Windows 的 `scripts/start-source.ps1`。两者通过 `scripts/start-source-dev.mjs` 启动回环 Vite 和 esbuild 监听，界面热更新，主进程或 preload 成功编译后经私有父进程通道请求 Electron 正常退出，再启动新进程。知识库页沿用关窗保存确认。开发启动与普通构建共享 Electron 编译选项；热更新产物单独写入 `.local/build/source-electron/`，日志放在 `.local/artifacts/source-live/`。`-NoBuild` 仍只启动 Vite 和已存在的 Electron 产物；`npm start` 保留正常构建启动。

## 项目外的目录

F:\Setupgod 下的 \_github、managed-admin-real-ui-20261113、customer-service-phrases、外层 desk-v1 等属于其他仓库、参考资料或历史工作区。当前运行与构建入口引用本工程内的 vendor，不以这些兄弟目录作为项目源码。它们本轮全部保留原样，不复制进本项目、不删除、不移动。

## 文档阅读顺序

1. README.md 与本文：确认项目根、目录与运行入口。
2. AGENTS.md、CONSTRAINTS.md、ARCHITECTURE.md：开发约束和依赖边界。
3. HANDOFF.md、LOCAL_INTEGRATION.md、MANAGED_SERVICE.md：当前能力与数据范围。
4. OPERATIONS.md、PACKAGING.md、独立服务端的 README.md：本机运维、云端构建和独立服务。
5. 领域修改再读对应模块README与docs/parallel中的契约。

VALIDATION.md、DECISIONS.md按日期保留验证与决策；已完成的迁移、还原、旧发布和实施计划从Git历史查阅。

## 当前整理范围

产品名称为“灵兔AI电商客服”，内部数据标识按BRANDING.md保持兼容。当前清理只移出过期文档和可重建产物，保留源码、依赖、许可、领域契约及私有运行资料。历史迁移过程从Git历史查阅；当前源码验收与清理结果见HANDOFF.md。
