# 主项目目录与文件边界

主项目根目录是包含 package.json 与 .github 的 Git 仓库根。所有相对路径和 npm 命令均以该目录为准。当前基线与任务结果见 HANDOFF.md。

## 源码与维护文件

```text
yunduo-ui/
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
├─ aoci.txt / aoci.meta.txt / aoci.code.txt  AOCI 正式开发认知卷
├─ .aoci/                   正式治理配置/基线及被忽略的本机运行状态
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

## 生成文件与私有数据

新克隆运行 npm ci 后可直接使用 npm run build、npm run test:desktop 和 npm run pack:win。脚本按需创建 .local，验收报告、覆盖率和安装包从该目录查找。老工作区存在旧生成目录时，构建会提示运行 `npm run migrate:local`，将它们归档到 `.local/archive/`。可删除已停止使用的 .local 构建输出后重建。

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
