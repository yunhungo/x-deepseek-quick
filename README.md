<!--
@created 2026-11-03
@description 说明 DSQuick 的安装、使用、开发与发布方式
@author yunhungo
-->
# DSQuick

DSQuick 是面向 Chrome 和桌面的 AI 聊天工具。Chrome 扩展可在当前网页旁打开 DeepSeek、豆包或自己的 API 聊天。桌面应用通过独立窗口打开官网，也提供同一套 API 聊天工作台。

[Chrome 应用商店](https://chromewebstore.google.com/detail/dsquick/hlkmfhppbioekgogacneaefppejlhjgl) · [桌面版 Releases](https://github.com/yunhungo/x-deepseek-quick/releases) · [反馈问题](https://github.com/yunhungo/x-deepseek-quick/issues)

## 安装

| 平台 | 安装方式 |
| --- | --- |
| Chrome 116 及以上 | 在 Chrome 应用商店安装 DSQuick。也可按下方说明从源码加载扩展。 |
| macOS（Apple Silicon、Intel） | 从 GitHub Releases 下载对应架构的 `.dmg`，打开后将 DSQuick 拖到「应用程序」。 |
| Windows x64 | 从 GitHub Releases 下载并运行 `.exe` 安装程序。 |
| Debian / Ubuntu x64 | 从 GitHub Releases 下载 `.deb`，使用系统软件包管理器安装。 |

桌面包可用时会列在 Release 的 **Assets** 下。首个桌面 Release 发布前可从源码构建。CI 中的 macOS 安装包使用临时签名，未经过 Apple 公证。Windows 安装包未使用发布证书签名。

## 快速开始

### Chrome 扩展

1. 点击工具栏的 DSQuick 图标，打开悬浮聊天或 Chrome 固定侧栏。也可使用 macOS 的 ⌘⇧D 或其他平台的 Ctrl+Shift+D。
2. 从面板左上角切换 DeepSeek、豆包或自定义 API 聊天。悬浮窗可拖动、缩放和固定，双击标题栏空白处恢复默认布局。
3. 用面板工具栏选择网页元素或提取整页正文，确认附件后再发送。已有正文选区时优先使用选中文字。单独选中的图片可作为 PNG 添加。
4. 在 `chrome://extensions/shortcuts` 调整唤起、切换服务和网页采集快捷键。

### 桌面应用

在「服务」菜单打开 DeepSeek、豆包、Gemini、Google AI Mode、千问、Qwen 或 ChatGPT。macOS 可按住 Ctrl，再按 M 循环选择服务，松开 Ctrl 确认。在「服务设置」中可以更改快捷键和默认服务。

### 自定义 API 聊天

在扩展设置的「聊天入口」或桌面端的「服务设置」中点「添加聊天」。选择接口，填写 API Base URL 和所需的 API Key，然后获取模型列表或手动输入模型 ID。可使用 DeepSeek、OpenAI Chat Completions、OpenAI Responses、Anthropic Messages、Gemini API 和火山方舟。

工作台支持本地会话、模型切换、思考档位和流式 Markdown。兼容的接口可显示联网搜索过程与可点击的引用。生成速度面板显示首字延迟、均速和速度曲线。设置模型单价后，可以查看单次请求和整场会话的 Token 用量与人民币费用估算。实际费用以服务商账单为准。

## 演示

在 MDN 页面中拖动悬浮面板，选取一段网页内容作为附件，再向 DeepSeek 提问。

https://github.com/user-attachments/assets/18e05584-a51e-4680-83d6-9675772613c5

[下载演示视频（MP4，约 35 秒）](docs/media/dsquick-web-demo.mp4)

## 本机数据和权限

自定义 API 的 Key 和会话存储在本机，请求直接发往配置的接口。桌面应用和 Chrome 扩展各自保存数据。扩展在用户触发网页采集时读取当前页面，并在需要调用自定义服务时请求对应的站点权限。网页内容会在用户发送消息后传给所选服务。

官网登录由对应服务处理。若服务要求完整浏览器环境，可以从 DSQuick 打开官网。窗口适配、登录共享、网页采集边界和故障排查见 [实现说明](docs/implementation.md)。

## 开发

需要 Node.js 20.19+（20.x）或 22.12+。桌面构建另外需要 Rust 1.90.0 与对应的系统工具。macOS 使用 Xcode 命令行工具，Linux 需要 GTK 3 和 WebKitGTK 4.1，Windows 需要 MSVC 与 WebView2。[Tauri 环境要求](https://v2.tauri.app/start/prerequisites/)

```sh
npm ci
npm test
```

启动桌面开发环境：

```sh
npm run tauri dev
```

构建 Chrome 扩展：

```sh
npm run build:extension
```

在 `chrome://extensions` 开启开发者模式，选择「加载已解压的扩展程序」，打开 `extension/dist`。修改后重新构建，在扩展管理页重新加载 DSQuick，再刷新使用面板的网页。

| 路径 | 职责 |
| --- | --- |
| [extension/](extension/) | Chrome 扩展入口、悬浮面板和 API 工作台。 |
| [src/](src/) | 桌面前端和 Tauri 桥接。 |
| [src-tauri/](src-tauri/) | 原生窗口、快捷键、网站适配与安装包配置。 |
| [shared/](shared/) | 桌面与扩展共用的服务目录和 UI 逻辑。 |
| [scripts/](scripts/) | 构建、打包和自动化测试。 |

## 发布流程

[CI and Release](.github/workflows/release.yml) 在面向 `main` 的 PR 和推送上执行测试、构建前端与扩展，并生成可下载的扩展 ZIP。推送与桌面版本匹配的 `vX.Y.Z` 标签时，CI 还会构建 macOS（Apple Silicon、Intel）、Windows x64 和 Linux x64 的安装包。构建通过后，工作流生成 SHA-256 校验文件，并将安装包、扩展 ZIP 和校验文件附到同一个 GitHub Release 草稿。

1. 更新桌面版本时，同步修改 `src-tauri/tauri.conf.json`、Rust 清单及锁文件、npm 清单及锁文件。需要发布扩展新版本时，递增 `extension/manifest.json` 的版本。
2. 在通过 CI 的提交上创建并推送对应桌面版本的标签，再检查 GitHub Release 草稿中的产物和发布说明。
3. 验证后发布 Release。Chrome 应用商店使用同一个扩展 ZIP，在开发者后台上传 ZIP、更新截图并提交审核。

本地重建商店 ZIP 需要 Python 3.9 或以上：

```sh
npm run build:extension
python3 scripts/package-extension.py .myself/homeless/chrome-store-release
```

本地构建 Windows 或 Linux 安装包可运行 `npm run tauri build`。macOS 先运行 `npm run tauri build -- --bundles app`，再运行 `npm run package:mac` 生成并校验 DMG，也可通过 `APPLE_SIGNING_IDENTITY` 指定本机签名身份。桌面安装包位于 `src-tauri/target/release/bundle/`。

## 贡献与许可证

提交问题时，请提供 DSQuick 版本、平台和复现步骤。涉及 API 聊天时，请注明接口类型，删除日志中的密钥及会话内容。

项目采用 [MIT 许可证](LICENSE)。第三方服务、名称及图标归各自权利人所有。[服务图标来源](shared/service-icon-sources.md)
