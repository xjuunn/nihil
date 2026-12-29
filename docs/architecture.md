# 架构设计

## 1. 目标与约束

`nihil` 是一个单页、无痕、点对点的隐私聊天应用。

当前目标：

- 只实现 Web 端，默认端口 `3003`。
- 核心功能放在 `packages/*`，便于未来桌面端和手机端复用。
- 使用 DDD 分层，保证领域逻辑与 Vue、Trystero、浏览器平台解耦。
- 不依赖后端、数据库、账号体系或聊天记录持久化。
- 界面为全局深色、一体化、极简，不提供浅色主题。
- 当前实现文本消息与本地系统通知（加入/离开房间）；房间策略、消息模型、传输端口和加密端口已为后续功能预留扩展点。

未来目标包括：阅后即焚、只保留最近 N 条消息、私聊/群聊、房间人数限制、房间密码、消息加密、图片/视频/语音/文件/表情、引用、撤回、输入状态、已读状态、语音/视频通话、防截屏/录屏等。这些能力不需要推翻现有架构，按 `docs/architecture.md` 的扩展点逐步接入。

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
- `@nihil/web`：组合根，依赖 domain、application、infrastructure、ui，负责依赖装配与平台启动。
- 禁止跨层直接调用：组件不直接调用 Trystero，应用层不引用 Vue，领域层不引用平台 UI。

## 4. 各层职责

### 4.1 `@nihil/domain`

路径：`packages/domain/src/`

| 文件 | 职责 |
| --- | --- |
| `chat/ChatMessage.ts` | 消息实体、消息类型、附件/引用/状态/过期时间、发送载荷、输入清洗、接收校验 |
| `chat/DisplayName.ts` | 默认显示名生成（由 id 生成 4 位字符）与显示名长度上限 |
| `chat/Room.ts` | 房间类型、房间策略、参与者、消息保留策略、`ChatRoom` 与房间工厂 |
| `chat/ChatTransport.ts` | 传输端口、连接状态、错误码、传输回调 |
| `chat/MessageCipher.ts` | 消息加密/解密端口与上下文 |
| `chat/RoomId.ts` | 房间 ID 生成与校验 |

#### 消息模型

```ts
type MessageKind = 'text' | 'image' | 'video' | 'audio' | 'file' | 'sticker' | 'system'
type MessageAuthor = 'self' | 'peer' | 'system'
type MessageDeliveryStatus = 'sending' | 'sent' | 'delivered' | 'read' | 'failed' | 'recalled'

interface ChatMessage {
  id: string
  author: MessageAuthor
  sender?: MessageSender        // 群聊发送者 id / 显示名
  kind: MessageKind
  text?: string
  attachment?: MessageAttachment
  replyTo?: MessageReply
  sentAt: number
  expiresAt?: number            // 阅后即焚 / TTL
  status: MessageDeliveryStatus
  recalledAt?: number
}
```

设计说明：

- 当前发送文本消息使用 `kind: 'text'`；加入/离开房间通知使用 `kind: 'system'`、`author: 'system'`，由 `ChatSession` 在本地生成，不经过网络传输。
- 消息模型已经覆盖媒体、文件、表情、系统消息。
- 附件只描述元数据（id、kind、文件名、MIME、大小、时长、宽高、缩略图），不把 `File`/`Blob` 放进领域层；二进制传输由基础设施或独立媒体端口负责。
- 引用消息使用 `replyTo`，撤回使用 `status: 'recalled'` 与 `recalledAt`，已读使用 `status`。
- `ChatPayload` 是跨端发送的逻辑载荷，包含 `id`、`kind`、`text`、`attachment`、`replyTo`、`sentAt`、`expiresAt`、`sender`。
- `normalizeMessageText` 负责文本清洗与 2000 字符上限；`parseChatPayload` 负责接收端校验，非法载荷直接丢弃。

#### 房间与参与者模型

```ts
type RoomKind = 'private' | 'group'

interface Participant {
  id: string
  displayName?: string
  isSelf?: boolean
  presence?: 'online' | 'away' | 'offline'
  typing?: boolean
  lastReadMessageId?: string
}

interface MessageRetentionPolicy {
  maxMessages?: number
  ttlMs?: number
}

interface RoomPolicy {
  kind: RoomKind
  maxParticipants?: number
  passwordRequired?: boolean
  retention?: MessageRetentionPolicy
}

interface ChatRoom {
  id: string
  policy: RoomPolicy
  password?: string
}
```

- `createPrivateRoom(id, password?)`：`kind: 'private'`，策略中声明 `maxParticipants: 2`。
- `createGroupRoom(id, policy?)`：`kind: 'group'`，可设置人数上限与保留策略。
- `Participant.displayName` 当前由 `createDefaultDisplayName(id)` 基于 id 生成 4 位字符（字符集排除易混淆的 `I/O/0/1`），保证同一参与者在双方看到相同的临时名字；后续改名功能只需覆盖 `Participant.displayName` 并通过成员/消息载荷同步。
- `RoomPolicy.maxParticipants` 目前只是策略建模；容量拒绝与第三人处理尚未启用，避免影响现有连接与刷新行为。后续在传输层映射到 Trystero 的 `maxUsers`，并配合 `room-full` 错误与成员事件处理。
- `RoomPolicy.retention` 由应用层读取：`maxMessages` 限制内存中的最近消息数，`ttlMs` 为消息写入 `expiresAt` 并在追加时清理过期消息。默认不设置，当前行为保持不限制。
- `ChatRoom.password` 当前没有 UI 输入入口；设置后会作为 Trystero 房间密码参与发现加密。后续由应用入口的密码门控流程创建带密码的 `ChatRoom`。

#### 传输端口

```ts
interface ChatTransportHandlers {
  onMessage(payload: ChatPayload): void
  onParticipantsChange(participants: readonly Participant[]): void
  onError(error: ChatError): void
  onTyping?(participantId: string, typing: boolean): void
  onReadReceipt?(participantId: string, messageId: string): void
}

interface ChatTransport {
  join(room: ChatRoom, handlers: ChatTransportHandlers): Promise<void>
  send(payload: ChatPayload): Promise<void>
  leave(): Promise<void>
}
```

- 端口面向 `ChatRoom` 而不是裸 `roomId`，后续人数、密码、房间类型直接由房间对象携带。
- 成员变化通过 `onParticipantsChange` 传递完整 `Participant[]`，不再只传人数；群聊成员列表、状态、输入状态、已读位置都可以扩展在 `Participant` 上。
- `onTyping` 与 `onReadReceipt` 已作为可选回调预留，传输层目前不触发。
- 错误使用 `ChatErrorCode`（如 `relay-failed`、`peer-connect-failed`、`room-full`、`decrypt-failed`、`password-required`、`send-failed` 等），不传递 UI 文案。

#### 加密端口

```ts
interface MessageCipher {
  encrypt(payload: ChatPayload, context: CipherContext): Promise<string>
  decrypt(serialized: string, context: CipherContext): Promise<ChatPayload | null>
}
```

- `CipherContext` 包含 `roomId` 与可选 `password`，用于派生密钥。
- 当前没有实现具体加密算法，`TrysteroChatTransport` 未注入 cipher 时仍直接发送 `ChatPayload`，由 WebRTC DTLS 提供传输加密。
- 后续实现 Web Crypto 适配器后，在组合根注入 `new TrysteroChatTransport(new WebCryptoMessageCipher())` 即可启用发送前加密、接收后解密。

### 4.2 `@nihil/application`

路径：`packages/application/src/chat/ChatSession.ts`

`ChatSession` 是聊天用例编排者，持有：

```ts
interface ChatState {
  readonly status: ConnectionStatus
  readonly roomKind: RoomKind
  readonly participants: readonly Participant[]
  readonly messages: readonly ChatMessage[]
  readonly error: ChatError | null
}
```

构造参数：

```ts
new ChatSession(transport, room, { createId?, now? })
```

职责：

- `connect()`：通过传输端口加入 `ChatRoom`；成功后进入 `waiting`，若已有非自身参与者则进入 `connected`；失败进入 `error`（`join-failed`）。加入成功后追加本地系统消息“你加入了房间”，并对当前已有成员追加“XXXX 加入了房间”。
- `send(rawText)`：
  - 只有 `status === 'connected'` 时才允许发送。
  - 清洗文本，生成 `kind: 'text'` 的 `ChatPayload`，附带发送者 id（若已从参与者中获得自身 id）。
  - 先追加状态为 `sending` 的本地消息，再调用传输端口。
  - 发送成功后状态更新为 `sent`；失败时标记为 `failed`，错误码为 `send-failed`，并返回 `false`（输入框保留草稿）。
- `disconnect()`：标记销毁、清空监听并离开房间。
- 处理传输回调：
  - `onMessage`：校验载荷、按 `id` 去重、追加 `author: 'peer'` 的消息。
  - `onParticipantsChange`：更新参与者列表；存在非自身成员时为 `connected`，否则回到 `waiting`（若当前为 `error` 则保持 `error`）。加入成功后按参与者 id 做差异比较：新增非自身成员追加“XXXX 加入了房间”，已宣布成员消失追加“XXXX 离开了房间”；名字取 `Participant.displayName`，缺失时用 `createDefaultDisplayName(id)` 兜底。
  - 系统通知只保存在本地内存消息列表，不通过传输端口发送；双方各自根据成员变化生成通知。
  - `onError`：无对端时记录错误；有对端时忽略非致命错误，`decrypt-failed`、`encryption-failed`、`room-full`、`password-required`、`invalid-room` 仍会进入错误状态。
  - `onTyping` / `onReadReceipt`：更新对应参与者的 `typing` / `lastReadMessageId`，供后续 UI 使用。
- 消息保留：`append()` 读取 `room.policy.retention`，支持 `maxMessages` 与 `ttlMs`；默认不限制，不改变当前行为。
- 提供 `getState()` 与 `subscribe(listener)`，供表现层以不可变状态快照方式订阅。
- 消息 ID 默认 `crypto.randomUUID()`，时间默认 `Date.now()`，可通过 `ChatSessionOptions` 注入，便于测试。

应用层不依赖 Vue，也不直接使用 Trystero。

### 4.3 `@nihil/infrastructure`

路径：`packages/infrastructure/src/`

| 文件 | 职责 |
| --- | --- |
| `chat/TrysteroChatTransport.ts` | 实现 `ChatTransport`，封装 Trystero 的 `joinRoom`、`makeAction`、事件订阅、可选加密与清理 |
| `browser/RoomUrl.ts` | 从 URL 读取或生成房间 ID，并通过 `history.replaceState` 写入 `?room=...` |

Trystero 接入细节：

- 应用标识：`APP_ID = 'nihil.app/chat'`。
- 身份策略：`identity: 'none'`，不持久化用户身份。
- 中继：通过 `relayConfig.urls` 使用一组公共 Nostr 中继；具体列表维护在 `TrysteroChatTransport.ts`。
- 消息动作：`room.makeAction<ChatPayload | string>('message')`。
  - 未注入 cipher 时发送 `ChatPayload` 对象。
  - 注入 cipher 时发送加密后的字符串，接收端解密后再交给 `ChatSession`。
- 房间配置：`join(room, handlers)` 接收完整 `ChatRoom`；`room.password` 会传给 Trystero 的 `password`。`policy.maxParticipants` 暂未映射到 `maxUsers`。
- 参与者：通过 `room.getSelf()` 获取自身 userId，通过 `room.getUsers()` 获取去重后的其他成员；`onPeerJoin` / `onPeerLeave` 时重新同步 `Participant[]`。当前为每个参与者填充 `displayName: createDefaultDisplayName(userId)` 作为临时 4 位名字。
- 生命周期：
  1. `join()` 开始时先 `leave()` 清理旧会话。
  2. `joinRoom(config, room.id)`。
  3. 创建消息动作并订阅 `onMessage`、`onPeerJoin`、`onPeerLeave`、`onError`。
  4. 等待 `room.ready` 并获取自身 id；失败时清理订阅并 `room.leave()`。
  5. `leave()` 时取消订阅并调用 `room.leave()`。
- 错误映射：将 Trystero 的 `RoomError.code` 映射为 `ChatError`，不生成中文 UI 文案。
- 当前未实现 `MessageCipher` 的具体适配器。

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
| `chat/components/ChatMessage.vue` | 单条消息展示与入场动画；普通消息左右对齐，系统通知水平居中 |
| `chat/composables/useChat.ts` | 将 `ChatSession` 的状态订阅与生命周期接到 Vue |
| `chat/errorMessage.ts` | 将领域错误码映射为用户可读文案 |
| `style.css` | Tailwind v4 入口、主题 token、全局深色基础样式、隐藏滚动条、减少动效处理 |

`ChatPage` 只接收一个 `session: ChatSession` 属性，不接触基础设施：

- `useChat(session)` 在 `onMounted` 订阅状态并调用 `connect()`，在 `onUnmounted` 调用 `disconnect()`。
- 消息数量变化后自动滚动到底部。
- 页面只有消息区（含系统通知）、输入区和错误文本（仅错误时显示）。
- 当前没有页眉、状态栏、空状态、中心指示灯、复制按钮、消息气泡、时间戳、分隔线或提示文案；系统通知是唯一允许的提示性文本。
- 当前消息组件只渲染 `message.text`：系统消息（`kind === 'system'` 或 `author === 'system'`）水平居中、小号弱化文字；普通消息左右对齐。未来媒体消息、引用、撤回、已读、发送者名称在 UI 层按 `kind` / `sender` / `replyTo` / `status` 分支展示。
- 具体视觉与动效规范见 `docs/design.md`。

### 4.5 `apps/web`

路径：`apps/web/`

`apps/web/src/App.vue` 是组合根：

```ts
const room = createPrivateRoom(resolveRoomIdFromUrl())
const session = new ChatSession(new TrysteroChatTransport(), room)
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
  → createPrivateRoom(roomId)（策略声明 private / maxParticipants: 2）
  → new ChatSession(new TrysteroChatTransport(), room)
  → 挂载 ChatPage
  → useChat onMounted：订阅状态，调用 session.connect()
  → TrysteroChatTransport.join(room, handlers)
      → leave() 清理旧会话
      → joinRoom({ appId, identity: 'none', password, relayConfig }, room.id)
      → makeAction('message') 并订阅事件
      → await room.ready；getSelf() 获取自身 userId
      → onParticipantsChange([self])
  → ChatSession 状态：connecting → waiting（无对端）
  → 追加本地系统消息“你加入了房间”
  → 若已有其他成员，追加“XXXX 加入了房间”
```

### 5.2 对端加入

```text
Trystero 发现并连接对端
  → room.onPeerJoin
  → transport 通过 getUsers() + selfId 重新构建 Participant[]
  → ChatSession.onParticipantsChange(participants)
  → 存在非自身成员 → state.status = 'connected'
  → 对比参与者列表：新成员 → 追加“XXXX 加入了房间”；离开成员 → 追加“XXXX 离开了房间”
  → ChatComposer 的发送按钮可用
```

对端离开时同理，非自身成员为空后状态回到 `waiting`，并在消息流中追加“XXXX 离开了房间”。由于依赖底层连接检测，状态变化可能有几秒延迟。系统通知不通过网络同步，由双方各自的成员变化事件生成。

### 5.3 发送消息

```text
ChatComposer.submit()
  → 校验非空、ready、未重复提交
  → ChatPage.handleSend(text)
  → ChatSession.send(text)
      → 校验 status === 'connected'
      → normalizeMessageText(text)
      → 构造 ChatPayload { id, kind: 'text', text, sentAt, sender? }
      → 追加本地 ChatMessage（author: 'self', status: 'sending'）
      → transport.send(payload)
          → 可选：cipher.encrypt(payload, { roomId, password })
          → action.send(wire)
      → 成功：消息状态 sent；失败：消息状态 failed、错误 send-failed、返回 false
  → 成功时清空输入框、恢复高度、发送按钮动画
  → 消息列表变化触发滚动到底部
```

### 5.4 接收消息

```text
Trystero action.onMessage(wire)
  → TrysteroChatTransport.handleIncoming(wire)
      → 可选：cipher.decrypt(wire, { roomId, password })
  → ChatSession.onMessage(payload)
  → parseChatPayload(payload) 校验
  → 按 id 去重
  → 追加 ChatMessage（author: 'peer', status: 'delivered'）
  → Vue 响应式更新 → ChatMessage 入场动画
  → 滚动到底部
```

## 6. 未来功能适配表

| 功能 | 现有扩展点 | 后续落点 |
| --- | --- | --- |
| 只保留最近 5 条 / 阅后即焚 | `MessageRetentionPolicy { maxMessages, ttlMs }`、`ChatMessage.expiresAt`、`ChatSession.append()` | 在 `createPrivateRoom` / `createGroupRoom` 设置 `retention`；增加定时清理过期消息的 timer；UI 按 `expiresAt` 显示或隐藏 |
| 房间人数 / 私聊最多 2 人 / 第三人处理 | `RoomPolicy.maxParticipants`、`Participant[]`、`ChatErrorCode 'room-full'`、`onParticipantsChange` | 传输层把 `maxParticipants` 映射到 Trystero `maxUsers`；处理 `room-full`；必要时清空消息并关闭会话；UI 只通过 `participants` 展示成员 |
| 私聊 / 群聊 | `RoomKind`、`createPrivateRoom`、`createGroupRoom`、`ChatState.roomKind` | 应用入口根据 URL 或用户选择创建对应 `ChatRoom`；UI 根据 `roomKind` 决定是否展示发送者名称、成员列表等 |
| 群聊显示发送者名字 | `MessageSender`、`Participant.displayName`、`ChatPayload.sender` | 传输层在载荷中携带发送者显示名；UI 在 `roomKind === 'group'` 时展示 |
| 系统通知 / 临时名字 / 改名 | `MessageKind 'system'`、`author 'system'`、`createDefaultDisplayName`、`Participant.displayName` | 当前由 `ChatSession` 本地生成加入/离开通知；改名功能通过更新 `Participant.displayName` 并同步成员/消息载荷实现 |
| 图片 / 视频 / 语音 / 文件 / 表情 | `MessageKind`、`MessageAttachment`、`ChatPayload.attachment`、`parseChatPayload` | 定义媒体上传/下载端口（二进制传输），在基础设施实现加密分片传输；UI 按 `kind` 渲染对应组件 |
| 发送前加密 / 接收后解密 | `MessageCipher` 端口、`CipherContext { roomId, password? }`、`TrysteroChatTransport` 可选注入 cipher | 在 `@nihil/infrastructure` 实现 Web Crypto 适配器；组合根注入；对媒体二进制同样使用加密端口 |
| 房间密码 / 进入前输入密码 | `ChatRoom.password`、`RoomPolicy.passwordRequired`、`ChatErrorCode 'password-required'` | 应用入口增加密码门控流程，创建带密码的 `ChatRoom`；Trystero 已支持 `password` 参数；UI 增加进入前密码页/弹层时需同步更新设计文档 |
| 不缓存聊天痕迹 | 消息只在 `ChatSession` 内存数组；`retention` 可限制数量/TTL | 保持不写入 localStorage/sessionStorage/IndexedDB；加密与媒体缓存同样只能存在内存中 |
| 语音 / 视频通话 | 建议新增独立 `CallTransport` 领域端口，不要污染 `ChatTransport` | 在基础设施用 Trystero `addStream` / `onPeerStream` 实现；在应用层新增 `CallSession`；UI 后续接入 |
| 防截屏 / 防录屏 | 平台能力端口（例如 `ScreenProtection`），由桌面端/手机端实现 | Web 无法可靠阻止系统截屏/录屏；在 `apps/desktop` / `apps/mobile` 或对应基础设施实现，并由应用入口注入 |
| 消息引用 | `ChatMessage.replyTo`、`ChatPayload.replyTo`、`MessageReply` | 发送时带上被引用消息 id/预览；UI 在消息上方展示引用块（需更新设计文档） |
| 消息撤回 | `ChatMessage.status: 'recalled'`、`recalledAt` | 新增撤回动作/系统事件；接收端按消息 id 更新状态；UI 显示撤回占位文案 |
| 对方状态 / 输入状态 / 已读状态 | `Participant.presence`、`Participant.typing`、`Participant.lastReadMessageId`、`MessageDeliveryStatus`、可选 `onTyping` / `onReadReceipt` | 传输层发送状态事件；`ChatSession` 更新参与者与消息状态；UI 按需展示（需更新设计文档） |

## 7. 隐私与安全边界

- 聊天记录只保存在 `ChatSession` 的内存数组中；刷新页面即丢失，不向新加入者重放。
- 不写入 localStorage、sessionStorage、IndexedDB，不设置 Cookie，不使用账号或分析服务。
- Trystero 使用 `identity: 'none'`，不持久化用户身份。
- 消息通过 WebRTC DataChannel 传输，端到端加密由 WebRTC DTLS 提供。
- 连接建立前的信令与加密握手会经过公共 Nostr 中继；中继无法读取消息内容，但可以看到连接元数据。
- 当前未配置 TURN 服务器；双方都处于严格 NAT/防火墙后时可能无法直连。生产环境可在 `TrysteroChatTransport` 中通过 `turnConfig` 配置 TURN。
- 浏览器要求安全上下文：本地使用 `localhost`，线上必须 HTTPS。
- 知道完整房间链接的人即可加入房间；房间 ID 使用安全随机数，不应改为可预测值。
- `MessageCipher` 目前只有端口定义，未实现具体算法；在实现之前不要对外宣称“应用层端到端加密已启用”。
- 防截屏/防录屏在 Web 端无法保证，不要对外宣称 Web 端具备该能力。

## 8. 扩展方式

### 新增消息类型或附件

1. 在 `MessageKind` / `MessageAttachment` / `parseChatPayload` 中扩展模型与校验。
2. 在应用层决定发送、接收、引用、撤回、已读的状态流转。
3. 在基础设施实现二进制传输/加密（如需要）。
4. 在 UI 按 `kind` 分支渲染，并同步更新 `docs/design.md`。

### 新增房间能力

1. 在 `RoomPolicy` / `ChatRoom` 中增加策略字段。
2. 在 `ChatSession` 读取策略（如 retention）或在传输层映射（如 maxUsers/password）。
3. 在组合根决定如何创建房间（URL、密码门控、群聊选择等）。
4. 更新本文档、`AGENTS.md` 与 `README.md` 的隐私说明（如涉及）。

### 新增平台能力（通话、防截屏等）

1. 在 `@nihil/domain` 定义独立端口，不要塞进 `ChatTransport`。
2. 在 `@nihil/infrastructure` 或对应 app 中实现平台适配。
3. 在应用层新增用例（如 `CallSession`），由组合根注入。
4. 保持 `@nihil/ui` 不直接依赖基础设施。

### 修改界面规范

先更新 `docs/design.md` 与 `AGENTS.md` 的设计规则，再修改 `packages/ui`。不要在没有文档变更的情况下恢复已移除的卡片、页眉、状态、空状态、气泡、提示文案或浅色主题。
