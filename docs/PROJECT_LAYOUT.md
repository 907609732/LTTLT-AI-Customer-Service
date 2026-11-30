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
├─ server/                  独立 Go 服务端、原生管理网页覆盖层与运维入口
├─ vendor/lingtu-runtime/   客户端实际依赖的固定运行时与 AGPL 许可
├─ vendor/xianyu-bridge/    闲鱼页面桥接维护副本、来源记录与本地 Apache 许可
├─ scripts/                 构建、边界检查与验收工具
├─ tests/                   客户端单元与交互测试
├─ docs/                    项目约束、架构、运维、交接和历史记录
│  └─ legal/                Apache 范围矩阵、混合许可、企业服务与第三方权利说明
├─ AGENTS.md                AI 维护入口
├─ README.md                项目入口、启动命令与许可边界
├─ CONTRIBUTING.md          贡献来源与入库许可规则
├─ LICENSE                  Apache-2.0 标准条款（仅限范围矩阵列明的原创材料）
├─ NOTICE                   混合许可、AGPL 组件来源与权利边界
├─ package.json             命令和依赖声明
├─ package-lock.json        固定依赖版本
└─ 其余根配置               TypeScript 基础配置、Vite、入口页、Git 忽略规则
```

根 `tsconfig.json` 是共享基础配置；`config/` 内三个项目配置通过相对路径继承它，并由 `npm run typecheck` 调用。迁移配置只改变路径，不改变编译文件范围。`npm run lint`、`npm run format` 与 `npm run format:check` 分别显式使用 `config/eslint.config.mjs`、`config/prettier.json` 和 `config/prettier.ignore`；`npm run pack:win`、`npm run dist:win` 与云端构建使用 `config/electron-builder.json`，路径参数仍以仓库根解析。

server 内的 overlay、patches.json、upstream.lock.json、scripts、tests、来源和许可文件属于可维护源码，并继续适用其 AGPL/上游声明；不得把根 Apache-2.0 套用于该目录。`vendor/lingtu-runtime/` 是实际运行依赖，不能当作缓存删除；`vendor/xianyu-bridge/` 保存未改动字节的桥接脚本、来源哈希和本地 Apache-2.0 许可。客户端与服务端独立构建，桌面安装包不内嵌 Go 服务、管理员账户、server/runtime 或任何私有运行数据。

2026-11-18 第二轮清理后，`src/modules/sync/` 不再有前端源码，只保留本目录说明；跨店同步的共享契约、`shared/platform/store-sync.ts` 平台客户端、preload/主进程固定 IPC 及本机服务/备份回滚仍在。其余清理职责与保留边界见 [ARCHITECTURE.md](ARCHITECTURE.md)，逐项清单见维护计划与最终验收回执。

## 生成文件与私有数据

构建、验收、覆盖率和打包产物统一写入仓库根的 `.local/`，该目录由 Git 忽略。新克隆直接运行正常命令即可。已有工作区拉取后，若构建提示发现旧目录，运行 `npm run migrate:local` 将旧生成物归档到 `.local/archive/`。依赖继续由 npm 安装到 `node_modules/`，服务运行数据仍位于 `server/runtime/`。


| 路径                           | 用途                               | 提交要求                               |
| ------------------------------ | ---------------------------------- | -------------------------------------- |
| node_modules/                  | npm 安装的依赖                     | 不提交，可用 npm ci 重建               |
| .local/build/dist/、.local/build/dist-electron/          | 网页与桌面构建产物                 | 不提交，可重建                         |
| .local/release/                       | 安装程序、ZIP、本机下载产物        | 不提交 Git，发布另行授权               |
| .local/artifacts/、其下的 coverage/          | 检查日志、截图、临时备份、覆盖率   | 不提交，保留现场供核对                 |
| .local/server/upstream/              | 固定上游生成源码与管理网页产物     | 不提交，可按锁重新准备                 |
| .local/server/bin/、.local/server/artifacts/ | 服务端程序和验证证据               | 不提交 Git                             |
| server/runtime/                | 本机数据库、密钥、凭据、浏览器资料 | 私有运行数据，不提交、不随意删除或移动 |

桌面日常数据仍在 app.getPath('userData')/local-runtime；详情见 LOCAL_INTEGRATION.md。整理目录不迁移、重置或覆盖这些数据。

根目录 `启动源码（不构建）.bat` 调用 `scripts/start-source.ps1 -NoBuild`，复用原控制台进程树生命周期，并由 `scripts/start-source-live.ps1` 启动回环 Vite 与既有主进程产物。缺失依赖/产物或端口冲突直接报错，不安装、不构建、不改 userData 或平台分区。日志位于忽略目录 `.local/artifacts/source-live/`；主进程产物可能早于界面源码，运行与验收时须分别说明。

## 项目外的目录

F:\Setupgod 下的 \_github、managed-admin-real-ui-20261113、customer-service-phrases、外层 desk-v1 等属于其他仓库、参考资料或历史工作区。当前运行与构建入口引用本工程内的 vendor 和 server，不以这些兄弟目录作为项目源码。它们本轮全部保留原样，不复制进本项目、不删除、不移动。

## 文档阅读顺序

1. README.md 与本文：确认项目根、目录与运行入口。
2. AGENTS.md、CONSTRAINTS.md、ARCHITECTURE.md：开发约束和依赖边界。
3. HANDOFF.md、LOCAL_INTEGRATION.md、MANAGED_SERVICE.md：当前能力与数据范围。
4. OPERATIONS.md、PACKAGING.md、server/README.md：本机运维、云端构建和独立服务。
5. 领域修改再读对应模块README与docs/parallel中的契约。

VALIDATION.md、DECISIONS.md按日期保留验证与决策；已完成的迁移、还原、旧发布和实施计划从Git历史查阅。

## 当前整理范围

产品名称为“灵兔AI电商客服”，内部数据标识按BRANDING.md保持兼容。当前清理只移出过期文档和可重建产物，保留源码、依赖、许可、领域契约及私有运行资料。历史迁移过程从Git历史查阅；当前源码验收与清理结果见HANDOFF.md。
