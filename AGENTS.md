# AGENTS.md

本文件是 `nihil` 仓库的开发规则与协作约定，适用于整个仓库。开始任何改动前，先阅读本文件与 `docs/README.md`。

## 1. 第一原则：文档与代码同步

文档是代码的一部分，不是事后补充。

- 任何影响架构、目录、命令、端口、依赖、通信协议、隐私策略或界面规范的改动，必须在同一变更中同步更新 `docs/`、`AGENTS.md`。根目录 `README.md` 固定为 3 行极简说明，不承载部署、隐私或端口细节，不要修改。
- 不允许只改代码不改文档。若发现文档与实现不一致，应在同一变更中修正。
- 新增文档时，必须更新 `docs/README.md` 的文档索引。
- 完成任务的汇报中，必须说明是否同步更新了文档。
- 未经用户明确批准，禁止自动执行 `git push`（或任何向远端推送的操作）；默认只在本地修改与提交，等待用户明确指示后再推送。

## 2. 项目定位

`nihil` 是一个极简、无痕的点对点隐私聊天项目，采用 npm workspaces monorepo + DDD 分层架构。

- 当前只实现 Web 端，默认端口 `3003`。
- 桌面端、手机端只预留目录，后续复用 `packages/*`。
- 核心功能封装在 `packages/*`，`apps/*` 只负责平台启动与依赖装配。
- 聊天传输默认使用 Trystero（WebRTC 点对点，Nostr 公共中继完成信令交换）；P2P 不可用时自动降级到 Web 端 `/api/relay` 密文中继（Vercel Function WebSocket + Upstash Redis 临时存储），中继不读取消息内容。
- 界面是全局深色、单页、一体化、极简风格，没有浅色主题。
- 当前已实现文本消息、发送/已读回执（单/双对钩）、本地系统通知（加入/离开房间、显示名与房间设置变更）、设置中修改并持久化自己的显示名、房间级设置同步（阅后即焚 5/10 秒、只显示最后 5/10 条消息）、消息消失渐变动画、应用层 AES-GCM 端到端加密与 P2P/中继自动降级。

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

- 修改端口、脚本、workspace 名称或构建方式时，必须同步更新 `docs/development.md` 和本文件；`README.md` 保持 3 行不变。
- Web 构建会把 `apps/web/dist` 复制到仓库根目录 `dist`，供 Vercel 的 `outputDirectory: "dist"` 使用；两个 `dist` 都不要提交。
- 不要提交 `node_modules`、`dist`、`.vite` 缓存或本机临时文件。
- 使用 npm workspaces，不引入 pnpm/yarn 的 workspace 协议（如 `workspace:*`）。

## 4. 仓库结构

```text
.
├── api/
│   └── relay.ts             # Vercel Function：/api/relay 入口
├── apps/
│   ├── web/
│   │   ├── api/relay.ts     # Vercel Root Directory 为 apps/web 时的 Function 入口
│   │   ├── server/relay.ts  # /api/relay 的 WebSocket 运行时与 Redis/内存 broker
│   │   ├── server/relay-entry.ts # Vercel WebSocket Upgrade 与健康检查入口
│   │   └── src/             # 组合根 + Vite 入口
│   ├── desktop/             # 桌面端占位（后续 Tauri / Electron）
│   └── mobile/              # 手机端占位（后续 Capacitor / 原生 WebView）
├── packages/
│   ├── domain/              # @nihil/domain：领域模型、值对象、端口
│   ├── application/         # @nihil/application：用例与状态编排
│   ├── infrastructure/      # @nihil/infrastructure：Trystero、中继、加密、URL 等适配
│   └── ui/                  # @nihil/ui：Vue 页面、组件、composables、主题
├── docs/                    # 架构、开发、设计文档
├── AGENTS.md                # 本文件
├── README.md                # 用户向说明
├── package.json             # npm workspaces 根配置
├── tsconfig.base.json       # 共享 TypeScript 配置
└── vercel.json              # Vercel 构建输出与 Function 配置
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
- `apps/web` 是组合根：负责解析 URL 房间 ID、加载会话级显示名与客户端 ID，注入 `WebCryptoMessageCipher`、`TrysteroChatTransport`、`RelayChatTransport` 与 `FallbackChatTransport` 创建 `ChatSession`，并把会话传给 `ChatPage`。`/api/relay` 的 WebSocket 运行时与存储适配在 `apps/web/server/relay.ts`；`apps/web/server/relay-entry.ts` 提供 Vercel WebSocket Upgrade 与健康检查入口，根目录 `api/relay.ts` 与 `apps/web/api/relay.ts` 只做入口转发，分别兼容仓库根目录和 `apps/web` 作为 Vercel Root Directory。
- 业务逻辑不要写进 `apps/*` 或 Vue 组件；组件只负责展示和交互，用例放在 `@nihil/application`，领域规则放在 `@nihil/domain`。
- Trystero 只允许出现在 `packages/infrastructure/src/chat/TrysteroChatTransport.ts`，不要在其他包中直接使用。
- 新增平台能力时，先在 domain/application 定义端口，再在 infrastructure 或对应 app 中实现，最后由 app 组合根注入。

### 5.1 未来功能扩展点

以下模型和端口已经为后续功能预留，不要绕开它们另起一套实现：

- **房间策略与设置**：房间类型（`private` / `group`）、人数上限、密码、静态保留策略统一放在 `@nihil/domain` 的 `Room.ts` / `RoomPolicy` 中；房间内动态同步的阅后即焚与消息数量设置放在 `RoomSettings.ts`，控制消息联合类型放在 `RoomControl.ts`。不要在 UI 或传输层硬编码“私聊 2 人”、5/10 秒或 5/10 条等规则。
- **消息模型**：消息类型（文本/图片/视频/语音/文件/表情/系统）、附件元数据、引用、过期时间、发送状态统一放在 `ChatMessage.ts`。新增类型必须同步扩展 `parseChatPayload` 校验，不能直接透传未校验的远端数据。
- **参与者**：成员列表、显示名、在线状态、输入状态、已读位置统一使用 `Participant`；成员变化通过 `onParticipantsChange` 传递完整列表，不要只维护人数。默认显示名由会话级随机客户端 ID 通过 `createDefaultDisplayName` 生成 4 位字符，并保存在 `sessionStorage` 的会话身份键中；用户可在设置中修改自己的名字（统一经 `normalizeDisplayName` 去除首尾空白，非空且最长 64 字符），修改后写回同一会话身份键，刷新页面继续使用，关闭标签页即清除。P2P 通过 presence 动作、中继通过 WebSocket `join` / `rename` 帧同步显示名，缺失时才用 `createDefaultDisplayName(id)` 兜底。改名通过 `ChatSession.updateDisplayName()` 与 `ChatTransport.updateDisplayName()` 完成：立即更新自身 `Participant.displayName`、持久化并同步传输层，新消息的 `ChatPayload.sender.displayName` 使用最新名字；本端改名追加“你已将名字改为 XXXX”系统通知，对端按 participant id 识别已宣布成员改名后追加“旧名字 改名为 新名字”系统通知，不得产生误报的加入/离开通知，对端离开时使用其最新名字。
- **系统通知**：加入/离开房间通知使用 `kind: 'system'`、`author: 'system'`，由 `ChatSession` 本地生成并写入消息列表，不通过传输端口发送；文案在应用层组装（“已就绪”“XXXX 加入了房间”“XXXX 离开了房间”“你已将名字改为 XXXX”“旧名字 改名为 新名字”，以及房间设置变化提示“阅后即焚已开启（阅读后 N 秒）”“阅后即焚已调整为阅读后 N 秒”“阅后即焚已关闭”“消息数量已设为最后 N 条”“消息数量已调整为最后 N 条”“消息数量已设为不限制”），UI 只负责水平居中渲染。通知按显示名去重；成员消失时立即追加“XXXX 离开了房间”，与隐藏顶部 `<nav>` 菜单区、输入框和发送按钮在同一状态更新中同时发生；同一显示名在 `8000ms` 内重新出现时撤销该离开通知并抑制加入通知，避免刷新时同一名字被重复宣布加入/离开。已宣布的参与者实时改名时（通过 participant id 映射识别），只替换 `announcedParticipantNames` 中的旧名字，追加“旧名字 改名为 新名字”系统通知，不追加误报的加入/离开通知，也不触发同名重连回滚；本端改名成功后追加“你已将名字改为 XXXX”系统通知。系统通知与普通消息一样参与已读与阅后即焚：仅在本端页面活跃且实际可见时由 `useReadReceipts` 交给 `markMessagesRead(ids)` 在本地标记为 `read`（不发送 `read-receipt`），开启阅后即焚后在已读计时到期后隐藏。
- **错误语义**：domain 只定义 `ChatErrorCode`，基础设施和应用层只传递错误码；中文文案只在 `packages/ui/src/chat/errorMessage.ts` 中映射，不要在基础设施或应用层返回 UI 文案。`relay-failed` 同时覆盖信令中继和备用中继失败；Fallback 在备用通道可用时吞掉可降级的 P2P 错误。
- **消息加密**：应用层只处理明文 `ChatPayload` 与控制消息；发送前加密、接收后解密由 `MessageCipher` 端口负责，当前由 `WebCryptoMessageCipher` 实现 AES-GCM（HKDF-SHA256 从 `roomId` 与可选 `password` 派生密钥），并注入 P2P 与中继传输。控制消息使用同一密钥但 AAD 为 `${roomId}\0control` 做域分离；中继服务端只接触密文字符串，不要在组件中直接做加解密。
- **已读回执与消息状态**：对方消息收到时仅以 `status: 'delivered'` 追加，不立即发送回执。只有对方页面可见（`document.visibilityState === 'visible'`）、窗口聚焦（`document.hasFocus()`）且消息实际进入消息区可视范围（至少可见一行高度，IntersectionObserver + 几何复核）时，UI 才调用 `ChatSession.markMessagesRead(ids)`；应用层据此将截至最新可见消息的对方文本消息标记为 `read`、启动本端阅后即焚计时，并通过 `ChatTransport.sendControl` 发送加密的 `read-receipt` 控制消息（`readerId`、`messageId`）；请求中可见的系统通知只在本地标记为 `read` 并启动本端计时，不发送 `read-receipt`。发送方收到后将截至目标消息的所有己方文本消息标记为 `read`，并更新对应 `Participant.lastReadMessageId`。标签页在后台、手机浏览器切到后台、窗口失焦、消息不在可视区域或脚本暂停期间不得标记已读或发送回执。发送方自己的消息仅在它是消息列表最后一条且 `status` 为 `sent` / `delivered` 时显示单对钩，`status` 为 `read` 时显示双对钩；`sending` / `failed` / `recalled` 不显示，其他消息不显示对钩。回执只表示对方页面活跃且已展示该消息，不代表对方人工阅读。对方会话结束（`onParticipantsChange` 中原有非自身成员全部消失，含被新成员直接替换）时，己方仍处于 `sending` / `sent` / `delivered` 的非系统消息因重新加入后不重放历史而无法再被阅读，`ChatSession` 将其从 `messages` 移除并同步清理过期定时器，避免永远停在未读状态；`read` / `failed` / `recalled` 与系统通知保留；UI 对移除节点播放退场动画。
- **消息保留与房间设置**：动态设置模型为 `RoomSettings { burnAfterReadMs?: 5000 | 10000; maxMessages?: 5 | 10 }`，通过 `ChatTransport.sendControl` / `onControl` 发送 `room-settings` 控制消息同步；使用 Lamport 风格 `version` + `updatedBy` 做后写覆盖与同版本字典序决胜。控制消息可携带 `silent: true` 表示仅同步设置状态；用户主动调整设置时本地与对端按实际变化字段追加系统通知（阅后即焚与消息数量分别提示开启/调整/关闭或设为/调整为不限制），参与者变化触发同步时以 `silent: true` 广播，后加入成员只同步设置、不追加变更通知。`ChatSession` 负责本端计时与裁剪：阅后即焚仅在 `status === 'read'` 后开始计时——对方消息在页面活跃且实际可见、`markMessagesRead(ids)` 将其标记为 `read` 后才写入 `expiresAt` 并启动定时器；自己的消息在得到对方 `read-receipt` 前不写入 `expiresAt`、不启动定时器，收到回执后才开始计时；后台收到的对方消息与系统通知既不标记已读也不启动计时；系统通知与普通消息一致，仅在本地标记为 `read` 后计时并在到期后隐藏；设置变化时立即对已有消息（含系统通知）重新应用计时/裁剪（未读消息不启动计时）；关闭阅后即焚时取消定时器并清理相关 `expiresAt`；版本为 0 时不主动广播，参与者变化且版本大于 0 时以 `silent: true` 广播当前设置以同步后加入成员，不产生设置变更系统通知。`RoomPolicy.retention` 作为静态兼容策略保留，动态设置优先。当消息因阅后即焚到期、`maxMessages` 裁剪或设置变化从 `ChatSession.state.messages` 移除时，应用层只更新状态；UI 收到状态变化后先保留即将消失的消息节点并播放退场动画，动画结束后再移除 DOM 节点。
- **容量控制**：`RoomPolicy.maxParticipants` 已建模，但当前传输层尚未启用容量拒绝；实现私聊 2 人/第三人处理时，在传输层映射 Trystero `maxUsers` 并配合 `room-full` 错误与成员事件处理。中继服务端的 64 人上限只是资源保护，不等同于房间策略。
- **通话与平台安全**：语音/视频通话、防截屏/录屏属于独立平台能力，后续应新增独立端口（如 `CallTransport`、`ScreenProtection`），不要塞进 `ChatTransport` 或 UI 组件。

完整设计见 `docs/architecture.md`。

## 6. 界面与设计规则

当前设计是强约束，不是建议。任何界面改动都必须遵守 `docs/design.md`。

- 全局深色主题，没有浅色主题、没有主题切换、不根据 `prefers-color-scheme` 切换明暗。
- 单页、一体化布局：页面内容不要卡片、圆角容器、外框、边框、阴影、分隔线、页眉、页脚线；仅菜单下拉、状态面板与设置面板允许使用 `--color-panel` 浮层背景。
- 页面只保留消息流、顶部 `<nav>` 菜单区、输入框与发送按钮。顶部 `<nav>` 区域位于消息区上方并参与布局占位，防止菜单按钮与消息文字重叠；房间内只有自己时隐藏顶部 `<nav>`（含菜单按钮）、输入框与发送按钮，存在其他参与者时显示；顶部 `<nav>` 与输入区的显示/隐藏必须使用 anime.js 高度折叠 + 淡入淡出 + 轻位移动画（入场约 `240ms`、退场约 `180ms`，退场结束后再移除节点），并同步过渡消息区内边距与滚动位置。菜单、状态面板与设置面板只在用户主动打开时出现。
- 不要品牌标题栏、常驻连接状态文字、状态点、常驻复制链接按钮、空状态、中心指示灯/光环。
- 除系统通知（“已就绪”“XXXX 加入了房间”“XXXX 离开了房间”、显示名变更与房间设置变更提示）以及菜单/状态/设置面板内的功能性文案外，不要任何提示性文案，例如“说点什么吧”“等待对方加入”“对方已加入”“正在连接”等。
- 顶部 `<nav>` 区域右侧的菜单按钮包含“分享”“状态”和“设置”：分享复制当前页面 URL；状态打开独立组件 `StatusPanel`，小屏为底部抽屉、大屏为居中弹窗，展示连接方式（P2P/中转）、连接状态、在线成员、显示名、房间 ID 与中继服务器地址；设置打开独立组件 `RoomSettingsPanel`，形态与状态面板一致，提供“我的名字”（输入框 + “保存”按钮，初始回显当前名字，去除首尾空白，非空且最长 64 字符，未修改/空值/纯空白时保存禁用；支持点击保存与 Enter 提交，IME 组合输入期间不提交；成功后不显示 Toast，输入框保留新名字；输入框字号不小于 16px 避免移动端聚焦缩放）以及“阅后即焚”（关闭/阅读后 5 秒/阅读后 10 秒）与“消息数量”（不限制/最后 5 条/最后 10 条）两组单选配置，点击选项后立即生效并同步全房间，本地与对端消息流追加对应设置变更系统通知（后加入成员同步当前设置时不追加通知）。菜单、状态与设置浮层使用 `--color-panel`，无边框、无阴影、无分隔线。
- 系统通知显示在消息流水平居中位置，使用小号弱化文字；不要给系统通知加气泡、边框、图标、背景或分隔线。
- 消息不要气泡背景、边框、时间戳、头像；只通过左右对齐和文字颜色区分自己和对方。发送方自己的文本消息仅在它是消息列表最后一条时，于文本后显示小号半透明 `text-muted opacity-60` 状态图标：发送成功（`sent`/`delivered`）为单对钩，对方已读（`read`）为双对钩；`sending`/`failed`/`recalled` 不显示；其余消息不显示状态图标，不显示“已读/已发送”文字。
- 输入框无边框、无背景、无胶囊容器；发送按钮只保留一个极简箭头图标，不要圆形底色。
- 输入区（输入框与发送按钮）仅在房间内存在其他参与者时显示；房间内只有自己时隐藏输入区，消息区保留底部安全区留白；其他成员加入后以 anime.js 动画显示，全部离开后播放退场动画再移除。
- 点击发送按钮（鼠标或触摸）不得使输入框失焦或关闭移动端软键盘；通过 `@pointerdown.prevent` / `@mousedown.prevent` 阻止焦点转移，同时仍须正常提交消息。
- 内容保护：禁止选中、拖拽、复制或剪切任何图片、文本等页面内容，禁止右键菜单，禁止将任何文件、图片、文本或链接拖拽进页面。通过全局 `user-select: none` / `-webkit-user-select: none` / `-webkit-touch-callout: none` / `-webkit-user-drag: none` 与 `useContentProtection` 全局事件拦截实现（`contextmenu`、`selectstart`、`dragstart`、`dragenter`、`dragover`、`drop`、`copy`、`cut`、Ctrl/Cmd+A/C/X、`insertFromDrop`，并折叠输入框与文档中的非空选区）；输入框仍须可正常输入、移动光标、粘贴与发送。唯一例外是右上角菜单“分享”复制当前页面 URL 的内部临时代理节点（`data-allow-copy`）。
- 页面容器固定贴合 `visualViewport`（`useVisualViewport`），移动端软键盘弹出时输入区必须吸附在键盘上方，新消息只滚动消息区，不得推动输入区；视口更新只同步容器尺寸与偏移，不得重置容器透明度或入场动画状态；输入框字号不小于 `16px`，避免 iOS 聚焦缩放导致错位。
- 打开房间后显示“已就绪”系统通知，房间内只有自己时隐藏顶部 `<nav>` 菜单区、输入框与发送按钮；不要空状态或引导文案，其余区域保持极简。
- 只有发生错误时，才允许在输入区上方显示一行小号错误文字；不要给错误提示加卡片、边框或图标。
- 占位符 `输入消息` 是输入框的功能性提示，可以保留；不要扩展成提示文案。
- 颜色只使用 `packages/ui/src/style.css` 中定义的主题 token 或必要的 Tailwind 语义色；不要在组件里硬编码浅色背景。
- 所有元素的显示与隐藏（含条件渲染的顶部 `<nav>`、输入区、消息、错误文本、菜单下拉、状态/设置面板与遮罩）都必须使用 anime.js 动画完成进入与退出，退出动画结束后再移除节点；禁止瞬间切换或仅用 CSS `transition`/`@keyframes` 替代。微动效需轻盈、有灵动性但不过分强烈，接近 iOS 的短促顺滑反馈（小位移、轻缩放、ease-out 曲线，常规元素入场约 `220–380ms`、退场约 `140–220ms`（页面整体入场除外）），不得出现大幅弹跳、旋转、闪烁或夸张形变；必须尊重 `prefers-reduced-motion`，在该模式下直接显示最终状态。不要添加装饰性无限循环动画。
- 消息消失动画：阅后即焚到期、只显示最后 5/10 条消息裁剪或设置变化裁剪导致消息从 `ChatSession` 移除时，`ChatPage` 必须先保留即将消失的消息节点并传给 `ChatMessage` 播放 anime.js 退场动画（透明度 `1 → 0`、高度从实测值折叠到 `0`、轻微上移约 `4px`，约 `220ms`、`outQuad`，存在后续兄弟节点时用负 `marginBottom` 抵消列表 `row-gap`），动画完成后由父组件移除节点；不得瞬间消失。`prefers-reduced-motion` 下直接移除节点。
- 保留必要的无障碍语义：`sr-only` 标签、`aria-label`、`aria-live`、`role="alert"`；菜单按钮与下拉使用 `aria-haspopup`/`aria-expanded`/`role="menu"`，状态面板与设置面板使用 `role="dialog"`/`aria-modal`/`aria-labelledby`，设置面板配置组使用 `role="radiogroup"`/`aria-labelledby`、选项使用 `role="radio"`/`aria-checked`，支持 Escape 关闭并把焦点还给菜单按钮；消息状态对钩使用 `role="img"` 与 `aria-label="已发送"` 或 `"已读"`，其余装饰性图标使用 `aria-hidden="true"`。
- 设计需求变化时，先同步更新 `docs/design.md` 和本节规则，再改组件。

## 7. 隐私与安全规则

- 不保存聊天记录：消息只存在内存中，刷新即清空，不向新加入者重放历史。
- 不使用账号、Cookie、localStorage、IndexedDB、埋点或第三方统计。仅允许在 `sessionStorage` 中保存一个会话级身份键（随机客户端 ID 与显示名，默认 4 位随机字符，可在设置中自定义），用于刷新后保持同一名字并避免中继出现重复成员；关闭标签页即清除，不得写入房间 ID、密码、消息、密钥或聊天记录。
- Trystero 必须保持 `identity: 'none'`，避免生成或持久化身份标识；会话级显示名通过独立的 presence 动作交换，不改变 Trystero 身份策略。
- 中继例外：`/api/relay` 仅作为 P2P 失败时的备用通道，使用 Vercel Function WebSocket + Upstash Redis 临时保存成员状态并转发密文；不得保存明文消息、原始房间 ID、密钥或聊天历史，不得引入账号、聊天数据库或消息队列。
- 不在日志、错误信息或 UI 中输出消息内容、密钥或可识别用户的敏感信息。
- 房间 ID 必须使用安全随机数生成；当前为 12 字节 Base64URL（16 个字符），通过 URL 查询参数 `room` 传递。
- 不要使用可预测的房间 ID，不要把房间 ID 改成短数字或自增 ID。
- 消息与控制消息（`room-settings`、`read-receipt` 等）在 P2P 与中继路径都先由 `WebCryptoMessageCipher` 做应用层 AES-GCM 端到端加密；WebRTC 额外提供 DTLS。控制消息使用独立 AAD `${roomId}\0control`，中继路径以 `c.` 前缀密文负载区分，服务端仍只做不透明转发。公共 Nostr 中继只看到信令元数据；`/api/relay` 只看到哈希后的房间 ID、随机客户端 ID、显示名（默认 4 位，可自定义）、时间戳与密文。
- 无密码时，消息保密性依赖房间链接（房间 ID）不泄露；知道完整链接的人可以解密。不要绕过 `WebCryptoMessageCipher` 或在中继服务端解密。
- 房间密码通过 `ChatRoom.password` 传递，后续由应用入口的密码门控流程设置；不要把密码写入 URL、日志或本地存储。
- 当前未配置 TURN；`/api/relay` 只是备用通道，仍依赖部署可用性，不要对外宣称“任何网络环境都能连接”或“完全匿名”。Vercel 与 Upstash 可见客户端 IP 和请求元数据。
- Vercel 生产/预览环境必须配置 Upstash Redis（`REDIS_URL`）；未配置时 `/api/relay` 返回 503，P2P 仍可工作。
- Web 端无法可靠防止系统截屏/录屏；不要对外宣称 Web 端具备防截屏能力。
- 线上部署必须使用 HTTPS（Web Crypto 与 WebRTC 需要安全上下文）。
- 隐私策略或通信方式变化时，必须同步更新本节、`docs/architecture.md` 与 `docs/development.md`；`README.md` 保持 3 行不变。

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

- 打开页面后 URL 自动带有 `?room=<房间ID>`，消息区显示居中的“已就绪”系统通知；房间内只有自己时顶部 `<nav>` 菜单区、输入框与发送按钮全部隐藏，消息区保留顶部/底部安全区留白。
- 两个页面使用同一 URL 可以建立连接，双方显示“XXXX 加入了房间”系统通知，顶部 `<nav>` 菜单区、输入框与发送按钮以 anime.js 高度折叠 + 淡入淡出 + 轻位移动画出现，并能双向收发消息；顶部 `<nav>` 位于消息区上方占位，滚动消息时菜单图标不会与消息文字重叠。
- 对方离开后，顶部 `<nav>` 菜单区、输入框与发送按钮播放 anime.js 退场动画的同时显示“XXXX 离开了房间”系统通知（受连接检测延迟影响可能需数秒，但通知与退场动画开始之间不得有可见延迟）；退场结束后节点移除、消息区恢复安全区留白且滚动保持贴底；己方尚未被对方阅读的 `sending` / `sent` / `delivered` 非系统消息同时播放退场动画后移除，已读消息、`failed` / `recalled` 与系统通知保留，对方重新加入后不会留下永远未读的旧消息；其他成员全部离开后顶部 `<nav>` 菜单区、输入框与发送按钮再次隐藏。
- 刷新后消息清空，显示名保持不变；连续刷新不会产生重复的随机名字加入/离开通知（同名在 `8000ms` 内重新加入时撤销离开通知并抑制加入通知）。`sessionStorage` 仅新增会话身份键（随机客户端 ID 与显示名），`localStorage`、`IndexedDB`、Cookie 无新增数据。
- `GET /api/relay` 健康检查正常；P2P 正常时不应请求 `/api/relay`；阻断 `wss://` 或 P2P 超时后，两个页面自动切换到 `/api/relay` WebSocket，仍能显示加入/离开通知并双向收发消息；WebSocket `message` 帧只含密文，房间设置控制消息以 `c.` 前缀的密文负载传输。
- 控制台没有应用错误（模拟阻断公网信令时，Trystero 自身的网络错误可忽略）。
- 移动端 390px、320px 宽度无横向滚动；软键盘弹出时页面保持可见，输入区始终吸附在键盘上方。
- 界面保持全局深色、无卡片、无多余元素/线条/提示；除“已就绪”与加入/离开房间的系统通知及菜单/状态/设置浮层内功能性文案外，没有中心指示灯或提示文本；房间内存在其他参与者时顶部 `<nav>` 区域（含右侧菜单按钮）可见，菜单按钮不与消息文字重叠，菜单中的分享/状态/设置与状态面板信息正确，复制 URL 可用，小屏抽屉/大屏弹窗切换正常。
- 已读回执与对钩：A 发送消息成功后，仅消息列表最后一条（发送方自己的文本消息）显示小号半透明单对钩；仅当 B 页面处于前台可见、窗口聚焦且消息进入消息区可视范围后，B 才发送已读回执，A 的最后一条消息变为双对钩；较早的消息、系统通知与对方消息不显示对钩，但在页面活跃可见时系统通知同样在本地标记已读（不发送回执）。
- 后台与失焦不误判：B 标签页在后台、手机浏览器切到后台或窗口失焦时，新消息到达后 A 的最后一条消息保持单对钩，不发送回执；B 回到前台并看到消息后才变为双对钩。
- 消息消失动画：开启阅后即焚到期、“最后 5/10 条”裁剪（含设置变化立即裁剪）或对方离开移除己方未读消息使消息从状态移除时，消息节点先保留并播放 anime.js 退场动画（透明度 `1 → 0`、高度从实测值折叠到 `0`、轻微上移约 `4px`，约 `220ms`、`outQuad`，必要时用负 `marginBottom` 抵消列表 `row-gap`），动画完成后才从 DOM 移除，不得瞬间消失；`prefers-reduced-motion` 下直接移除节点。
- 阅后即焚从已读后开始计时：开启阅后即焚后，若 B 页面在后台、失去焦点、暂停脚本或暂时断网，A 的最后一条己方消息保持单对钩且等待超过焚毁时长也不会消失，B 本端也不开始计时；B 回到前台并实际看到消息后，A 的最后一条消息变为双对钩，随后双方各自从已读时刻起计时并在到期后移除消息；系统通知同样在页面活跃可见时本地标记已读，并在已读计时到期后隐藏（不显示对钩、不发送回执；后台或不可见时不提前计时）；关闭阅后即焚后不再计时移除。
- 发送按钮保持键盘：使用鼠标与触摸点击发送按钮均能发送消息，发送后 `document.activeElement` 仍为输入框 `#chat-message`，移动端软键盘不收起；Enter 发送、Shift+Enter 换行正常。
- 内容保护：消息文本与图片无法被鼠标或触摸选中、拖拽或复制；右键不弹出上下文菜单；Ctrl/Cmd+A/C/X 无效；将文本、图片、文件或链接拖入页面不会插入输入框、打开文件或跳转；输入框仍可正常输入、移动光标、粘贴与发送；右上角菜单“分享”仍可复制当前 URL。
- 房间设置同步：两个页面使用同一 URL 连接后，任一页面在设置面板中选择阅后即焚或消息数量，另一页面立即同步选中态与消息行为；设置变化会立即裁剪已有消息或重新应用计时（未读己方消息不启动计时）；本地与对端各追加对应设置变更系统通知（仅在字段实际变化时各追加一条，开启/调整/关闭阅后即焚与设置/调整/取消消息数量文案正确）；后加入成员加入后也自动获得当前设置，且同步当前设置时不产生设置变更通知。
- 设置中修改自己的名字：打开设置面板回显当前名字（默认 4 位随机字符），输入框字号不小于 16px（`text-base`），`maxlength=64`；未修改、纯空白或超过 64 字符时保存按钮禁用；输入 ` 小明 ` 点击保存或按 Enter 后去除首尾空白并以 `小明` 生效，无 Toast；`sessionStorage` 仅保留既有会话身份键 `nihil:session-identity:v1` 且 `clientId` 不变，无 localStorage/IndexedDB/Cookie；刷新后输入框仍回显 `小明`；状态面板显示新名字；新发送消息的 `sender.displayName` 使用新名字；本端追加“你已将名字改为 小明”系统通知、对端（P2P 与中继路径）追加“旧名字 改名为 小明”系统通知且不出现误报的加入/离开通知，对端离开时显示新名字离开通知；320px 宽度下设置面板无横向溢出。
- 设置面板无障碍与交互：`role="dialog"`、`role="radiogroup"`、`role="radio"`、`aria-checked` 语义正确，点击遮罩/关闭按钮/Escape 可关闭，关闭后焦点回到菜单按钮；设置选项无额外说明文案或 Toast。
- 所有元素的显示/隐藏（顶部 `<nav>`、输入区、消息、错误文本、菜单下拉、状态/设置面板与遮罩）均通过 anime.js 进入/退出动画完成，退出动画结束后才移除节点；动效轻盈灵动但克制、接近 iOS 效果，无强烈弹跳/旋转/闪烁；动画正常结束，`prefers-reduced-motion` 下直接显示最终状态且不依赖动画。

如果引入了自动化测试，需在对应 workspace 中提供测试脚本，并更新 `docs/development.md`。

## 10. 禁止事项

- 禁止添加浅色主题或主题切换。
- 禁止恢复卡片式布局、圆角外框、边框、阴影、分隔线、页眉、状态栏；菜单、状态与设置浮层只允许使用 `--color-panel`，不得加边框或阴影。
- 禁止重新加入空状态、中心指示灯、状态点、常驻复制按钮、常驻设置按钮、时间戳、消息气泡或除系统通知/菜单/状态/设置面板外的提示文案；分享、状态与设置只能放在右上角菜单内。除最后一条消息的单/双对钩状态图标外，禁止添加其他消息状态装饰或“已读/已发送”文字。
- 禁止把系统通知渲染成气泡、卡片、边框或非居中样式。
- 禁止在 UI 包中直接使用 Trystero 或基础设施实现。
- 禁止在 domain/application 中引入 Vue 或平台 UI 代码。
- 禁止在基础设施或应用层拼接中文 UI 文案；错误文案只在 UI 层映射。
- 禁止把通话、防截屏等平台能力塞进 `ChatTransport` 或 UI 组件。
- 禁止绕过 `ChatTransport.sendControl` / `onControl` 在 UI 或传输层私自定义另一套房间设置同步协议；禁止在控制消息中明文传输设置或跳过 `WebCryptoMessageCipher`。
- 禁止添加聊天记录持久化、账号体系、分析埋点；除 `/api/relay` 密文临时中继外，不得引入后端服务或额外数据库。
- 禁止在 `sessionStorage` 中保存会话身份键之外的数据，禁止使用 localStorage、IndexedDB 或 Cookie 保存身份/聊天信息。
- 禁止修改端口后不更新文档。
- 禁止只改代码不更新文档。
- 禁止元素的显示/隐藏不使用 anime.js 动画（包括瞬间切换或仅用 CSS `transition`/`@keyframes` 替代）；禁止强烈弹跳、旋转、闪烁等夸张动效。
- 未经用户明确批准，禁止自动执行 `git push`（或任何向远端推送的操作）；默认只在本地修改与提交，等待用户明确指示后再推送。
