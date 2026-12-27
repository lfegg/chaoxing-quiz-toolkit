# 刷题工作台设计（Web 优先，兼容 Electron）

> **规划中，尚未实现。** 本文定义目标行为、数据约定和验收场景。目录、类型与命令是实现参考。  
> 对接导出器 `2.2.2`。当前题库格式为 `1.1.0`，兼容旧版 `1.0.0`。支持单份 JSON、单章 ZIP、批量 ZIP 和解压后的文件夹。  
> 相关资料见 [导出格式](../README.md)、[导出器实现](IMPLEMENTATION.md) 和 [测试与样本隐私规范](TESTING.md)。

## 1. 产品目标与首版体验

保留 DSH 风格的三栏工作台。左栏选题库，中间专注答题，右栏看进度、定位错题和开始复习。两侧均可独立收起。先交付浏览器上的练习流程，稳定后再增加自测、迁移和桌面打包。

**首版验收场景**　拖入整课 ZIP，选择一份试卷，答错一道题。刷新后，从右栏「待重练」找到它，查看原卷记录，重做答对。次日从「今日复习」再答对一次，该题退出待重练列表。随时可以主动提前重练。原始作答、历史错误和笔记仍在。

- **导入与管理**　批量包按报告拆成独立题库，保留目录顺序。支持分类、标签、搜索、拖拽、置顶和收藏。每份题库单独计算进度。
- **练习与复习**　原卷答错、练习出错和手动加入可以重叠。按题目去重展示待重练数量，逐题保留累计错次。右栏默认突出未做、待重练和今日复习，详细筛选放进「错题」页。
- **原卷只读**　保留原始 JSON 及规范化后的原卷作答。新答案、笔记和收藏独立存储。解析、得分或对错缺失时如实标明，无法可靠自动判分时提供自评。

---

## 2. 技术选型与架构

| 层 | 选型与职责 |
| --- | --- |
| Web 界面 | React + TypeScript 严格模式、Tailwind CSS v4 和 Vite。Zustand 保存界面状态和当前会话的内存视图。 |
| 共享业务 | `src/shared/` 放版本解析、判分、复习和统计纯函数。Zod 校验外部数据，JSZip 读取归档。 |
| 存储 | IndexedDB + Dexie 存原始 JSON、图片 Blob 和学习记录。两端共用表结构，各自独立保存，迁移见第 11 节。 |
| 排版 | `react-markdown`、`remark-gfm`、`remark-math`、`rehype-raw`、`rehype-sanitize`、`rehype-katex` 与 KaTeX CSS。 |
| 验证 | Vitest、Testing Library 和浏览器集成测试。默认用导出器从合成页面生成的 ZIP 验证。 |
| 桌面 | Electron + electron-vite + electron-builder，复用 Web 界面，最后接入原生对话框并打包 Windows 安装版和便携版。 |

通过 `PlatformAdapter` 隔离目录遍历、文件选择和备份保存，业务层只处理相对路径和 `File / Blob`。图片按题库 ID 和路径查找，使用 `URL.createObjectURL` 展示，在组件卸载或切换图片后用 `URL.revokeObjectURL` 释放。

桌面端启用 `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`。默认阻止新窗口与非应用导航，题库链接需用户主动确认，主进程解析并仅将允许的 HTTPS 地址交给系统浏览器。预加载脚本只通过 `contextBridge` 暴露第 10 节所需操作，渲染层不直接访问文件系统。

---

## 3. 项目目录结构（规划）

建议建立独立子目录 `quiz-app/`，单独管理应用依赖，保持导出脚本零运行时依赖。下列目录是完整规划，桌面配置、主进程和预加载脚本在 M4 增加。

```text
quiz-app/
├── package.json
├── tsconfig.json / tsconfig.node.json
├── vite.config.ts                 # Web 纯浏览器开发与构建配置（root 指向 src/renderer 或独立入口）
├── electron.vite.config.ts        # Electron 三端（main/preload/renderer）构建配置
├── tailwind.config / postcss 配置  # Tailwind CSS v4 通过 @tailwindcss/vite 插件接入，无需复杂配置
├── electron-builder.yml           # 桌面 NSIS / 便携包打包配置（产物输出 dist-desktop/）
├── index.html                     # Web 入口 HTML（双端共享 HTML 模板亦可）
└── src/
    ├── shared/                    # ★ 纯 TS 平台无关核心（可脱离浏览器用 Vitest 单测）
    │   ├── types.ts               # 题库 Schema 类型、内部题库模型、进度/错题/分类/会话类型
    │   ├── schema.ts              # 导入 JSON Schema 1.0.0 / 1.1.0 校验与迁移归一化
    │   ├── importer.ts            # ZIP（含 batch_report 批量拆包）/ JSON / 虚拟文件列表 -> 题库列表
    │   ├── grader.ts              # 单选/判断/多选/填空逐空/简答自评判分器
    │   ├── sessions.ts            # 会话恢复、交卷与待自评
    │   ├── backup.ts              # 备份清单校验与恢复映射
    │   ├── stats.ts               # 进度、错题分类与今日复习
    │   └── format.ts              # 题干摘要（去 Markdown 标记生成目录短标题）、填空旧格式解析等
    ├── main/                      # Electron 主进程（仅桌面端编译运行）
    │   ├── index.ts               # 创建窗口、菜单/快捷键、外部链接拦截
    │   └── ipc.ts                 # dialog 打开文件/目录、备份保存对话框、可选的目录递归读取 IPC
    ├── preload/
    │   └── index.ts               # contextBridge 暴露类型安全的 window.desktopBridge
    └── renderer/                  # ★ 共享 UI（Web 与 Electron 共用）
        ├── main.tsx               # React 挂载入口 + Dexie 初始化 + KaTeX CSS 引入
        ├── App.tsx                # 应用顶层：数据初始化、全局快捷键、三栏外壳
        ├── index.css              # Tailwind v4 @import + 自定义滚动条/prose 排版微调
        ├── db/
        │   └── database.ts        # Dexie 数据库定义、表索引、CRUD 事务函数
        ├── services/
        │   ├── platform.ts        # PlatformAdapter 接口定义
        │   ├── webPlatform.ts     # Web 实现（webkitGetAsEntry 遍历目录、<a download> 导出备份）
        │   └── desktopPlatform.ts # Electron 实现（桥接调用 window.desktopBridge，不存在时回退 Web 实现）
        ├── stores/
        │   ├── libraryStore.ts    # 题库状态：题库列表、分类列表、导入任务队列与进度提示
        │   ├── practiceStore.ts   # 当前练习状态：当前题库、题目队列、当前题下标、作答与判分、交卷结果
        │   └── uiStore.ts         # UI 状态：左右栏折叠/宽度、右栏 Tab 与筛选、主题（持久化 localStorage）
        ├── hooks/
        │   ├── useAssetUrl.ts     # Markdown 相对图片路径 -> IndexedDB Blob URL 解析
        │   └── useHotkeys.ts      # 键盘快捷键绑定（输入框聚焦时自动忽略字母快捷键）
        └── components/
            ├── layout/
            │   ├── TopBar.tsx             # 顶栏：左右折叠按钮、题库标题、模式切换、主题切换
            │   ├── ResizableLayout.tsx    # 三栏外壳：左栏 / 中间 flex-1 / 右栏、分隔条拖拽调宽、窄屏抽屉模式
            │   └── ImportDropOverlay.tsx  # 全局拖拽悬停遮罩层
            ├── sidebar-left/
            │   ├── LeftSidebar.tsx        # 左栏容器：导入按钮 + 搜索框 + 分类树/题库列表
            │   ├── DropZoneCard.tsx       # 左栏内嵌「拖拽题库到这里」虚线卡片
            │   ├── CategoryGroup.tsx      # 可折叠分类组（含数量、重命名、删除、新建题库到此分类）
            │   ├── BankListItem.tsx       # 单份题库卡片：标题、来源标签、题数、进度条、错题数角标
            │   └── CategoryManageModal.tsx# 新建/重命名/删除分类弹窗
            ├── practice/
            │   ├── PracticeArea.tsx       # 中间主区容器：顶部模式与筛选条 + 进度条 + 题目区 + 底部操作栏
            │   ├── StemRenderer.tsx       # Markdown + KaTeX + 表格/代码 + 自定义图片组件 + 填空占位高亮
            │   ├── ChoiceOptions.tsx      # 单选/多选/判断选项卡片（选中态、对勾/叉反馈色）
            │   ├── FillInputs.tsx         # 多空逐空输入框（对应 correct_answer 数组下标）
            │   ├── ShortAnswerPanel.tsx   # 简答/计算作答框 +「显示参考答案」+ 自评按钮（对/半对/错）
            │   ├── AnswerFeedback.tsx     # 判分反馈条：对/半对/错、正确答案、你的答案对比、解析与个人笔记
            │   └── ExamResultModal.tsx    # 考试/自测模式交卷成绩单弹窗（一键生成错题重练）
            └── sidebar-right/
                ├── RightSidebar.tsx       # 右栏容器：进度概览卡 + 复习入口 + 视图 Tab + 列表
                ├── ProgressOverview.tsx   # 进度条、正确率、四色状态统计（对/半对/错/未做）
                ├── FilterPills.tsx        # 快捷入口（未做 / 待重练 / 今日复习）
                ├── QuestionTree.tsx       # 目录列表：按题型分组折叠 或 题号平铺，带状态色块与短摘要
                ├── MistakeGroups.tsx      # 错题分类视图：按来源/顽固程度/题型分组的错题列表 + 一键重练
                └── QuestionRow.tsx        # 单行题号项：状态色块 + 题号 + 题型 + 摘要 + 错题次数/星标
```

---

## 4. 三栏布局设计（仿 DSH 风格，左右可收起）

### 4.1 桌面宽屏示意

顶栏高 44px，保留两侧展开按钮、题库标题、练习或自测模式、出题顺序和专注模式。左侧选中「数据结构练习」后，右侧只统计该题库。下表展示第 13 题尚未提交时的界面。

| 左栏 · 题库 | 中间 · 数据结构练习 | 右栏 · 进度 |
| --- | --- | --- |
| ＋ 导入题库　管理分类 | 本轮第 13 / 40 题　单选题　2.5 分 | 已做 12 / 40　正确率 83.3% |
| 拖入 JSON、ZIP 或文件夹 | 以下哪种数据结构遵循先进先出规则？ | 对 10　半对 1　错 1 |
| 搜索题库 | ○ A. 栈 | 未做 28　待重练 3 |
| 作业（7） | ● B. 队列 | 今日复习 2 |
| **数据结构练习**　12 / 40 | ○ C. 堆 | 目录　错题　收藏 |
| 图论复习　5 / 25 | 提交后显示答案、解析和笔记 | **13　单选　先进先出…** |
| 考试（21） | 上一题　收藏　重做　提交　下一题 | 14　填空　排序… |

### 4.2 折叠、调宽与键盘访问

| 行为 | 规则 |
| --- | --- |
| 独立折叠 | 左栏默认 260px，右栏默认 280px。折叠时宽度归零、隐藏边框并禁用隐藏区焦点。专注模式同时收起左右栏，退出时恢复进入前的状态。快捷键见 8.3。 |
| 拖拽调宽 | 分隔条留 6px 热区。左栏 220–380px，右栏 240–400px。双击恢复默认宽度，支持方向键微调。宽度和折叠偏好存入 `quiz.layout.v1`。 |
| 窄屏 | 窗口窄于 1180px 时右栏改为抽屉，窄于 920px 时左栏也改为抽屉。一次只展开一个抽屉，支持 Esc 和点击背板关闭，关闭后焦点返回触发按钮。抽屉状态不覆盖宽屏偏好。 |
| 滚动 | 顶栏和中央底部操作条固定。左栏列表、中央题目和右栏目录独立滚动。动画期间侧栏内容保留用户设定的展开宽度，避免文字反复换行。 |

### 4.3 Tailwind CSS 宽屏外壳示例

下例仅展示布局层级。正式组件还需添加焦点管理、折叠区的 `inert`、可访问的分隔条与窄屏抽屉。

```tsx
// ResizableLayout.tsx 核心结构示意
<div className="h-screen w-screen overflow-hidden bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100 flex flex-col select-none">
  <TopBar />
  <div className="relative flex flex-1 min-h-0 overflow-hidden">
    {/* 左栏：桌面宽屏为并排 push，窄屏为 overlay 抽屉 */}
    <aside
      style={{ width: leftCollapsed ? 0 : `${leftWidth}px` }}
      className="shrink-0 border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden transition-[width] duration-200 ease-out"
    >
      <div className="h-full flex flex-col" style={{ width: `${leftWidth}px` }}>
        <LeftSidebar />
      </div>
    </aside>

    {/* 左分隔条 */}
    {!leftCollapsed && <div onMouseDown={startLeftDrag} className="w-[6px] shrink-0 cursor-col-resize hover:bg-blue-500/50 z-20" />}

    {/* 中间主区 */}
    <main className="flex-1 min-w-0 flex flex-col bg-slate-50 dark:bg-slate-950">
      <PracticeArea />
    </main>

    {/* 右分隔条与右栏同理 */}
    {!rightCollapsed && <div onMouseDown={startRightDrag} className="w-[6px] shrink-0 cursor-col-resize hover:bg-blue-500/50 z-20" />}
    <aside
      style={{ width: rightCollapsed ? 0 : `${rightWidth}px` }}
      className="shrink-0 border-l border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden transition-[width] duration-200 ease-out"
    >
      <div className="h-full flex flex-col" style={{ width: `${rightWidth}px` }}>
        <RightSidebar />
      </div>
    </aside>
  </div>
</div>
```

> 补充：`select-none` 放在整体外壳避免点按钮时选中文字，但题干与解析容器单独加 `select-text` 方便用户复制题目文字。

---

## 5. 导入约定与本地数据模型

### 5.1 单份题库和批量报告分别识别

所有入口共用一个题库解析器。检查 `raw.meta` 是对象、`Array.isArray(raw.questions)` 为真，再按 `raw.meta.schema_version` 选解析规则。顶层 `questions` 是唯一题目来源，Markdown 仅供阅读。

| 输入 | 识别及处理 |
| --- | --- |
| 单份 JSON | 解析为一份题库。引用了本地图片但未提供文件时列出缺图，允许之后补齐。 |
| 无报告 ZIP / 文件夹 | 遍历每个目录中的 JSON，识别顶层 `{ meta, questions }`。单章 ZIP 通常只有一份，允许多份并列。 |
| 有 `batch_report.json` 的 ZIP / 文件夹 | 单独检查报告顶层 `schema_version`、`items` 和 `summary`。当前支持报告 `1.1.0`。保留条目顺序，仅按 `action === 'exported'` 的 `json` 路径定位题库。`failed`、`skipped` 及采集不完整提示单独汇总。 |
| 旧报告、报告损坏或版本未知 | 停止按报告自动拆包并展示原因。允许用户明确改用「扫描目录」逐份校验已知版本的题库。任何版本的报告本身都不能作为题库导入。 |

若有 `pagination` 且 `complete === false`，显示 `loaded_pages.length / expected_pages`、`failed_pages` 和可能的 `page_limit`。即使已导出文件都能导入，也要提示原列表未收集完整。旧包没有分页字段时不推断完整性。

报告中缺文件、同一路径被列两次、报告声明的份数与条目数不符，均须点明异常位置。有效条目可以单独导入。遇到未声明的 JSON 只提示可检查，不自动拿它替代缺失项。多份输入各有独立根目录，见第 6 节。

### 5.2 版本兼容与校验

- **名称**　依次读 `meta.chapter_title`、旧包中的 `meta.title` 或顶层 `title`、去除编号前缀和扩展名的文件名，最后使用「未命名题库」。课程名优先读 `meta.course_title`，再读同一报告的 `course_title`。来源依次取 `meta.diagnostics.paper_kind`、报告 `list_kind`、已知考试路径特征，无法识别填 `manual`。本地改名只更新 `customTitle`。
- **校验**　题库仅接受 `1.0.0` 和 `1.1.0`。题数须非零并与 `meta.total_questions` 一致。题号按数组位置从 1 连续递增，题干及正确答案非空。单选、判断、多选至少有两个选项，键须为不重复的大写字母。单选和判断只接受一个有效键，多选接受不重复的有效键数组。原卷未答时，单选和判断允许空字符串，多选允许空数组，非空作答同样要校验键。数组内重复键、单选 `BD`、不存在的 `Z` 都要提示题号和原因，回滚该份导入。`score`、`max_score` 可为有限数字或 `null`。`is_correct` 可为布尔值或 `null`，不把未知算成答错。
- **当前填空**　`1.1.0` 的 `correct_answer` 和 `user_answer` 均为逐空字符串数组。按正确答案数组长度渲染输入框，保留用户答案中间的空串。例如 `["甲","","丙"]` 必须按原位展示。已结构化的数组不再剥掉形如 `(1)` 的前缀，以免误删答案内容。空数不一致时展示导出警告，保留原始作答，不自行移动原卷答案。
- **旧版填空**　`1.0.0` 字符串只在明确带序号时拆分，兼容 `(1)` 与 `（1）`。按序号填槽，例 `(1) 甲 (3) 丙` 在标准答案明确有三空时归一为 `["甲","","丙"]`。单个无编号答案按一空处理。标准答案编号有缺口、编号重复、序号与正文括号无法区分时保留原文，转自评并说明原因。旧包题型为 `unknown` 时标明未识别，仅在有参考答案时允许用户选择按自评题导入。
- **显示与判分**　保留原始答案和所有 `meta.warnings`。导出器自 `2.2.1` 起对普通填空使用纯文本，`user_id` 可直接比较。较早的 `1.1.0` 包可能含 Markdown 转义，须结合 `meta.exporter_version` 和内容识别。只有确定是旧版转义的普通文本才能将 `user\_id` 还原为 `user_id`。无法区分转义和字面反斜杠、代码、公式、图片等复杂答案转自评。绝不全局删除反斜杠或渲染 HTML 后取文本强行判分。
- **富文本**　渲染题干、选项、原卷作答、参考答案和解析时复用第 8 节的资源解析与过滤规则。旧包缺少资源清单时扫描实际引用并提示缺图。导入摘要显示未自动判分的题数和警告，可按题号查看原因。

### 5.3 题库身份、原始存档与进度

以下类型描述持久化边界。导入先从 `unknown` 校验，再按版本转换到内部模型。原始 JSON 字节按题库实例单独存档，任何规范化、重命名、补图和练习都不改写存档。`bankId` 为随机 UUID，允许两份完全相同的题库各自保存进度。题目键由 `bankId`、双冒号和原题号组成。

```ts
type QuestionType = 'single' | 'multi' | 'judge' | 'fill' | 'short' | 'unknown';
type SourceKind = 'work' | 'exam' | 'manual';
type GradeResult = 'correct' | 'partial' | 'wrong';
type PracticeMode = 'practice' | 'exam';
type Answer = string | string[];
type GradingOptions = { ignoreCase: boolean; ignoreSpaces: boolean };
type GradingRule =
  | { kind: 'choice'; keys: string[] }
  | { kind: 'fill'; alternatives: string[][] }
  | { kind: 'self'; reason: string };

interface QuestionItem {
  key: string;
  bankId: string;
  index: number;
  type: QuestionType;
  stem: string;
  options: { key: string; text: string }[];
  correctAnswer: Answer;             // 展示使用的参考答案
  grading: GradingRule;              // 判分专用，不从界面文字反推
  analysis: string | null;
  maxScore: number | null;
  originScore: number | null;
  originUserAnswer: Answer;
  originIsCorrect: boolean | null;
  assetPaths: string[];
  warnings: string[];
}

interface Category {
  id: string;
  name: string;
  color?: string;
  sortOrder: number;
  collapsed: boolean;
}

interface BankRecord {
  id: string;
  title: string;
  customTitle?: string;
  courseTitle: string | null;
  sourceKind: SourceKind;
  sourceRef?: { courseId?: string; paperId?: string };
  fingerprintVersion: number;
  categoryId: string;
  sortOrder: number;
  tags: string[];
  pinned: boolean;
  favorite: boolean;
  importedAt: number;
  updatedAt: number;
  sourceFileName: string;
  contentHash: string;               // 题目、选项和标准答案，见 6.3
  originHash: string;                // 原卷作答、原卷分数与对错
  missingAssets: string[];
  gradingOptions: GradingOptions;
  questionCount: number;
  warnings: string[];
}

interface QuestionProgress {
  questionKey: string;
  bankId: string;
  attemptCount: number;
  wrongCount: number;                // 仅 wrong，半对另计
  partialCount: number;
  currentStreak: number;
  lastResult: 'unseen' | GradeResult;
  lastUserAnswer: Answer | null;
  lastPracticedAt: number | null;
  manual: 'auto' | 'include' | 'exclude';
  everAddedManually: boolean;        // 手动移出后仍能回看历史来源
  mastered: boolean;
  dueOn: string | null;              // 本地日历日 YYYY-MM-DD
  isFavorite: boolean;
  note: string;
}
```

每道题初始化一行 `progress`，原卷错误可进入复习，但初始练习次数为零、`lastResult` 为 `unseen`。列表先按题库读取进度，再按第 7 节规则派生各项数量。后续若增加统计缓存，须与进度在同一事务更新，并能从记录重建。

### 5.4 会话、判分历史与数据库

```ts
interface SessionItem {
  questionKey: string;
  attemptId: string;                 // 本次作答固定 UUID，显式重做才换
  answer: Answer | null;
  flagged: boolean;
  state: 'empty' | 'draft' | 'pendingSelf' | 'graded' | 'omitted';
}

interface Session {
  id: string;
  bankId: string;
  mode: PracticeMode;
  source: 'all' | 'unseen' | 'mistakes' | 'today' | 'favorites' | 'custom';
  items: SessionItem[];              // 已排好顺序的快照，包含草稿
  cursor: number;                    // 数组下标，从 0 起
  gradingOptions: GradingOptions;
  status: 'active' | 'awaitingSelf' | 'completed' | 'abandoned';
  revision: number;
  updatedAt: number;
  submittedAt: number | null;
}

interface Attempt {
  id: string;                        // 等于 SessionItem.attemptId
  bankId: string;
  questionKey: string;
  sessionId: string;
  result: GradeResult;
  userAnswer: Answer;
  gradedBy: 'auto' | 'self';
  matchedBlanks?: number;
  totalBlanks?: number;
  createdAt: number;
}

// Dexie 表定义示意。所有布尔标记只存为普通列
const stores = {
  banks: 'id, categoryId, importedAt, contentHash, title',
  categories: 'id, sortOrder',
  originals: 'bankId',               // { bankId, rawJson: Blob, rawHash }
  questions: 'key, bankId, &[bankId+index], type',
  progress: 'questionKey, bankId, [bankId+lastResult]',
  sessions: 'id, bankId, [bankId+status], updatedAt',
  attempts: 'id, bankId, questionKey, sessionId, createdAt',
  assetBlobs: '[bankId+relativePath], bankId', // 另存 blob 与文件摘要
  settings: 'key'
};
```

- 布尔值可以作为字段保留，无法充当 IndexedDB 索引键，见 [Dexie 可索引类型](https://dexie.org/docs/Indexable-Type)。首版按 `bankId` 获取记录，在内存筛错题、收藏和到期日。需要索引时加数值列 `0/1`，通过数据库升级回填，并验证新旧数据的索引查询结果。
- 写入过程以 IndexedDB 为准。每次判题在同一读写事务检查会话版本和 `attemptId`，插入唯一历史、更新进度与会话。重复提交直接返回已存结果，旧标签页写入过期版本须提示重新加载。Zustand 只在事务成功后更新已保存状态。
- 预先在事务外完成解压、校验、摘要计算和图片解码。写入失败时保留旧状态，明确提示存储空间不足或写入失败，允许重试。浏览器持久化申请和配额估计只作辅助，不能当作备份。

---

## 6. 左栏导入和分类管理

### 6.1 左栏布局

从上到下依次是「导入题库」「管理分类」、拖拽区、搜索筛选和可折叠分类列表。支持多选 JSON、ZIP 或选择一个文件夹。标题、原文件名和标签均可搜索，可筛选有待重练题、未完成或收藏的题库。

- 首次创建「作业」「考试」「错题专项」「未分类」。新题库按来源建议分类，改名和再次补图不改变分类。允许新建、改名、改色、折叠和调整分类顺序。
- 题库卡片显示名称、来源、题数、待重练数、四段进度条和收藏状态。支持置顶、拖动到分类、通过菜单移动。切换题库先保存当前会话，未交卷时按第 9 节处理。
- 删除分类默认将题库移入「未分类」。若选择连同题库删除，列出题库与学习记录的影响范围，提供备份入口并再次确认。删除题库时在单个事务同步清理该实例的存档、图片、会话、历史和进度，不影响同内容的其他副本。

### 6.2 拖拽、分包与图片定位

1. 左栏卡片、全窗口拖拽和文件选择器共用导入流程。只对外部文件拖拽显示遮罩，在 `dragover` 与 `drop` 阻止浏览器导航。内部移动题库走分类逻辑。目录读取循环调用 `readEntries()` 到返回空数组，覆盖超过 100 项的目录。
2. 每个上传的 ZIP 或根文件夹分配临时 `sourceId`。文件表示为 `{ sourceId, relativePath, readBlob }`，延迟读取。允许公共外层目录。先统一分隔符，再拒绝绝对地址、盘符、路径越界、归一化后重名的条目。限制解压总量、单文件大小和条目数，超限停止当前包并提示原因。
3. `batch_report.json` 中的 `json` 路径相对报告目录解析。题目的资源路径相对对应 JSON 所在目录解析，优先使用 `assets[].local_path` 并检查 Markdown、复杂表格内的 `img` 等实际引用。支持 `meta.assets_directory` 自定义目录。只取同一输入、同一题库目录中的资源，离线显示不访问 `source_url`。
4. 例如卷甲和卷乙都有 `01_作业/assets/q01_img1.png`，导入阶段按 `sourceId + 完整路径` 区分，入库后分别存成 `[甲的 bankId, 'assets/q01_img1.png']` 和 `[乙的 bankId, 'assets/q01_img1.png']`。可解码的图片才入库，缺失或损坏的文件进入补图清单。
5. 按第 5 节校验每一份题库，逐份事务写入。成功的题库保留，单份失败无残留。汇总按报告顺序列出「新增 / 补图 / 重复跳过 / 待确认 / 失败」，另列源端跳过和失败原因。报告声明的导出数应能和导入处理结果逐项核对。

### 6.3 重复导入、补图和副本

来源优先比较可用的课程 ID、试卷或作业 ID，再核对课程名、标题和类型。缺乏可靠标识时提示人工确认。采用版本化指纹。对字段按固定顺序构造数组，保留字符串与数组的边界，用 UTF-8 编码的 JSON 计算 SHA-256。`contentHash` 输入为按原顺序排列的题号、题型、题干、有序选项键与正文、标准答案、满分和解析。`originHash` 输入为按题号排列的原卷作答、原卷对错与实得分。`rawHash` 标记原始 JSON 的精确字节。图片清单另记相对路径、缺失状态和已取得文件的字节摘要。内容指纹不含时间戳、临时 URL 参数或图片是否已下载。

| 情况 | 处理 |
| --- | --- |
| 内容指纹不同，包括选项正文变化 | 新增题库并分配独立 ID。同题干同答案键、B 选项文字不同的两份卷均须保留。 |
| 内容相同，原卷作答、课程或试卷来源不同 | 展示差异，允许另存副本或跳过。保持旧卷记录和源文件不变。 |
| 内容、来源、作答相同，现有图片不冲突，且新包提供缺图 | 提示「可补齐 N 张图」。确认后只添缺失资源，重算缺图清单，不改原始 JSON、ID、笔记、会话或进度。 |
| 相同位置出现不同图片、来源不明、多个实例可匹配 | 停止自动合并，展示差异并请用户选目标、另存或跳过。同路径不同内容的图片禁止静默覆盖。 |
| 相同且没有可补内容 | 默认跳过并显示已有题库，可另存副本。 |

同一批输入也要参与匹配。按当前数据库和已处理条目判断，提交前在事务中复核，避免并发导入互相覆盖。内容指纹只用于查找候选，绝不直接用作实例 ID。

---

## 7. 右栏目录、进度与今日复习

### 7.1 默认显示

未选中题库时提示「在左侧选择或导入一份题库」。选中后，顶部显示题库名、题型分布和切换入口。下方固定显示三项可点击数字「未做」「待重练」「今日复习」。原卷错题可能同时尚未在本软件做过，三项数量不相加。

- **进度**　按每题最近一次已判结果分成对、半对、错、未做，四项之和等于题量。已做数等于前三项之和。正确率为全对数除以已做数，分母为零显示「—」。用文字或图标配合绿、黄、红、灰色，不能只靠颜色。草稿和待自评不覆盖上次已判结果。
- **目录**　支持按题型折叠或题号平铺。单行展示题号、题型、约 20 字的题干摘要、错误次数和收藏状态。图片显示「[图]」，保留公式可读字符。当前题高亮并滚动到可见区域。点击行可跳转，切换队列的规则见第 9 节。
- **错题**　提供全部记录、原卷错题、练习错题、手动加入、顽固错题筛选，默认包含半对、隐藏已掌握。按题型或来源分组。展开后可看原卷和最近一次答案对照、累计错次、连续答对次数与下次复习日。点击「重新练习」按当前筛选生成题目清单。
- **收藏**　展示该题库中标星的题目，支持按当前顺序练习。自测中右栏整体替换为本轮答题卡，禁止通过错题或收藏预览答案。

### 7.2 错题来源与计数

1. 「原卷错题」始终由 `originIsCorrect === false` 决定。`null` 单列为原卷未标注。即使原卷只给部分分，仍按原卷的对错字段展示，不自行补判。导入原卷错误时设置 `dueOn` 为当天。
2. 「练习错题」含本地练习和已交卷自测判错的题。`wrongCount` 只累计全错，`partialCount` 单列半对。开启「包含半对」时将半对历史纳入练习错题来源。关闭后只排除仅因半对而入选的题，不改变历史和原卷数据。「顽固错题」按 `wrongCount >= 2` 筛选。
3. 「全部记录」是原卷、练习和曾经手动加入（`everAddedManually`）的并集，按 `questionKey` 去重。「待重练」在并集上排除 `mastered` 和 `manual === 'exclude'`。左栏徽标、右栏数字和重练入口复用同一规则。详情筛选显示当前命中量，查看已掌握或已移出记录不改变默认待重练数。
4. 「今日复习」是待重练中 `dueOn` 不晚于设备本地今天的题，包含逾期题。先按到期日从早到晚排列，同日按累计错次从多到少，再按题号从小到大。首次打开、跨本地午夜、窗口恢复和练习结果写入后重算。清空时显示下一次复习日期或「今日已完成」。

### 7.3 错题状态转换

| 事件 | 累计与掌握度 | 复习日期 |
| --- | --- | --- |
| 新做错 / 半对 | 对应计数加一，连续答对归零，取消掌握。先前手动移出的题自动恢复为 `auto` | 当天 |
| 未掌握错题首次答对（含暂时被半对筛选隐藏的题） | 连续答对加一，仍未掌握 | 本地日历次日，仍可从「待重练」提前练 |
| 连续答对达到两次 | 标为已掌握，保留各项累计和来源 | 置空，退出默认待重练 |
| 没有错题来源的普通题答对 | 更新作答次数和连续答对次数 | 不安排复习 |
| 手动加入 / 取消掌握 | 手动加入设 `include` 并保留手动来源。两种操作都恢复未掌握、连续答对归零，保留历史 | 当天 |
| 手动掌握 / 移出 | 前者设置 `mastered`，后者设置 `exclude`。保留成绩、笔记及原卷标记 | 置空 |

同一题「错、错、对、对」后的累计全错为 2，连续答对为 2，待重练计数依次为 1、1、1、0。重复点击同一判题按钮只产生一次结果。已掌握后再次出错会重新进入复习。已掌握或手动移出的题再次答对时保留原有移出状态和空复习日期。筛选开关只影响显示，关闭「包含半对」期间也照常记录半对及其复习日期。

---

## 8. 中间答题区与判分规则

顶部显示题库名、练习或自测模式、出题范围和「本轮第 3 / 40 题」。卡片顶部保留原卷题号、题型以及满分，缺失时写「满分未标注」。练习中可展开原卷作答、对错和得分。自测交卷前隐藏这些入口。

### 8.1 题干、图片与反馈

- 题干、选项、解析和富文本答案统一经 Markdown、GFM、KaTeX 组件渲染。普通填空候选按纯文本显示，避免把下划线和星号解释为样式。保持代码缩进、公式反斜杠和 `__init__` 等标识符。只高亮明确的题干空位，空位数和标准答案数组不符时提示核对。
- 需要解析原始 HTML 的字段先用 `rehype-raw` 解析，紧接着用 `rehype-sanitize` 过滤，再交给受信任的数学渲染器。允许必要的段落、上下标、换行、表格、合并单元格和受控图片，移除脚本、事件属性、危险链接和外部资源。图片只通过当前题库的 `[bankId, relativePath]` 查本地 Blob，组件卸载或切图时释放 URL。
- 缺图用占位框显示相对路径和「导入原 ZIP 补图」。题干、选项或标准答案缺少关键图片时允许跳过，暂停自动判分并说明原因。可在补齐资源后继续。只有解析图片缺失时仍可正常判题。
- 判题后展示对错、你的作答、参考答案、逐空或逐项反馈。`analysis === null` 时显示「源页面未提供解析」。笔记独立保存在 `progress.note`，输入后保存，失败时保留编辑内容并提示重试。

### 8.2 五种题型

| 类型 | 作答与判分 |
| --- | --- |
| 单选 | 按原顺序显示全部选项，按唯一键匹配。默认选中后提交，练习可开启点选即判。 |
| 判断 | 直接渲染导出的 `options`。如 `A. 错 / B. 对` 且 `correct_answer` 是 `A`，选择「错」才判对。禁止重排或按固定正反顺序补写标签。 |
| 多选 | 勾选后提交，比较无重复键的集合，顺序无关。漏选、多选或错选都算错，分别列出漏选和错选。 |
| 填空 | 按空位独立输入，Tab 切换。逐空匹配该空候选，全部命中为对、命中部分为半对、均未命中为错。部分留空按未命中处理。任一空存在复杂答案或含义不确定时整题转自评，保留原始参考答案。 |
| 简答、计算及需自评的题 | 保存草稿。练习可主动「显示参考答案」，再选择答对、部分掌握或答错。自测到交卷后才可自评。自评结果按同一套规则写进历史，并注明「自评」。 |

**填空比较**　仅针对确认可自动判分的纯文本。先按每空内容中的半角或全角分号拆备选，去掉候选首尾空白与空候选。`ALU;算术逻辑运算单元` 可接受二者之一。分号可能是代码或公式本身、拆分后没有有效候选时转自评。比较默认只做 NFC 规范化和首尾去空白，保留内部空白及大小写。按题库提供两个独立开关，均默认关闭。`MB` 与 `Mb`、`a b` 与 `ab` 默认不同。改动设置只影响新建会话，既往成绩不重算。

```ts
function gradeBlank(input: string, alternatives: string[], opts: GradingOptions): boolean {
  const normalize = (text: string) => {
    let value = text.normalize('NFC').trim();
    if (opts.ignoreSpaces) value = value.replace(/\s+/gu, '');
    if (opts.ignoreCase) value = value.toLowerCase();
    return value;
  };
  const value = normalize(input);
  return value !== '' && alternatives.some(item => normalize(item) === value);
}
```

### 8.3 固定操作栏和快捷键

底部提供上一题、收藏、重做、提交、下一题和结束入口。练习完全未答时不允许直接判题，可跳过。查看参考答案进行自评是单独操作。自测改为上一题、疑问标记、下一题和明确的「交卷」按钮。

| 快捷键 | 行为 |
| --- | --- |
| A–Z，1–9 | 字母按实际选项键选取，数字按显示位置选取。没有对应选项时不操作。B、C 仅用于选择选项。 |
| Enter | 练习中先提交、已判后再下一题。自测中只前进，永不自动交卷。 |
| ← / → | 上一题 / 下一题 |
| Shift + F / Shift + R | 收藏当前题 / 打开错题重练确认，仅练习可用 |
| Shift + M | 标记或取消已掌握，仅练习可用 |
| Ctrl/Cmd + B / Ctrl/Cmd + Alt + B | 左栏 / 右栏开关 |
| Ctrl/Cmd + . | 专注模式 |

先判断修饰键，再匹配无修饰的选项键。输入框、文本区、可编辑内容、输入法组字、弹窗及按键长按期间禁用全局答题快捷键。保留原生控件的 Enter、空格和 Tab 行为。所有快捷操作都有可点击按钮。

---

## 9. 练习、自测与会话恢复

### 9.1 共用会话

1. 选全部、随机、未做、错题、今日复习、收藏或自定义题型。先生成一次题目顺序，再保存 `Session.items`、下标、模式和判分偏好。沿用原题号，与轮次位置分开显示。重开或刷新时读取快照，不重新洗牌或按最新错题集改写本轮题序。
2. 选择、编辑、标记疑问和切题均保存草稿。限制写入频率时保证同一会话串行更新，失焦、切题和切库前等待最近的写入。界面区分「保存中 / 已保存 / 保存失败」。打开题库时提供「继续上次」或「新开一轮」，有未交卷自测时须明确选择保留、继续或放弃。
3. 练习提交后锁定本次答案并立即反馈。返回上一题只查看结果。「重做本题」为这一题分配新 `attemptId` 并清空本次作答，不删原历史。查看参考答案后待自评的题保存为 `pendingSelf`，关闭重开可继续自评。
4. 点目录里本轮外的题，先提示切换为全卷或取消。答题过程中右栏数字实时变化，本轮清单保持不变。结束练习时，有待自评项则进入 `awaitingSelf`，其余转为 `completed`。结束后展示本轮结果和剩余待练数，可按最新清单「再练剩余题」。结果按本轮每题当前 `attemptId` 统计，重做前的旧记录只进历史。

### 9.2 自测与交卷

| 会话状态 | 允许的操作和信息 |
| --- | --- |
| `active` | 保存并修改草稿、标记疑问。答题卡只显示已答、未答、疑问。隐藏原卷作答、解析、笔记、历史反馈、错题预览、本轮正确数和提前自评入口。答题过程不写入判分历史。 |
| 交卷 | 先展示未答数并确认。在单个事务中读取当前版本，冻结答案及交卷时间，自动判分并写入历史，记录未答和待自评。有待自评项进入 `awaitingSelf`，否则直接进入 `completed`。重复交卷、双击或刷新恢复直接读取已提交结果。失败则整次回滚，仍可续答。 |
| `awaitingSelf` | 显示已判客观题结果和待自评数。逐题展示参考答案，按原 `attemptId` 保存一次自评，最后一题完成后切换到 `completed`。 |
| `completed` | 只读成绩、解析和自评记录。可将本轮错题和选中的半对题生成新的练习会话。 |
| `abandoned` | 放弃未交卷的自测，未提交草稿不计入练习历史。 |

- 完全未答标为 `omitted`，单列未答数。计入本轮应答总数，得分按零处理，不创建练习错误记录。因关键图片缺失无法作答的题在开始自测前列明，允许补图或明确从本轮移除。
- 优先显示「自动判分题全对 18 / 24、半对 2、错 3、未答 1、另有 3 题待自评」等分项。分母包含本轮全部可自动判分题。待自评不计为错，未完成自评时不显示最终总分。
- 所有入选题均有大于零的满分且自评完毕才展示估算分。全对取满分，错和未答为零，填空部分对按命中空数比例，自评「部分掌握」按一半满分。说明这是本地规则，缺满分时仅列题数和正确率，不用原卷得分代替新成绩。

---

## 10. 平台适配层

```ts
interface VirtualFile {
  sourceId: string;
  relativePath: string;
  readBlob(): Promise<Blob>;
}

interface PlatformAdapter {
  kind: 'web' | 'electron';
  openFilesDialog(): Promise<VirtualFile[]>;
  openDirectoryDialog(): Promise<VirtualFile[]>;
  readDataTransfer(dt: DataTransfer): Promise<VirtualFile[]>;
  saveBlobToUser(blob: Blob, name: string): Promise<'requested' | 'saved' | 'cancelled'>;
}
```

- Web 端使用文件选择、目录选择和拖拽 API。浏览器下载只能确认已请求时返回 `requested`，不声称已写入磁盘。
- 桌面端优先复用浏览器文件能力。原生对话框和文件写入由主进程负责，限制为用户选择的范围。通过 IPC 传递可序列化的文件描述与受限句柄，渲染层再包装成 `VirtualFile`。主进程校验来源、参数、路径和大小，禁止向渲染层提供任意路径读取能力。实际写入成功后返回 `saved`，取消对话框返回 `cancelled`。保存失败必须显示原因。

---

## 11. 持久化、备份与迁移

### 11.1 本地保存

题库、原始文件、资源、进度、会话和笔记保存在当前应用的 IndexedDB 中。`settings` 记录 `lastActiveBankId` 及各题库的 `lastSessionId`。界面宽度和外观偏好存入 `localStorage`。浏览器与桌面版有各自的存储位置，需要通过备份迁移。清站点数据、更换浏览器配置、重装或清理应用数据可能丢失本地进度。清空前展示影响范围、备份入口和二次确认。

### 11.2 两种备份

| 形式 | 包含 | 恢复条件 |
| --- | --- | --- |
| 学习进度 JSON | 备份格式版本、指纹算法版本、导出时间、题库实例映射、原卷指纹、内容指纹、资源摘要清单、分类与题库偏好、进度、笔记、收藏、历史、会话和草稿 | 不含原始 JSON 或图片。在新设备先导入对应题库，再按实例匹配进度。 |
| 完整 ZIP | 上述进度 JSON、按实例 ID 隔离的原始 JSON 字节、图片及校验清单 | 可在空数据库恢复。原本缺失的图片仍列为缺失，不声称恢复未导入的资源。 |

完整备份保留最初的题库 JSON，包含其中的原卷作答、分数和可能存在的个人链接参数。补图只影响资源清单。不会原样重建整个源 ZIP、批量报告或阅读版 Markdown。两种备份都含个人学习数据，导出前明确提示妥善保存，默认不上传。日志、截图和测试报告不展示原始链接、作答、笔记或个人成绩。

### 11.3 恢复和冲突处理

1. 识别独立的备份格式，检查版本、必需文件、摘要、题数、引用关系和键的唯一性。未知版本、损坏或越界路径不得写入。完整包按第 5 节重新解析原始题库并核对内容。
2. 优先匹配实例 ID 且内容和原卷指纹一致的题库。跨设备 ID 不同，须同时匹配内容、原卷和已有图片摘要。多份候选、来源差异、图片冲突或未找到匹配项时列出原因，允许选定兼容实例、先补导或跳过。禁止仅凭标题或题号套用进度。
3. 展示新增、跳过和可能覆盖的记录数。既有进度默认保留，用户明确选择才替换。完整包可另存副本。一次恢复建立旧 ID 到新 ID 的映射，同步重写题目键、分类、会话和历史引用。副本另建会话与作答 ID，避免共享记录。
4. 事务写入所选范围，失败时原数据不变。相同备份重复恢复不累加错次或历史。成功后重建统计，核对原卷原始字节、缺图、笔记、复习日期和未完成的会话。

---

## 12. 实施顺序与验证方式

先用真实导出流程生成合成样本，再开展界面工作。Web 端优先完成一次可恢复的复习过程。工程初期仅保留平台接口，桌面环境和打包工具放在最后接入。

| 阶段 | 交付内容 | 进入下一阶段前的验证 |
| --- | --- | --- |
| M0　Web 工程 | 独立 `quiz-app/`、Vite + React + TypeScript + Tailwind、Vitest、Dexie 和平台接口 | Web 开发入口可打开，能检查类型、执行测试和构建静态包。 |
| M1　数据与判分 | 导入器、旧格式迁移、内容和原卷指纹、资源配对、判分与错题状态 | 从导出器生成的单章和批量 ZIP 可直接导入。第 13.1 节数据层用例通过，界面与浏览器行为留到 M2 验证。 |
| M2　Web 练习 | 三栏、分类、按题作答、原卷对照、图片和公式、收藏笔记、进度、错题重练与今日复习 | 浏览器完成第 1 节验收场景。刷新、切库和补图后进度仍在。 |
| M3　自测与迁移 | 会话续答、疑问标记、交卷、待自评、两类备份和恢复冲突处理 | 刷新保持随机题序，重复交卷不重复计数。空数据库还原和已有数据冲突均有测试。 |
| M4　桌面与打磨 | Electron 主进程、预加载、平台桥接、原生对话框、暗色模式及 Windows 安装包与便携包 | 在独立目录运行桌面包并实测导入、关闭重启、备份迁移。Web 静态包同步回归。 |

**测试来源**　从 [合成样本生成器](../tests/helpers/synthetic.cjs) 生成虚构页面，复用 [离线测试](../tests/offline_test.cjs) 的模拟请求与下载方式，让当前导出器实际生成 JSON、单章 ZIP 和有报告的批量 ZIP，再交给导入器。另设旧版 `1.0.0` 与早期 `1.1.0` 合成夹具。异常样本在测试内复制后单独修改，保留原样例用于对照。可选真实样本只从仓库外的 `QUIZ_PRIVATE_SAMPLE_DIR` 读取，未设置时跳过，公开测试不依赖个人文件。

**建议验收命令**　在未来的 `quiz-app/` 内运行 `npx vitest run`、`npx tsc --noEmit`、`npm run build:web`。M2 起加入浏览器交互与 IndexedDB 集成测试，M4 再运行桌面构建和安装测试。记录实际结果、未通过项和未验证的平台。当前仓库的 `npm test` 只覆盖导出器。

---

## 13. 验收清单

### 13.1 导入与判分

- [ ] 同一题库由单份 JSON、无报告单章 ZIP、报告批量 ZIP 和解压目录导入，题数、题序、选项和答案一致。报告本身不进题库。跨目录、跨 ZIP 同名图片互不串用。
- [ ] 批量包分页不完整，或含失败、跳过、缺文件、重复路径或声明数不符时逐项报告。未知报告与未知题库版本分别处理，`99.9.9` 题库不得当成受支持版本导入。
- [ ] 单选 `BD`、多选重复键或原卷选项 `Z` 报错并显示题号。反序判断 `A. 错 / B. 对` 选择 A 时按导出的正确键判分。多选顺序不同但集合相同判对。
- [ ] 旧版带序号填空、中间空缺失、`1.1.0` 逐空数组、分号备选和跨版本 `user_id` 均有样本。默认区分 `MB` 与 `Mb`、`a b` 与 `ab`。复杂代码、图片和歧义答案转自评。
- [ ] 同题干同正确键、不同选项正文的卷子可并存。原卷作答不同或相同路径图片不同须提示。先导缺图 JSON、练习并写笔记，再导完整 ZIP，保留 ID、进度与原始字节，补图后离线可读。
- [ ] 断网后题干、选项、参考答案、原卷作答、解析和合并单元格里的本地图片可显示。公式、代码缩进和上下标正确，损坏图片有占位。存储空间不足时该份题库写入完整回滚。

### 13.2 Web 练习

- [ ] 左右栏分别折叠、同时收起、拖拽调宽、刷新记忆、窄屏抽屉、独立滚动及固定操作栏正常。文件拖入不跳转，分类拖拽不触发文件导入。重命名、移动、置顶和收藏重开后保留。
- [ ] 同一道题同时属于原卷错题、练习错题和手动加入时只计一题。执行错、错、对、对，核对待重练数依次为 1、1、1、0。切换半对、手动移出、重新出错、跨午夜和逾期复习均有覆盖。
- [ ] 在真实浏览器 IndexedDB 写入后按题库读回并筛选错题和收藏。四种进度数之和等于题量。切题、切库和刷新后草稿、笔记及掌握状态恢复，原卷数据保持不变。
- [ ] B、C 键仅选择选项。输入法组字和编辑笔记时不触发全局快捷键。重做显式增加一次历史，重复提交同一答案事件只算一次。

### 13.3 自测、迁移和桌面

- [ ] 自测交卷前所有区域均不显示参考答案、对错或历史反馈。刷新保持随机题序、当前位置、答案与疑问标记。提交失败仍可续答。重复交卷或两个标签页提交都只产生一组记录。
- [ ] 未答和待自评单列，未完成自评或缺满分时不显示最终总分。自评途中退出可恢复，全部评完可按本场错题重新练习。
- [ ] 进度 JSON 在重新导入题库后可映射到新实例。完整 ZIP 可在空数据库恢复原始字节、资源、会话和进度。重复恢复、同名不同卷、重复实例、文件损坏、已有进度冲突均有验证。
- [ ] Electron 开启进程隔离与沙箱，禁止渲染层直接调用 Node。实测原生文件选择、跨端迁移、关闭重开、Windows 安装与便携运行。清除数据和卸载的影响有说明。

---

## 14. 后续可选增强

1. 在「今日复习」基础上提供可配置的间隔重复计划，允许已掌握题按 1、3、7、15 天等间隔重新出现。
2. 支持题干和选项全文检索、跨题库组卷。
3. 对有疑义的答案提供个人修订层，保留原始 JSON 和修订历史。
4. 桌面端可选择监控指定导出目录，发现新包时提示导入。
