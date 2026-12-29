# 架构设计

## 1. 目标与约束

`nihil` 是一个单页、无痕、点对点的隐私聊天应用。

当前阶段的目标：

- 只实现 Web 端，默认端口 `3003`。
- 核心功能放在 `packages/*`，便于未来桌面端和手机端复用。
- 使用 DDD 分层，保证领域逻辑与 Vue、Trystero、浏览器平台解耦。
- 不依赖后端、数据库、账号体系或聊天记录持久化。
- 界面为全局深色、一体化、极简，不提供浅色主题。

未来阶段：

- `apps/desktop` 接入 Tauri 或 Electron。
- `apps/mobile` 接入 Capacitor 或原生 WebView 容器。
- 桌面端和手机端复用 `packages/domain`、`packages/application`、`packages/ui`，并替换平台相关的基础设施实现。

## 2. Monorepo 布局

```text
.
├── apps/
│   ├── web/                 # @nihil/web：Vue 3 + Vite，当前唯一实现
│   ├── desktop/             # 占位，后续接入 Tauri / Electron
│   └── mobile/              # 占位，后续接入 Capacitor / 原生 WebView
├── packages/
│   ├── domain/              # @nihil/domain
│   ├── application/         # @nihil/application
│   ├── infrastructure/      # @nihil/infrastructure
│   └── ui/                  # @nihil/ui
├── docs/
├── AGENTS.md
├── README.md
├── package.json
└── tsconfig.base.json
```

使用 npm workspaces 管理，内部包通过 `exports` 直接导出 TypeScript 源码，不单独构建产物，由应用端 Vite 编译。

## 3. 依赖方向

```text
                    ┌─────────────────────┐
                    │   @nihil/domain     │
                    └─────────┬───────────┘
                              │
              ┌───────────────┴───────────────┐
              │                               │
   ┌──────────▼──────────┐         ┌──────────▼───────────┐
   │ @nihil/application  │         │ @nihil/infrastructure│
   └──────────┬──────────┘         └──────────────────────┘
              │
              │       ┌──────────────┐
              └──────►│   @nihil/ui  │
                      └──────┬───────┘
                             │
                      ┌──────▼───────┐
                      │  @nihil/web  │  ← 组合根
                      └──────────────┘
```

依赖规则：

- `@nihil/domain`：不依赖其他 workspace 包，不依赖 Vue、Vite、Trystero。
- `@nihil/application`：只依赖 `@nihil/domain`。
- `@nihil/infrastructure`：依赖 `@nihil/domain` 与 Trystero，实现领域端口。
- `@nihil/ui`：依赖 `@nihil/application`、`@nihil/domain`、Vue、anime.js；**禁止依赖 `@nihil/infrastructure`**。
- `@nihil/web`：组合根，依赖 application、infrastructure、ui，负责依赖装配与平台启动。
- 禁止跨层直接调用：组件不直接调用 Trystero，应用层不引用 Vue，领域层不引用平台 UI。

## 4. 各层职责

### 4.1 `@nihil/domain`

路径：`packages/domain/src/`

| 文件 | 职责 |
| --- | --- |
| `chat/ChatMessage.ts` | 消息实体 `ChatMessage`、传输载荷 `ChatPayload`、输入清洗 `normalizeMessageText`、接收校验 `parseChatPayload`、单条消息长度上限 `MAX_MESSAGE_LENGTH`（2000） |
| `chat/ChatTransport.ts` | 传输端口 `ChatTransport`、连接状态 `ConnectionStatus`、传输回调 `ChatTransportHandlers` |
| `chat/RoomId.ts` | 房间 ID 生成 `createRoomId`、校验 `isRoomId`、查询参数常量 `ROOM_QUERY_PARAM` |

领域规则：

- 消息文本必须为非空字符串，去除首尾空白，长度不超过 2000。
- 接收到的载荷必须是包含合法 `text` 的对象，否则丢弃。
- 房间 ID 由 12 字节安全随机数生成，Base64URL 编码后为 16 个字符；校验规则为 8–64 位 `[A-Za-z0-9_-]`。
- `ChatTransport` 是端口：定义加入房间、发送消息、离开房间，以及消息、在线人数、错误回调。领域层不知道具体传输实现。

### 4.2 `@nihil/application`

路径：`packages/application/src/chat/ChatSession.ts`

`ChatSession` 是聊天用例编排者，持有：

```ts
interface ChatState {
  readonly status: ConnectionStatus
  readonly peerCount: number
  readonly messages: readonly ChatMessage[]
  readonly error: string | null
}
```

职责：

- `connect()`：通过传输端口加入房间；成功后进入 `waiting`，若已有对端则进入 `connected`；失败进入 `error`。
- `send(rawText)`：只有 `status === 'connected'` 时才允许发送；清洗文本，生成本地消息并追加到消息列表，再通过传输端口发送。
- 处理传输回调：
  - `onMessage`：校验并追加对方消息。
  - `onPeerCountChange`：更新在线人数；大于 0 时为 `connected`，否则回到 `waiting`（若当前为 `error` 则保持 `error`）。
  - `onError`：没有对端时进入 `error` 并记录错误信息；已有对端时忽略非致命错误。
- `disconnect()`：标记销毁、清空监听并离开房间。
- 提供 `getState()` 与 `subscribe(listener)`，供表现层以不可变状态快照方式订阅。
- 消息 ID 默认通过 `crypto.randomUUID()` 生成，可通过构造参数注入工厂，便于测试。

应用层不依赖 Vue，也不直接使用 Trystero。

### 4.3 `@nihil/infrastructure`

路径：`packages/infrastructure/src/`

| 文件 | 职责 |
| --- | --- |
| `chat/TrysteroChatTransport.ts` | 实现 `ChatTransport`，封装 Trystero 的 `joinRoom`、`makeAction`、事件订阅与清理 |
| `browser/RoomUrl.ts` | 从 URL 读取或生成房间 ID，并通过 `history.replaceState` 写入 `?room=...` |

Trystero 接入细节：

- 应用标识：`APP_ID = 'nihil.app/chat'`。
- 身份策略：`identity: 'none'`，不持久化用户身份。
- 中继：通过 `relayConfig.urls` 使用一组公共 Nostr 中继；具体列表维护在 `TrysteroChatTransport.ts`。
- 消息动作：`room.makeAction<ChatPayload>('message')`。
- 生命周期：
  1. `joinRoom(config, roomId)`。
  2. 创建消息动作并订阅 `onMessage`、`onPeerJoin`、`onPeerLeave`、`onError`。
  3. 等待 `room.ready`。
  4. 同步当前在线人数。
  5. `leave()` 时取消订阅并调用 `room.leave()`。
- 错误映射：将 `relay-failed`、`peer-connect-failed`、`identity-failed`、`room-full`、`decrypt-failed` 等错误码转换为用户可读的中文信息。

URL 房间规则：

- 查询参数名为 `room`。
- 若 URL 中没有合法房间 ID，则生成新的 16 位 ID 并写回当前 URL。
- 使用 `history.replaceState`，不新增历史记录。
- 同一个完整 URL 即代表同一个房间；当前没有复制链接按钮，分享依赖浏览器地址栏。

### 4.4 `@nihil/ui`

路径：`packages/ui/src/`

| 文件 | 职责 |
| --- | --- |
| `chat/ChatPage.vue` | 页面布局、滚动控制、页面入场动画、错误文本展示、组合组件 |
| `chat/components/ChatComposer.vue` | 输入框、自适应高度、Enter 发送、Shift+Enter 换行、IME 防误触、发送按钮动画 |
| `chat/components/ChatMessage.vue` | 单条消息展示与入场动画，左右对齐区分作者 |
| `chat/composables/useChat.ts` | 将 `ChatSession` 的状态订阅与生命周期接到 Vue |
| `style.css` | Tailwind v4 入口、主题 token、全局深色基础样式、隐藏滚动条、减少动效处理 |

`ChatPage` 只接收一个 `session: ChatSession` 属性，不接触基础设施：

- `useChat(session)` 在 `onMounted` 订阅状态并调用 `connect()`，在 `onUnmounted` 调用 `disconnect()`。
- 消息数量变化后自动滚动到底部。
- 页面只有消息区、输入区和错误文本（仅错误时显示）。
- 当前没有页眉、状态栏、空状态、中心指示灯、复制按钮、消息气泡、时间戳、分隔线或提示文案。
- 具体视觉与动效规范见 `docs/design.md`。

### 4.5 `apps/web`

路径：`apps/web/`

`apps/web/src/App.vue` 是组合根：

```ts
const roomId = resolveRoomIdFromUrl()
const session = new ChatSession(new TrysteroChatTransport(), roomId)
```

然后把 `session` 传给 `ChatPage`。`apps/web/src/main.ts` 只负责导入 `@nihil/ui/style.css`、挂载根组件。

Vite 配置：

- `server.port = 3003`，`strictPort = true`。
- `preview.port = 3003`，`strictPort = true`。
- 插件：`@vitejs/plugin-vue`、`@tailwindcss/vite`。
- 别名：`@` 指向 `apps/web/src`。

`apps/desktop` 与 `apps/mobile` 目前只有说明文档，没有可执行代码。

## 5. 数据流

### 5.1 打开页面

```text
浏览器打开 /
  → apps/web/src/App.vue setup
  → resolveRoomIdFromUrl()
      → URL 无 room 或非法：生成 12 字节随机 ID，history.replaceState 写入 ?room=...
      → URL 已有合法 room：复用
  → new ChatSession(new TrysteroChatTransport(), roomId)
  → 挂载 ChatPage
  → useChat onMounted：订阅状态，调用 session.connect()
  → TrysteroChatTransport.join(roomId, handlers)
      → joinRoom({ appId, identity: 'none', relayConfig }, roomId)
      → makeAction('message') 并订阅事件
      → await room.ready
  → ChatSession 状态：connecting → waiting（无对端）
```

### 5.2 对端加入

```text
Trystero 发现并连接对端
  → room.onPeerJoin
  → transport 重新计算 getPeers() 数量
  → ChatSession.onPeerCountChange(>0)
  → state.status = 'connected'
  → ChatComposer 的发送按钮可用
```

对端离开时同理，人数回到 0 后状态回到 `waiting`。由于依赖底层连接检测，状态变化可能有几秒延迟。

### 5.3 发送消息

```text
ChatComposer.submit()
  → 校验非空、ready、未重复提交
  → ChatPage.handleSend(text)
  → ChatSession.send(text)
      → 校验 status === 'connected'
      → normalizeMessageText(text)
      → 追加本地 ChatMessage（author: 'self'）
      → transport.send({ text })
          → action.send({ text })
  → 清空输入框、恢复高度、发送按钮动画
  → 消息列表变化触发滚动到底部
```

### 5.4 接收消息

```text
Trystero action.onMessage(payload)
  → TrysteroChatTransport 转发给 ChatSession.onMessage
  → parseChatPayload(payload) 校验
  → 追加 ChatMessage（author: 'peer'）
  → Vue 响应式更新 → ChatMessage 入场动画
  → 滚动到底部
```

## 6. 隐私与安全边界

- 聊天记录只保存在 `ChatSession` 的内存数组中；刷新页面即丢失，不向新加入者重放。
- 不写入 localStorage、sessionStorage、IndexedDB，不设置 Cookie，不使用账号或分析服务。
- Trystero 使用 `identity: 'none'`，不持久化用户身份。
- 消息通过 WebRTC DataChannel 传输，端到端加密由 WebRTC DTLS 提供。
- 连接建立前的信令与加密握手会经过公共 Nostr 中继；中继无法读取消息内容，但可以看到连接元数据。
- 当前未配置 TURN 服务器；双方都处于严格 NAT/防火墙后时可能无法直连。生产环境可在 `TrysteroChatTransport` 中通过 `turnConfig` 配置 TURN。
- 浏览器要求安全上下文：本地使用 `localhost`，线上必须 HTTPS。
- 知道完整房间链接的人即可加入房间；房间 ID 使用安全随机数，不应改为可预测值。

## 7. 扩展方式

### 新增传输方式

1. 在 `@nihil/domain` 保持 `ChatTransport` 端口不变或按需扩展。
2. 在 `@nihil/infrastructure` 新建实现类，处理连接、发送、接收、错误与清理。
3. 在对应 app 的组合根替换注入实现。
4. 更新本文档与 `AGENTS.md`。

### 新增桌面端或手机端

1. 在 `apps/desktop` 或 `apps/mobile` 创建应用入口。
2. 复用 `@nihil/application`、`@nihil/domain`、`@nihil/ui`。
3. 平台相关能力（剪贴板、安全存储、通知、窗口等）在对应 app 或 `@nihil/infrastructure` 中实现并通过组合根注入。
4. 不要把平台 API 写进 domain/application/ui 的公共逻辑。
5. 更新 `README.md`、`docs/development.md`、`docs/architecture.md`、`AGENTS.md`。

### 修改界面规范

先更新 `docs/design.md` 与 `AGENTS.md` 的设计规则，再修改 `packages/ui`。不要在没有文档变更的情况下恢复已移除的卡片、页眉、状态、空状态、气泡、提示文案或浅色主题。
