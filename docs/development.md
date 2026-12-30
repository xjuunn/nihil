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
| `npm run tauri:dev` | 启动 Tauri 2 桌面端开发模式（自动启动 Web 前端） |
| `npm run tauri:build` | 构建 Tauri 2 桌面端安装包 |
| `npm run dev -w @nihil/tauri` | 等价于 `tauri dev` |
| `npm run build -w @nihil/tauri` | 等价于 `tauri build` |
| `npm run typecheck -w @nihil/domain` | 单独检查领域包 |
| `npm run typecheck -w @nihil/application` | 单独检查应用包 |
| `npm run typecheck -w @nihil/infrastructure` | 单独检查基础设施包 |
| `npm run typecheck -w @nihil/ui` | 单独检查 UI 包 |

端口配置位于 `apps/web/vite.config.ts` 的 `server.port` 和 `preview.port`，均启用 `strictPort`。修改端口必须同步更新文档。

### 2.1 Tauri 2 原生端（桌面 + 移动端）

`apps/tauri` 是 Tauri 2 原生壳，复用 `apps/web` 构建产物：

- 桌面开发：`npm run tauri:dev`（`tauri dev` 会执行 `beforeDevCommand` 启动 Web 前端并连接 `http://localhost:3003`）。
- 桌面构建：`npm run tauri:build`（先执行 `beforeBuildCommand` 构建 Web 端到 `apps/web/dist`，再编译 Rust 并打包）。
- 前置依赖：Rust 工具链（`rustc`/`cargo`）；macOS 需 Xcode Command Line Tools；Windows 需 WebView2；Linux 需 WebKitGTK 等系统依赖。
- 移动端：
  - iOS：`npm run ios:init -w @nihil/tauri`（生成 `src-tauri/gen/apple` Xcode 工程，需要 Xcode 与 CocoaPods）；`npm run ios:dev -w @nihil/tauri`。
  - Android：需先安装 Android SDK/NDK 并设置 `ANDROID_HOME`、`NDK_HOME`；再运行 `npm run android:init -w @nihil/tauri` 生成 `src-tauri/gen/android`；`npm run android:dev -w @nihil/tauri`。
- 平台适配：
  - Tauri 运行时通过 hash 路由（`#/room/<房间ID>`）避免 WebView reload 404；Web 仍使用 `/room/<房间ID>` 路径路由。
  - 中继端点由 `apps/web/src/platform.ts` 的 `resolveRelayEndpoint()` 解析：Web 与 Tauri 开发模式为同源 `/api/relay`；Tauri 生产构建默认为 `https://nihil.vercel.app/api/relay`，可用 `VITE_RELAY_ENDPOINT` 覆盖为实际部署地址。
  - `tauri.conf.json` 的 `app.security.csp` 保持 `null`，以允许连接远程 relay 与 Nostr 中继。
- 图标：`tauri icon ../web/public/favicon.svg -o src-tauri/icons`（在 `apps/tauri` 下执行）生成各平台图标；图标源为 Phosphor Icons 的 ghost 图形（MIT License），叠加在深色圆角背景上。
- macOS 使用 ad-hoc 签名（`bundle.macOS.signingIdentity: "-"`），避免 Apple Silicon 下载后提示已损坏；正式分发可替换为开发者证书并配置公证。

### 2.2 GitHub Actions 自动发布（Tag 触发）

工作流位于 `.github/workflows/release.yml`，由推送 `v*` 标签触发（例如 `v0.1.0`）：

- **verify**：校验标签格式 `vX.Y.Z` 且与 `apps/tauri/src-tauri/tauri.conf.json` 的 `version` 一致；执行 `npm ci` 与 `npm run typecheck`。
- **desktop**（矩阵）：`macos-latest` 构建 `aarch64-apple-darwin` 与 `x86_64-apple-darwin`；`ubuntu-22.04` 构建 x86_64；`ubuntu-22.04-arm` 构建 arm64；`windows-latest` 构建 x64。使用 `tauri-apps/tauri-action@v1` 创建/更新 GitHub Release 并上传安装包（`.dmg`/`.app`、`.msi`/`.exe`、`.AppImage`/`.deb`/`.rpm`）。
- **android**（在 desktop 之后）：安装 Java 17、Android SDK、NDK `r27c` 与 Rust Android 目标；执行 `tauri android init --ci --skip-targets-install`，再以 `--apk --split-per-abi` 构建各 ABI 的 APK，并用 `gh release upload` 上传到同一 Release。
- **Android 签名**：可选配置 GitHub Secrets `ANDROID_KEYSTORE_BASE64`（base64 编码的 keystore）、`ANDROID_KEYSTORE_PASSWORD`、`ANDROID_KEY_ALIAS`；配置后生成 `gen/android/keystore.properties` 并构建已签名 release APK，未配置时退回 debug 签名 APK（可安装但用于调试）。
- **发布流程**：先更新 `apps/tauri/src-tauri/tauri.conf.json`（以及需要时根 `package.json`）的版本号，提交后推送匹配标签，例如：
  ```bash
  git tag v0.1.0
  git push origin v0.1.0
  ```
  工作流会校验版本一致、构建并发布非草稿 Release。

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
- 所有元素的显示与隐藏都必须使用 `animejs` 的 `animate` 驱动进入/退出动画（含聊天页输入区、消息、错误文本、首页创建/加入抽屉与遮罩）；退出动画结束后再移除节点，禁止瞬间切换或仅用 CSS `transition` / `@keyframes` 替代。
- 微动效应轻盈灵动但不过分强烈，接近 iOS 的短促顺滑反馈：小位移、轻缩放、ease-out 曲线，常规元素入场约 `220–380ms`、退场约 `140–220ms`（页面整体入场除外）；避免大幅弹跳、旋转、闪烁或夸张形变。
- 消息消失时（阅后即焚到期、`maxMessages` 裁剪或设置变化裁剪），先保留即将消失的消息节点，由 `ChatMessage` 播放退场动画（透明度 `1 → 0`、高度从实测值折叠到 `0`、轻微上移约 `4px`，约 `220ms`、`outQuad`，存在后续兄弟节点时用负 `marginBottom` 抵消列表 `row-gap`），动画完成后由父组件移除节点；`prefers-reduced-motion` 下直接移除。
- 必须检查 `prefers-reduced-motion`；在该模式下跳过动画，直接显示最终状态且功能不依赖动画回调。不要添加装饰性循环动画。
- 界面规则以 `docs/design.md` 为准，属于强约束。

## 7. 未来功能扩展约定

后续功能（私聊/群聊、人数限制、媒体消息、引用、撤回、输入状态、通话、防截屏等）必须先按 `docs/architecture.md` 的扩展点落位，不要直接在 UI 中堆逻辑：

- 房间规则：`packages/domain/src/chat/Room.ts` 的 `RoomPolicy` / `ChatRoom`；动态房间设置使用 `RoomSettings.ts` 的 `RoomSettings`，控制消息使用 `RoomControl.ts` 的 `ChatControlMessage`，不要另起一套同步协议。
- 房间密码：`packages/domain/src/chat/RoomLock.ts` 的 `RoomLock`，`RoomConfigPort` / `RelayRoomConfigClient` 通过 `/api/relay` HTTP 随房间设置存取锁；`ChatSession` 负责读取锁、门控与校验密码；首页创建房间抽屉设置密码，聊天页不再提供加密入口。
- 消息类型与附件：`packages/domain/src/chat/ChatMessage.ts` 的 `MessageKind` / `MessageAttachment` / `parseChatPayload`。
- 成员与状态：`Participant` 与 `ChatTransportHandlers.onParticipantsChange` / 可选 `onTyping` / `onReadReceipt`。
- 错误：domain 的 `ChatErrorCode`；UI 文案只在 `packages/ui/src/chat/errorMessage.ts` 映射。
- 加密：domain 的 `MessageCipher` 端口；`WebCryptoMessageCipher` 已实现 AES-GCM + HKDF-SHA256（普通消息 AAD 为 `roomId`，控制消息 AAD 为 `${roomId}\0control`），由 `apps/*` 组合根同时注入 P2P 与中继传输。
- P2P/中继降级：`FallbackChatTransport` 组合 `TrysteroChatTransport` 与 `RelayChatTransport`；`/api/relay` 的 WebSocket 运行时与 Redis/内存 broker 在 `apps/web/server/relay.ts`。
- 保留策略与房间设置：`RoomSettings`（阅后即焚 5/10/15/20/100 秒、消息数量 3/5/10/20/100 条）在首页创建房间时选择并持久化到 `/api/relay`，`ChatSession.connect()` 通过 `RoomConfigPort.load()` 读取并应用；`read-receipt` 已读回执通过 `ChatTransport.sendControl` / `onControl` 的加密控制通道传输；`ChatSession` 统一处理消息过期定时器与 `maxMessages` 裁剪；阅后即焚仅在已读后计时——对方消息需由 UI 的 `useReadReceipts` 在页面可见、窗口聚焦且消息实际进入可视范围后调用 `markMessagesRead()` 标记已读并回执，己方消息收到回执后才已读，后台/失焦/不可见消息不设置 `expiresAt`；发送方消息仅在消息列表最后一条以单/双对钩展示发送/已读状态；对方会话结束（原有非自身成员全部消失，含被新成员直接替换）时，己方 `sending` / `sent` / `delivered` 的非系统消息无法再被阅读，会从状态移除并清理过期定时器，`read` / `failed` / `recalled` 与系统通知保留；`RoomPolicy.retention` 保留为静态兼容策略。
- 显示名与改名通知：显示名由组合根从 `sessionStorage` 的会话身份键加载（默认 4 位随机字符），用户在首页修改后经 `normalizeDisplayName` 校验（去首尾空白、非空、最长 64 字符）写回同一身份键（`clientId` 不变）；进入房间时作为传输层显示名。本端改名仍由 `ChatSession.updateDisplayName()` 追加“你已将名字改为 XXXX”，对端按 participant id 识别并追加“旧名字 改名为 新名字”，不产生误报的加入/离开通知。
- 通话、防截屏/录屏：后续新增独立端口，不要扩展 `ChatTransport`。

当前已实现两页结构（首页 `/` 与聊天页 `/room/<房间ID>`）、首页创建/加入房间抽屉与房间配置持久化、文本消息、发送/已读回执（单/双对钩）、系统通知（加入/离开、显示名与房间设置变更）、首页显示并修改名字、消息消失渐变动画、应用层端到端加密、房间密码（创建时设置，进入前输入密码门控）、房间人数限制（2–10）、P2P/中继自动降级；其他字段是扩展点，不代表功能已经完成。实现任何一项功能时，同步更新 `docs/architecture.md`、`docs/design.md`、`AGENTS.md` 与用户向说明（如涉及）。

## 8. 新增 workspace 的步骤

### 新增 package

1. 创建 `packages/<name>/package.json`，设置 `name`、`private`、`type: module`、`exports`、`scripts.typecheck`。
2. 创建 `packages/<name>/tsconfig.json`，继承 `../../tsconfig.base.json`。
3. 创建 `src/index.ts` 作为公共出口。
4. 在依赖方 `package.json` 中声明 `"@nihil/<name>": "*"`。
5. 执行 `npm install --ignore-scripts` 更新 workspace 链接与锁文件。
6. 更新 `docs/architecture.md`、`docs/development.md`、`AGENTS.md`；`README.md` 保持 3 行不变。

### 新增 app

1. 创建 `apps/<name>/package.json`，声明依赖与脚本。
2. 添加 `vite.config.ts`、`index.html`、`src/main.ts` 与根组件。
3. 作为组合根，只做平台启动与依赖装配。
4. 若端口不是 `3003`，需在文档中明确说明。
5. 更新 `docs/architecture.md`、`docs/development.md`、`AGENTS.md`；`README.md` 保持 3 行不变。

## 9. 验证清单

提交前至少执行：

```bash
npm run typecheck
npm run build
```

涉及界面或通信的改动，还应手动或使用浏览器自动化验证：

1. 打开 `http://localhost:3003/` 显示首页：顶部显示当前用户名字（首次为随机 4 位字符），下方为纵向单列大卡片“创建房间”“加入房间”；首页符合深色 Material 3 风格、无横向滚动。
2. 点击名字可编辑并保存；刷新后名字保持，`sessionStorage` 仅保留会话身份键 `nihil:session-identity:v1` 且 `clientId` 不变；`localStorage`、`IndexedDB`、Cookie 无新增数据。
3. 创建房间：点击“创建房间”打开抽屉，包含“加密密码（选填）”、“阅后即焚”（5/10/15/20/100 秒）、“显示消息数量”（3/5/10/20/100 条）两组 tabs 单选与“限制人数”可拖拽 step 滑块（2–10 人，默认 2），选中项有滑动高亮；点击“创建”后跳转到 `/room/<房间ID>`，配置保存到 `/api/relay`（哈希房间 ID）。
4. 加入房间：点击“加入房间”打开抽屉，包含房间 ID 输入框与“加入”按钮；输入合法房间 ID 后跳转到 `/room/<房间ID>`。
5. 聊天页不显示右上角菜单/状态/设置/加密面板；房间内只有自己且未锁定时隐藏输入框与发送按钮，显示水平居中、垂直居中偏上的房间信息（灰色小字显示阅后即焚/显示消息数量/加密状态与房间 ID），下方“复制房间 ID”按钮点击后可复制房间 ID 并短暂显示“已复制”；有其他人加入时房间信息隐藏并显示聊天记录；没有中心指示灯或“说点什么吧”等文案。
6. 两个页面使用同一 `/room/<房间ID>` 可以建立连接，双方显示“XXXX 加入了房间”系统通知，输入框与发送按钮通过 anime.js 高度折叠 + 淡入淡出 + 轻位移动画出现（约 `240ms`，无横向滚动、消息区不重叠），可以互相收发消息；系统通知水平居中、小号弱化文字、无气泡/边框；普通消息左右对齐。
7. 对方离开后，输入框与发送按钮播放退场动画（约 `180ms`，结束后节点移除）的同时显示“XXXX 离开了房间”；己方尚未被对方阅读的 `sending` / `sent` / `delivered` 非系统消息同时移除并播放退场动画，已读消息与系统通知保留；其他成员全部离开后输入框与发送按钮再次隐藏，消息区恢复安全区留白且滚动保持贴底。
8. 刷新后消息清空，显示名保持不变；连续刷新不会产生大量随机名字加入/离开通知（同名在 `8000ms` 内重新加入时撤销短暂出现的离开通知并抑制加入通知）。
9. 加密：在首页创建房间时设置密码，创建者跳转到聊天页后直接进入房间（密码只在内存中）；刷新页面或离开后重新进入必须重新输入密码。其他成员打开同一 `/room/<房间ID>` 时显示“该房间已加密，请输入房间密码”，在底部输入框提交正确密码前不广播加入、不能收发消息；错误密码显示“密码错误，请重试”，正确密码后显示“已就绪”。
10. 房间配置持久化：创建房间后刷新任意成员页面或所有成员离线后再进入，`GET /api/relay?room=<哈希房间ID>` 仍返回保存的 `settings`、`lock` 与 `maxParticipants`，聊天页继续应用阅后即焚、消息数量与人数上限。
10.1 人数限制：在首页创建房间时将“限制人数”设为 2；进入房间后另外两人打开同一 `/room/<房间ID>`，仅前一位能加入，第三位被拒绝并显示“房间人数已满”（P2P 与中继路径均如此）；同一成员刷新/改名不会占用额外名额。
11. 发送方消息状态对钩：A 发送文本消息成功后，仅消息列表最后一条显示小号半透明单对钩（`aria-label="已发送"`）；B 页面处于前台可见、窗口聚焦且消息进入消息区可视范围后，A 的最后一条消息变为双对钩（`aria-label="已读"`）；较早的消息、系统通知与对方消息不显示对钩；`sending` / `failed` 不显示对钩。
12. 后台/失焦不误判已读：B 标签页在后台或手机浏览器切到后台（`document.visibilityState === 'hidden'`、`document.hasFocus() === false`）时，A 发送消息后 B 可收到消息但 A 的最后一条消息保持单对钩，不发送回执；切回 B 标签页并看到消息后才变为双对钩。
13. 阅后即焚从已读后计时：开启阅后即焚后，若 B 在后台、失焦、暂停脚本或暂时断网，A 发送消息等待超过焚毁时长仍保持单对钩且不消失，B 本端也不开始计时；B 回到前台并实际看到消息后，A 的最后一条消息变为双对钩，随后双方各自从已读时刻起计时并在到期后自动消失；系统通知同样仅在页面活跃且可见时本地标记已读并在到期后隐藏；后台或不可见时不提前计时、不显示对钩、不发送回执。
14. 点击发送按钮（鼠标与触摸）均可发送消息，发送后 `document.activeElement` 仍为输入框 `#chat-message`，移动端软键盘不收起；Enter 发送与 Shift+Enter 换行正常。
15. 选择“显示消息数量”的某个条数后，已有消息立即裁剪，新消息仅保留最近 N 条。
16. 元素显示与隐藏（聊天页输入区、消息、错误文本、首页创建/加入抽屉与遮罩）均通过 anime.js 进入/退出动画完成，退出完成后才移除节点；输入区为高度折叠 + 淡入淡出 + 轻位移，主消息区内边距同步过渡；动效轻盈克制、类似 iOS，无强烈弹跳/旋转/闪烁；`prefers-reduced-motion` 下直接显示最终状态且功能正常。
17. 消息消失动画：阅后即焚到期、“最后 N 条”裁剪或对方离开导致己方未读消息被移除时，先保留节点播放 anime.js 退场动画（透明度 `1 → 0`、高度从实测值折叠到 `0`、轻微上移约 `4px`，约 `220ms`、`outQuad`，存在后续兄弟节点时用负 `marginBottom` 抵消列表 `row-gap`），动画完成后才从 DOM 移除；`prefers-reduced-motion` 下直接移除节点。
18. 错误状态只显示一行小号错误文字，不出现卡片或边框。
19. `GET http://localhost:3003/api/relay` 返回 `{"ok":true,"store":"memory"}`；`GET /api/relay?room=<哈希房间ID>` 返回 `{"locked":false,"settings":{...},"maxParticipants":2}` 或 `{"locked":true,"lock":{...},"settings":{...},"maxParticipants":2}`；`POST /api/relay` 接收 `{"action":"set-room-config","room":"...","settings":{"burnAfterReadMs":10000,"maxMessages":10},"lock":{"salt":"...","verifier":"..."},"maxParticipants":2}`（`lock` 可省略，`maxParticipants` 取值 2–10）并返回 `{"ok":true}`；超员时 WebSocket 返回 `{"type":"error","code":"room-full"}`。打开聊天页时会发起一次房间配置查询 GET，但不建立 WebSocket；P2P 正常时不应出现 `/api/relay` WebSocket 连接，只有 P2P 失败或 5000ms 宽限后仍无对端时才建立。
20. 阻断外部 `wss://`（不要阻断 localhost）后，两个页面在数秒内自动切换到 `/api/relay` WebSocket，仍显示加入/离开通知并可双向收发消息；抓包确认 WebSocket `message` 帧的 `payload` 是密文而不是聊天明文，且没有周期性 HTTP 轮询；房间设置与已读回执控制消息以 `c.` 前缀密文负载传输。
21. 生产/预览环境配置 Upstash Redis（`REDIS_URL`）后，`GET /api/relay` 返回 `{"ok":true,"store":"redis"}`；未配置 Redis 返回 503，P2P 仍可工作。模拟阻断公网信令时，Trystero 自身的 WebSocket 网络错误可忽略。
22. 内容保护（首页与聊天页全局）：页面文本与图片无法被鼠标拖选、双击或触摸长按选中；右键不弹出上下文菜单；Ctrl/Cmd+A/C/X 无效；将文本、图片、文件或链接拖入页面不会插入输入框、打开文件或跳转；页面不可缩放（双指缩放、Ctrl/Cmd+滚轮、Ctrl/Cmd+`+/-/0`、Safari gesture 均被阻止）；输入框仍可正常输入、移动光标、粘贴与发送。
23. 控制台没有应用错误；移动端 390px、320px 宽度无横向滚动；界面符合 `docs/design.md`：全局深色、首页入口卡片与抽屉正常、聊天页无卡片/菜单/多余元素。


## 10. Git 提交与推送规则

- 未经用户明确批准，禁止自动执行 `git push`（或任何向远端推送的操作）；默认只在本地修改与提交，等待用户明确指示后再推送。
- 文档与代码必须在同一变更中更新。提交前检查：

- 改了目录、workspace、脚本、端口、依赖：更新 `docs/development.md`、`AGENTS.md`。
- 改了分层、包职责、数据流、传输协议、隐私策略：更新 `docs/architecture.md`、`docs/development.md`、`AGENTS.md`。
- 改了中继协议、降级策略、Vercel 配置或 Redis 环境变量：更新本文档、`docs/architecture.md`、`AGENTS.md`。
- 改了布局、颜色、组件、动效、交互：更新 `docs/design.md`、`AGENTS.md`。
- 新增文档：更新 `docs/README.md` 索引。

如果发现实现与文档不一致，优先在同一变更中修正，不要让文档继续过期。

## 11. Vercel 部署与 `/api/relay`

Web 端部署到 Vercel 时，P2P 继续通过 Trystero 工作；P2P 不可用则自动切换到同域 `/api/relay` WebSocket。

部署配置（已提交在根目录）：

- 根 `vercel.json` 与 `apps/web/vercel.json`：`buildCommand` 为 `npm run build`，`outputDirectory` 为 `dist`，`api/relay.ts` 为 Node.js Function（`maxDuration` 300s），并配置 `rewrites` 将 `/room/(.*)` 重写到 `/index.html` 以支持前端路径路由。
- Function 入口：根目录 `api/relay.ts`（Vercel Root Directory 为仓库根目录）与 `apps/web/api/relay.ts`（Root Directory 为 `apps/web`），均转发到 `apps/web/server/relay-entry.ts`；该入口用 `@vercel/functions` 的 `upgradeWebSocket` 升级连接，并复用 `apps/web/server/relay.ts` 的运行时。`apps/web/vercel.json` 为 `apps/web` 根目录提供同样的构建输出与 Function 配置。
- 本地开发/预览不需要 Vercel CLI：Vite 的 `nihil-relay` 插件会挂载 `/api/relay` 的 HTTP 与 WebSocket Upgrade 处理，使用进程内存 broker；Vite 默认的 SPA 回退会为 `/room/<房间ID>` 返回 `index.html`。

生产/预览环境配置 Upstash Redis：

```bash
REDIS_URL=rediss://...
```

- Vercel Marketplace 安装 **Upstash for Redis** 后会自动注入 `REDIS_URL`（同时提供 `KV_REST_API_*` 等变量）；WebSocket 中继使用 `REDIS_URL` 做成员状态与跨实例 Pub/Sub。
- Vercel 项目根目录可以设为仓库根目录或 `apps/web`：前者使用根 `vercel.json` 与 `api/relay.ts`，后者使用 `apps/web/vercel.json` 与 `apps/web/api/relay.ts`；两种方式都会输出 `dist` 并提供同域 `/api/relay`。
- 在 Vercel 项目的 Environment Variables 中为 Production 与 Preview 配置 `REDIS_URL`；修改后重新部署。
- 生产/预览环境未配置 `REDIS_URL` 时，`/api/relay` 返回 503；P2P 仍可工作，但无法降级。
- 健康检查：`GET https://<domain>/api/relay`，正常返回 `{"ok":true,"store":"redis"}`。
- 客户端协议：WebSocket 连接 `wss://<domain>/api/relay`，发送 `join` / `rename` / `message` / `heartbeat` / `leave` 帧，接收 `presence` / `message` / `error` 帧；`rename` 用于用户修改显示名后更新连接记录并广播 `presence`；房间设置、已读回执等控制消息复用 `message` 帧，`payload` 为 `c.` 前缀的密文字符串，服务端保持不透明转发；`join` 时服务端按房间 `maxParticipants` 校验唯一 clientId 数量，超限返回 `error` 帧 `room-full`；`GET /api/relay`（无参数）为健康检查，`GET /api/relay?room=<哈希房间ID>` 返回 `{ locked, lock?, settings?, maxParticipants? }`，`POST /api/relay` 接收 `set-room-config` 保存房间设置、可选房间锁与人数上限；支持 CORS `*`。
- 中继只临时保存哈希后的房间 ID、随机客户端 ID、显示名（默认 4 位，可在设置中自定义）、时间戳与在线状态；密文仅通过 Redis Pub/Sub 实时转发，不保存聊天历史。客户端使用 `sessionStorage` 中同一会话的客户端 ID 与显示名，刷新后同一客户端 ID 直接覆盖旧记录，避免中继残留重复成员。
- 中继同时以哈希后的房间 ID 保存房间设置与房间锁（salt + PBKDF2 verifier，TTL 24h），不含明文密码；`/api/relay` 是公开 WebSocket 端点，没有账号体系；Vercel 与 Upstash 可见客户端 IP 与请求元数据。不要对外宣称“完全匿名”或“任何网络环境都能连接”。
- 生产环境必须使用 HTTPS（Web Crypto、WebRTC 与 WSS 需要安全上下文）。

本地降级验证：

1. 启动 `npm run dev`，在首页创建房间或加入同一 `/room/<房间ID>` 链接。
2. 仅阻断外部 `wss://` 信令连接（保留 localhost 的 HTTP/WS）；等待中继切换。
3. 确认双方出现加入/离开系统通知、可以双向发送消息；Network 中 `/api/relay` 是 WebSocket，`message` 帧的 `payload` 已是密文，且没有周期性 HTTP 请求。
4. 确认 `GET /api/relay` 健康检查正常，页面刷新后消息清空、显示名不变，且浏览器存储仅新增会话身份键。
