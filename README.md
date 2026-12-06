<!--
@created 2026-11-03
@description 说明 DSQuick 桌面应用与 Chrome 扩展的使用和构建方式
@author yunhungo
-->
# DSQuick

DSQuick 是支持 macOS、Linux、Windows 和 Chrome 的 AI 网页启动器，提供独立的 DeepSeek 和豆包官网入口。桌面 App 和 Chrome 扩展都可以添加自己的 API 聊天。

桌面端在「服务」菜单中直接切换或打开设置。macOS 上按 Ctrl+M 会高亮上一次打开的服务，松开 Ctrl 即切换。按住 Ctrl 再按 M，会从高亮项沿列表顺序继续选择。选择器也支持 Enter 确认、Esc 取消。可在设置中修改组合键和下次启动时的默认服务。切换或退出时会在本机记住各服务最后的对话链接，可用 Command/Ctrl+R 刷新当前网页。如果某个官网要求完整浏览器环境，可从「服务」菜单在默认浏览器中打开。

macOS 11 及以上支持按住 Command（⌘）点击官网外链、工作台 Markdown 链接和搜索引用，向默认浏览器请求后台打开。普通点击会切换到浏览器。Chrome 158 及以上已有浏览窗口时使用后台标签。浏览器首次启动或需要新建窗口时，仍可能自行切到前台。

在桌面 App 打开「服务 → 服务设置… → 添加聊天」，填写 API 地址和 Key，获取模型或手动填写模型 ID。保存后可从列表点「打开」，也可通过「服务」菜单和快捷选择器切换。每个聊天可以单独编辑、排序和设为默认。桌面 App 和 Chrome 扩展分别在本机保存凭据和会话。

启用磨砂时，桌面端豆包对话区和停靠侧栏透出系统背景。输入框、登录弹窗和浮动侧栏沿用官网样式。

## 网页运行演示

在 Chrome 的 [MDN JavaScript 文档](https://developer.mozilla.org/zh-CN/docs/Web/JavaScript)上实录：拖动悬浮面板、选择段落生成 TXT 附件，再由 DeepSeek 给出回复。

https://github.com/user-attachments/assets/18e05584-a51e-4680-83d6-9675772613c5

[下载演示视频（MP4，35 秒）](docs/media/dsquick-web-demo.mp4)

## 构建和运行

需要 Node.js 20.19+（20.x）或 22.12+，Rust 工具链固定为 1.90.0。macOS 需要 Xcode 命令行工具；Linux 需要 GTK 3、WebKitGTK 4.1 与相应构建工具；Windows 需要 WebView2 和 Rust/MSVC 工具链。

```sh
npm ci
npm run tauri dev
npm test
npm run tauri build -- --bundles app
```

macOS 成果为 `src-tauri/target/release/bundle/macos/DSQuick.app`。其他系统运行 `npm run tauri build`，在 `src-tauri/target/release/bundle/` 获取对应安装包。桌面库仅生成 `rlib`，不生成移动端库。

桌面版也支持 Google AI Mode、Gemini、千问、Qwen 和 ChatGPT 官网入口。在「服务设置」中，点击快捷键可在原位置录入，检测通过后自动保存。按 Esc 或点击别处可退出录入，录入框右侧的 ⋯ 提供手动选择。点击快捷键右侧的 × 可取消绑定。macOS 的设置窗口使用原生背景模糊，默认用 Ctrl+M 切换服务。Command+Space 可用时，按一次唤回主窗口，再按一次隐藏。Command+W 隐藏主窗口，Command+Q 退出 App。

macOS 隐藏原生标题栏与交通灯，顶部空白可拖动；按钮和输入控件优先接收点击。整个窗口采用 20px 圆角，最小尺寸为 420 × 480。窗口大小和位置自动保存。

## 输入法兼容

macOS 通过公开的 `WKWebViewConfiguration.applicationNameForUserAgent` 追加 `DSQuick/<版本> Safari` 兼容标识，保留 WebKit 自动生成的系统和引擎信息，启用官网的已有兼容分支。微信输入法实测会在 `compositionend` 后 13ms 发出 `Enter / keyCode 229 / isComposing=false`，超过官网 10ms 的组词状态保留时间。因此适配器在允许的站点、macOS WebKit 编辑区内，仅阻止 `Enter + 229` 进入网页快捷键处理；不取消原生输入法默认动作，不拦截普通 Enter，不依赖计时器或组词状态。更新时用真实微信输入法检查回车确认英文、空格确认中文、正常回车发送及 Shift+回车换行。

## 磨砂和网站适配

原生窗口负责桌面背景模糊、透明、圆角和快捷键；网站适配器仅负责网页表面。macOS 使用原生 `NSVisualEffectView` 模糊窗口背后的画面，网页根背景仅叠加一次随官网主题变化的中性蒙层（浅色白色 42%，深色黑色 68%），避免反差很大的桌面背景吞没文字；保留原生高斯模糊。`src-tauri/src/macos_glass.rs` 只在自身材质层中识别到背景模糊后，清除额外染色与饱和度增强；层级或滤镜无法识别时保留系统材质。内部图层不是公开稳定合同，系统升级后可能退回带调色的毛玻璃。不会修改 WebKit 图层，也不硬链接非公开窗口接口。输入框、代码卡片及页脚仍保留阅读所需的表面与阴影。Windows 使用 Mica/Acrylic，Linux 由桌面合成器提供模糊。GNOME 等没有窗口背景模糊能力的合成器只能显示透明效果。

适配代码集中在 `src-tauri/scripts/glass.js`：

- `POLICY` 维护版本、扫描上限、语义保护范围和交互范围，不依赖官网散列类名。
- `classifySurface` 是纯分类函数，仅允许识别出的浅层布局背景和页头/页脚表面；尺寸本身不构成修改依据。
- 消息、代码、输入、圆角卡片、对话框和抽屉保留官网表面。代码卡片从外层裁剪，避免下方露出直角背景。
- 输入框外围按位置、尺寸识别空渐变装饰（普通元素或伪元素），清除外围渐变和模糊涂层，保留圆角输入卡片本身的背景与阴影；识别范围随视口及输入框高度变化，不依赖散列类名，不删除节点或改变点击与布局。底部输入区容器保持透明，避免与全窗口主题蒙层叠加成矩形深色块；窗口原生模糊继续保留。
- 未知结构或颜色保留官网样式；异常时撤销本轮表面标记，不强行透明化。
- 滚轮和触控板事件不拦截、不自行插值；滚动及惯性阶段延后布局适配，静止 160ms 后再合并刷新。只关注已识别布局节点的属性变化，避免消息控件状态触发整轮扫描。macOS 14+ 显式关闭 WebView 后台任务节流，隐藏时仍可继续处理网页任务。
- 扫描有深度、节点数与时间合并限制；不遍历整段聊天内容。自身标记不会反复触发观察器，页面离开时清理监听与定时器，并兼容浏览器往返缓存。

脚本作为 `scripts/glass.js` 应用资源分发，正式版启动时读取随包副本；开发模式读取项目源文件。只改网页适配时，在已有原生构建后执行：

```sh
npm run test:adapter
npm run tauri bundle -- --bundles app
```

重新打包会使用当前脚本，无需重新链接原生程序。修改 Rust、依赖、权限或窗口配置后仍需完整构建。不要直接修改已签名应用包里的资源。

官网 DOM 并非公开接口，不能保证未来任意版本自动兼容。更新适配器时先跑契约测试，再实看宽/窄窗口、长短用户消息、代码卡片、输入框、侧栏、对话框和深浅主题；未知布局优先保留可用性。

Gemini 从「服务」菜单在顶层 WebView 打开。顶部空白可拖动，点击控件和操作弹层仍由网页处理。开启磨砂时，只按 Gemini 自己的深浅配色调整 `body` 底色，保留输入框、消息、侧栏和弹层的官网样式。关闭磨砂或启用减少透明度后恢复官网底色。

## 本机配置与登录状态

首次启动从 `src-tauri/launcher.json` 创建本机配置。macOS 位于 `~/Library/Application Support/app.deepseekglass.launcher/launcher.json`；Linux 位于 `~/.config/app.deepseekglass.launcher/launcher.json`；Windows 位于对应应用配置目录。也可用 `DEEPSEEK_GLASS_CONFIG` 指定本机配置文件，修改后重启。

配置支持 `chatUrl`（HTTPS）、`allowedHosts` 和 `glass.enabled`。仅允许主机上运行适配脚本。旧版透明度和覆盖阈值字段仍可读取以兼容旧文件，但保守适配器不再用这些值识别消息或逐层叠加底色。

WebView 明确关闭无痕模式，使用系统持久化网站数据存储。Cookie、Local Storage 与登录状态由 WebKit/WebView 在本机管理，不导出到源码或配置。保留原应用标识 `app.deepseekglass.launcher`，改名不会主动隔离原有登录数据；会话期限、退出登录和远端撤销仍由 DeepSeek 控制。窗口状态与本机配置、网站数据都不应进入 Git。

服务目录中的受支持官网仅获主窗口拖动权限。登录弹窗允许在 WebView 内完成，文件拖放交给官网上传控件。

Gemini 的 Google 登录链接和弹窗留在 WebView，其他站外链接由默认浏览器打开。恢复范围为 Gemini 的 `/app`、`/app/<对话 ID>` 及带 `/u/<账号序号>` 的对应路径，查询参数和片段一律丢弃。Google 可能拒绝在嵌入式浏览器中完成某些账号验证，遇到此类限制可以从「服务」菜单用默认浏览器打开 Gemini。[Google 账号的受支持浏览器](https://support.google.com/accounts/answer/7675428?hl=zh-Hans)

## 图标

正式源图为 `src-tauri/icons/source.png`，是按用户参考生成的蓝发 Q 版头像，不代表 DeepSeek 官方应用。运行 `python3 -B scripts/render-icon.py` 根据源图重新生成平台图标；仅保留当前目标需要的正式资源，清理未使用的生成目录。

`.myself/` 用于被忽略的本机任务文件；不提交临时截图、测试报告、凭据或构建包。正式应用与可复用构建缓存保留在现有工具输出目录。

## macOS 正式安装包

完成原生 release 构建后运行 `npm run package:mac`：先打包当前网页资源，再补全 APP 签名、生成包含应用与 Applications 入口的 DMG，并只读挂载验证签名和适配器内容。默认使用本机 ad-hoc 签名；如配置 `APPLE_SIGNING_IDENTITY` 则沿用该身份。此流程不代表完成 Apple 公证。临时安装目录与挂载自动清理，正式 APP 和 DMG 留在既有 bundle 输出目录。

## Chrome 扩展（预览版）

```sh
npm ci
npm run build:extension
```

在 `chrome://extensions` 开启开发者模式，选择「加载已解压的扩展程序」，加载 `extension/dist`。每次本地构建后，在扩展管理页点 DSQuick 的「重新加载」，再刷新使用面板的网页。图标与网页适配器来自桌面应用的现有资源；扩展构建不修改桌面 APP 或其登录数据。

Command+Shift+D（Windows/Linux 为 Ctrl+Shift+D）按已保存模式唤起当前 Tab 的 DSQuick。悬浮模式下，快捷键切换聊天的展开和收起。默认悬浮并贴齐网页可视区左侧、顶部和底部，宽度 460px，窄窗口自动缩小；标题栏空白处可拖动，右下角可缩放，双击标题栏空白处恢复默认尺寸和位置；模式、外观和悬浮位置尺寸在本机保存。默认点击网页会收起聊天。点击标题栏的图钉可固定当前悬浮窗，这时点击网页仍保持展开。再次点击图钉即可取消固定。选择网页元素时浮窗暂时隐藏，结束后恢复。点击标题栏的关闭按钮可关闭浮窗。固定侧栏使用 Chrome 原生布局。浏览器工具栏中的 DSQuick 图标打开扩展设置、聊天和采集入口，悬浮面板和固定侧栏都在左上角提供服务菜单。快捷键冲突可在 `chrome://extensions/shortcuts` 调整。浏览器内部页等无法注入的页面不采集。每个来源 Tab 使用独立面板页面与对话，关闭来源 Tab 会清理对应路由记录；来源页面导航不自动采集，选择状态在 pagehide 清理。同一 Tab 通过官网路由恢复当前对话，不复制聊天正文。

工具栏的选取按钮进入实时 hover 高亮，点击采集当前元素及其子内容，Esc 取消；整页按钮优先读取 main/article 正文，再回退 body。提取标题、链接、列表、表格行、代码、可访问名称及图片描述，跳过隐藏节点、输入控件、可编辑区域和脚本。开放 Shadow DOM 可读取，跨域 iframe、封闭 Shadow DOM 与未加载的虚拟列表会缺失；这是 DOM 语义提取，不冒充浏览器原生 AX 全树，也未使用 ChatGPT 私有实现。提取限制 12,000 节点、60 层及约 180,000 字符，并在截断时标注。

DeepSeek 和豆包通过官网文件控件接收网页附件。文本保存为 TXT，单独选中的图片保存为当前可见区域的 PNG。整页中的图片以描述和链接包含在 TXT 中。上传进度以官网附件状态为准，消息由用户发送。官网控件无法识别时，重新点击采集按钮可重试当前附件。待传附件保存在面板内存中，刷新或关闭后清除。

对话页面实例按来源 Tab 分离。悬浮 iframe 的官网登录存储可能被来源站点分区，登录共享通过下述受限会话适配完成；不读取、导出或复制 Cookie，也不与桌面 WebKit 会话同步。验证码及官网限制仍可能要求重新登录。

为显示嵌入官网，扩展对本扩展发起的 `chat.deepseek.com` 子框架文档移除 CSP 与 X-Frame-Options 响应头；官网自己发起的登录跳转与刷新则限定在已打开面板的 Tab 和无关联 Tab 的侧栏上下文中。规则仅匹配官网 HTTPS 子框架，不匹配主文档或其他目标站点。规则安装串行且幂等，面板导航前等待安装完成，来源 Tab 关闭时清理对应范围。此范围内的网站 CSP 保护因此不再完整，正式上架前需再次审核；扩展自身保持严格 CSP，不执行远程扩展代码。使用 activeTab 读取来源网页，仅在用户开启官网链接恢复时申请对应官网域名权限。整页提取不申请 debugger 权限，也不建立调试连接。

悬浮外层通过 CSS `backdrop-filter: blur(24px)` 模糊后方网页，固定侧栏采用浏览器背景；不能产生桌面高斯模糊；网页嵌入层的跨框架合成与原生 macOS 背景模糊不同，不保证能透过官网页面看到后方网页。工具栏外观下拉菜单列出跟随系统、浅色、深色并勾选当前项，官网主题由官网设置管理。当前仍需 Chrome 内实测登录、侧栏、文件上传及不同站点，不能仅据构建通过视为正式可用版本。

### 悬浮面板登录共享

网页内悬浮的 DeepSeek Local Storage 经跨 Tab 顺序检测确认会被来源站点隔离。用户启用的登录共享仅适配官网 `userToken` 存储项：已登录的官网标签或获准的扩展面板可提供登录数据，扩展仅通过 `chrome.storage.session` 在本次浏览器会话内存中暂存，向同源 DeepSeek 面板补齐缺失项。既有不同登录数据保留，聊天、草稿、附件和其他存储项均不转移。不输出凭据到日志、诊断或扩展设置，不使用 `chrome.storage.local` 保存凭据，也不发给来源网页。退出或失效清除相应会话缓存；没有有效共享凭据时仍需正常登录。

DeepSeek 面板会显示加载状态，官网聊天就绪后自动添加待传的网页附件。补齐登录时仅重新加载官网 iframe，恢复原先打开的会话。缺少可用登录时显示官网登录页。非空编辑草稿优先保留，且每个共享会话版本仅尝试补齐一次。官网更改存储键或结构时会停止共享。该登录适配仍须在实际 Chrome 登录会话内验证。

### 切换聊天服务

从面板左上角选择服务，也可用 Ctrl+M 在当前悬浮窗或侧栏中央选择服务。第一次按 M 高亮上一次打开的服务，按住 Ctrl 再按 M 沿列表顺序继续选择，松开 Ctrl 确认。DeepSeek 和豆包直接加载在悬浮窗或固定侧栏中。豆包工具栏提供官网入口，遇到登录或加载问题时可以从这里打开顶层官网。DeepSeek、豆包和自定义 API 聊天都支持添加网页内容。Chrome 会为豆包附件读取请求豆包聊天页的站点访问权限。

豆包官网按钮按来源网页复用独立标签页。开启扩展设置中的官网链接恢复后，关闭豆包标签页也可恢复其最近会话链接。

Gemini 官网仅在桌面版提供。2026-12-05 用 Chrome 158 测试，`gemini.google.com/app` 顶层返回 `200` 和 `X-Frame-Options: DENY`，嵌套悬浮窗和 Chrome 原生侧栏都因该响应头报 `ERR_BLOCKED_BY_RESPONSE`。官网「登录」以顶层方式前往 `accounts.google.com/ServiceLogin`，随后进入 `/v3/signin/identifier`。顶层登录页也返回 `X-Frame-Options: DENY`，在测试扩展的子框架中请求 `ServiceLogin` 则收到 `401`。这两个顶层页面的 CSP 均未发现 `frame-ancestors`，实际拒绝由 `X-Frame-Options` 触发。

Gemini 的访客响应设置了 `Secure; HttpOnly; SameSite=None` 的 `NID` 和 `COMPASS`。Google 登录页设置了 `Secure; HttpOnly` 的 `__Host-GAPS`，本次响应未显式声明 `SameSite`。这些响应不足以证明账号会话能在不同嵌入上下文共享。悬浮窗和侧栏还受 Chrome 的存储分区、第三方 Cookie 策略与站点授权条件约束。顶层官网的附件菜单会显示原生文件控件，嵌入被拒后扩展无法访问其 DOM 或组织登录后的附件流程。因此扩展保留 DeepSeek、豆包官网入口，Gemini API 仍可通过独立工作台使用。[Chrome 扩展的 Cookie 与存储机制](https://developer.chrome.com/docs/extensions/develop/concepts/storage-and-cookies) · [Gemini 官网附件说明](https://support.google.com/gemini/answer/14903178)

### 聊天工作台

在扩展「设置 → 聊天入口」点击「添加聊天」。选择接口协议后，填写服务的 API Base URL 和 API Key。支持 OpenAI Chat Completions、OpenAI Responses、Anthropic Messages 和 Gemini API，也可使用 DeepSeek、火山方舟预设。地址支持 HTTPS 和本机 `http://localhost`、`http://127.0.0.1`。无鉴权的 Chat Completions 服务可留空 Key。可以从服务获取模型，也可以直接输入模型或方舟接入点 ID。聊天入口显示所选模型，图标默认使用 DSQuick，支持上传 PNG、JPG 或 WebP（最大 5 MB）。保存后可在同一行点击「编辑」。旧版已保存的 Key 会迁移为聊天入口。

自定义 API 聊天内，macOS 按住 Command+Shift，每按一次 L 高亮下一条历史会话，松开修饰键或点击会话即可切换。当前会话排在列表首位，Esc 取消。Command+J 新建会话。Windows 对应 Ctrl+L 和 Ctrl+J；Chrome 优先处理保留组合键时，可以点击「会话」打开列表或新建对话。

支持联网搜索的 API 聊天默认开启自动搜索，输入框的地球图标可以关闭并保存本会话的选择。接口明确拒绝搜索参数时，本轮自动改用普通聊天并提示。鉴权、配额、网络或流式传输错误按原错误处理。它使用已配置地址和 Key，支持 OpenAI Responses、支持 `web_search_options` 的 Chat Completions 模型或中转，以及已开通网页搜索的 Anthropic Messages。服务返回的引用可点击，重新打开会话后也可查看。标题栏的准星选择网页元素，引号允许模型申请读取选中的文字。

自定义聊天与 DeepSeek、豆包共用面板左上角菜单和 Ctrl+M 选择器。悬浮模式下，API 聊天的半透明底色会显示后方网页的模糊效果。设置列表支持拖拽排序，也可聚焦手柄后按 ↑ / ↓。每个入口使用自己的 Key 和会话记录，Key 保存在本机扩展数据库。首次获取模型或保存时，Chrome 会按所填地址请求访问权限。工具栏的打开图标可在独立标签页中继续使用该聊天入口。

输入框下方可以切换模型和所支持的思考级别。聊天默认只使用对话内容。需要分析网页文字时，在来源网页选中文字，切到「快速回答」，在标题栏开启「网页选区」，再发送问题。每次读取都需要用户确认，来源网页发生导航后需从该网页重新打开工作台。[DeepSeek 思考级别](https://api-docs.deepseek.com/guides/thinking_mode/) · [火山方舟深度思考](https://docs.volcengine.com/docs/ark/deep-thinking?lang=zh)

界面使用 assistant-ui 的会话列表、消息、Markdown 和输入组件。Vercel AI SDK 6 负责流式回复及工具审批。会话列表与输入区参考 DeepSeek 官方开源客户端，浏览器本地数据由扩展存储。独立的 AI Elements 组件库正在迁入 shadcn/ui，DeepSeek 开源客户端的整套实现与其自有模型工具相连。这里的网页权限由 Chrome `activeTab` 提供。[assistant-ui](https://www.assistant-ui.com/docs/primitives/composer) · [DeepSeek 开源客户端](https://github.com/deepseek-ai/chat-demo) · [AI Elements](https://elements.ai-sdk.dev/components/prompt-input) · [Chrome activeTab](https://developer.chrome.com/docs/extensions/develop/concepts/activeTab)

### 扩展快捷键

`chrome://extensions/shortcuts` 中可配置四个命令：

- **唤起 DSQuick**：macOS 建议 Command+Shift+D，其他平台建议 Ctrl+Shift+D；悬浮时切换显示/隐藏，固定时打开当前 Tab 的侧栏。
- **循环选择聊天服务**：默认按住 Ctrl，按 M 循环选择，松开 Ctrl 打开所选服务。选择器也支持 Enter 确认、Esc 取消。
- **局部选择网页元素并添加附件**：进入 hover 高亮选择，点击采集，Esc 取消。
- **提取整页内容并添加文本附件**：提取网页正文，生成 UUID 命名的 TXT，不是截图。

后两个命令默认不分配组合键，避免占用浏览器或其他扩展的快捷键。Chrome 可能因已有冲突而不注册建议的唤起组合键，页面显示「未设置」时可手动指定。Chrome 自带的「激活该扩展程序」打开设置弹出页，与唤起面板是不同入口。快捷键与弹出页共用面板唤起和采集队列，首次未打开面板时也会先唤起再采集，不自动发送消息。

### 网页上下文提取

用户已有正文选区时，“选择元素”和“添加整页”优先将选中文字原样作为 TXT 内容，不添加整页文字或元信息。输入控件与可编辑草稿中的选区不读取。无选区时，选择元素使用本地高亮；整页通过 DOM 语义结构提取当前已加载的正文、标题、链接、列表、表格和代码。此路径不连接 Chrome 调试器，因此不会因提取而触发浏览器调试提示。

提取仅在用户触发后运行，不读取输入值或可编辑草稿，不执行远程扩展代码，不调用私有接口。当前覆盖主文档已加载的 DOM 内容，不保证读取跨域框架、尚未加载的虚拟内容、Canvas 或图片中文字。

参考：OpenAI 的公开浏览器扩展文档说明网页、选区及截图能力，但没有公开内部提取算法，因此该实现仅对齐公开能力方向，不声称等同其内部实现。


### 默认悬浮布局与官网提醒

默认高度跟随实际可视区域，浏览器窗口或可视区变化时继续贴齐底部。只有拖动或操作缩放角才保存为自定义尺寸；旧版未标记的矩形记录会迁移为新默认布局。双击标题栏空白处可随时恢复默认。

内嵌官网的“请检查浏览器插件”卡片，在用户主动点击一次“知道了”后记录确认状态，后续面板遇到相同提醒会复用确认。仅存储一个布尔偏好，不记录提醒或聊天内容。匹配范围限定为这一明确提醒，正常官网登录页与其他错误提示保持官网行为；如果实际请求仍被其他扩展拦截，需要按具体网络失败排查。

## 许可证

本项目采用 [MIT 许可证](LICENSE)。DeepSeek 网站、服务及其商标的权利归相应权利人所有。
