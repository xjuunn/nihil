# 开发规范

## 1. 环境要求

- Node.js：满足 Vite 8 要求（`^20.19.0` 或 `>=22.12.0`）。
- 包管理器：npm（使用 npm workspaces）。
- 浏览器：支持 Web Crypto、WebRTC 的现代浏览器。

安装依赖：

```bash
npm install
```

## 2. 常用命令

| 命令 | 说明 |
| --- | --- |
| `npm run dev` | 启动 `@nihil/web`，默认 `http://localhost:3003` |
| `npm run build` | 运行全部 workspace 类型检查并构建 Web 端 |
| `npm run preview` | 预览 Web 端构建产物，端口 `3003` |
| `npm run typecheck` | 运行所有 workspace 的类型检查 |
| `npm run dev -w @nihil/web` | 单独启动 Web 端 |
| `npm run typecheck -w @nihil/domain` | 单独检查领域包 |
| `npm run typecheck -w @nihil/application` | 单独检查应用包 |
| `npm run typecheck -w @nihil/infrastructure` | 单独检查基础设施包 |
| `npm run typecheck -w @nihil/ui` | 单独检查 UI 包 |

端口配置位于 `apps/web/vite.config.ts` 的 `server.port` 和 `preview.port`，均启用 `strictPort`。修改端口必须同步更新文档。

## 3. Workspace 与依赖规则

- 根 `package.json` 只放共享工具链（TypeScript、vue-tsc）与根脚本。
- 应用依赖放在 `apps/<name>/package.json`。
- 包依赖放在 `packages/<name>/package.json`。
- 依赖方向必须符合 `docs/architecture.md`：
  - `domain` 无内部依赖。
  - `application` 只依赖 `domain`。
  - `infrastructure` 依赖 `domain` 与平台库（如 Trystero）。
  - `ui` 依赖 `application`、`domain`、Vue、anime.js，不依赖 `infrastructure`。
  - `apps/web` 依赖 application、infrastructure、ui。
- 内部包使用 `"*"` 引用 workspace 版本；不要使用 `workspace:*`（npm 不支持该协议）。
- 内部包通过 `exports` 直接导出 `src/index.ts`，不生成 `dist`，由应用端 Vite 编译。
- 不要引入第二个 Vue 版本或重复安装大型依赖；安装后可用 `npm ls --depth=0 --workspaces` 检查。
- 不要提交 `node_modules`、`dist`、`.vite` 缓存和本机临时文件。

## 4. TypeScript 规范

- 继承 `tsconfig.base.json`，保持 `strict`、`verbatimModuleSyntax`、`isolatedModules`、`noUnusedLocals`、`noUnusedParameters`。
- 禁止 `any`；无法确定类型时使用 `unknown` 并收窄。
- 只用于类型的导入使用 `import type`。
- 包内导入使用 workspace 包名（如 `@nihil/domain`），不要跨包使用相对路径。
- 每个 workspace 都有自己的 `tsconfig.json` 与 `typecheck` 脚本。
- 新增包时同步配置 `tsconfig.json`、`package.json` 的 `exports` 与 `typecheck` 脚本。

## 5. 代码风格

- 使用 2 空格缩进、单引号、无分号（沿用现有文件）。
- 注释保持克制，只在必要时解释“为什么”；不要写复述代码的注释。
- 领域模型使用业务语言，避免 `data`、`item`、`temp` 等泛化命名。
- 一个函数只做一件事；组件保持小而清晰。
- 不在 Vue 组件中写业务规则或直接调用 Trystero；通过 `ChatSession` 和端口完成。
- 不新增无必要的依赖、状态管理库、UI 组件库或抽象层。

## 6. Vue / Tailwind / anime.js 约定

- 使用 `<script setup lang="ts">` 与组合式 API。
- 组件通过 `defineProps` 接收数据；当前 `ChatPage` 只接收 `session: ChatSession`。
- 组合式函数放在 `packages/ui/src/chat/composables/`。
- Tailwind CSS v4 入口为 `packages/ui/src/style.css`，通过 `@source "./"` 扫描 UI 包。
- 颜色使用 `@theme` 中定义的 token（`--color-canvas`、`--color-ink`、`--color-muted`），不要硬编码浅色背景。
- 动画使用 `animejs` 的 `animate`，必须检查 `prefers-reduced-motion`。
- 动效保持克制：页面入场、消息入场、发送按钮反馈；不要添加装饰性循环动画。
- 界面规则以 `docs/design.md` 为准，属于强约束。

## 7. 未来功能扩展约定

后续功能（阅后即焚、最近 N 条、私聊/群聊、人数限制、房间密码、消息加密、媒体消息、引用、撤回、输入/已读状态、通话、防截屏等）必须先按 `docs/architecture.md` 的扩展点落位，不要直接在 UI 中堆逻辑：

- 房间规则：`packages/domain/src/chat/Room.ts` 的 `RoomPolicy` / `ChatRoom`。
- 消息类型与附件：`packages/domain/src/chat/ChatMessage.ts` 的 `MessageKind` / `MessageAttachment` / `parseChatPayload`。
- 成员与状态：`Participant` 与 `ChatTransportHandlers.onParticipantsChange` / 可选 `onTyping` / `onReadReceipt`。
- 错误：domain 的 `ChatErrorCode`；UI 文案只在 `packages/ui/src/chat/errorMessage.ts` 映射。
- 加密：domain 的 `MessageCipher` 端口；具体算法实现放在 `@nihil/infrastructure`，由 `apps/*` 组合根注入。
- 保留策略：`RoomPolicy.retention`，由 `ChatSession.append()` 统一处理。
- 通话、防截屏/录屏：后续新增独立端口，不要扩展 `ChatTransport`。

当前只实现文本消息与默认无限制保留；其他字段是扩展点，不代表功能已经完成。实现任何一项功能时，同步更新 `docs/architecture.md`、`docs/design.md`、`AGENTS.md` 与用户向说明（如涉及）。

## 8. 新增 workspace 的步骤

### 新增 package

1. 创建 `packages/<name>/package.json`，设置 `name`、`private`、`type: module`、`exports`、`scripts.typecheck`。
2. 创建 `packages/<name>/tsconfig.json`，继承 `../../tsconfig.base.json`。
3. 创建 `src/index.ts` 作为公共出口。
4. 在依赖方 `package.json` 中声明 `"@nihil/<name>": "*"`。
5. 执行 `npm install --ignore-scripts` 更新 workspace 链接与锁文件。
6. 更新 `README.md`、`docs/architecture.md`、`docs/development.md`、`AGENTS.md`。

### 新增 app

1. 创建 `apps/<name>/package.json`，声明依赖与脚本。
2. 添加 `vite.config.ts`、`index.html`、`src/main.ts` 与根组件。
3. 作为组合根，只做平台启动与依赖装配。
4. 若端口不是 `3003`，需在文档中明确说明。
5. 更新 `README.md`、`docs/architecture.md`、`docs/development.md`、`AGENTS.md`。

## 9. 验证清单

提交前至少执行：

```bash
npm run typecheck
npm run build
```

涉及界面或通信的改动，还应手动或使用浏览器自动化验证：

1. 打开 `http://localhost:3003/` 后 URL 自动带有 `?room=<16 位 ID>`，消息区显示居中的“你加入了房间”系统通知。
2. 同一 URL 在两个浏览器上下文/设备中打开，双方显示“XXXX 加入了房间”系统通知，可以互相收发消息；对方离开后显示“XXXX 离开了房间”。
3. 系统通知水平居中、小号弱化文字、无气泡/边框；普通消息左右对齐。
4. 消息刷新后清空；localStorage、sessionStorage、IndexedDB 没有新增数据。
5. 控制台没有应用错误。
6. 移动端 390px、320px 宽度无横向滚动。
7. 界面符合 `docs/design.md`：全局深色、一体化、无卡片、无多余元素/线条/提示。
8. 打开房间后只有系统通知，没有中心指示灯、空状态或“说点什么吧”等文案。
9. `prefers-reduced-motion` 下功能正常。
10. 错误状态只显示一行小号错误文字，不出现卡片或边框。

## 10. 文档同步流程

文档与代码必须在同一变更中更新。提交前检查：

- 改了目录、workspace、脚本、端口、依赖：更新 `README.md`、`docs/development.md`、`AGENTS.md`。
- 改了分层、包职责、数据流、传输协议、隐私策略：更新 `docs/architecture.md`、`README.md`、`AGENTS.md`。
- 改了布局、颜色、组件、动效、交互：更新 `docs/design.md`、`AGENTS.md`。
- 新增文档：更新 `docs/README.md` 索引。

如果发现实现与文档不一致，优先在同一变更中修正，不要让文档继续过期。
