# 导出格式与页面 API

[使用导出器](README.md) · [开发与测试](../CONTRIBUTING.md)

本文对应导出器 `2.2.3`。题库和批量报告的 `schema_version` 均为 `1.1.0`。读取文件时按格式版本判断兼容性，`exporter_version` 用于定位生成文件的代码版本。

## 包内文件

单章 ZIP 直接包含一份题库的 JSON、Markdown 和可选的 `assets/`。批量 ZIP 以每份题库为一个目录。

```text
学习通题库_示例课程_时间戳.zip
├── batch_report.json
├── 01_示例一/
│   ├── 示例一.json
│   ├── 示例一.md
│   └── assets/q02_img1.png
└── 02_示例二/
    ├── 示例二.json
    └── 示例二.md
```

报告里的 `json` 和 `markdown` 路径相对 ZIP 根目录。题目里的图片路径相对**该份题库**的目录。两个目录中同名图片可能不同，不要合并。

## 题库 JSON

根对象包含 `meta` 和 `questions`。Markdown 从同一份题库生成。导入时优先读 JSON，以保留题型、逐空作答及空值。

### `meta` 常用字段

| 字段 | 含义 |
| --- | --- |
| `course_title`、`chapter_title` | 课程名和作业或试卷标题。课程名无法识别时为 `null`，标题不能为空。 |
| `source_url`、`exported_at` | 来源页面和导出时间。默认时间为 ISO 8601 字符串。 |
| `total_questions` | 与 `questions.length` 相同。若页头声明了题量，也必须一致。 |
| `full_score` | 页头满分。页面未提供时为 `null`。 |
| `max_score_exposed_by_page` | 至少一道题标有满分。计算总分前仍须逐题检查 `max_score`。 |
| `extraction_method` | 详情页为 `browser_live_dom`，批量抓取为 `same_origin_fetch_domparser`。 |
| `rich_text_format`、`assets_directory` | 正文格式为 `markdown`，图片目录默认为 `assets`。 |
| `font_obfuscation_detected` | 检测到字体混淆或异常字符时为 `true`，该份题库无法通过校验。 |
| `dynamic_rendering_detected` | 详情页与原响应有差异时需复核。未做比对时不要将 `null` 解读为一致。 |
| `warnings` | 可继续导出的提示，例如学生作答缺失、空位数差异或已修复的旧字形。 |
| `diagnostics.paper_kind` | 作业为 `work`，考试为 `exam`。 |
| `diagnostics` 其他字段 | 包括页头题量 `declared_question_count`、推断题型的题号 `inferred_question_indices`、公式转换数 `latex_images_converted` 和资源失败明细 `asset_failures`。 |

### `questions[]` 的 11 个字段

下面是一道虚构的填空题。第 2 空没作答，参考答案允许两种写法。

```json
{
  "index": 1,
  "type": "fill",
  "stem": "水的化学式为______，在标准大气压下的沸点为______摄氏度。",
  "options": [],
  "user_answer": ["H2O", ""],
  "correct_answer": ["H2O", "100;一百"],
  "is_correct": false,
  "score": 1,
  "max_score": 2,
  "analysis": null,
  "assets": []
}
```

- `index` 从 1 连续编号。`stem` 为非空题干。`analysis` 取自 `.qtAnalysis`，无解析则为 `null`。
- `options` 按页面顺序保存 `{ key, text }`。选择和判断题至少有两个选项，键不重复。`user_answer` 和 `correct_answer` 分别表示原卷作答和参考答案。
- `score` 为实得分，`max_score` 只取页面明确标注的逐题满分。缺失的分值保留 `null`，不能当作零。
- `is_correct` 记录原卷判定，允许 `true`、`false` 和 `null`，不能把未判题当成错题。
- `assets` 保存本题普通图片的 `type`、`local_path`、`source_url` 和 `status`。导出成功的图片状态为 `downloaded`，且有对应文件。

| `type` | 两个答案字段的形态 | 对错判定与空值 |
| --- | --- | --- |
| `single`、`judge` | 单个选项键，未答为 `""`。判断题文字也映射为选项键。 | 缺少对错图标时，若有实得分且满分大于零，则比较两者。 |
| `multi` | 不重复的选项键数组，未答为 `[]`。 | 对错已知时，校验答案集合是否与判定一致。 |
| `fill` | 两个等长的字符串数组。每空一个元素，未答为空串，同空备选保留分号。 | 任一空错或部分对则为 `false`。缺少逐空标记时再看整题图标。 |
| `short` | 字符串，可含富文本。涵盖简答、计算、论述等。 | 仅取整题对错图标，缺失时为 `null`。 |

填空按页面答案的显式序号落位。学生答案缺失或出现 `undefined`、`null` 字面量时补空串并提示。题干下划线仅作显示，数量不符时以答案结构为准。缺少参考答案、题型无法识别或选项键越界会阻止该卷导出。

## 批量报告

`batch_report.json` 的 `list_kind` 为 `work` 或 `exam`。先检查覆盖范围，再统计题量。

1. **考试页数**。`pagination.expected_pages` 为声明页数，`loaded_pages` 为已读取页码。`failed_pages` 逐页给出 `{ page, reason }`。超过 50 页时另有 `page_limit`。`complete` 为 `false` 表示只拿到部分列表，未读页不计入下方统计。
2. **列表顺序**。`items[].order` 从 1 连续编号，包含失败与跳过的条目。仅 `action: "exported"` 的条目有 `export_order`、`directory`、文件路径与题量。成功目录从 `01_` 连续编号。
3. **处理结果**。成功项检查 `warnings`。`action: "skipped"` 读取 `reason`，`action: "failed"` 读取 `errors`。批量报告不能代表未收集的页面。

`summary` 中的 `skipped_not_reviewed` 已包含 `skipped_unavailable`。后者记录进入候选后才发现无法查看的考试，汇总时不要重复相加。

```text
total_items    = exported + failed + skipped_not_reviewed
reviewed_found = exported + failed + skipped_unavailable
```

在仓库根目录运行[独立校验器](scripts/verify_disk_exports.cjs)，参数指向已解压、包含报告的目录。以下例子还要求原列表共 10 项，成功 8 份，失败 0 份，跳过 2 项。

```sh
node exporter/scripts/verify_disk_exports.cjs "../示例批量包" --total=10 --exported=8 --failed=0 --skipped=2
```

省略数量参数时仅检查报告与磁盘是否一致。退出码 0 表示复核通过，1 表示校验失败。校验器会检查目录、题目、Markdown 和图片，并拒绝路径越界、符号链接和跨卷引用。请另行处理缺页提示。

## 页面 API

安装用户脚本后，在含有列表或批阅详情的页面或 iframe 中使用 `CXQuizExporter`（别名 `ChaoxingExporter`）。也可以在该页面的 Console 执行已审阅的[用户脚本](src/chaoxing_exporter.user.js)全文。`await CXQuizExporter.ready` 等待初始化，`version` 和 `schemaVersion` 可核对版本。

**详情页只提取到内存**

```js
const result = await CXQuizExporter.run({ autoDownload: false, redactTokens: true })
if (result.error) console.error(result.error)
else if (!result.validation.passed) console.error(result.validation.errors)
else console.log(result.bank.questions.length)
```

**列表页批量下载**

```js
const batch = await CXQuizExporter.batchExportReviewed({ redactTokens: true })
if (batch.error) console.error(batch.error)
else console.log(batch.report.summary, batch.report.pagination)
```

| 方法或属性 | 用途 |
| --- | --- |
| `run(options)`、`exportLiveChapter()` | 前者按参数导出单份，后者是「导出本章」按钮的入口。 |
| `batchExportReviewed(options)` | 触发批量下载，成功返回 `{ zipName, zipBytes, zipBlob, report }`。 |
| `extractDocumentBank(doc, options)` | 从传入的文档提取数据，不触发下载。结果含 `bank`、`markdown`、`validation`、`assetBlobs` 和 `assetFailures`。 |
| `validate(bank, options)` | 返回 `{ passed, errors, warnings, stats }`。需要同时检查图片实体时传入 `assetBlobs`。 |
| `buildMarkdown(bank)`、`redactUrlTokens(url)` | 生成 Markdown 或遮盖指定链接中的会话参数。 |
| `lastStatus`、`lastResult`、`lastBatchResult` | 最近的状态、单章结果和批量结果。查看本次是否成功时优先检查本次返回值。 |
| `destroy()` | 清理界面、监听器和定时器。 |

`courseTitle` 可显式指定课程名。`redactTokens` 默认关闭，开启后只遮盖导出内容中 URL 的 `enc` 和 `stuenc`，仍保留 `cpi`、作答、分数和图片。批量调用要直接传参。`autoDownload: false` 只适用于 `run`。

使用[单章 Console 脚本](dist/export_chaoxing.js)时，可在执行前设置 `window.CHAOXING_EXPORT_OPTIONS`。设置 `autoRun: false` 只注入按钮和 API。禁用 `downloadAssets` 后，含普通图片的题库无法通过离线完整性检查。

## 维护时要保留的行为

- **取题和答案**。在 `#fanyaMarking` 中，仅将拥有自身 `.mark_name` 的 `.questionLi` 当作题目，避免分组容器重复计数。详情页逐题检查可见答案，批量解析器只能判断 HTML 属性和内联样式，无法执行页面脚本或应用外部样式。
- **考试列表**。只访问状态为「已完成」或「已批阅」且入口为 `viewExamAnswer` 的考试。成绩页没有可见的「查看试卷详情」链接时就停止，绝不进入作答入口。详情页还需逐题检查答案。
- **分页和验证**。用 `paging` 的 `pageNum` 和 `nowPage` 核对总页数和当前页。缺页、返回错误页码或整页重复均需报告。隐藏的验证码模板不代表当前需要验证，实际鉴权跳转和可见验证提示要拦截。批量逐份处理，相邻候选间隔 800 毫秒。
- **图片与排版**。从题干、选项、两类答案及解析提取图片。同卷按来源 URL 去重，检查图片签名与基本结构后写入本地。`ans-latex-moudle` 的 `data` 可解码时转为 LaTeX，不下载公式图。简单表格转 Markdown，复杂表格保留 HTML 并改写图片路径。
- **字符**。先按原始选项文字匹配答案键，再在导出副本中修复普通选项里紧跟「奕」的 `U+E844` 为「䜣」（`U+4723`）并提示核对，映射见 [JR/T 0253—2022 表 A.3](https://www.hxcbc.cn/uploadfile/ueditor/file/202410/172870269945de98.pdf#page=21)。禁止全局替换私用字符。其他异常码点、非 NFC 正文、字体混淆和不支持的嵌入媒体均须拦截。
