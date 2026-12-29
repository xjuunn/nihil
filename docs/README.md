# 文档索引

本目录记录 `nihil` 的架构设计、开发规范与界面规范。文档与代码必须同步维护。

| 文档 | 内容 |
| --- | --- |
| [architecture.md](./architecture.md) | Monorepo + DDD 分层、模块职责、数据流、Trystero 接入、WebCrypto 加密、Vercel 中继降级、隐私边界与扩展方式 |
| [development.md](./development.md) | 环境与命令、workspace 操作、编码约定、依赖规则、Vercel 部署与验证清单、文档同步流程 |
| [design.md](./design.md) | 全局深色极简界面规范、颜色、布局、组件、动效与禁止事项 |

## 同步规则

以下变化必须在同一变更中更新对应文档：

| 变化类型 | 需要更新的文档 |
| --- | --- |
| 目录结构、workspace、端口、脚本、依赖、工具链 | `docs/development.md`、`AGENTS.md`（`README.md` 保持极简三行） |
| DDD 分层、包职责、依赖方向、数据流、通信协议 | `docs/architecture.md`、`AGENTS.md` |
| 隐私策略、存储方式、身份策略、中继/TURN/Vercel KV 配置 | `docs/architecture.md`、`docs/development.md`、`AGENTS.md`（`README.md` 保持极简三行） |
| 界面布局、颜色、组件、动效、交互规范 | `docs/design.md`、`AGENTS.md` |
| 新增文档 | 本文件索引 |

开发前请先阅读根目录 [AGENTS.md](../AGENTS.md)。
