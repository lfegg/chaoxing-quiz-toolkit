# chaoxing-quiz-exporter

**学习通作业与考试题库导出器（Chaoxing Homework & Exam Quiz Exporter）**

> **English summary**: A client-side userscript / DevTools Console exporter that runs inside your logged-in browser session and converts graded Chaoxing homework and published-answer exams into fixed-schema JSON (`schema_version: 1.1.0`), readable Markdown, and self-contained offline ZIP archives (with LaTeX formula extraction and strict validation gates). Zero runtime npm dependencies.

在已登录的 Chrome 页面上下文中运行，直接提取**已批阅且公开正确答案**的作业或考试题目，输出**固定 Schema JSON + 可读 Markdown + 离线图片 ZIP**。不依赖“另存网页 + 外部 Python 解析”，不写死任何课程名、章节题目、答案或题量。

- 导出器版本：**2.2.3**
- 数据 Schema 版本：**1.1.0**
- 配套刷题软件 [拾题 1.0.0](quiz-app/README.md) 支持浏览器与 Windows x64
- 开源协议：[MIT](LICENSE)

## 用导出的题库练习

打开「拾题」，把单章或整课 ZIP 直接拖进窗口，核对预览后点「确认导入」。也可以选择 JSON 或解压目录。应用在本机保存题库、草稿、错题和笔记。首次打开可先用示例题库练习。

Windows 用户可直接运行本地构建的 `quiz-app/dist-desktop/Shiti-Portable-1.0.0-x64.exe`。从源码运行 Web 版时，在仓库根目录执行以下命令并打开 [本地工作台](http://127.0.0.1:18781/)。

```sh
npm ci --prefix quiz-app
npm run dev --prefix quiz-app
```

浏览器和桌面应用各自保存进度。换设备或清理本机数据前，请使用左下角「备份与恢复」导出完整 ZIP。详见[使用、测试与打包说明](quiz-app/README.md)。

---

## ⚠️ 合规与隐私声明（使用前必读）

1. **仅限个人复习用途**：本工具只读取你本人账号下**已经批阅、且页面已经公开正确答案**的作业或考试内容，用于本地复习。它**不会**绕过权限、不会访问未批阅或未公开试卷、不会自动答题。考试模块中若教师未开放「查看试卷详情」或页面未展示正确答案，脚本一律跳过，绝不强行抓取或进入作答入口。
2. **导出的文件包含个人数据，请勿直接公开上传**：
   - JSON / Markdown 中包含原卷作答记录（`user_answer`）、对错标记（`is_correct`）与得分（`score`），以及你的真实课程名和作业/考试标题；
   - `source_url` / `list_url` 等字段默认包含 URL 参数 **`cpi`（用户标识）** 和 **`enc` / `stuenc`（会话参数）**。
   - **如需分享或用于公开测试**，请设置 `redactTokens: true` 重跑（自动将 `enc` / `stuenc` 替换为 `REDACTED`），并自行检查删除 `cpi`、个人作答与分数。若只是想运行本项目的测试，**本项目测试不需要任何真实导出文件**（全部使用合成数据）。

---

## ✨ 功能特性

- **作业与考试双支持（v2.2.3）**：
  - 作业详情页、作业列表 iframe 与课程顶层页桥接。
  - 考试列表从 `paging` 配置读取总页数，最多收集前 50 页。只处理状态为「已完成」或「已批阅」且入口为 `viewExamAnswer` 的考试。遇到异常页、页码不符或截断时提示缺页。
  - 2.2.3 在识别答案键后，将普通选项中“奕”后紧邻的旧字形 `U+E844` 还原为“䜣”（`U+4723`）。弹窗和导出文件会提示核对。其他私用字符仍会阻止导出，错误信息会列出异常码点。
  - 2.2.2 修复正常考试列表携带隐藏验证码模板时被误判为登录页的问题。遇到实际登录或验证提示时暂停处理该页，请在浏览器正常完成验证后重新导出。
  - 考试自动**两跳解析**：先从成绩结果页查找「查看试卷详情」链接，没有链接则直接跳过且**不发起第 2 跳请求**；有链接则跟随中转跳转到真正的试卷批阅详情页（`/exam-ans/exam/test/reVersionPaperMarkContentNew`），再次确认页面展示了正确答案才导出。
- **油猴自动按钮 + Console 免扩展双模式**：
  - 详情页逐题检查答案内容和可见性。任一题缺少可见答案时禁用导出，答案、文字或显示状态变化后自动复查。批量模式解析原始 HTML，只能识别显式隐藏属性和内联样式，无法还原外部样式或脚本渲染。
  - 列表页注入批量导出按钮，自动通过课程页 `postMessage` 桥接或同源 `localStorage` 缓存获取课程名。
- **富文本与资源处理**：
  - 公式图片（`ans-latex-moudle`）直接从 `data` 属性解码为 `$...$` **LaTeX**，无需 OCR，也无需下载公式 PNG。
  - 题干、选项、原卷作答、正确答案和解析均收集图片，复杂表格保留结构并改写图片路径。按内容签名及基本文件结构检查图片，跨题共享同一资源。下载失败时不再缓存失败结果。
  - 表格转 Markdown 管道表（复杂表保留 HTML）、下划线填空归一为 `______`、代码与公式定界符转义保护。
- **高可信门禁与报告**：
  - 固定 11 字段题目结构、题号连续、题型多级识别（`type: "unknown"` 默认拒绝出包）、`max_score` 只按标签明确标注填写（未标注保持 `null` 不反猜）、填空逐空 `string[]` 数组（未作答记为 `""`）、部分对判 `is_correct: false`、乱码/PUA/NFC 扫描、活 DOM 与服务端原始 HTML 对照。
  - 默认每次仅下载一个 Store ZIP。单章包内含题库 JSON、Markdown 和相关图片，批量包还包含 `batch_report.json`。
  - 批量报告严格按列表顺序记录 `order`（唯一连续），成功目录按 `export_order` 从 `01_` 连续编号（失败项不占用空号目录），跳过与失败项均附原因或详细错误，`summary` 数量严格守恒。

---

## 🚀 快速开始

### 前置准备

1. 使用 **Chrome** 登录学习通，并确保你想导出的作业/考试**页面已经显示正确答案**（例如老师已批阅并公开答案）。
2. 如果你使用 Tampermonkey（推荐）：需安装较新版本 Tampermonkey（Manifest V3 下需在 Chrome 扩展管理页开启「**允许用户脚本**」或「开发者模式」，否则脚本不会注入，右上角图标面板通常会有对应提示）。

### 方式 A：油猴安装（自动注入按钮，适合长期使用）

1. 安装 Tampermonkey 扩展。
2. 点击 Tampermonkey 图标 →「添加新脚本…」。
3. 将编辑器内默认模板全部删除，把本仓库的 **[src/chaoxing_exporter.user.js](src/chaoxing_exporter.user.js)** **全文复制粘贴**进去（版本 `2.2.3`，`@grant none`）。
4. 按 `Ctrl + S`（Mac 为 `Cmd + S`）保存，然后在 Tampermonkey「已安装脚本」列表确认版本号为 `2.2.3` 且已启用。
5. 回到学习通课程页，按 `F5` 刷新，使用以下按钮：

| 场景 | 操作步骤 | 页面上的按钮与行为 |
| --- | --- | --- |
| **单份作业导出** | 在课程「作业」列表点进一份已完成的作业，进入批阅详情页（URL 含 `/work/view`） | 右下角蓝色「导出本章」按钮；若无正确答案会自动置灰为「未批阅 · 暂无答案可导」 |
| **作业批量导出** | 在课程主页切到「作业」标签（列表位于 iframe 中），刷新页面 | 列表中显示「批量导出全部已批阅（N）」按钮，自动跳过待批阅/未交项并逐篇抓取打包 ZIP |
| **单份考试导出** | 在课程「考试」列表点一场「已完成」考试进入成绩结果页，再点页面蓝色「**查看试卷详情**」链接进入试卷批阅详情页 | 右下角蓝色「导出本章」按钮（URL 路径含 `reVersionPaperMarkContentNew`） |
| **考试批量导出** | 在课程主页切到「考试」标签（URL 路径含 `/exam-ans/mooc2/exam/exam-list`），刷新页面 | 显示「批量导出已公开答案的考试」按钮；自动跨页收集（上限 50 页），逐份走两跳并跳过未公开答案项，约每篇 800ms 节流 |

> 油猴提示：如果你之前装过本脚本旧版本（例如 `2.2.2`），油猴保存的是你上次粘贴进去的副本，**不会**因为本仓库文件更新而自动更新。请按上述步骤在油猴编辑器里粘贴新版全文并 `Ctrl + S` 保存，确认版本显示为 `2.2.3` 后刷新页面。

### 方式 B：Console 免装扩展（临时用一次）

在详情页按 `F12` 打开 DevTools → 切到 **Console**（首次粘贴若被浏览器保护拦截，按提示输入 `allow pasting` 回车允许粘贴）：

- **单章一键导出（最简单）**：打开单份作业或考试批阅详情页，把 [dist/export_chaoxing.js](dist/export_chaoxing.js) 全文粘贴进 Console 回车。它会立即运行提取并通过强校验后自动下载单包 ZIP（文件由 `npm run build` 从 `src/` 自动生成）。
  - 也可以在粘贴前通过 `window.CHAOXING_EXPORT_OPTIONS = { courseTitle: '<课程名>', redactTokens: true };` 传入参数。
- **在列表页批量导出（Console）**：打开作业列表 iframe 页（或考试列表 `exam-list` 页）并保证能在当前 Console 执行脚本，把 [src/chaoxing_exporter.user.js](src/chaoxing_exporter.user.js) 全文粘贴回车注入 API，然后执行：
  ```js
  // 作业列表批量（只抓状态为已完成/已批阅的项）
  await CXQuizExporter.batchExportReviewed({ courseTitle: '<课程名>' });

  // 考试列表批量（自动跨页 + 两跳 + 未公开答案跳过）
  await CXQuizExporter.batchExportReviewed({ courseTitle: '<课程名>' });
  ```

---

## 📦 输出格式与 Schema

### 批量 ZIP 内部结构

```text
学习通题库_<课程名>_<时间戳>.zip
├── batch_report.json                 # 批量报告：汇总统计、逐项 action/状态/题数/错误与跳过原因
├── 01_<第1份标题>/
│   ├── <第1份标题>.json              # 固定 Schema JSON（meta + questions）
│   ├── <第1份标题>.md                # 可读 Markdown 镜像
│   └── assets/…                     # 仅当该篇有普通图片时存在（同名图片去重共享）
├── 02_<第2份标题>/
│   └── …
```

- `batch_report.json` 的 `list_kind` 为 `"work"` 或 `"exam"`；`items` 按原列表顺序排列，`order` 严格等于 `1..N`；`summary` 满足 `exported + failed + skipped_not_reviewed === total_items`（考试跳过未开放答案的项也计入 `skipped_not_reviewed`，其中两跳动态跳过数另在 `skipped_unavailable` 给出）。
- 从 2.2.1 起，考试报告另含 `pagination`。`expected_pages` 为声明页数，`loaded_pages` 为成功页码，`failed_pages` 记录 `{ page, reason }`。超过 50 页还会出现 `page_limit`。**先看 `pagination.complete`，再看 `summary`**。有缺页时，汇总只涵盖已收集的条目，即使 `failed` 为 0 仍应处理缺页。所有页都失败时不生成 ZIP。

### 单份题库 JSON（`schema_version: "1.1.0"`）

顶层结构为 `{ "meta": { ... }, "questions": [ ... ] }`。

**`meta` 关键字段**：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `schema_version` | string | 固定 `"1.1.0"` |
| `exporter_version` | string | 导出器版本（如 `"2.2.3"`） |
| `course_title` | string \| null | 课程名（桥接/缓存/参数获得；未识别到写 `null` 不写空串） |
| `chapter_title` | string | 标题（取详情页标题，也是试卷名/作业名） |
| `source_url` | string | 来源页 URL（受 `redactTokens` 控制是否脱敏 `enc`/`stuenc`） |
| `total_questions` | number | 实际题数（与 `questions.length` 一致） |
| `full_score` | number \| null | 页头满分（若页面暴露） |
| `max_score_exposed_by_page` | boolean | 至少一道题标注了逐题满分。判断全部题目是否都有满分时应逐题检查 `max_score` |
| `extraction_method` | string | `"browser_live_dom"`（活 DOM）或 `"same_origin_fetch_domparser"`（批量） |
| `warnings` | string[] | 非阻断提示（如未作答空补 `""`、题干下划线数与录入空数差异等） |
| `diagnostics.paper_kind` | string | `"work"`（作业）或 `"exam"`（考试） |

**`questions[i]` 固定 11 字段**：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `index` | number | 从 1 开始连续题号 |
| `type` | string | `single`（单选）、`multi`（多选）、`judge`（判断）、`fill`（填空）、`short`（简答/计算等主观题） |
| `stem` | string | Markdown 题干（含 `$LaTeX$` 公式、本地 `assets/…` 图片路径或 `______` 占位） |
| `options` | Array<{key, text}> | 选项数组，如 `[{ "key": "A", "text": "…" }]`（填空/主观通常为空数组） |
| `user_answer` | string \| string[] | **源卷当时作答**（单选/判断为字母 key 字符串、判断文字已映射为 key；多选为 key 数组；填空为逐空字符串数组，未作答为空串 `""`） |
| `correct_answer` | string \| string[] | **原卷正确答案**。填空题按显式序号落位，同空备选可用 `;` 分隔。普通文本保留内部空格与标点，不插入 Markdown 转义。含图片、代码、公式等复杂答案保留富文本。 |
| `is_correct` | boolean \| null | 源卷对错；单选、判断无图标且满分大于零时按 `score >= max_score` 推断，主观/未判填空保持 `null` |
| `score` | number \| null | 源卷实得分 |
| `max_score` | number \| null | 逐题满分（仅当题型标签明确标注时填入，未标注不猜值保持 `null`） |
| `analysis` | string \| null | 解析正文（只取 `.qtAnalysis`，源页无正文时为 `null`） |
| `assets` | Array | 普通图片离线资源元数据（`local_path`、`source_url`、`status`） |

**纯虚构示例片段**（仅用于说明字段形态，非真实题目）：

```json
{
  "meta": {
    "schema_version": "1.1.0",
    "chapter_title": "示例章节标题",
    "course_title": "示例课程",
    "total_questions": 2
  },
  "questions": [
    {
      "index": 1,
      "type": "single",
      "stem": "示例题干：以下为演示用的选择题占位文本。",
      "options": [
        { "key": "A", "text": "演示选项一" },
        { "key": "B", "text": "演示选项二" }
      ],
      "user_answer": "B",
      "correct_answer": "B",
      "is_correct": true,
      "score": 2.5,
      "max_score": 2.5,
      "analysis": null,
      "assets": []
    },
    {
      "index": 2,
      "type": "fill",
      "stem": "示例填空：第一处______，第二处______。",
      "options": [],
      "user_answer": ["答案甲", ""],
      "correct_answer": ["答案甲", "答案乙备选;备选写法"],
      "is_correct": false,
      "score": 1.5,
      "max_score": 3,
      "analysis": null,
      "assets": []
    }
  ]
}
```

---

## ⚙️ 页面内 API 与参数

注入源码后暴露全局对象 **`CXQuizExporter`**（别名 `ChaoxingExporter`，两者为同一对象）：

| 方法 / 属性 | 说明 |
| --- | --- |
| `CXQuizExporter.version` / `schemaVersion` | 当前导出器版本与 Schema 版本 |
| `run(options?)` | 单章活 DOM 导出；`options.autoDownload !== false` 时自动下载单章 ZIP，否则只返回结果对象；无正确答案时返回 `{ error }` 不下载 |
| `exportLiveChapter()` | 「导出本章」按钮调用的单章导出函数 |
| `batchExportReviewed(options?)` | 在列表页执行批量导出，返回 `{ zipName, zipBytes, zipBlob, report }` |
| `extractDocumentBank(doc, options?)` | 底层纯内存提取函数：给定一个 `Document`（或同源 `DOMParser` 文档）与参数，返回 `{ bank, markdown, validation, assetBlobs, assetFailures }`，不下载文件 |
| `validate(bank, options?)` | 单独运行强校验门禁，返回 `{ passed, errors, warnings, stats }` |
| `redactUrlTokens(url)` | 将 URL 中的 `enc` / `stuenc` 参数值替换为 `REDACTED` |
| `buildMarkdown(bank)` | 从题库 JSON 生成 Markdown 字符串 |
| `ready` | Promise：脚本初始化与按钮注入完成 |
| `lastBatchResult` / `lastResult` / `lastStatus` | 最近一次导出结果与状态快照 |
| `destroy()` | 清理按钮、弹窗、监听器与定时器（重复注入时自动调用，防叠多套 UI） |

常用 `options` 参数：

- `courseTitle`（string）：显式指定课程名，优先级最高。
- `redactTokens` 默认 `false`。设为 `true` 后，对输出文件中来源、资源、链接、警告和失败信息所含 URL 的 `enc` / `stuenc` 进行脱敏。请求仍使用原始地址。`cpi`、个人作答、分数、图片内容等仍需自行检查。
- `autoDownload`（boolean，`run` 默认 `true`）：设为 `false` 只返回数据不下载。
- `downloadAssets` 默认 `true`。关闭后，含普通图片的题库无法通过离线完整性检查。可直接还原为 LaTeX 的公式图不需要下载。
- 内部测试/嵌入支持：`extractDocumentBank` 接受 `liveMode`（boolean）、`baseUrl`、`expectedQuestionCount` 等；批量接口内部测试可注入 `fetchImpl` / `fetchPageHtml` mock。

---

## 📂 项目目录结构

```text
chaoxing-quiz-exporter/
├── README.md                        # 本文件：使用、Schema、API 与开源说明
├── LICENSE                          # MIT 开源许可证
├── CONTRIBUTING.md                  # 贡献规范、脱敏要求与合规边界
├── package.json                     # npm 脚本与 devDependencies（jsdom 测试依赖）
├── src/
│   └── chaoxing_exporter.user.js    # ★ 唯一手维护源码（油猴脚本，也可注入页面）
├── dist/
│   └── export_chaoxing.js           # 构建生成的 Console 单章一键入口（请勿手改）
├── scripts/
│   ├── build_console_export.js      # 从 src/ 构建 dist/export_chaoxing.js
│   └── verify_disk_exports.cjs      # 独立磁盘导出物校验器（通用，不绑定课程）
├── tests/
│   ├── offline_test.cjs             # 主测试入口和合成测试环境
│   ├── regression_export.cjs        # 采集、图片、分页和脱敏
│   ├── regression_exam_list.cjs     # 考试列表隐藏模板和真实验证提示的区分
│   ├── regression_answers.cjs       # 题型和答案解析
│   ├── regression_verifier.cjs      # 独立磁盘校验与篡改测试
│   └── helpers/
│       └── synthetic.cjs            # 纯合成 DOM 构造器（虚构题干与选项）
├── quiz-app/                        # 拾题工作台，单独管理依赖、测试与构建
├── docs/
│   ├── IMPLEMENTATION.md            # 实现历程、架构演进与踩坑根因
│   ├── TESTING.md                   # 测试体系说明与独立磁盘校验器手册
│   └── QUIZ_APP_DESIGN.md           # 刷题软件设计与验收场景
└── node_modules/                    # 本地 npm install 生成的测试依赖目录（不入库）
```

> 本开源仓库**不包含**任何个人的作业/考试导出成果。脚本运行后导出的文件默认由浏览器下载到 Chrome 的「下载（Downloads）」目录，请自行妥善保管，不要将其提交进公开代码仓库（`.gitignore` 已默认忽略常见导出存放路径）。

---

## 🛠 开发、构建与验证

环境要求：Node.js **>= 20.19**（在 Node 24 上验证通过）。

```bash
npm install          # 安装开发依赖（仅 jsdom，用于离线 DOM 测试）

npm run build        # 从 src/chaoxing_exporter.user.js 生成 dist/export_chaoxing.js

npm test             # 先自动 build 同步 dist，再运行 42 组全合成离线测试（无需任何私有样本）

# 独立磁盘校验器：校验你自己导出的 ZIP 解压后的目录（详情见 docs/TESTING.md）
node scripts/verify_disk_exports.cjs "/路径/到/解压后的导出目录"
```

**单源原则**：核心提取、题型映射、门禁与批量逻辑只维护在 `src/chaoxing_exporter.user.js` 一个文件中。`dist/export_chaoxing.js` 每次由 `npm run build`（或 `npm test`）自动生成，请勿直接手工修改 `dist/` 文件。

---

## 📚 相关文档

- [IMPLEMENTATION.md（docs/）](docs/IMPLEMENTATION.md)：从 v1.0.0 单章脚本到 v2.2.3 的实现历程、踩坑根因与架构演进。
- [TESTING.md（docs/）](docs/TESTING.md)：42 组离线测试覆盖清单、独立磁盘校验器完整手册与手动实测建议。
- [CONTRIBUTING.md](CONTRIBUTING.md)：参与贡献规范、单源开发流程、测试脱敏强制要求与 Issue 反馈指引。
- [拾题使用说明](quiz-app/README.md)和[刷题工作台设计](docs/QUIZ_APP_DESIGN.md)涵盖导入、练习、复习、自测、双端备份和验证。

## 📄 License

[MIT](LICENSE) © chaoxing-quiz-exporter contributors

> 免责声明：本项目为第三方个人学习辅助工具，与学习通官方无任何隶属或合作关系。使用者应遵守学校与平台的规章制度，仅将导出的内容用于个人复习。
