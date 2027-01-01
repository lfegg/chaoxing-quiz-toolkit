# 开发与打包

使用 Node.js 24 和 npm。PDF 解析依赖要求 Node.js 22.13 或更高版本。克隆仓库后，在根目录执行一次 `npm ci`。两个子项目共用一份锁文件，下列命令都从根目录运行。

| 位置 | 维护内容 |
| --- | --- |
| [exporter/](exporter/README.md) | 油猴脚本、Console 版本、独立校验器和合成页面测试 |
| [quiz-app/](quiz-app/ARCHITECTURE.md) | React 工作台、练习逻辑、本地数据库和 Tauri 桌面端 |
| [docs/](docs/TESTING.md) | 测试说明与示例截图 |
| `release/` | 本机打包生成的 Windows EXE，不提交 Git |

## 日常开发

| 命令 | 用途 |
| --- | --- |
| `npm run dev` | 在 [本机 18781 端口](http://127.0.0.1:18781/) 启动拾题 |
| `npm run build:web` | 类型检查并构建网页版，输出到 `quiz-app/dist/` |
| `npm run build:exporter` | 从油猴源码生成 Console 版本 |
| `npm run build` | 构建导出器和网页版 |
| `npm test` | 构建导出器，然后运行导出、校验和拾题单元测试 |
| `npm run test:e2e` | 用本机 Chrome 无头测试网页版，需要端口 18782 |

改导出逻辑时编辑 [chaoxing_exporter.user.js](exporter/src/chaoxing_exporter.user.js)，运行构建后将 [Console 版本](exporter/dist/export_chaoxing.js) 一并提交。保留油猴脚本名称和命名空间，方便覆盖升级。改动[导出格式](exporter/REFERENCE.md)时，请同时验证拾题能否导入。

## 网页版与 PWA

- `npm run build:web` 输出 `quiz-app/dist/`，除静态资源外还包含 `sw.js`、`manifest.webmanifest` 和 `icons/`。将整个目录部署到 HTTPS 静态站点即可（GitHub Pages、Cloudflare Pages 等）；`base: './'` 也支持部署在子路径下。
- `npm run preview` 在本机预览构建产物。Service Worker 只在网页版生产构建中生成并注册；`dist-tauri/` 不带 `sw.js`，Tauri 内也不会调用 PWA 安装逻辑。
- 离线端到端测试需要先构建再用预览模式：PowerShell 执行 `$env:QUIZ_PREVIEW='1'; npm run test:e2e`，或 POSIX 执行 `QUIZ_PREVIEW=1 npm run test:e2e`。其余测试默认使用开发服务器。
- 部署时不要给 `sw.js` 设置长期强缓存（建议 `Cache-Control: no-cache`）；`manifest.webmanifest` 与图标需保持同源可访问。

## Windows 桌面版

在 Windows x64 上准备 [Tauri 2 开发环境](https://v2.tauri.app/start/prerequisites/)。安装 Visual Studio 的「使用 C++ 的桌面开发」组件、Windows SDK、WebView2 和 Rust 稳定版。Rust 版本要求见 [Cargo.toml](quiz-app/src-tauri/Cargo.toml)。

在 `quiz-app/` 下运行 `rustc -vV`，确认 host 为 `x86_64-pc-windows-msvc`。如果平时使用 GNU 工具链，可在该目录执行 `rustup override set stable-x86_64-pc-windows-msvc`，再回到根目录。

- 开发窗口用 `npm run dev:desktop`。它和网页版共用 18781 端口，启动前先停止 Web 服务。
- 只构建主程序用 `npm run build:desktop`，输出到 `quiz-app/src-tauri/target/release/shiti.exe`。
- 生成发布文件用 `npm run package:win`。首次构建需要联网下载 Rust 依赖和 NSIS。完成后打开根目录的 `release/`，`Portable` 是便携版，`Setup` 是安装包。两者默认未签名。

桌面版复用系统 WebView2。安装包在缺少运行时时尝试联网安装。离线使用便携版前请先准备好运行时。

## 提交改动或反馈问题

- 用虚构题目复现问题。导出器有[合成页面构造器](exporter/tests/helpers/synthetic.cjs)，拾题可用内置示例题库。按[测试指南](docs/TESTING.md)选择相关用例。
- 在 Issue 或 PR 里写明版本、操作步骤、预期结果和实际结果。界面改动可以附示例题库截图。
- 请勿上传真实题库、备份、完整页面、个人作答或带身份参数的 URL。即使打开 `redactTokens`，仍需检查用户标识、图片和成绩。
- 仅支持本人有权限查看的批阅内容。不要加入自动答题、提交试卷、绕过权限或访问未公开答案的功能。
