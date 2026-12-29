# 架构设计

## 1. 目标与约束

`nihil` 是一个单页、无痕、点对点的隐私聊天应用。

当前目标：

- 只实现 Web 端，默认端口 `3003`。
- 核心功能放在 `packages/*`，便于未来桌面端和手机端复用。
- 使用 DDD 分层，保证领域逻辑与 Vue、Trystero、浏览器平台解耦。
- 默认不依赖自建后端、账号体系或聊天记录持久化；当 WebRTC P2P 不可用时，自动降级到 Vercel Function + Upstash Redis 的 `/api/relay` WebSocket 密文中继。
- 界面为全局深色、一体化、极简，不提供浅色主题。
- 当前实现文本消息、发送/已读回执（单/双对钩）、本地系统通知（加入/离开房间、显示名与房间设置变更）、设置中修改并持久化自己的显示名、房间级设置同步（阅后即焚 5/10 秒、只显示最后 5/10 条消息）、消息消失渐变动画、应用层 AES-GCM 端到端加密与 P2P/中继自动降级；房间策略、消息模型、传输端口和加密端口已为后续功能预留扩展点。

未来目标包括：私聊/群聊、房间人数限制、房间密码、图片/视频/语音/文件/表情、引用、撤回、输入状态、语音/视频通话、防截屏/录屏等。这些能力不需要推翻现有架构，按本文档的扩展点逐步接入。

## 2. Monorepo 布局

```text
.
├── api/
│   └── relay.ts             # Vercel Function：/api/relay 入口
├── apps/
│   ├── web/
│   │   ├── api/relay.ts     # Vercel Root Directory 为 apps/web 时的 Function 入口
│   │   ├── server/relay.ts  # /api/relay 的 WebSocket 运行时与 Redis/内存 broker
│   │   ├── server/relay-entry.ts # Vercel WebSocket Upgrade 与健康检查入口
│   │   └── src/             # Vue 3 + Vite，组合根与平台入口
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
├── tsconfig.base.json
└── vercel.json              # Vercel 构建输出与 Function 配置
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
- `/api/relay` 的服务端协议与存储适配位于 `apps/web/server/relay.ts`；根目录 `api/relay.ts` 与 `apps/web/api/relay.ts` 只做 Vercel Function 入口，分别兼容仓库根目录和 `apps/web` 作为 Vercel Root Directory，不承载业务逻辑。

## 4. 各层职责

### 4.1 `@nihil/domain`

路径：`packages/domain/src/`

| 文件 | 职责 |
| --- | --- |
| `chat/ChatMessage.ts` | 消息实体、消息类型、附件/引用/状态/过期时间、发送载荷、输入清洗、接收校验 |
| `chat/DisplayName.ts` | 默认显示名生成（由 id 生成 4 位字符）、显示名校验（`normalizeDisplayName`：去首尾空白、非空、最长 64 字符）与长度上限 |
| `chat/Room.ts` | 房间类型、房间策略、参与者、静态消息保留策略、`ChatRoom` 与房间工厂 |
| `chat/RoomSettings.ts` | 房间级动态设置（阅后即焚、消息数量）、选项常量、更新版本模型与接收校验 |
| `chat/RoomControl.ts` | 控制消息联合类型（`room-lock` / `room-settings` / `read-receipt`）与接收校验 |
| `chat/RoomLock.ts` | 房间锁模型、端口与校验（为后续房间密码预留） |
| `chat/ChatTransport.ts` | 传输端口、连接状态、错误码、传输回调、控制消息收发、显示名更新 |
| `chat/MessageCipher.ts` | 消息与控制消息加密/解密端口与上下文 |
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
- `Participant.displayName` 默认由会话级随机客户端 ID 通过 `createDefaultDisplayName` 生成 4 位字符（字符集排除易混淆的 `I/O/0/1`）。用户可在设置面板中修改自己的名字（`normalizeDisplayName` 校验：去首尾空白、非空、最长 64 字符）。组合根把随机客户端 ID 与显示名保存在 `sessionStorage` 的 `nihil:session-identity:v1`，改名写回同一身份键，同一标签页刷新复用最新名字，关闭标签页清除；P2P 通过独立的 `presence` 动作交换显示名（改名后重新广播），中继通过 WebSocket `join` / `rename` 帧携带显示名，缺失时才用 `createDefaultDisplayName(id)` 兜底。改名同时更新自身 `Participant.displayName`、传输层与后续消息载荷的 `sender.displayName`；本端追加“你已将名字改为 XXXX”系统通知，对端按 participant id 识别已宣布成员实时改名，只替换已宣布名字并追加“旧名字 改名为 新名字”系统通知，不产生误报的加入/离开通知。
- `RoomPolicy.maxParticipants` 目前只是策略建模；容量拒绝与第三人处理尚未启用，避免影响现有连接与刷新行为。后续在传输层映射到 Trystero 的 `maxUsers`，并配合 `room-full` 错误与成员事件处理。
- `RoomPolicy.retention` 作为静态兼容策略由应用层读取：`maxMessages` 限制内存中的最近消息数，`ttlMs` 为消息写入 `expiresAt` 并在追加时清理过期消息。当前房间默认不设置，由 `RoomSettings` 提供房间内同步的动态设置。
- `ChatRoom.password` 当前没有 UI 输入入口；设置后会作为 Trystero 房间密码参与发现加密。后续由应用入口的密码门控流程创建带密码的 `ChatRoom`。

#### 房间设置模型

```ts
const BURN_AFTER_READ_OPTIONS_MS = [5_000, 10_000] as const
const MAX_MESSAGES_OPTIONS = [5, 10] as const

type BurnAfterReadMs = 5_000 | 10_000
type MaxMessages = 5 | 10

interface RoomSettings {
  burnAfterReadMs?: BurnAfterReadMs // 省略表示关闭
  maxMessages?: MaxMessages        // 省略表示不限制
}

interface RoomSettingsUpdate {
  settings: RoomSettings
  version: number
  updatedBy?: string
  silent?: boolean // true 表示仅同步状态，不追加设置变更系统通知
}

type ChatControlMessage =
  | { type: 'room-lock'; lock: RoomLock }
  | ({ type: 'room-settings' } & RoomSettingsUpdate)
  | { type: 'read-receipt'; readerId: string; messageId: string }
```

- `parseRoomSettings` 只接受 5000/10000 毫秒与 5/10 条，省略或 `null` 表示关闭该配置；其他值一律拒绝。
- `parseRoomSettingsUpdate` 校验设置、非负安全整数 `version`、可选 `updatedBy`（去空白后 1–128 字符）与可选 `silent`（仅 `true` 生效）；`parseChatControlMessage` 统一校验 `room-lock`、`room-settings` 与 `read-receipt` 控制消息，`read-receipt` 的 `readerId` / `messageId` 必须为非空且不超过 128 字符的字符串。
- 用户主动调整阅后即焚或消息数量时，本地与收到该控制消息的对端会按实际变化的字段追加系统通知（开启/调整/关闭阅后即焚、设为/调整为不限制或最后 N 条）；参与者变化触发设置同步时使用 `silent: true`，后加入成员只同步设置状态、不追加设置变更通知。
- 动态设置与 `RoomPolicy.retention` 的关系：`settings.maxMessages` 优先于 `retention.maxMessages`；`settings.burnAfterReadMs` 优先于 `retention.ttlMs`；系统通知与普通消息一致参与阅后即焚，关闭设置后不再为消息新增过期时间。
- 已读判定：对方消息只有在本端页面可见、窗口聚焦且消息实际进入消息区可视范围、由 `markMessagesRead()` 标记为 `read` 后才视为已读并开始本端计时；自己的消息只有在收到对方 `read-receipt`、`status` 变为 `read` 后才视为已读并开始计时；系统通知不发送 `read-receipt`，仅在本端页面可见、窗口聚焦且实际进入可视范围时由 `markMessagesRead()` 在本地标记为 `read` 并开始本端计时。
- 设置仅在会话内存中存在，不写入 URL、`sessionStorage`、`localStorage`、IndexedDB 或 Cookie；刷新或重新加入后从默认设置开始，由房间内已有成员广播同步。

#### 传输端口

```ts
interface ChatTransportHandlers {
  onMessage(payload: ChatPayload): void
  onParticipantsChange(participants: readonly Participant[]): void
  onError(error: ChatError): void
  onControl?(message: ChatControlMessage): void
  onTyping?(participantId: string, typing: boolean): void
  onReadReceipt?(participantId: string, messageId: string): void
}

interface ChatTransport {
  join(room: ChatRoom, handlers: ChatTransportHandlers): Promise<void>
  send(payload: ChatPayload): Promise<void>
  leave(): Promise<void>
  sendControl?(message: ChatControlMessage): Promise<void>
  updateDisplayName?(displayName: string): Promise<void>
  getConnectionInfo?(): ChatConnectionInfo
}
```

- 端口面向 `ChatRoom` 而不是裸 `roomId`，后续人数、密码、房间类型直接由房间对象携带。
- 成员变化通过 `onParticipantsChange` 传递完整 `Participant[]`，不再只传人数；群聊成员列表、状态、输入状态、已读位置都可以扩展在 `Participant` 上。
- `sendControl` / `onControl` 是可选的通用控制消息端口，用于房间设置与已读回执等不进入消息流的状态同步；控制消息与普通消息一样必须先经过 `MessageCipher` 加密，接收端校验后再交给应用层。当前实现 `room-settings` 与 `read-receipt`，并为后续 `room-lock` 预留。
- `updateDisplayName` 可选，用于把用户修改后的显示名同步到传输层：Trystero 重新广播 `presence`，Relay 发送 `rename` 帧，Fallback 同时更新主传输与中继传输配置。
- `getConnectionInfo()` 可选，用于向状态面板提供当前传输方式（P2P/中转）与中继地址；`FallbackChatTransport` 实现该方法。
- `onTyping` 与 `onReadReceipt` 已作为可选回调预留，传输层目前不触发。
- 错误使用 `ChatErrorCode`（如 `relay-failed`、`peer-connect-failed`、`room-full`、`decrypt-failed`、`password-required`、`send-failed` 等），不传递 UI 文案。

#### 加密端口

```ts
interface MessageCipher {
  encrypt(payload: ChatPayload, context: CipherContext): Promise<string>
  decrypt(serialized: string, context: CipherContext): Promise<ChatPayload | null>
  encryptControl?(message: ChatControlMessage, context: CipherContext): Promise<string>
  decryptControl?(serialized: string, context: CipherContext): Promise<ChatControlMessage | null>
}
```

- `CipherContext` 包含 `roomId` 与可选 `password`，用于派生密钥。
- `WebCryptoMessageCipher` 已实现具体算法：HKDF-SHA256 从 `${roomId}\0${password ?? ''}` 派生 AES-GCM 256 位密钥，每次加密使用随机 12 字节 IV；普通消息 AAD 为 `roomId`，控制消息复用同一密钥但 AAD 为 `${roomId}\0control` 做域分离；密文格式为 `<base64url(iv)>.<base64url(ciphertext)>`。
- 组合根同时向 `TrysteroChatTransport` 与 `RelayChatTransport` 注入同一个 cipher，P2P 与中继路径都先加密再发送，接收端解密后再校验 `ChatPayload`。
- 无密码时密钥仅由房间 ID 派生，知道完整房间链接的人可以解密；不要把密码写入 URL、日志或本地存储。
- 中继服务端只转发密文字符串。客户端用 `base64url(SHA-256('nihil/relay/room/v1\0' + roomId))` 派生中继房间 ID，服务端拿不到原始 `roomId`。

### 4.2 `@nihil/application`

路径：`packages/application/src/chat/ChatSession.ts`

`ChatSession` 是聊天用例编排者，持有：

```ts
interface ChatState {
  readonly status: ConnectionStatus
  readonly roomId: string
  readonly roomKind: RoomKind
  readonly connection: ChatConnectionInfo
  readonly participants: readonly Participant[]
  readonly messages: readonly ChatMessage[]
  readonly settings: RoomSettings
  readonly error: ChatError | null
}
```

构造参数：

```ts
new ChatSession(transport, room, { createId?, now?, leaveGraceMs?, persistDisplayName? })
```

`leaveGraceMs` 为同名重新加入时撤销离开通知的窗口，默认 `8000ms`；离开通知本身在成员消失时立即追加，与 UI 隐藏顶部 `<nav>`/输入区同步。`persistDisplayName` 用于在用户修改显示名时写回组合根持有的会话身份（`sessionStorage`）。

职责：

- `connect()`：通过传输端口加入 `ChatRoom`；成功后进入 `waiting`，若已有非自身参与者则进入 `connected`；失败进入 `error`（`join-failed`）。加入成功后追加本地系统消息“已就绪”，并对当前已有成员追加“XXXX 加入了房间”。
- `send(rawText)`：
  - 只有 `status === 'connected'` 时才允许发送。
  - 清洗文本，生成 `kind: 'text'` 的 `ChatPayload`，附带发送者 id 与最新显示名（若已从参与者中获得自身信息）。
  - 先追加状态为 `sending` 的本地消息，再调用传输端口。
  - 发送成功后状态更新为 `sent`；失败时标记为 `failed`，错误码为 `send-failed`，并返回 `false`（输入框保留草稿）。
- `markMessagesRead(messageIds)`：请求中可见的系统通知在本地标记为 `read` 并同步阅后即焚定时器，不发送回执；对方消息取请求中位于消息列表最新的一条非系统对方消息作为读取位置，将截至该位置的对方文本消息标记为 `read`（不重复处理已读消息），更新后立即同步阅后即焚定时器，并仅在对方消息新变为已读时通过 `transport.sendControl` 发送最新读取位置对应的 `read-receipt`。若没有新的未读消息则不发送回执。该方法由 UI 在页面活跃且消息实际可见时调用，应用层不直接依赖 DOM 可见性。
- `updateSettings(settings)`：用 `parseRoomSettings` 校验后立即应用到本端状态，版本号按 Lamport 风格自增（本地当前版本 + 1），`updatedBy` 取自身参与者 id；随后尽力通过 `transport.sendControl` 广播 `room-settings` 控制消息。发送失败不回滚本地设置，后续参与者变化时会再次广播。相同设置不重复递增版本或广播。本地应用设置时按实际变化字段追加设置变更系统通知（阅后即焚开启/调整/关闭、消息数量设为最后 N 条/调整为最后 N 条/设为不限制），设置变化先裁剪或重排已有消息，再把通知作为本地系统消息追加。
- `updateDisplayName(rawDisplayName)`：用 `normalizeDisplayName` 校验（去首尾空白、非空、最长 64 字符）；与当前名字相同则直接返回 `true`；否则调用 `persistDisplayName`、立即更新自身 `Participant.displayName`、追加“你已将名字改为 XXXX”系统通知，再尽力调用 `transport.updateDisplayName` 通知传输层并返回 `true`。
- `disconnect()`：标记销毁、清除同名重连撤销定时器与所有消息过期定时器、清空监听并离开房间。
- 处理传输回调：
  - `onMessage`：校验载荷、按 `id` 去重、追加 `author: 'peer'` 的消息（`status: 'delivered'`）；此时不发送 `read-receipt`、不启动本端阅后即焚计时，等待 UI 在页面活跃且消息实际可见时调用 `markMessagesRead()`。
  - `onControl`：校验控制消息；收到 `room-settings` 时按 `version` 与 `updatedBy` 决定是否采纳：版本更高者覆盖，同版本按 `updatedBy` 字典序较大者胜出，旧版本忽略。采纳后立即更新 `settings` 并对已有消息重新应用计时/裁剪；若消息未带 `silent: true`，按实际变化字段追加设置变更系统通知（用于本地调整的广播接收端；`silent: true` 用于后加入成员同步，不追加通知）。收到 `read-receipt` 时忽略自身发出的回执，将截至目标消息的全部己方文本消息标记为 `read`，更新对应 `Participant.lastReadMessageId`；若开启阅后即焚，仅为本次新变为已读的己方消息写入 `expiresAt = now + burnAfterReadMs` 并启动定时器。
  - `onParticipantsChange`：更新参与者列表；存在非自身成员时为 `connected`，否则回到 `waiting`（若当前为 `error` 则保持 `error`）。同步 `transport.getConnectionInfo()` 到 `connection`（P2P/中转与中继地址）。加入成功后除同步成员通知外，若当前设置版本大于 0 且存在其他成员，则以 `silent: true` 广播当前 `room-settings`，使后加入成员与断线重连成员获得最新设置且不产生设置变更通知；版本为 0 时不主动广播。成员通知按 participant id 映射（`knownPeerNames`）与显示名差异比较：新名字追加“XXXX 加入了房间”；已宣布名字消失时立即追加“XXXX 离开了房间”，与状态回到 `waiting`、隐藏顶部 `<nav>`/输入区在同一状态更新中完成；同时记录 `8000ms` 同名重连窗口，窗口内同名成员重新出现则移除该离开通知并抑制加入通知，窗口结束后才允许再次宣告加入/离开。若已知 participant id 的名字变化，视为实时改名：只把 `announcedParticipantNames` 中的旧名字替换为新名字，撤销旧名字可能对应的离开回滚通知，并追加“旧名字 改名为 新名字”系统通知，不追加误报的加入/离开通知。名字取 `Participant.displayName`，缺失时用 `createDefaultDisplayName(id)` 兜底。当房间内原有非自身成员全部消失（对方会话结束，含被新成员直接替换）时，己方仍处于 `sending` / `sent` / `delivered` 的非系统消息已不可能被对方阅读（重连或重新加入不重放历史），`ChatSession` 会将其从 `messages` 移除并同步清理过期定时器；`read`、`failed`、`recalled` 与系统通知保留。UI 侧同样通过退场动画移除节点。
  - 系统通知只保存在本地内存消息列表，不通过传输端口发送；加入/离开、实时改名与房间设置变更通知由各端根据成员变化或控制消息在本地生成。
  - `onError`：无对端时记录错误；有对端时忽略非致命错误，`decrypt-failed`、`encryption-failed`、`room-full`、`password-required`、`invalid-room` 仍会进入错误状态。
  - `onTyping` / `onReadReceipt`：更新对应参与者的 `typing` / `lastReadMessageId`，作为传输层预留回调；当前已读回执通过加密 `read-receipt` 控制消息走 `onControl`。
- 消息保留与过期：`append()` 读取 `settings` 与 `room.policy.retention`；`maxMessages` 在追加及设置变化时裁剪消息列表；`burnAfterReadMs` 仅对 `status === 'read'` 的消息生效——对方消息与系统通知在页面活跃且实际可见、`markMessagesRead()` 将其标记为 `read` 后才写入 `expiresAt` 并启动定时器；己方消息在收到对方 `read-receipt` 前不写入 `expiresAt`，收到回执后才写入并启动定时器；后台或不可见时到达的对方消息与系统通知保持 `delivered`，不启动计时；到期或裁剪从本端 `messages` 移除（UI 侧负责对移除节点播放退场动画，见 4.4）。设置变化时立即对已有消息（含系统通知）重新应用计时/裁剪，未读消息不启动计时；关闭阅后即焚时取消全部定时器并清理相关 `expiresAt`。静态 `retention.ttlMs` 仍作为兼容 TTL 生效。
- 提供 `getState()` 与 `subscribe(listener)`，供表现层以不可变状态快照方式订阅。
- 消息 ID 默认 `crypto.randomUUID()`，时间默认 `Date.now()`，可通过 `ChatSessionOptions` 注入，便于测试。

应用层不依赖 Vue，也不直接使用 Trystero。

### 4.3 `@nihil/infrastructure`

路径：`packages/infrastructure/src/`

| 文件 | 职责 |
| --- | --- |
| `chat/TrysteroChatTransport.ts` | 实现 `ChatTransport`，封装 Trystero 的 `joinRoom`、`makeAction`、事件订阅、加密与清理 |
| `chat/RelayChatTransport.ts` | 实现 `/api/relay` 的 WebSocket 传输、密文发送、自动重连与离开清理 |
| `chat/FallbackChatTransport.ts` | 组合 P2P 主传输与中继备用传输，负责超时/错误自动降级 |
| `crypto/WebCryptoMessageCipher.ts` | 实现 `MessageCipher`，使用 Web Crypto AES-GCM + HKDF-SHA256 |
| `crypto/base64url.ts` | 无填充 Base64URL 编解码 |
| `relay/RelayRoom.ts` | 从原始 `roomId` 派生哈希后的中继房间 ID |
| `browser/RoomUrl.ts` | 从 URL 读取或生成房间 ID，并通过 `history.replaceState` 写入 `?room=...` |
| `browser/SessionIdentity.ts` | 在 `sessionStorage` 中加载或创建会话级客户端 ID 与显示名（默认 4 位随机字符，可在设置中自定义）；`updateSessionIdentityDisplayName` 写回同一身份键且保持 `clientId` 不变 |

Trystero 接入细节：

- 应用标识：`APP_ID = 'nihil.app/chat'`。
- 身份策略：`identity: 'none'`，不持久化 Trystero 用户身份；会话级显示名通过独立的 `presence` 动作交换，不改变 Trystero 身份策略。
- 中继：通过 `relayConfig.urls` 使用一组公共 Nostr 中继；具体列表维护在 `TrysteroChatTransport.ts`。
- 消息动作：`room.makeAction<ChatPayload | string>('message')`。
  - 生产组合根始终注入 cipher，发送前加密为字符串，接收端解密后再交给 `ChatSession`。
  - 未注入 cipher 时保留直接发送 `ChatPayload` 的兼容路径，仅用于测试或降级排查。
- 控制消息动作：`room.makeAction<ChatControlMessage | string>('control')`。
  - 注入 cipher 时，`sendControl` 先用 `encryptControl` 加密为字符串，接收端用 `decryptControl` 解密并校验 `ChatControlMessage`；解密失败上报 `decrypt-failed`。
  - 未注入 cipher 时直接发送/校验 `ChatControlMessage`，仅用于测试或降级排查。
- 显示名动作：`room.makeAction<{ displayName: string }>('presence')`，加入后广播、对端加入时定向发送、用户改名后重新广播，接收端用 `normalizeDisplayName` 校验后写入成员列表；显示名未到达前该成员暂不进入 `Participant[]`，`2000ms` 后仍未收到则回退到 `createDefaultDisplayName(userId)`。
- 房间配置：`join(room, handlers)` 接收完整 `ChatRoom`；`room.password` 会传给 Trystero 的 `password`。`policy.maxParticipants` 暂未映射到 `maxUsers`。
- 参与者：通过 `room.getSelf()` 获取自身 userId，通过 `room.getUsers()` 获取去重后的其他成员；`onPeerJoin` / `onPeerLeave` 时重新同步 `Participant[]`。自身显示名来自组合根注入的会话身份，其他成员显示名来自 `presence` 动作。
- 生命周期：
  1. `join()` 开始时先 `leave()` 清理旧会话。
  2. `joinRoom(config, room.id)`。
  3. 创建消息动作、控制消息动作与 presence 动作，并订阅 `onMessage`、`onControl`、`onPeerJoin`、`onPeerLeave`、`onError`。
  4. 等待 `room.ready` 并获取自身 id；失败时清理订阅并 `room.leave()`。
  5. 广播自身显示名；改名时通过 `updateDisplayName()` 更新本地显示名并重新广播 `presence`；`leave()` 时取消订阅、清除显示名定时器并调用 `room.leave()`。
- 错误映射：将 Trystero 的 `RoomError.code` 映射为 `ChatError`，不生成中文 UI 文案。

自动降级与中继传输：

- `FallbackChatTransport` 组合 `TrysteroChatTransport`（主）与 `RelayChatTransport`（备）。默认只加入 P2P，不请求 `/api/relay`；P2P 加入成功且已有对端时保持纯 P2P。
- P2P 加入失败、报错或 `5000ms` 宽限期后仍无 P2P 对端时，才懒加载 `RelayChatTransport.join()`，建立同域 `/api/relay` WebSocket 长连接。P2P 对端在宽限期内出现则取消中继探测。
- 中继 WebSocket 建立后直接推送 presence 与密文消息，不再循环 HTTP 请求；空闲时仅每 `15s` 发送一个轻量 heartbeat 维持在线状态。连接断开后指数退避重连，连续失败才上报 `relay-failed`。
- `FallbackChatTransport` 转发 `sendControl` / `onControl`：P2P 活跃时走主传输，切换中继后走 `RelayChatTransport`；控制消息发送失败时与普通消息一样尝试降级到中继。`updateDisplayName` 同时更新主传输与中继传输的显示名，确保切换中继后仍使用最新名字。
- 切换到中继后，`ChatSession` 改用中继成员列表，同时离开主传输以释放信令连接。
- 可降级错误（`relay-failed`、`peer-connect-failed`、`identity-failed` 等）在备用通道可用时被吞掉；切换失败且没有 P2P 对端时上报 `relay-failed`。`decrypt-failed`、`encryption-failed`、`room-full`、`password-required`、`invalid-room`、`send-failed` 不触发降级。
- `/api/relay` 不可用不影响 P2P；Vercel 生产/预览环境未配置 Redis 时返回 503。

中继协议与服务端：

- 客户端使用 WebSocket 连接同域 `/api/relay`：`join` 注册成员并携带哈希房间 ID、client ID 与显示名；`rename` 更新显示名（服务端校验后复用 `broker.join()` 覆盖该连接记录并广播 `presence`）；`message` 发送密文（房间设置等控制消息的 `payload` 为 `c.` 前缀加密文，服务端仍按不透明字符串转发）；`heartbeat` 续期；`leave` 主动离开。服务端推送 `presence`、`message` 与 `error` 帧。
- `GET /api/relay` 为健康检查；`POST /api/relay` 返回 426（要求 WebSocket Upgrade）；支持 CORS `*`。
- 帧约束：房间 ID 为 16–128 位 Base64URL（客户端已哈希）、client ID 为 8–128 位、显示名不超过 64 字符、密文 payload 不超过 65536 字符、单帧不超过 96 KiB。
- 服务端限制：每房间最多 64 个连接、客户端心跳超时 45s、房间 TTL 24h。64 人上限只是资源保护，不等同于 `RoomPolicy.maxParticipants`。
- `apps/web/server/relay.ts` 提供 WebSocket 运行时、Redis Pub/Sub 与内存 broker；本地 Vite dev/preview 使用内存 broker；Vercel 生产/预览通过 `REDIS_URL` 连接 Upstash Redis，跨函数实例用 Pub/Sub 广播。未配置 Redis 时健康检查返回 503。
- 中继只保存哈希后的房间 ID、随机客户端 ID、显示名（默认 4 位，可在设置中自定义）、时间戳与密文；不保存明文消息、原始房间 ID、密钥或聊天历史。客户端使用 `sessionStorage` 中同一会话的客户端 ID 与显示名，刷新后同一客户端 ID 直接覆盖旧记录，避免中继残留重复成员。

URL 房间规则：

- 查询参数名为 `room`。
- 若 URL 中没有合法房间 ID，则生成新的 16 位 ID 并写回当前 URL。
- 使用 `history.replaceState`，不新增历史记录。
- 同一个完整 URL 即代表同一个房间；右上角菜单中的“分享”会复制当前页面 URL。

### 4.4 `@nihil/ui`

路径：`packages/ui/src/`

| 文件 | 职责 |
| --- | --- |
| `chat/ChatPage.vue` | 页面布局、滚动控制、页面入场动画；维护 `renderedMessages` / `leavingMessageIds`，消息从状态移除时先保留节点播放 anime.js 退场动画再移除；通过 `<Transition :css="false">` + anime.js 为顶部 `<nav>` 与输入区提供高度折叠、淡入淡出、轻位移及消息区内边距同步动画（退场结束后移除节点，`prefers-reduced-motion` 直接切换）；错误文本展示、组合组件 |
| `chat/components/ChatMenu.vue` | 顶部 `<nav>` 区域内的菜单按钮、分享 URL、状态面板与设置面板（透传显示名与更新回调）；菜单下拉的显示/隐藏使用 anime.js 动画 |
| `chat/components/StatusPanel.vue` | 状态面板：小屏底部抽屉、大屏居中弹窗，展示连接方式、状态、成员、房间 ID 与中继地址；显示/隐藏使用 anime.js 动画 |
| `chat/components/RoomSettingsPanel.vue` | 设置面板：小屏底部抽屉、大屏居中弹窗，提供“我的名字”表单（输入框 + 保存，Enter 提交且 IME 组合期间不提交）与阅后即焚/消息数量单选配置并同步全房间；显示/隐藏使用 anime.js 动画 |
| `chat/components/ChatComposer.vue` | 输入框、自适应高度、Enter 发送、Shift+Enter 换行、IME 防误触、发送按钮动画与显示/隐藏动画；点击发送按钮不使输入框失焦（不关闭移动端软键盘）；仅在房间内存在其他参与者时由 `ChatPage` 渲染 |
| `chat/components/ChatMessage.vue` | 单条消息展示与入场/退场动画（`leaving` 触发退场并 emit `exitComplete`，含高度折叠与 gap 抵消）；普通消息左右对齐，系统通知水平居中；仅消息列表最后一条（由 `ChatPage` 传入 `showReceipt`）在发送方成功后显示单/双对钩；根节点带 `data-message-id` 供已读观察使用 |
| `chat/composables/useChat.ts` | 将 `ChatSession` 的状态订阅、生命周期与 `send` / `updateSettings` / `updateDisplayName` / `markMessagesRead` 接到 Vue |
| `chat/composables/useReadReceipts.ts` | 监听页面可见性、窗口焦点与消息可视区域，仅在页面活跃且对方消息或系统通知实际可见时调用 `markMessagesRead` |
| `chat/composables/useContentProtection.ts` | 全局拦截右键、选中、拖拽、复制/剪切、Ctrl/Cmd+A/C/X 与拖入事件，并在 `selectionchange` 时折叠选区；仅放行带 `data-allow-copy` 的分享复制代理节点 |
| `chat/errorMessage.ts` | 将领域错误码映射为用户可读文案 |
| `style.css` | Tailwind v4 入口、主题 token、全局深色基础样式、隐藏滚动条、减少动效处理 |

`ChatPage` 只接收一个 `session: ChatSession` 属性，不接触基础设施：

- `useChat(session)` 在 `onMounted` 订阅状态并调用 `connect()`，在 `onUnmounted` 调用 `disconnect()`。
- 消息数量变化后自动滚动到底部。
- `ChatPage` 维护 `renderedMessages` 与 `leavingMessageIds`：当 `ChatSession` 从 `state.messages` 移除消息（阅后即焚到期、`maxMessages` 裁剪或设置变化裁剪）时，先把该消息标记为 `leaving` 并保留在 `renderedMessages`，由 `ChatMessage` 播放退场动画（透明度 `1 → 0`、高度折叠到 `0`、轻微上移约 `4px`，约 `220ms`、`outQuad`，存在后续节点时用负 `marginBottom` 抵消列表 `row-gap`），动画完成后通过 `exitComplete` 事件从 `renderedMessages` 移除；`prefers-reduced-motion` 下直接触发 `exitComplete` 移除节点。
- 顶部 `<nav>` 与输入区随 `hasOtherParticipants` 条件渲染，使用 `<Transition :css="false">` 的 `@enter` / `@leave` 钩子调用 anime.js：`height` 从 `0` 展开到实测高度或折叠回 `0`，配合透明度与 `±4–6px` 位移；动画期间同步过渡消息区 `paddingTop` / `paddingBottom` 并保持滚动贴底，结束后清理内联样式并移除节点；`prefers-reduced-motion` 下跳过动画直接切换。
- 页面只有顶部 `<nav>` 区域（仅房间内存在其他参与者时渲染，位于消息区上方并占据布局空间，内含 `ChatMenu`）、消息区（含系统通知）、输入区（仅房间内存在其他参与者时显示）、错误文本（仅错误时显示）；房间内只有自己时隐藏顶部 `<nav>`（含菜单按钮）、输入框与发送按钮，消息区保留顶部/底部安全区留白；菜单按钮不绝对覆盖消息区，避免与消息文字重叠；菜单、状态面板与设置面板仅在用户主动打开时出现。
- 当前没有页眉、常驻状态栏、空状态、中心指示灯、常驻复制按钮、常驻设置按钮、消息气泡、时间戳、分隔线或提示文案；系统通知与菜单/状态/设置面板内功能性文案是唯一允许的提示性文本。
- 当前消息组件渲染 `message.text` 与发送方状态对钩：系统消息（`kind === 'system'` 或 `author === 'system'`）水平居中、小号弱化文字；普通消息左右对齐；仅当消息是 `renderedMessages` 最后一条时由 `ChatPage` 传入 `showReceipt: true`，发送方自己的文本消息在 `status` 为 `sent`/`delivered` 时显示单对钩，`read` 时显示双对钩，`sending`/`failed`/`recalled` 不显示；其余消息不显示对钩；对钩使用小号半透明 `text-muted opacity-60`，带 `role="img"` 与 `aria-label="已发送"` / `"已读"`。未来媒体消息、引用、撤回、发送者名称在 UI 层按 `kind` / `sender` / `replyTo` / `status` 分支展示。
- `useReadReceipts` 负责已读的浏览器活跃与可视判定：`document.visibilityState === 'visible'` 且 `document.hasFocus()` 时，才把位于消息区可视范围内（可见高度不少于 `min(消息高度, 24px)`）的对方消息与系统通知 id 交给 `ChatSession.markMessagesRead(ids)`；系统通知由应用层本地标记已读并参与阅后即焚计时，但不发送已读回执；监听 `visibilitychange`、`focus`、`pageshow`、消息渲染与 IntersectionObserver 变化。页面在后台、失焦、消息不在可视区域时不标记已读、不发送回执、不启动计时。
- `useContentProtection` 在 `ChatPage` 挂载时向 `document` 注册捕获阶段事件监听，禁止选中、拖拽、复制/剪切、右键菜单与拖入内容；`style.css` 同时以 `user-select: none`、`-webkit-touch-callout: none`、`-webkit-user-drag: none` 禁用浏览器默认选择与拖拽。`ChatMenu` 的“分享”是唯一例外：临时复制节点带 `data-allow-copy`，复制事件被放行。
- 具体视觉与动效规范见 `docs/design.md`；所有元素的显示与隐藏都必须使用 anime.js 动画完成（顶部 `<nav>`、输入区使用高度折叠 + 淡入淡出 + 轻位移动画，消息移除使用淡出 + 高度折叠动画），退出动画结束后再移除节点，微动效需轻盈灵动但克制、接近 iOS 效果，并尊重 `prefers-reduced-motion`。

### 4.5 `apps/web`

路径：`apps/web/`

`apps/web/src/App.vue` 是组合根：

```ts
const room = createPrivateRoom(resolveRoomIdFromUrl())
const identity = loadOrCreateSessionIdentity()
const cipher = new WebCryptoMessageCipher()
const transport = new FallbackChatTransport(
  new TrysteroChatTransport(cipher, { displayName: identity.displayName }),
  new RelayChatTransport(cipher, {
    createId: () => identity.clientId,
    displayName: identity.displayName,
  }),
)
const session = new ChatSession(transport, room, {
  persistDisplayName: (displayName) => {
    updateSessionIdentityDisplayName(identity, displayName)
  },
})
```

然后把 `session` 传给 `ChatPage`。`updateSessionIdentityDisplayName` 更新 `sessionStorage` 身份键中的 `displayName` 并保持 `clientId` 不变；P2P 与中继传输在用户改名时通过各自 `updateDisplayName` 同步。`apps/web/src/main.ts` 只负责导入 `@nihil/ui/style.css`、挂载根组件。`apps/web/server/relay.ts` 同时被 Vite 中继插件、根 `api/relay.ts` 与 `apps/web/api/relay.ts` 复用。

Vite 配置：

- `server.port = 3003`，`strictPort = true`。
- `preview.port = 3003`，`strictPort = true`。
- 插件：`@vitejs/plugin-vue`、`@tailwindcss/vite`、本地 `nihil-relay` 中继插件。
- `nihil-relay` 在 dev/preview 挂载 `/api/relay` 的 HTTP 健康检查与 WebSocket Upgrade 处理，使用内存 broker，便于本地验证降级。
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
  → loadOrCreateSessionIdentity()
      → sessionStorage 读取 nihil:session-identity:v1
      → 缺失/非法时生成随机 clientId 与 createDefaultDisplayName(clientId) 并写回
  → new WebCryptoMessageCipher()
  → new FallbackChatTransport(
      new TrysteroChatTransport(cipher, { displayName }),
      new RelayChatTransport(cipher, { createId: () => clientId, displayName }),
    )
  → new ChatSession(transport, room, { persistDisplayName: (name) => updateSessionIdentityDisplayName(identity, name) })
  → 挂载 ChatPage
  → useChat onMounted：订阅状态，调用 session.connect()
  → FallbackChatTransport.join(room, handlers)
      → 先只调用 TrysteroChatTransport.join()
      → Trystero: joinRoom({ appId, identity: 'none', password, relayConfig }, room.id)，订阅事件并 await room.ready，广播 presence
      → P2P 加入成功即返回；若出现对端则保持纯 P2P，不请求中继
      → 若 P2P 失败/报错或 5000ms 后仍无对端：懒加载 RelayChatTransport.join()
          → 派生哈希房间 ID，建立 /api/relay WebSocket，发送 join 注册成员（携带 clientId 与 displayName）
  → ChatSession 状态：connecting → waiting（无对端）
  → 追加本地系统消息“已就绪”
  → 房间内只有自己：隐藏顶部 <nav> 菜单区、输入框与发送按钮
  → 若已有其他成员，追加“XXXX 加入了房间”，显示顶部 <nav> 与输入区
```

### 5.2 对端加入

```text
Trystero 发现并连接对端
  → room.onPeerJoin
  → transport 发送 presence（定向到新对端），并等待/接收对端显示名
  → transport 通过 getUsers() + selfId + 已知显示名重新构建 Participant[]
  → ChatSession.onParticipantsChange(participants)
  → 存在非自身成员 → state.status = 'connected'
  → 原有非自身成员全部消失（对方会话结束，含被新成员直接替换）→ 移除己方未读（sending / sent / delivered）非系统消息并清理过期定时器，read / failed / recalled 与系统通知保留
  → 按显示名对比：新名字 → 追加“XXXX 加入了房间”；名字消失 → 立即追加“XXXX 离开了房间”，并记录 8000ms 同名重连撤销窗口；已知 participant id 改名 → 追加“旧名字 改名为 新名字”，不追加误报的加入/离开通知
  → 存在其他参与者：顶部 <nav> 菜单区与 ChatComposer（输入框与发送按钮）显示，发送按钮可用
```

对端离开时同理，非自身成员为空后状态回到 `waiting`，顶部 `<nav>` 菜单区与 `ChatComposer` 隐藏（菜单按钮、输入框与发送按钮移除），并在同一状态更新中立即追加“XXXX 离开了房间”，因此隐藏输入区/菜单与离开通知同时出现；同时己方未读（`sending` / `sent` / `delivered`）的非系统消息因对方重新加入后不可见而无法再被阅读，会被移除并播放退场动画，避免留下永远未读的消息。同一显示名在 `8000ms` 窗口内重新出现时移除该离开通知并抑制加入通知，窗口结束后才允许再次宣告加入/离开。已宣布的成员实时改名时，`ChatSession` 通过 `knownPeerNames`（participant id → 名字）识别，只替换已宣布名字并撤销旧名字的离开回滚，追加“旧名字 改名为 新名字”系统通知，不追加误报的加入/离开通知；对端离开通知始终使用最新名字。由于依赖底层连接检测，状态变化可能有几秒延迟。连续刷新时，同一标签页复用同一显示名，短暂出现的离开通知会在同名重新加入时撤销，不会留下大量重复通知。系统通知不通过网络同步，由双方各自的成员变化事件生成。

### 5.3 发送消息

```text
发送按钮 @pointerdown.prevent / @mousedown.prevent（阻止焦点转移，保持 textarea 焦点与移动端软键盘）
  → click / submit
ChatComposer.submit()
  → 校验非空、ready、未重复提交
  → ChatPage.handleSend(text)
  → ChatSession.send(text)
      → 校验 status === 'connected'
      → normalizeMessageText(text)
      → 构造 ChatPayload { id, kind: 'text', text, sentAt, sender? }
      → 追加本地 ChatMessage（author: 'self', status: 'sending'）
      → transport.send(payload)
          → P2P：cipher.encrypt(payload, { roomId, password }) → action.send(wire)
          → 中继：cipher.encrypt(payload, { roomId, password }) → WebSocket message 帧 { type: 'message', payload: wire }
      → 成功：消息状态 sent；失败：消息状态 failed、错误 send-failed、返回 false
  → 成功时清空输入框、恢复高度、发送按钮动画
  → 消息列表变化触发滚动到底部
```

### 5.4 接收消息与已读回执

```text
Trystero action.onMessage(wire) 或 RelayChatTransport WebSocket message 帧
  → transport.handleIncoming(wire)
      → cipher.decrypt(wire, { roomId, password })
  → ChatSession.onMessage(payload)
  → parseChatPayload(payload) 校验
  → 按 id 去重
  → 追加 ChatMessage（author: 'peer', status: 'delivered'）
  → 不立即发送已读回执、不启动阅后即焚计时（等待页面实际阅读）
  → Vue 响应式更新 → ChatMessage 入场动画
  → 滚动到底部

UI 活跃与可视检测（useReadReceipts）
  → 监听消息渲染、IntersectionObserver、visibilitychange、focus、pageshow
  → 仅当 document.visibilityState === 'visible' 且 document.hasFocus()
     且消息元素在消息区中的可见高度 >= min(消息高度, 24px)
  → 收集当前可见的对方未读消息与系统通知 id → ChatSession.markMessagesRead(ids)
      → 请求中的系统通知仅在本地标记为 read（不发送 read-receipt）
      → 若开启阅后即焚，为系统通知写入 expiresAt = now + burnAfterReadMs 并启动本端计时
      → 取请求中最新非系统对方消息作为读取位置
      → 截至该位置的对方文本消息 status: 'read'
      → 若开启阅后即焚，写入 expiresAt = now + burnAfterReadMs 并启动本端计时
      → 仅在对方消息新变为已读时 transport.sendControl({ type: 'read-receipt', readerId, messageId })
          → 与 room-settings 相同的密文控制通道（AAD roomId\0control；中继以 c. 前缀转发）

对端收到 read-receipt
  → ChatSession.onControl → parseChatControlMessage 校验
  → 忽略 readerId 为自身的回执
  → 将截至 messageId 的所有己方文本消息标记为 read（状态不回退）
  → 更新 readerId 对应 Participant.lastReadMessageId
  → 若开启阅后即焚，对新变为已读的己方消息写入 expiresAt = now + burnAfterReadMs 并启动定时器
  → UI 仅在最后一条消息上将对钩切换为双对钩
```

页面在后台、标签页隐藏、窗口失焦、消息未进入可视区域或脚本暂停时不会标记已读、不会发送回执，也不会启动阅后即焚计时（系统通知与对方消息一致）；恢复前台且消息可见后再补发/补记已读。发送方在收到回执前，自己的消息保持 `sent`（仅最后一条显示单对钩）且不参与阅后即焚计时（不写 `expiresAt`、不启动定时器），因此对方未读时不会提前消失。

### 5.5 自动降级到中继

```text
Trystero room.ready 成功，但信令不可用或 P2P 未建立
  → P2P 健康时不请求中继；5000ms 宽限期后仍无 P2P 对端才懒加载 RelayChatTransport
  → 建立同域 /api/relay WebSocket 并发送 join
  → 服务端通过 Redis Pub/Sub（或本地内存）广播 presence，双方立即看到成员
  → 本端 adoptRelay()；ChatSession.onParticipantsChange(中继成员) 生成加入通知
  → Fallback 离开主传输；后续消息经 WebSocket 推送密文，无需轮询
```

中继 WebSocket 连接直接承担实时收发；空闲时只发 `15s` heartbeat。连接断开后客户端指数退避重连，服务端按心跳超时清理成员。P2P 正常的页面不会切换到中继，因此打开页面后不会产生 `/api/relay` 轮询请求。

### 5.6 房间设置同步

```text
用户在 RoomSettingsPanel 点击选项
  → ChatMenu.updateSettings(settings)
  → ChatSession.updateSettings(settings)
      → parseRoomSettings 校验（仅允许 5000/10000ms、5/10 条）
      → version = 本地版本 + 1，updatedBy = 自身参与者 id
      → applySettings：立即更新 state.settings，并裁剪消息 / 重排或清理阅后即焚定时器；用户主动调整时按实际变化字段追加设置变更系统通知
      → transport.sendControl({ type: 'room-settings', settings, version, updatedBy })
          → P2P：Trystero control 动作，cipher.encryptControl（AAD roomId\0control）→ action.send
          → 中继：cipher.encryptControl → WebSocket message 帧 { type: 'message', payload: 'c.' + wire }
  → 对端 transport.onControl → cipher.decryptControl → ChatSession.onControl
      → parseChatControlMessage 校验
      → version 更大则采纳；同版本按 updatedBy 字典序决胜；旧版本忽略
      → applySettings 更新本端 state.settings 并同步消息行为

新成员加入 / 参与者变化
  → ChatSession.onParticipantsChange
  → 若 settingsVersion > 0 且存在其他成员：广播当前 room-settings
  → 新成员接收后按版本规则采纳；版本为 0 时不广播
```

### 5.7 阅后即焚与消息数量

```text
消息发送或接收
  → ChatSession.append()
      → 仅当 status === 'read' 且 burnAfterReadMs 生效时写入 expiresAt = 本地 now + burnAfterReadMs
      → 对方消息与系统通知初始 status: 'delivered'（未读）：不设置 expiresAt，不启动定时器
      → 己方消息等待对方回执（未读）：不设置 expiresAt，不启动定时器
      → 按 maxMessages（动态设置优先于 RoomPolicy.retention.maxMessages）裁剪最近消息
      → syncExpiryTimers 为带 expiresAt 的消息启动 setTimeout
      → 定时器到期：从本端 state.messages 移除该消息（不通知对端、不持久化）

本端页面活跃且实际看到对方消息或系统通知
  → useReadReceipts → markMessagesRead(ids)
      → 可见系统通知在本地 status: 'read'，开启阅后即焚时写入 expiresAt = now + burnAfterReadMs 并启动定时器，不发送 read-receipt
      → 截至最新可见对方消息的对方文本消息 status: 'read'
      → 若 burnAfterReadMs 生效，对新变为已读的对方消息写入 expiresAt = now + 新值并启动定时器
      → 仅在对方消息新变为已读时发送 read-receipt 回执

收到对方 read-receipt
  → applyReadReceipt()
      → 截至目标消息的己方文本消息 status: 'read'
      → 若 burnAfterReadMs 生效，对新变为已读的己方消息写入 expiresAt = now + burnAfterReadMs
      → syncExpiryTimers 为这些消息启动 setTimeout
      → 对方未读前最后一条消息保持单对钩且永不因阅后即焚提前消失

设置变化
  → applySettings()
      → 阅后即焚配置变化：对所有已有消息（含系统通知）重新应用计时——
          已读消息（status === 'read'，含已读对方消息、已读系统通知与已读己方消息）重置 expiresAt = now + 新值；
          未读消息（含后台/不可见的对方消息、系统通知与未读己方消息）保持无 expiresAt 且不启动定时器；
          关闭时清理相关 expiresAt
      → 消息数量配置变化：立即裁剪已有消息列表
      → 同步清理已移除消息的定时器 / 重排计时器
      → 关闭阅后即焚：取消所有定时器并清除相关 expiresAt
```

### 5.8 修改显示名与设置变更通知

```text
用户在设置面板输入新名字并点击保存或按 Enter（IME 组合期间不提交）
  → RoomSettingsPanel.submitName()
  → ChatMenu.updateDisplayName → useChat → ChatSession.updateDisplayName(raw)
      → normalizeDisplayName：去首尾空白、非空、最长 64 字符；与当前名字相同直接返回
      → persistDisplayName → updateSessionIdentityDisplayName(identity, name)
          → 写回 sessionStorage 键 nihil:session-identity:v1（clientId 不变）
      → 立即更新本端 Participant.displayName
      → 追加本地系统通知“你已将名字改为 XXXX”
      → transport.updateDisplayName(name)（若已加入）
          → P2P：更新本地显示名并重新广播 presence
          → 中继：发送 rename 帧；服务端校验后覆盖该连接显示名并广播 presence
          → Fallback：同时更新主传输与中继传输配置
  → 后续新消息 ChatPayload.sender.displayName 使用最新名字
  → 对端 onParticipantsChange：按 participant id 识别已知成员改名，只替换 announcedParticipantNames 中的旧名字，追加“旧名字 改名为 新名字”系统通知，不追加加入/离开通知；离开通知使用最新名字
  → 输入框保留新名字并回显，不显示 Toast

用户在设置面板选择阅后即焚或消息数量
  → ChatSession.updateSettings(settings)
      → applySettings 先应用设置并裁剪/重排消息，再按实际变化字段追加本地系统通知
          → 阅后即焚：开启（阅读后 N 秒）/调整为阅读后 N 秒/关闭
          → 消息数量：设为最后 N 条/调整为最后 N 条/设为不限制
      → transport.sendControl({ type: 'room-settings', settings, version, updatedBy })
  → 对端 onControl 采纳后应用设置，并追加相同设置变更系统通知
  → 参与者变化触发的设置同步使用 silent: true，接收端只同步设置状态，不追加通知
```

### 5.9 消息消失动画

```text
ChatSession 从 state.messages 移除消息（阅后即焚到期 / maxMessages 裁剪 / 设置变化）
  → useChat 更新 shallowRef state
  → ChatPage watch(state.messages) → syncRenderedMessages()
      → 原 renderedMessages 中存在但新 state.messages 已不存在的消息：标记 leaving 并保留节点
      → 新增消息合并到 renderedMessages，已有消息用最新对象更新
  → ChatMessage 收到 leaving = true
      → prefers-reduced-motion：直接 emit exitComplete
      → 否则 anime.js：opacity 1 → 0、height 实测值 → 0、translateY 0 → -4、必要时 marginBottom 0 → -rowGap，约 220ms outQuad
      → onComplete → emit exitComplete
  → ChatPage.handleMessageExit(id) 从 renderedMessages 与 leavingMessageIds 移除
```

## 6. 未来功能适配表

| 功能 | 现有扩展点 | 后续落点 |
| --- | --- | --- |
| 只保留最近 5/10 条 / 阅后即焚 5/10 秒 / 已读回执（已实现） | `RoomSettings`、`RoomControl`、`ChatMessage.expiresAt`、`MessageDeliveryStatus`、`ChatSession.append()` / `updateSettings()` / `applyReadReceipt()` / `markMessagesRead()`、`ChatTransport.sendControl` / `onControl`、`useReadReceipts` | 已由 `ChatSession` 在已读后计时并移除过期消息、按 `maxMessages` 裁剪，通过加密 `room-settings` 与 `read-receipt` 控制消息同步（含后加入成员）；UI 仅在页面可见、聚焦且消息实际可见时回执，并只在最后一条消息上以单/双对钩展示；`RoomPolicy.retention` 保留为静态兼容策略 |
| 房间人数 / 私聊最多 2 人 / 第三人处理 | `RoomPolicy.maxParticipants`、`Participant[]`、`ChatErrorCode 'room-full'`、`onParticipantsChange` | 传输层把 `maxParticipants` 映射到 Trystero `maxUsers`；处理 `room-full`；必要时清空消息并关闭会话；UI 只通过 `participants` 展示成员 |
| 私聊 / 群聊 | `RoomKind`、`createPrivateRoom`、`createGroupRoom`、`ChatState.roomKind` | 应用入口根据 URL 或用户选择创建对应 `ChatRoom`；UI 根据 `roomKind` 决定是否展示发送者名称、成员列表等 |
| 群聊显示发送者名字 | `MessageSender`、`Participant.displayName`、`ChatPayload.sender` | 传输层在载荷中携带发送者显示名；UI 在 `roomKind === 'group'` 时展示 |
| 系统通知 / 显示名 / 改名（已实现） | `DisplayName.ts`、`MessageKind 'system'`、`author 'system'`、`Participant.displayName`、`ChatTransport.updateDisplayName`、`SessionIdentity` | 已由 `ChatSession` 本地生成加入/离开通知并按显示名去重，`8000ms` 同名重连窗口撤销短暂离开通知；设置面板可修改显示名，经 `normalizeDisplayName` 校验、写回 `sessionStorage` 身份键并通过 P2P presence / 中继 `rename` 帧同步；本端追加“你已将名字改为 XXXX”，对端追加“旧名字 改名为 新名字”，不产生误报加入/离开；房间设置变化在本地与对端追加设置变更系统通知，后加入成员以 `silent` 同步不追加通知；系统通知与消息移除在 UI 侧使用 anime.js 退场动画（含 `prefers-reduced-motion` 直接移除） |
| 图片 / 视频 / 语音 / 文件 / 表情 | `MessageKind`、`MessageAttachment`、`ChatPayload.attachment`、`parseChatPayload` | 定义媒体上传/下载端口（二进制传输），在基础设施实现加密分片传输；UI 按 `kind` 渲染对应组件 |
| 发送前加密 / 接收后解密 | `MessageCipher` 端口、`CipherContext { roomId, password? }`、`WebCryptoMessageCipher` | 已由 `WebCryptoMessageCipher` 实现并注入 P2P 与中继传输；后续媒体二进制复用同一 cipher |
| P2P 失败自动降级 | `FallbackChatTransport`、`RelayChatTransport`、`apps/web/server/relay.ts` | 已实现懒加载中继、WebSocket 实时传输、心跳与重连；P2P 正常时不请求中继；后续新增协议动作时同步更新客户端、服务端与文档 |
| 房间密码 / 进入前输入密码 | `ChatRoom.password`、`RoomPolicy.passwordRequired`、`ChatErrorCode 'password-required'` | 应用入口增加密码门控流程，创建带密码的 `ChatRoom`；Trystero 已支持 `password` 参数；UI 增加进入前密码页/弹层时需同步更新设计文档 |
| 不缓存聊天痕迹 | 消息与房间设置只在 `ChatSession` 内存中；`RoomSettings` / `retention` 可限制数量/TTL | 除 `sessionStorage` 的会话身份键（随机客户端 ID 与显示名）外，不写入 localStorage/IndexedDB；设置、加密、消息与媒体缓存同样只能存在内存中 |
| 语音 / 视频通话 | 建议新增独立 `CallTransport` 领域端口，不要污染 `ChatTransport` | 在基础设施用 Trystero `addStream` / `onPeerStream` 实现；在应用层新增 `CallSession`；UI 后续接入 |
| 防截屏 / 防录屏 | 平台能力端口（例如 `ScreenProtection`），由桌面端/手机端实现 | Web 无法可靠阻止系统截屏/录屏；在 `apps/desktop` / `apps/mobile` 或对应基础设施实现，并由应用入口注入 |
| 消息引用 | `ChatMessage.replyTo`、`ChatPayload.replyTo`、`MessageReply` | 发送时带上被引用消息 id/预览；UI 在消息上方展示引用块（需更新设计文档） |
| 消息撤回 | `ChatMessage.status: 'recalled'`、`recalledAt` | 新增撤回动作/系统事件；接收端按消息 id 更新状态；UI 显示撤回占位文案 |
| 对方状态 / 输入状态 | `Participant.presence`、`Participant.typing`、可选 `onTyping` / `onReadReceipt` | 后续输入状态等通过传输层事件或控制消息传递，`ChatSession` 更新参与者状态；已读回执已通过 `read-receipt` 控制消息与 `MessageDeliveryStatus` 实现 |

## 7. 隐私与安全边界

- 聊天记录、已读回执与房间设置只保存在 `ChatSession` 的内存中；刷新页面即丢失，不向新加入者重放历史消息（仅通过控制消息同步当前房间设置）。
- 仅允许在 `sessionStorage` 中保存一个会话级身份键（随机客户端 ID 与显示名，默认 4 位随机字符，可在设置中自定义，改名写回同一键并保持 `clientId` 不变），用于刷新后保持同一名字并避免中继出现重复成员；关闭标签页即清除，不得写入房间 ID、密码、消息、密钥或聊天记录。不写入 localStorage、IndexedDB，不设置 Cookie，不使用账号或分析服务。
- Trystero 使用 `identity: 'none'`，不持久化 Trystero 用户身份；会话级显示名通过独立 presence 动作交换，改名时重新广播。
- 消息与控制消息（含 `room-settings`、`read-receipt`）在 P2P 与中继路径都先经过 `WebCryptoMessageCipher` 做应用层 AES-GCM 端到端加密；WebRTC 额外提供 DTLS。控制消息使用独立 AAD `${roomId}\0control`；无密码时密钥由房间 ID 派生，知道完整房间链接的人可以解密。
- 公共 Nostr 中继只负责信令交换，可以看到连接元数据，但无法读取消息内容；`/api/relay` 只看到哈希后的房间 ID、随机客户端 ID、显示名（默认 4 位，可在设置中自定义）、时间戳与密文（控制消息以 `c.` 前缀的密文负载区分），不保存明文消息、原始房间 ID、密钥或聊天历史。
- `/api/relay` 仅作为 P2P 失败时的备用通道，使用 Upstash Redis 临时保存成员状态并通过 Pub/Sub 转发密文（心跳超时 45s、房间 TTL 24h）；Vercel 与 Upstash 可见客户端 IP 和请求元数据，不要对外宣称“完全匿名”。
- 当前未配置 TURN；`/api/relay` 仍依赖部署可用性，不要对外宣称“任何网络环境都能连接”。生产环境可在 `TrysteroChatTransport` 中通过 `turnConfig` 配置 TURN。
- 浏览器要求安全上下文：本地使用 `localhost`，线上必须 HTTPS（Web Crypto 与 WebRTC 需要安全上下文）。
- 房间 ID 使用安全随机数，不应改为可预测值；不要把密码写入 URL、日志或本地存储。
- Vercel 生产/预览环境必须配置 Upstash Redis（`REDIS_URL`）；未配置时 `/api/relay` 返回 503，P2P 仍可工作。
- 防截屏/防录屏在 Web 端无法保证，不要对外宣称 Web 端具备该能力。
- 阅后即焚由每个客户端各自在本端消息列表中定时移除消息；不会远程撤回或销毁对方设备上已缓存的数据，不要对外宣称可远程撤回。

## 8. 扩展方式

### 新增消息类型或附件

1. 在 `MessageKind` / `MessageAttachment` / `parseChatPayload` 中扩展模型与校验。
2. 在应用层决定发送、接收、引用、撤回、已读的状态流转。
3. 在基础设施实现二进制传输/加密（如需要）。
4. 在 UI 按 `kind` 分支渲染，并同步更新 `docs/design.md`。

### 新增房间能力

1. 在 `RoomPolicy` / `ChatRoom` 或 `RoomSettings` / `RoomControl` 中增加策略/设置字段与校验。
2. 在 `ChatSession` 读取策略/设置（如 retention、RoomSettings）或在传输层映射（如 maxUsers/password）。
3. 在组合根决定如何创建房间（URL、密码门控、群聊选择等）。
4. 更新本文档、`AGENTS.md` 与 `docs/development.md` 的隐私/部署说明；`README.md` 保持 3 行不变。

### 新增平台能力（通话、防截屏等）

1. 在 `@nihil/domain` 定义独立端口，不要塞进 `ChatTransport`。
2. 在 `@nihil/infrastructure` 或对应 app 中实现平台适配。
3. 在应用层新增用例（如 `CallSession`），由组合根注入。
4. 保持 `@nihil/ui` 不直接依赖基础设施。

### 修改中继协议或降级策略

1. 先更新 `packages/infrastructure/src/chat/RelayChatTransport.ts` 与 `FallbackChatTransport.ts` 的端口/状态机。
2. 同步修改 `apps/web/server/relay.ts` 的 WebSocket 帧校验、broker 与 Redis 适配，以及 `apps/web/server/relay-entry.ts`、根 `api/relay.ts` 与 `apps/web/api/relay.ts` 入口（如需要）。
3. 更新本地 Vite 中继中间件与 `vercel.json`（如涉及部署配置）。
4. 同步更新本文档、`AGENTS.md`、`docs/development.md` 的部署与验证说明。

### 修改界面规范

先更新 `docs/design.md` 与 `AGENTS.md` 的设计规则，再修改 `packages/ui`。不要在没有文档变更的情况下恢复已移除的卡片、页眉、状态、空状态、气泡、提示文案或浅色主题。
