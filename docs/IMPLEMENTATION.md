# 实现历程与设计演进（从单章 Console 脚本到作业 + 考试双支持导出器）

本文记录从单章导出器到 **v2.2.3** 的实现历程。历史实测结果仅对应当时注明的版本。

> 说明：本文聚焦技术实现与设计逻辑。本开源仓库**不包含任何个人导出的题库、分数或作答数据**，所有自动化测试均使用虚构合成数据（见 [TESTING.md](TESTING.md)）；下文提到的历史实测统计均为不含个人分数与链接标识的汇总指标。

---

## 1. 总体演进路线一览

| 阶段 | 版本 | 代表形态 | 核心目标 | 结果与暴露出的新问题 |
| --- | --- | --- | --- | --- |
| 旧流程（已废弃） | 未版本化 | 浏览器另存 HTML + 本地 Python 解析 | 快速拿到一份题库 | 依赖另存文件与外部解析器，链路割裂，重做时被明确要求移除 |
| 阶段 1：单章浏览器内重做 | v1.0.0 / Schema 1.0.0 | `export_chaoxing.js`（粘贴 DevTools Console 运行） | 在已登录详情页活 DOM 直接提取，固定 Schema，强校验，单包 ZIP 下载 | 单章 27 题高可信交付；但只能一章一手动，无法批量，也未覆盖多选/填空/富文本图片 |
| 阶段 2：油猴脚本与首轮全课批量 | v2.0.0 / Schema 1.0.0 | `chaoxing_exporter.user.js`（油猴按钮 + API） | 详情页按钮 + 作业列表批量同源抓取，按章目录打单 ZIP | 首轮真实跑完：已完成 7 篇成功 6、失败 1、跳过非已批阅 5。暴露出题型全 `unknown` 却通过、填空拼接与 `undefined`、图片跨域失败、报告排序撞号、代码双份维护等问题 |
| 阶段 3：根因修复、统一源码与质量门禁加固 | v2.1.0 → v2.1.1 / Schema **1.1.0** | 统一以 `chaoxing_exporter.user.js` 为唯一手维护源码，脚本构建 `export_chaoxing.js` | 把首轮暴露的每个坑追到 DOM 根因并修复；补独立测试与磁盘校验 | 作业 7/7 全部成功（185 题），与 v1.0.0 基线零差异兼容；后续 v2.1.1 增加“无正确答案详情页按钮自动置灰” |
| 阶段 4：适配考试模块 | **v2.2.0** / Schema 1.1.0 | 同一份油猴源码同时支持作业与考试 | 只导已公开正确答案的考试，自动跨页、两跳跟随「查看试卷详情」 | 真实考试课程 21 份已公开答案考试全部导出成功（649 题），独立磁盘复核通过；考试中暴露的判断题无图标问题也已解决 |
| 阶段 5 | **v2.2.1** / Schema 1.1.0 | 导出与校验修复 | 逐题可见性、完整分页报告、离线图片、填空对齐及脱敏 | 保持题目 11 字段，增加独立篡改回归测试 |
| 阶段 6 | **v2.2.2** / Schema 1.1.0 | 考试列表兼容性 | 区分页面内的隐藏模板和实际登录或验证提示 | 补充跨页打包与验证页拦截测试 |
| 阶段 7 | **v2.2.3** / Schema 1.1.0 | 选项旧字形兼容 | 识别已核实的人名及私用码组合 | 保留替换记录，复核单章、批量和独立磁盘校验 |

---

## 2. 阶段 1（v1.0.0）：为什么放弃“另存 HTML + Python”，怎么保证单章可信

### 2.1 页面侦察结论（全部来自真实登录页面现场）

- **数据源不是 JSON API**：在详情页 DevTools Network 中清空后刷新，共约 44 个请求，Fetch/XHR 过滤为 **0**；全局变量里的 `answerList` 是点击后拉取记录 HTML 的函数而非题库数组。结论是：**题目、选项、批阅结果直接服务端直出在 HTML 文档里**。
- **服务端直出而非前端动态拼题**：在页面上下文做带凭据、不缓存的只读 `fetch(location.href)`，用 `DOMParser` 解析原始响应，其题目节点（`.mark_title`、`.qtContent`、`.qtDetail li`、`.rightAnswerContent`、`.stuAnswerContent`、`.totalScore`、`.qtAnalysis`）数量与规范化文本同活 DOM **逐项相等**。因此确立 `extraction_method = browser_live_dom`、`render_mode = server_rendered_html`。
- **字体反爬排查**：页面加载的 `@font-face` 中，`CXChineseQuote` 只是本地弯引号回退字体，`marking` 用于批改图标、`din` 用于分数数字；它们没有覆盖题干与选项正文。唯一出现的私有区字符是伪元素里的图标字形（U+E901 叉 / U+E902 对勾），只用于判断 `is_correct` 而不进入文本。导出字段做 PUA、U+FFFD、控制字符、未分配码点、NFC 扫描全为 0，判定 `font_obfuscation_detected = false`。
- **诚实处理缺失字段**：当时详情页只显示每题**实得分**（`.totalScore`）不显示逐题满分，源页解析正文为空。设计原则定为：**`max_score` 和 `analysis` 缺失就写 `null`，绝不用平均分猜测满分、不把缺失解析伪装成有解析**。

### 2.2 下载链路与强校验门禁

- **单包 Store ZIP**：实测同一页面连续触发两个自动下载时，第二个会被 Chrome 拦截或延迟。因此在页面里用纯 JavaScript 实现 Store（不压缩）ZIP（含 CRC32、UTF-8 文件名标志位 `0x0800`），把 JSON、Markdown 和已下载图片 Blob 一次打成**一个 ZIP** 触发下载。
- **内置门禁 + 外部独立复核双保险**：`validateBank` 在下载前运行，不通过就不下载；落盘后再用独立脚本核对文件编码、字段集合、题号连续、答案非空与 Markdown 镜像。还做了**负向注入测试**（故意喂入空答案、少一题、`download_failed` 资产、私有区乱码、字体混淆标志），确认门禁**真的会把坏数据拦下来**，而不是写个永远返回 `true` 的摆设。
- 早期内部测试曾将该单章结果保存为基线用于向后兼容回归比对（私有数据文件不随开源仓库发布；开源仓库测试已全面改为纯合成用例，详见 [TESTING.md](TESTING.md)）。

---

## 3. 阶段 2（v2.0.0）：油猴脚本批量上线与首轮实测暴露的问题

### 3.1 实现思路

为了不再每次手开 Console 粘贴 46KB 脚本，写成 Tampermonkey 用户脚本（`@grant none`，运行在页面上下文）：

- **三种页面角色**：
  1. 作业详情页：注入「导出本章」按钮，走活 DOM 提取。
  2. 课程作业列表 iframe（URL 含 `/mooc2/work/list`）：读取 `li[onclick*="goTask"][data]`，把列表项状态为「已完成 / 已批阅」的项按固定 **800ms/篇** 节流顺序做同源 `fetch(li.dataset.data)`，跟随服务端重定向后用 `DOMParser` 解析，按章节目录打进一个 ZIP 并附 `batch_report.json`。
  3. 顶层课程页（`/mycourse/stu`）：本身拿不到跨子域 iframe 的 DOM，只负责通过 `postMessage` 把顶层 `document.title`（课程名）传给同页的作业列表 iframe，解决列表页本身没有课程名的问题。
- **不执行题目页脚本、不绕过权限**：批量模式用 `DOMParser` 不执行页面脚本；「待批阅」「未交」的列表项直接跳过、不请求详情 URL。

### 3.2 首轮真实批量结果与暴露的 6 个问题

首轮在真实课程（列表共 12 项：7 已完成、3 待批阅、2 未交）上跑出 **成功 6、失败 1、跳过 5**。跳过逻辑是对的，但成功与失败项里暴露出 6 个深层问题：

1. **唯一失败篇目图片全部 `download_failed`**，且 `batch_report.json` 里只写了 `存在未下载成功的资源：download_failed`，丢掉了具体图片 URL 与报错原因，无法排查。
2. **有一份作业 9 道题全部标为 `type: "unknown"`，却 `validation_passed: true`、`warnings: []`**。
3. **填空答案被拼成一整段字符串**（如 `(1) ... (2) ...`），多空混在一起，且出现了字面量 `undefined`。
4. **部分正确的填空被判为 `is_correct: true`**（比如某空错了、总得 1.3 分，仍显示 true）。
5. **`batch_report.json` 的 `order` 撞号与乱序**：已批阅项用循环序号 `i+1`，跳过项用原始列表序号 `domOrder`，混在一起排序后出现两个 `order: 1`、两个 `order: 2`；目录按已批阅序号命名，失败的第 4 项留下 `04_` 空号。
6. **工程与文档脱节**：`export_chaoxing.js`（v1.0.0）和 `chaoxing_exporter.user.js`（v2.0.0）里复制了两份核心提取逻辑；说明文档停留在“只导了早期单章样本”的表述；详情页单独打开时 `course_title` 为空字符串 `""`。

---

## 4. 阶段 3（v2.1.0 / v2.1.1）：根因级修复与统一源码

这一阶段的做法是：**先把真实 HTML 拿到本地离线用 jsdom 逐节点解剖，追到 DOM 根因后再改代码，绝不靠猜正则盲修**。每个问题的根因与解法如下：

### 4.1 题型识别与 `max_score`：标签里不只有题型，还有分数

- **根因**：出问题的作业 `.colorShallow` 里的文本不是 `(单选题)`，而是 **`(单选题, 10分)`**、`(填空题, 10分)`、`(简答题, 20分)`。旧代码只剥掉首尾括号，把 `"单选题, 10分"` 整串去查 `TYPE_MAP`，必然全部落空变成 `unknown`；而 `ALLOWED_TYPES` 又包含 `unknown`，门禁自然放行。
- **解法**：
  1. 题型先按 `[,，;；]` 切分取首段词查扩展后的 `TYPE_MAP`（新增计算题、论述题、应用题、名词解释等归入 `short`）。
  2. 未命中时走多级兜底：`.mark_name` 括号前缀 → 前置大题标题 `.type_tit`（如 `一. 单选题（共5题，50分）`）→ 选项与答案形态结构推断。凡是非标签直接命中的推断，在 `meta.warnings` 里透明记录。
  3. **`validateBank` 默认拒绝 `type === "unknown"`**（只有显式传 `allowUnknownTypes: true` 才放行调试）。
  4. **意外收获——`max_score` 新来源**：这类标签 `(单选题, 3分)` 里**明文写出了逐题满分**！新增从 `.colorShallow` 用 `/(\d+(?:\.\d+)?)\s*分/` 提取 `max_score`。而只写 `(单选题)` 不写分数的页面，`max_score` 仍保持 `null`——因为页头大题总分经过四舍五入（例如按总分反除单题会得到 `3.7`，而真实单题分值是 `100/27 = 3.7037…`），坚持不用舍入值反猜单题满分。

### 4.2 图片 `download_failed` 的双重根因：公式图自带 LaTeX + 凭据模式冲突

对失败章节的 `<img>` 逐一检查后发现两个叠加事实：

1. **失败图片全是学习通公式图** `<img class="ans-latex-moudle" data="..." src="https://p.ananas.chaoxing.com/...">`，其 `data` 属性保存的是 **`encodeURIComponent(JSON.stringify(LaTeX源码))`**。
   - 解码过程：`decodeURIComponent` → `JSON.parse`（外层双引号与内部反斜杠转义正好由 JSON.parse 一并处理干净）→ 直接得到原始 LaTeX 字符串（如 `x\cdot y`、`y_{n+1}=0`）。
   - 因此**不需要 OCR、不需要任何外部识别模型**：直接在序列化 DOM 遇到这类 `<img>` 时输出 `$LaTeX$` 行内公式。26 处公式全部变成可搜索、可渲染的 LaTeX 文本，连图片 PNG 都不用下载。
2. **普通图片跨域下载失败的真正原因是 CORS 凭据规则**：实测在页面上下文请求该图床时，`fetch(url, { credentials: 'include' })` 抛 `TypeError: Failed to fetch`，而 **`fetch(url, { credentials: 'omit' })` 返回 HTTP 200 且能读到 PNG Blob**。原因是图床返回 `Access-Control-Allow-Origin: *`，CORS 规范禁止 `*` 与携带凭据（Cookie）一起使用。
   - 解法：普通非公式图片**先 `credentials: 'include'`，失败后用 `credentials: 'omit'` 重试**；检查 `Content-Type` 防止把 HTTP 200 的登录页 HTML 存成 `.png`；拒绝空响应体。
   - **去重与自包含**：同一作业里相同图片 URL 跨题只请求一次、共用同一个 `local_path`（ZIP 里只存一份文件，各题 `assets` 引用同一路径）；网络层 Promise 缓存跨章共享；`makeZipBlob` 增加**重复内部路径直接抛错**保护，确保 ZIP 内文件名唯一。

### 4.3 填空题逐空结构化、`undefined` 清理与按空图标对错判定

- **多空答案本是一个个独立 DOM 节点**：`.stuAnswerContent` 与 `.rightAnswerContent` 每空各一个节点（如 `<span class="…stuAnswerContent">(1) <p>…</p></span>`），旧代码 `join(' ')` 拼成了一整串。改为逐节点提取为 **`string[]`**（Schema 升级到 `1.1.0` 的主要原因），剥掉 `(1)` 序号前缀；同一空内多个备选答案的原始 `;` 分隔保留不动。
- **字面量 `undefined` 来自服务端原始 HTML**：有题学生把 4 个值全填进了第 1 空，第 2–4 空未作答，服务端直接生成了 `<p>undefined</p>`。现在把整空等于 `undefined` / `null` 的学生作答清理为 **`""`（表示未作答）**，并在 `meta.warnings` 写明是未作答清理；而 `correct_answer` 任一为空字符串会被门禁直接拒绝。
- **部分对误判根因：填空按空放图标**：每个作答 `<dd>` 里各有一个 `.marking_dui` 或 `.marking_cuo`，部分对时同一题里**对勾和叉同时存在**；旧代码先查 `dui` 查到就返回 `true`。改为遍历每个空所在的 `<dd>`：全部空都是对勾才 `true`，任一错/半对即 `false`（所以部分得分的填空 `is_correct = false` 是预期语义，表示“未全对”）。
- **源页未作答没有 `<dd>` 行的情况**：部分填空学生整题未作答，源页「我的答案」`<dl>` 下只有 `<dt>` 没有任何学生作答 `<dd>`。此时按正确答案空位数补 `""` 对齐，并在 `warnings` 明确写“源页未提供该空的学生作答记录”，不把补空误称为“提取成功填了值”。

### 4.4 下划线空位消失与括号填空

- **根因**：填空下划线是 `<span style="text-decoration: underline;">&nbsp;&nbsp;…</span>`（或长属性 `text-decoration-line: underline`），普通空格与 `&nbsp;` 被空白折叠函数压缩并 trim 掉了；下划线字符序列 `______` 又被 Markdown 转义器变成 `\_\_\_\_\_\_`。
- **解法**：识别带 underline 样式且内容全为空白字符的行内元素，直接输出固定占位符 `______`；同时把连续 `\_` 或 `____` 统一归一为 `______`。后续还发现老师会用 **纯空白括号 `( &nbsp; )`** 作填空位——只在 `type === 'fill'` 时把纯空白括号也转成 `______`，**绝不改动选择题题干里的 `( )`**（用括号占位与选择题括号分离测试锁死这个边界）。

### 4.5 `is_correct` 分题型语义与 `short` 归类

- 单选 / 判断：取图标，且门禁强制校验未作答非空时 `is_correct === (user_answer === correct_answer)`。
- 多选：取图标，答案为 key 数组；考虑多选部分给分策略差异，门禁不强制要求 `is_correct` 与数组全等，只要求布尔或 `null`。
- 简答 / 计算等主观题（`short`）：源页往往只给分不显示对错图标，无图标时 `is_correct` 保持 `null` 不猜（`score` 是真实分数，使用者可按需用分数判断）。

### 4.6 单章 `course_title` 与 URL 脱敏

- 详情页 HTML 里搜不到课程名文本。采用多级来源：`options.courseTitle` → 页面内课程名桥接 `state.courseTitle` → DOM 探测 → 同源 `localStorage` 缓存键 `cxq_course_title_<courseId>`；列表批量收到桥接课程名或显式参数后写入该缓存，之后同域名详情页自动带出。仍拿不到时写 **`null`（不再写空字符串 `""`）** 并加一条提示性 warning，不影响门禁。
- 新增 `redactTokens` 选项（默认 `false` 忠实保留来源）：开启后把 `source_url` / `list_url` / `final_url` 里的 `enc`、`stuenc` 参数值替换为 `REDACTED`，方便对外分享前脱敏。

### 4.7 报告顺序与目录编号修正

- 所有报告项的 `order` 统一等于列表原始顺序号（作业为 `domOrder`，考试为跨页连续序号），`order` 全局唯一，排序后严格为 `1, 2, …, N`。
- 成功导出的篇章在收集完成后统一分配连续 `export_order`（`1..K`）和目录前缀 `01_`–`NN_`，某篇失败不会再留下目录空号；失败项的映射可在报告里查 `work_id` / `answer_id` / `final_url`。
- `summary` 满足严格数量守恒：`exported + failed + skipped_not_reviewed === total_items`。失败项附带详细 `warnings` 和 `asset_failures`（含具体 URL 与错误信息）。

### 4.8 代码单源化与 v2.1.1 按钮前置禁用

- **单源原则**：从此只手维护 [chaoxing_exporter.user.js](../src/chaoxing_exporter.user.js)。新增 `scripts/build_console_export.js`，去掉 `==UserScript==` 头并附上自动运行包装，生成 [export_chaoxing.js](../dist/export_chaoxing.js)。这样：
  - 油猴用户粘贴 `.user.js` 获得自动按钮；
  - 免扩展用户在详情页粘贴 `export_chaoxing.js` 即自动执行（保留 v1 的 `window.CHAOXING_EXPORT_OPTIONS`、`ChaoxingExporter.run(options)` 兼容接口，`window.ChaoxingExporter === window.CXQuizExporter`）。
  - 重复注入同一页面时先调用旧实例 `destroy()`，移除旧按钮、弹窗、定时器和 `message` 监听，避免叠多套 UI。
- **v2.1.1 起因（真实使用反馈）**：使用者装油猴后点开了一份「待批阅」作业详情页，看到「导出本章」按钮点下去才弹「当前作业没有显示正确答案」。根因是详情页初始化按钮时只看 `#fanyaMarking` 是否存在、不检查答案，点击后才检查。
  - 改为按钮状态随 DOM 实时同步：`hasVisibleCorrectAnswers` 检测是否有非空 `.rightAnswerContent`，无答案则**直接置灰禁用**显示「未批阅 · 暂无答案可导」并显示原因说明；通过 `MutationObserver`（带防抖）监听，答案后续异步出现会自动恢复为可用「导出本章」，即使绕过按钮手动调 `run()` 也仍会被拒绝，且 `finally` 恢复按钮时不会把禁用状态重新点亮。

---

## 5. 考试适配与导出校验（v2.2.0 至 v2.2.3）

### 5.1 需求与硬边界

使用者提出：实验类作业不需要导出（那些是特殊实验作答模板），现在要导出**考试题目**。我们明确三条硬边界并写进代码与测试：

1. **只导已公开正确答案的考试**：已交卷且教师公开了答案；进行中的考试、未交卷、待批阅不导。
2. **绝不绕过访问控制，绝不误入作答入口**：不破解权限、不调用 `goTest`（进入考试）或 `toExamNotesAction`（考试须知）等作答链路 URL。
3. **页面没展示正确答案就拒绝出成功包**：沿用 `rightAnswerContent` 非空强校验，宁可跳过也不给一份没有标准答案的数据。

### 5.2 真实侦察：考试与作业的四大结构差异

考试模块与作业模块虽然同属一个课程页，但内部结构差异很大：

#### 差异 1：入口 URL 与列表 DOM 完全不同

- 课程页里考试标签对应独立的 iframe（`id` 如 `frame_content-ks`），src 是 **`mooc1.chaoxing.com/exam-ans/mooc2/exam/exam-list?...`**（注意不是 `/mooc2/work/list`，而是 `/exam-ans/` 前缀，参数名还有小写 `courseid`）。
- 列表项是 `<li>` 内部的 **`div[role="option"][onclick]`**（没有作业的 `li[data]` 属性）。`onclick` 里是不同的 JS 函数调用：
  - `viewExamAnswer(examId, answerId)`：状态为「已完成」的查看答卷入口。
  - `lookUpPaper(id, courseId, paperId, position, enc)`：状态为「已过期」的只看题入口——实测其落地页 `/exam/lookPaper` **只有题干和选项，没有任何标准答案**。
  - `goTest(...)`：进入考试作答的函数——**严禁抓取**。
- **实现**：写纯字符串解析器 `parseOnclickCall`（正则解析函数名与引号参数，**不使用 `eval`**），只对 `fn === 'viewExamAnswer'` 按官方函数拼接规则构造结果页 URL（`/exam-ans/exam/test/look?...`，基础参数 `courseId`/`classId`/`cpi` 从页面隐藏 input 的 DOM 属性读取，不硬编码；`_HOST_CP2_` 实测是相对路径 `/exam-ans`，用 `new URL(path, base)` 转成绝对地址）。

#### 差异 2：必须走“两跳”才能到试卷批阅详情

实测「已完成」考试的 `viewExamAnswer` URL 返回的并不是试卷详情，而是一个 **`body.resultBody` 的成绩结果汇总页**（里面没有任何 `.questionLi` 或正确答案文本）。成绩结果页中央有一个蓝色链接 **`查看试卷详情`**，指向 `/exam-ans/mycourse/transfer?...`，跟随这个中转链接重定向后才到达真正的试卷批阅详情页 **`/exam-ans/exam/test/reVersionPaperMarkContentNew`**。

- **实现（`resolveExamPaperDetail`）**：
  1. 第 1 跳 `fetch(item.dataUrl)` 拿结果页 HTML，`DOMParser` 找文本包含「查看试卷详情」的 `<a href>`。**没有该链接 → 返回 `{ skipped: true, reason: '…未提供“查看试卷详情”入口…' }`，第 2 跳根本不请求**（离线测试专门断言了此时 `fetch` 调用次数为 1）。
  2. 第 2 跳 `fetch` 绝对中转 URL（`redirect: 'follow'`）跟随到最终批阅详情页，检查 `#fanyaMarking` 与 `hasVisibleCorrectAnswers`；没有可见正确答案 → 同样返回 `skipped`（教师未公开答案），不记为 `failed`、不生成成功目录。
  3. 两跳都设置 20 秒超时信号并识别登录/验证页跳转，避免挂死或把登录页当试卷。

#### 差异 3：考试列表有分页，且分页 `<ul>` 不在原始 HTML 里

- 实测当前课程考试列表有 **2 页**（分页器显示 `1`、`2`），只看第 1 页会漏掉第 2 页的 10 场考试。
- 坑：分页按钮 `<ul><li class="xl-prevPage">…` 是页面加载后由 jQuery 插件 `$("#page").paging({...})` 在客户端动态生成的——**直接 `fetch` 原始 HTML 交给 `DOMParser` 时根本找不到 `.xl-active`**！
- **解法**：总页数和当前页码直接从原始 HTML 内联脚本里的配置解析（正则匹配 `.paging({ … nowPage: N … pageNum: M … })`，实测配置中 `nowPage` 是当前页、`pageNum` 是总页数；上限保护 50 页）。翻页 URL 以当前列表页完整 URL 为基准只改 `pageNum=<p>` 参数（实测返回第 2 页 `nowPage=2` 且与第 1 页考试 ID 零重叠）。
- **实现（`collectExamAssignments`）**：合并全部页的项，按 `dataUrl` 去重，重新编跨页连续 `domOrder`（1..M）。`batch_report.json` 里所有项的 `order` 就是这个全局序号，严格 `1..M` 不重复。

#### 差异 4：批阅详情 DOM 高度相似，但细节有 5 个“坑”

拿到真正的批阅详情页后逐节点比对，发现核心类名与作业几乎一致（这是好事，大部分核心提取器直接复用）：

| 维度 | 作业批阅详情 | 考试批阅详情（`reVersionPaperMarkContentNew`） | 适配处理 |
| --- | --- | --- | --- |
| 根容器 / 标题 / 题量 | `#fanyaMarking`、`.mark_title`、`题量: 27 满分: 100` | 同样是 `#fanyaMarking`、`.mark_title`（实测与列表考试名一致）；`infoHead` 用**全角冒号加空格和小数**：`题量： N 满分： N.N` | 原有正则 `\s*[:：]\s*` 天然兼容全角冒号，实测声明题量与实际题数一致 |
| 题型与满分标签 | `(单选题)` 或 `(单选题, 10分)` | `(单选题,2.0分)`、`(填空题, 2.5 分)`（逗号后空格有无不一） | 按逗号切首段取题型、`/(\d+(?:\.\d+)?)\s*分/` 取满分，均兼容 |
| 题干与选项 | `.qtContent`、`ul.qtDetail` | `.qtContent` 在 `h3.mark_name` 内；选项容器同时有 `mark_letter` 和 `qtDetail` 两个类（`ul.mark_letter.qtDetail > li`） | 选项改为优先 `.qtDetail` 容器并取**直接子 `li`**，两种模板都精确命中 |
| 解析容器（坑 1） | `.qtAnalysis` | 外层是 `div.analysisDiv > div.analysis`，里面包含 **`<i>答案解析</i>` 标签节点 + `<span class="qtAnalysis">正文</span>`** | 若误选 `.analysisDiv` 或 `.analysis`，空解析也会读出“答案解析”标签文字！确认后**继续只用 `.qtAnalysis`**（与作业一致），实测源页正文为空时准确得到 `analysis: null` |
| 嵌套 `.questionLi`（坑 2） | 无嵌套 | 只看题页的外层分组容器也带 `.questionLi`（一个壳里包几十道子题），批阅详情页本身无嵌套 | 初版用“父链有 `.questionLi` 就排除”导致合成测试里真子题全被过滤只剩外壳！改为**语义判定**：`firstMarkName.closest('.questionLi') === el`（自己拥有 `.mark_name` 的才算一道题），分组壳自动排除、真子题全保留 |
| 判断题对错图标（坑 3） | 有 `.marking_dui` / `.marking_cuo` | **服务端 HTML 里没有 `marking_*` 图标节点**，`.mark_score` 里只有分数 | 导致初版 81 道判断题 `is_correct` 全为 `null`（但得分与答案对错完全吻合）。增加**仅针对客观题（`single`/`judge`）的回退**：图标优先，无图标且有 `score` 与 `max_score` 时按 `score >= max_score` 判 `true/false`；门禁同时强制校验与答案一致 |
| 填空作答节点（坑 4） | 有 `(1)` 前缀，`undefined` 字面量 | 学生填空内容**无 `(1)` 前缀**；部分未作答填空在源页 `<dl class="mark_fill">` 里只有 `<dt>`、没有任何 `<dd>` | `cleanFillBlankText` 的前缀剥离正则不命中时原样保留，天然兼容；缺作答行补 `""` 并写明“未作答”说明 |

### 5.3 列表模式与路由的统一兼容设计

为了不把代码写成两套分叉逻辑，采用“按列表类型分派发现策略、共享后半段提取打包流水线”的结构：

- `isExamListDoc(doc)`：根据 URL 路径（`/exam-ans/mooc2/exam/exam-list`）或 DOM 特征识别考试列表；作业列表走原 `li[onclick*="goTask"][data]`。
- `discoverAssignments(doc)` 在考试列表返回当前页的考试项结构（`sourceKind: 'exam'`、`examFn` 等），作业返回 `sourceKind: 'work'`。
- `isReviewed(item)`：共用状态集合 `REVIEWED_STATUSES`（`已完成`、`已批阅`），但对考试额外强制 `item.examFn === 'viewExamAnswer'`。
- `refreshListButton()`：作业列表按钮显示「批量导出全部已批阅（N）」（当前页实时计数）；考试列表因为跨页总数需要请求才知道，按钮固定显示 **「批量导出已公开答案的考试」**（避免显示“11”让用户误以为只有第 1 页的 11 场）。
- `batchExportReviewed()` 内部根据 `listKind` 分流：考试先跨页收集再逐候选调 `resolveExamPaperDetail` 两跳，作业保持原单跳逻辑；两跳返回 `skipped` 的项进入报告 `skipped`（`skipped_unavailable` 计数），与初筛跳过合并统计，始终保持 `summary` 数量守恒。
- `@match`、`init()` 路由、`GENERIC_TITLES`（加入 `考试列表`、`查看详情` 等通用页标题）和顶层课程名桥接 `initCourseBridge()` 的 iframe 匹配规则都扩展覆盖了考试列表 iframe，使课程「考试」标签里的批量按钮同样自动拿到课程名。
- 考试与作业导出包目录相互独立存放，互不覆盖；`meta.diagnostics.paper_kind` 与 `batch_report.list_kind` 标明来源。

---

### 5.4 阶段 5（v2.2.1）导出与校验修复

本次保留题库和批量报告的 `schema_version: "1.1.0"`。单章和批量使用同一份解析逻辑。相较 2.2.0 有以下行为变化。

- **答案是否已显示**　按钮、手动 API、考试详情和提取前检查都按题判断。存在显式隐藏或缺失答案时不下载该卷资源。结果页的隐藏详情入口不会触发第二跳。活页面可查询计算样式，批量模式只根据返回 HTML 的标记和内联样式判断。
- **列表完整性**　作业相对 URL 先转为绝对地址。考试列表按页核对页码、总页数和条目，遇到登录页、错误页或整页重复不再悄悄去重。考试报告增加 `pagination`，把预期页数、成功页、失败页和超过 50 页的截断与试卷计数分开。若还有可导出的条目则保留并显示部分完成。没有可导出项且有缺页时返回带页码的错误。
- **答案与正文**　填空按显式序号还原，无法定位的混合编号拒绝出包。无编号且作答数量不足时按 DOM 顺序在末尾补空并要求人工核对。普通填空保留判分用文本，复杂答案保留富文本。仅在填空题干的普通文本中替换空位，保留代码缩进。单选多键和有歧义的选项匹配直接报错。
- **离线图片**　扫描题干、两种选项容器、解析、正确答案与原卷作答。带合并单元格的表格在副本上改写图片，避免修改页面。资源请求失败后清除失败缓存。文件签名与基本结构不符、引用未登记图片或缺少 Blob 时拒绝出包。
- **输出脱敏**　启用 `redactTokens` 后，实际请求仍保留原地址，生成可交付的题库、Markdown 与报告时清理链接、警告和失败描述里的 `enc`、`stuenc`。这不删除个人作答、得分或 `cpi`。
- **独立磁盘校验**　先枚举常规文件，再逐项核验对应目录。Markdown 按 JSON 内容顺序逐段匹配，代码示例中的题号不会被误判。缺页且文件自洽时单独警告。详见 [测试说明](TESTING.md)。

---

### 5.5 阶段 6（v2.2.2）修复考试列表误判

2.2.1 实机反馈显示，同一正常考试列表在课程 iframe 和单独打开时，均可能收到两页「收到登录或验证页」错误。页面内置的隐藏验证码弹窗和脚本本身就包含「验证码」等文案。原先在原始 HTML 上匹配这些词，导致列表条目解析之前就拒绝了完整页面。

2.2.2 保留对请求最终地址的检查。列表页在解析后的 DOM 中查找认证提示，忽略脚本、隐藏容器和考试标题，避免普通菜单被当成试卷。认证标题、登录输入框、可见验证提示仍会导致该页被记录为缺页。页码、条目完整性、查看入口与正确答案检查继续生效。离线文档无法执行站点脚本或加载外部样式表，未知的隐藏方式仍可能需要额外适配。

### 5.6 阶段 7（v2.2.3）还原选项中的旧字形

[JR/T 0253—2022 表 A.3](https://www.hxcbc.cn/uploadfile/ueditor/file/202410/172870269945de98.pdf#page=21) 将 GBK 双码字 FE80 的私用码 E844 对应到 U+4723（䜣）。[恭王府博物馆](https://www.pgm.org.cn/pgm/wfls/200903/79c3b9a0c0364aa1b7f840d53a083efb.shtml) 也使用“奕䜣”。[Unicode 对私用字符的说明](https://unicode.org/faq/private_use.html) 指出其含义取决于使用方的约定，因此不能对任意文本全局替换该码点。

单章和批量共用 `extractQuestion`。先用未经修改的选项原文解析作答和参考答案键，再仅对导出副本中普通选项里的“奕”紧接 U+E844 这一组合进行转换。含代码、公式、链接等标记的选项保留原文交由门禁判断。题号、选项键、原码点和目标码点写入 `meta.warnings`，同步到 Markdown 和批量报告。完成弹窗按试卷提示首条修复记录。页面 DOM、通用 Unicode 扫描、远程字体检测及独立磁盘校验规则保持原样。仍然异常的题目在错误信息中列出前八个不同码点。

## 6. 当前代码架构与数据流

### 6.1 项目文件职责

```text
README.md                        工具集首页、快速开始与常见问题
package.json / package-lock.json npm 脚本与测试依赖锁定
src/chaoxing_exporter.user.js    导出器源码（油猴元数据 + 全部核心 + UI + 批量）
scripts/build_console_export.js  构建脚本：从 src/ 源码生成 dist/export_chaoxing.js
dist/export_chaoxing.js          构建产物：Console 粘贴即一键单章导出（不手改）
scripts/verify_disk_exports.cjs  独立磁盘校验器（读取含 batch_report.json 的批量解压目录）
tests/offline_test.cjs           离线测试入口及 jsdom 合成环境
tests/regression_*.cjs          答案、资源、分页、脱敏和独立磁盘校验的回归用例
tests/helpers/synthetic.cjs      纯合成测试 DOM 构造器（虚构题干与选项）
docs/IMPLEMENTATION.md           本文档（实现历程、架构与踩坑根因）
docs/TESTING.md                 测试体系说明与独立磁盘校验器手册
LICENSE / CONTRIBUTING.md        MIT 许可证与贡献规范
docs/EXPORTER.md                 导出器用法、Schema 与页面 API
quiz-app/                        拾题 Web 与 Windows 工作台
```

### 6.2 模块划分（都在一个 IIFE 内，`@grant none`）

1. **富文本序列化器**（`serializeNode` / `renderRichText` / `serializeTable` / `serializeMath`）：
   - 纯文本转 Markdown 但保护 `$…$` LaTeX 不被转义；公式图 `ans-latex-moudle` 解码为 `$LaTeX$`；普通图按 `assetByImg` 映射写成本地 `assets` 相对路径图片引用；空白下划线/填空括号占位；简单表格转 Markdown 管道表并裁掉尾部全空列/行（复杂合并单元格保留 HTML）。
2. **题型与字段提取器**（`detectQuestionType` / `extractQuestion` / `cleanFillBlankText` / `computeFillIsCorrect`）：
   - 输出固定 11 字段 `questions[]`；按题型产出对应形态的答案类型（单选/判断 key 字符串、多选 key 数组、填空逐空字符串数组、主观字符串）。
3. **资产处理模块**（`prepareQuestionAssets` / `fetchImageWithFallback`）：
   - 公式图跳过下载直接计数 `latex_images_converted`；普通图 `include → omit` 回退、跨题 URL 去重与路径分配、跨章网络 Promise 缓存、HTML 登录页拦截。
4. **门禁模块**（`validateBank` / `scanSuspiciousText` / `diagnoseFonts` / `diagnoseRendering`）：
   - 结构、题型、答案、图标/得分一致性、资产 `downloaded` 状态、Unicode 与 NFC、活 DOM 字体与原始 HTML 对照。
5. **打包与下载模块**（`makeZipBlob` / `buildMarkdown` / `triggerDownload`）：
   - 纯 JS Store ZIP（含 CRC32、UTF-8 名称位、重名拒绝）+ 单文件 Blob 下载，规避 Chrome 多下载拦截。
6. **编排与 UI 模块**（`run` / `batchExportReviewed` / `discover*` / `collectExamAssignments` / `resolveExamPaperDetail` / `initCourseBridge`）：
   - 详情页按钮状态同步（未批阅置灰 + MutationObserver 自动恢复）、列表按钮、课程名 `postMessage` 桥接与 `localStorage` 缓存、800ms 节流顺序抓取、`batch_report.json` 汇总与弹窗结果展示、`destroy()` 热更新清理。

### 6.3 数据流示意

**单章（活 DOM）**：
`当前标签页 document` → 检查 `#fanyaMarking` 与非空正确答案 → `diagnoseRendering`（拉原始 HTML 对照确认服务端直出）→ `prepareQuestionAssets`（公式转 LaTeX / 普通图下载 Blob）→ `extractQuestion` 逐题提取 → `validateBank` 门禁 → 通过后用 `makeZipBlob` 打包 JSON + MD + 图片 → 浏览器单 ZIP 下载。

**批量（同源 fetch + DOMParser）**：
`当前列表文档` → 发现条目（作业读当前页 `li[data]`；考试解析 `paging` 配置并跨页拉 HTML 合并 `div[role="option"]`）→ `isReviewed` 初筛（排除未批阅/未交/非查看答卷入口）→ 800ms 节流逐候选获取详情 HTML（作业单跳；考试先查结果页「查看试卷详情」链接，无则跳过，有才跟随第 2 跳并复查正确答案）→ `extractDocumentBank(liveMode:false)` 提取与门禁 → 成功者分配连续目录写入 ZIP，跳过与失败者如实写入 `batch_report.json` → 单个总 ZIP 下载。

---

## 7. 验证方法论与结果汇总

### 7.1 三层验证体系

1. **离线 jsdom 回归测试（`npm test`，当前开源仓库为 42 组全合成测试）**：
   - 开源版本的所有测试数据均由 `tests/helpers/synthetic.cjs` 在代码内**纯合成构造**（虚构题干、选项、占位 ID 与合成图片字节），**不依赖任何真实试卷 HTML 快照或私有导出基线**，任何人克隆仓库即可独立运行通过。
   - 开发迭代期（内部非公开阶段）曾使用脱敏夹具与首章 27 题基线验证向后兼容，确认历次重构没有改变核心字段语义后，在开源整理阶段统一迁移为纯合成测试。
   - 测试覆盖：公式转 LaTeX、普通图片 CORS 回退与跨题去重、多空数组与备选分隔、`undefined` 与缺失 `<dd>` 清理、部分对判定、括号占位边界、无图标客观题推断、负向门禁矩阵、按钮置灰与 MutationObserver 自动恢复、ZIP 往返与脱敏，以及考试跨页合并、`goTest` 排除、两跳第 2 跳零请求跳过、完整批量 ZIP 生成并用独立校验器子进程验证 PASS 与篡改 FAIL。
2. **独立磁盘校验器（`scripts/verify_disk_exports.cjs`）**：
   - 不调用导出脚本里的 `validate`，独立读解压后的磁盘文件，核对 BOM、11 字段、题号连续、答案规则、`is_correct` 一致性、乱码、NFC、Markdown 镜像（逐题比对题干、选项、答案、解析和附件）、目录文件清单与报告完全一致、报告数量守恒。支持命令行参数 `--total / --exported / --failed / --skipped` 校验不同批次。
3. **真实已登录 Chrome 端到端实测**：
   - 验证浏览器真实 `fetch` 跨域行为、真实 Blob ZIP 生成与下载落盘（核对磁盘文件字节数与内存 ZIP 大小一致）、课程名桥接与缓存生效。

### 7.2 历史内部实测结果汇总（聚合指标，不含个人分数；对应数据文件不入开源库）

- **作业批量（某课程，v2.1.0 生成并保留）**：列表 12 项中已完成 7 项全部导出成功（共 **185 题**），跳过待批阅 3 项、未交 2 项；独立磁盘复核通过。
- **考试批量（另一考试课程，由 v2.2.0 生成）**：跨 2 页共 22 项（21 项已完成、1 项已过期只看题），成功导出 **21 份 / 21 份**（成功率 100%），失败 **0**，跳过 **1**（已过期只看题项）；合计 **649 题**（单选 462、判断 81、填空 106），**649/649 题 `max_score` 全部提取**，81 道判断题 `is_correct` 全部为布尔值，客观题一致性错误 **0**；测试标签全部关闭，浏览器恢复原状。
- **开源化隐私整理**：用户的个人导出成果（作业/考试 ZIP 与解压目录）、早期含个人作答的 HTML 测试快照与内部基线均未纳入本开源仓库，而是移存至仓库外的个人私有目录。脚本导出的 JSON 默认保留原链接参数供本人回溯；如需外发请用 `redactTokens: true` 并自行检查 `cpi`、个人分数与作答字段。

---

## 8. 过程中踩过的非页面类坑（工程经验记录）

除了页面结构本身的坑，实现与测试过程中还踩到一些工具/环境层面的坑，记录供后续维护参考：

1. **Chrome 本地网络访问保护**：曾尝试在页面脚本里 `fetch('http://127.0.0.1:…')` 把侦察结果 POST 到本地临时服务，被 Chrome 新版限制公网页面访问本地回环地址的机制拦截；随后停用了该本地端口服务，没有依赖它作为交付链路。
2. **CUA 无障碍自动化工具层的注意点**（仅影响开发期测试，不影响导出器本身）：
   - 测试脚本的超时取消不会保证立刻杀死所有后台异步轮询循环，遗留循环若继续写同一个页面测试输入框会造成“僵尸写入”互相打架；解决办法是关闭对应测试标签页销毁页面环境，并给所有后续循环加上**严格小于外层超时时间的内部上限**。
   - UIA 的 `ValuePattern.SetValue` 和 `getAccessibilityTree` 必须在同一个窗口门面实例、同一份最新快照上紧邻使用，否则会被拒绝或报过期元素；含双引号的输入框值不能按 `= "([^"]*)"` 简单截断，要按 JSON 字符串字面量解码。
   - 对同一个文件并行调用多个编辑工具会发生写覆盖竞争，同文件的修改必须串行；传给编辑工具的 `old_string` 中含源码转义 `'\n'` 时要留意 JSON 参数层面的换行转义。
3. **正则与正交语义别混用**：例如“过滤父链有 `.questionLi` 的节点”看似能去外层容器，实际上遇到“外层也是 `.questionLi` 的分组壳”就会把真子题误删。以“节点是否拥有属于自己的核心子节点（`.mark_name`）”来判断语义角色，比单纯按祖先类名排除稳健得多。

---

## 9. 当前已知边界与后续可扩展点

1. **油猴脚本副本需手动同步**：油猴管理器保存的是用户粘贴进去的脚本副本，项目磁盘上的 `.user.js` 更新后，需在油猴编辑器里重新粘贴并 `Ctrl+S` 保存，新 `@match` 与逻辑才会生效（非油猴用户则每次用最新的 `export_chaoxing.js` 或 `.user.js` 粘贴 Console 即可）。
2. **作业与考试范围**：
   - 作业中仍待批阅/未交的作业，需等老师批阅公布答案后再跑一次批量即可自动纳入。
   - 实验类特殊作答页（实测其 `.qtContent` 为空或题型非标准客观题结构）不在支持范围，脚本会置灰或门禁拦截，不会输出假数据。
   - 考试列表顶部的状态筛选如果用户手动切换过，跨页翻页以当前 URL 参数为基准；默认在「全部 / 未筛选」视图下已验证全部页覆盖正确。
3. **题型覆盖边界**：本机实测的考试样本以单选、判断、填空为主（另有作业覆盖多选与简答）。其它课程若出现复杂组合题（一大题下多套独立 `.mark_name` 子题但属于同一题号、附件作答、音视频主观题），脚本目前的门禁会拦截无法识别的部分或要求人工核对，不会静默拼装错误答案；`options` 中若包含非 A–Z 标签的自定义结构可能需要按实际样本再扩展。
4. **增量与重试**：批量每次全量重抓当前所有符合条件的条目并生成新时间戳 ZIP，暂无“只导新增章节”或“失败篇目单独断点重试”功能；节流间隔固定 800ms（写在常量 `BATCH_THROTTLE_MS`）。这些是刻意的简单保守策略，优先保证稳定和不触发频率风控。
