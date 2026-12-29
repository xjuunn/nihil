# AGENTS.md

本文件是 `nihil` 仓库的开发规则与协作约定，适用于整个仓库。开始任何改动前，先阅读本文件与 `docs/README.md`。

## 1. 第一原则：文档与代码同步

文档是代码的一部分，不是事后补充。

- 任何影响架构、目录、命令、端口、依赖、通信协议、隐私策略或界面规范的改动，必须在同一变更中同步更新 `docs/`、`AGENTS.md`，必要时更新根目录 `README.md`。
- 不允许只改代码不改文档。若发现文档与实现不一致，应在同一变更中修正。
- 新增文档时，必须更新 `docs/README.md` 的文档索引。
- 完成任务的汇报中，必须说明是否同步更新了文档。

## 2. 项目定位

`nihil` 是一个极简、无痕的点对点隐私聊天项目，采用 npm workspaces monorepo + DDD 分层架构。

- 当前只实现 Web 端，默认端口 `3003`。
- 桌面端、手机端只预留目录，后续复用 `packages/*`。
- 核心功能封装在 `packages/*`，`apps/*` 只负责平台启动与依赖装配。
- 聊天传输基于 Trystero（WebRTC 点对点，Nostr 公共中继完成信令交换）。
- 界面是全局深色、单页、一体化、极简风格，没有浅色主题。

## 3. 常用命令

在仓库根目录执行：

```bash
npm install
npm run dev        # 启动 Web 端，http://localhost:3003
npm run build      # 全量类型检查并构建 Web 端
npm run preview    # 预览构建产物，http://localhost:3003
npm run typecheck  # 运行所有 workspace 的类型检查
```

按 workspace 执行：

```bash
npm run dev -w @nihil/web
npm run build -w @nihil/web
npm run typecheck -w @nihil/domain
npm run typecheck -w @nihil/application
npm run typecheck -w @nihil/infrastructure
npm run typecheck -w @nihil/ui
```

规则：

- 修改端口、脚本、workspace 名称或构建方式时，必须同步更新 `README.md`、`docs/development.md` 和本文件。
- 不要提交 `node_modules`、`dist`、`.vite` 缓存或本机临时文件。
- 使用 npm workspaces，不引入 pnpm/yarn 的 workspace 协议（如 `workspace:*`）。

## 4. 仓库结构

```text
.
├── apps/
│   ├── web/                 # @nihil/web：当前唯一实现，组合根 + Vite 入口
│   ├── desktop/             # 桌面端占位（后续 Tauri / Electron）
│   └── mobile/              # 手机端占位（后续 Capacitor / 原生 WebView）
├── packages/
│   ├── domain/              # @nihil/domain：领域模型、值对象、端口
│   ├── application/         # @nihil/application：用例与状态编排
│   ├── infrastructure/      # @nihil/infrastructure：Trystero、URL 等适配
│   └── ui/                  # @nihil/ui：Vue 页面、组件、composables、主题
├── docs/                    # 架构、开发、设计文档
├── AGENTS.md                # 本文件
├── README.md                # 用户向说明
├── package.json             # npm workspaces 根配置
└── tsconfig.base.json       # 共享 TypeScript 配置
```

## 5. DDD 分层与依赖规则

依赖方向：

```text
@nihil/domain
   ↑
@nihil/application      → @nihil/domain
@nihil/infrastructure   → @nihil/domain
@nihil/ui               → @nihil/application, @nihil/domain
@nihil/web              → @nihil/application, @nihil/infrastructure, @nihil/ui
```

必须遵守：

- `@nihil/domain` 不依赖任何其他 workspace 包，不依赖 Vue、Vite、Trystero。只允许纯模型、纯函数、端口，以及标准 Web API 的纯计算能力（如 `crypto.getRandomValues`）。
- `@nihil/application` 只依赖 `@nihil/domain`，不依赖 Vue、Trystero、浏览器 UI 或具体存储。
- `@nihil/infrastructure` 实现 `@nihil/domain` 定义的端口，可以依赖 Trystero 和浏览器能力。
- `@nihil/ui` 只依赖 `@nihil/application`、`@nihil/domain`、Vue、anime.js；禁止直接 import `@nihil/infrastructure`。
- `apps/web` 是组合根：负责创建 `ChatSession`、注入 `TrysteroChatTransport`、解析 URL 房间 ID，并把会话传给 `ChatPage`。
- 业务逻辑不要写进 `apps/*` 或 Vue 组件；组件只负责展示和交互，用例放在 `@nihil/application`，领域规则放在 `@nihil/domain`。
- Trystero 只允许出现在 `packages/infrastructure/src/chat/TrysteroChatTransport.ts`，不要在其他包中直接使用。
- 新增平台能力时，先在 domain/application 定义端口，再在 infrastructure 或对应 app 中实现，最后由 app 组合根注入。

### 5.1 未来功能扩展点

以下模型和端口已经为后续功能预留，不要绕开它们另起一套实现：

- **房间策略**：房间类型（`private` / `group`）、人数上限、密码、消息保留策略统一放在 `@nihil/domain` 的 `Room.ts` / `RoomPolicy` 中。不要在 UI 或传输层硬编码“私聊 2 人”等规则。
- **消息模型**：消息类型（文本/图片/视频/语音/文件/表情/系统）、附件元数据、引用、过期时间、发送状态统一放在 `ChatMessage.ts`。新增类型必须同步扩展 `parseChatPayload` 校验，不能直接透传未校验的远端数据。
- **参与者**：成员列表、显示名、在线状态、输入状态、已读位置统一使用 `Participant`；成员变化通过 `onParticipantsChange` 传递完整列表，不要只维护人数。当前临时显示名由 `createDefaultDisplayName(id)` 生成 4 位字符，后续改名覆盖 `Participant.displayName` 即可。
- **系统通知**：加入/离开房间通知使用 `kind: 'system'`、`author: 'system'`，由 `ChatSession` 本地生成并写入消息列表，不通过传输端口发送；文案在应用层组装（当前为“你加入了房间”“XXXX 加入了房间”“XXXX 离开了房间”），UI 只负责水平居中渲染。
- **错误语义**：domain 只定义 `ChatErrorCode`，基础设施和应用层只传递错误码；中文文案只在 `packages/ui/src/chat/errorMessage.ts` 中映射，不要在基础设施或应用层返回 UI 文案。
- **消息加密**：应用层只处理明文 `ChatPayload`；发送前加密、接收后解密由 `MessageCipher` 端口和传输层适配器负责，当前未注入具体实现。不要在组件中直接做加解密。
- **消息保留**：只保留最近 N 条、阅后即焚等规则通过 `RoomPolicy.retention` 配置，由 `ChatSession` 统一处理；默认不限制，不能影响当前行为。
- **容量控制**：`RoomPolicy.maxParticipants` 已建模，但当前传输层尚未启用容量拒绝；实现私聊 2 人/第三人处理时，在传输层映射 Trystero `maxUsers` 并配合 `room-full` 错误与成员事件处理。
- **通话与平台安全**：语音/视频通话、防截屏/录屏属于独立平台能力，后续应新增独立端口（如 `CallTransport`、`ScreenProtection`），不要塞进 `ChatTransport` 或 UI 组件。

完整设计见 `docs/architecture.md`。

## 6. 界面与设计规则

当前设计是强约束，不是建议。任何界面改动都必须遵守 `docs/design.md`。

- 全局深色主题，没有浅色主题、没有主题切换、不根据 `prefers-color-scheme` 切换明暗。
- 单页、一体化布局：不要卡片、圆角容器、外框、边框、阴影、分隔线、页眉、页脚线。
- 页面只保留消息流、输入框、发送按钮。不要新增多余元素。
- 不要品牌标题栏、连接状态文字、状态点、复制链接按钮、空状态、中心指示灯/光环。
- 除系统通知（“你加入了房间”“XXXX 加入了房间”“XXXX 离开了房间”）外，不要任何提示性文案，例如“说点什么吧”“等待对方加入”“对方已加入”“正在连接”等。
- 系统通知显示在消息流水平居中位置，使用小号弱化文字；不要给系统通知加气泡、边框、图标、背景或分隔线。
- 消息不要气泡背景、边框、时间戳、头像；只通过左右对齐和文字颜色区分自己和对方。
- 输入框无边框、无背景、无胶囊容器；发送按钮只保留一个极简箭头图标，不要圆形底色。
- 打开房间后显示“你加入了房间”系统通知；不要空状态或引导文案，其余区域保持极简。
- 只有发生错误时，才允许在输入区上方显示一行小号错误文字；不要给错误提示加卡片、边框或图标。
- 占位符 `输入消息` 是输入框的功能性提示，可以保留；不要扩展成提示文案。
- 颜色只使用 `packages/ui/src/style.css` 中定义的主题 token 或必要的 Tailwind 语义色；不要在组件里硬编码浅色背景。
- 动画使用 anime.js，保持克制，必须尊重 `prefers-reduced-motion`。不要添加装饰性无限循环动画。
- 保留必要的无障碍语义：`sr-only` 标签、`aria-label`、`aria-live`、`role="alert"`。
- 设计需求变化时，先同步更新 `docs/design.md` 和本节规则，再改组件。

## 7. 隐私与安全规则

- 不保存聊天记录：消息只存在内存中，刷新即清空，不向新加入者重放历史。
- 不使用账号、Cookie、localStorage、sessionStorage、IndexedDB、埋点或第三方统计。
- Trystero 必须保持 `identity: 'none'`，避免生成或持久化身份标识。
- 不引入后端服务、数据库或消息队列；当前架构是无服务器的点对点聊天。
- 不在日志、错误信息或 UI 中输出消息内容、密钥或可识别用户的敏感信息。
- 房间 ID 必须使用安全随机数生成；当前为 12 字节 Base64URL（16 个字符），通过 URL 查询参数 `room` 传递。
- 不要使用可预测的房间 ID，不要把房间 ID 改成短数字或自增 ID。
- 消息通过 WebRTC DataChannel 端到端加密传输；信令经过公共 Nostr 中继，中继不可读取消息内容。
- `MessageCipher` 目前只有端口定义，未实现具体算法；不要对外宣称“应用层端到端加密已启用”。
- 房间密码通过 `ChatRoom.password` 传递，后续由应用入口的密码门控流程设置；不要把密码写入 URL、日志或本地存储。
- 当前未配置 TURN；不要对外宣称“任何网络环境都能连接”或“完全匿名”。
- Web 端无法可靠防止系统截屏/录屏；不要对外宣称 Web 端具备防截屏能力。
- 线上部署必须使用 HTTPS（Web Crypto 与 WebRTC 需要安全上下文）。
- 隐私策略或通信方式变化时，必须同步更新本节、`docs/architecture.md`、`README.md`。

## 8. 编码规范

- TypeScript 严格模式；禁止 `any`；优先使用 `type` 导入（`import type`）；避免未使用变量和参数。
- 内部包通过 `exports` 直接导出 TypeScript 源码，不单独构建 `dist`；由应用端 Vite 统一编译。
- 保持单一 Vue 版本，依赖安装到正确的 workspace，避免重复版本。
- Vue 使用 `<script setup lang="ts">`、组合式 API、`defineProps`、小型组件和 composable。
- 代码注释保持克制，只在必要处解释“为什么”，不要写复述代码的注释。
- 命名清晰，领域模型用业务语言；不要用 `data`、`item`、`temp` 等泛化命名。
- 不在组件中直接实现传输、加密、URL 解析等基础设施逻辑；通过端口和注入完成。
- 不新增无用的抽象、状态管理库或 UI 组件库。
- 修改依赖或工具链时，同步更新 `package.json`、锁文件和相关文档。

## 9. 完成标准与验证

任何改动完成前至少执行：

```bash
npm run typecheck
npm run build
```

涉及界面或通信的改动，还需要在浏览器中验证：

- 打开页面后 URL 自动带有 `?room=<房间ID>`，消息区显示居中的“你加入了房间”系统通知。
- 两个页面使用同一 URL 可以建立连接，双方显示“XXXX 加入了房间”系统通知，并能双向收发消息。
- 对方离开后显示“XXXX 离开了房间”系统通知（受连接检测延迟影响可能需数秒）。
- 刷新后消息清空，localStorage、sessionStorage、IndexedDB 无新增数据。
- 控制台没有应用错误。
- 移动端 390px、320px 宽度无横向滚动。
- 界面保持全局深色、无卡片、无多余元素/线条/提示；除加入/离开房间的系统通知外，没有中心指示灯或提示文本。
- 动画正常结束，`prefers-reduced-motion` 下不依赖动画。

如果引入了自动化测试，需在对应 workspace 中提供测试脚本，并更新 `docs/development.md`。

## 10. 禁止事项

- 禁止添加浅色主题或主题切换。
- 禁止恢复卡片式布局、圆角外框、边框、阴影、分隔线、页眉、状态栏。
- 禁止重新加入空状态、中心指示灯、状态点、复制按钮、时间戳、消息气泡或除系统通知外的提示文案。
- 禁止把系统通知渲染成气泡、卡片、边框或非居中样式。
- 禁止在 UI 包中直接使用 Trystero 或基础设施实现。
- 禁止在 domain/application 中引入 Vue 或平台 UI 代码。
- 禁止在基础设施或应用层拼接中文 UI 文案；错误文案只在 UI 层映射。
- 禁止把通话、防截屏等平台能力塞进 `ChatTransport` 或 UI 组件。
- 禁止添加聊天持久化、账号体系、后端服务、分析埋点。
- 禁止修改端口后不更新文档。
- 禁止只改代码不更新文档。
