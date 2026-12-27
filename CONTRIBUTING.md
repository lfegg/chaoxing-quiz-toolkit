# 参与 chaoxing-quiz-toolkit

仓库包含学习通题库导出器、独立磁盘校验器和拾题工作台。建议使用 Node.js 24 和 npm。以下命令均从仓库根目录运行。

## 修改与验证

### 导出器和校验器

修改 [油猴脚本](src/chaoxing_exporter.user.js) 或 [独立校验器](scripts/verify_disk_exports.cjs)，并在 [tests/](tests/) 中为改动添加合成回归用例。

```sh
npm ci
npm test
```

测试会从油猴脚本重新生成 [Console 入口](dist/export_chaoxing.js)。请将生成文件和对应源码一并提交，避免手工改写构建产物。保持脚本名称和命名空间稳定，便于已安装的用户覆盖升级。

### 拾题工作台

导入测试会调用仓库根目录的导出器，因此首次运行需要安装两套依赖。修改导出格式时请同时运行两边的测试。

```sh
npm ci
npm ci --prefix quiz-app
npm test --prefix quiz-app
npm run build:web --prefix quiz-app
```

界面、文件读写或打包相关的改动可按[拾题使用说明](quiz-app/README.md)运行浏览器和桌面回归。提交 PR 时说明改动原因、验证命令与结果。截图使用内置示例题库。

## 测试与样本隐私规范（强制）

- 导出器与拾题的测试文件**只允许使用纯合成数据或彻底虚构的 DOM**，导出器 DOM 构造器位于 `tests/helpers/synthetic.cjs`。
- **严禁**在仓库中提交包含以下任何内容的 HTML 快照或导出文件：
  - 真实的题干、考试/作业题目原文与标准答案；
  - 个人作答（`stuAnswerContent`）、个人得分（`.totalScore` / `score`）；
  - URL 参数中的 `cpi`（用户标识）、`enc`、`stuenc`（会话参数）或真实 `courseId` / `classId` / `workId` / `answerId`；
  - 个人浏览器扩展列表、本地机器上的用户目录绝对路径。
- 需要测试新的页面结构时，请用 `tests/helpers/synthetic.cjs` 中的合成构造器复现该结构的标签层级与类名。

## 提交 Issue 时的脱敏要求

如果你遇到页面结构变化或按钮不工作，需要附带 HTML 片段或截图帮助排查时，**请先自行脱敏**：

1. 不要直接分享完整来源 URL（里面常带 `enc`、`stuenc`、`cpi`）；优先只提供页面路径。`redactTokens: true` 不会移除 `cpi` 等个人信息。
2. 截图遮挡你的姓名、头像、学号、分数、课程名（如课程名不便公开）。
3. 粘贴 DOM 片段时，优先只贴容器层级、标签与 `class` 结构，把正文文本替换为占位文本。
4. 本地个人导出文件建议放在公开项目目录之外保存，仓库 `.gitignore` 忽略 `/exports/`、ZIP 和拾题进度备份。解压出来的个人 JSON、Markdown 和图片仍可能被 Git 跟踪，请在提交前检查 `git diff --cached`。

## 合规边界（必须遵守）

- 本工具只用于提取**你自己账号下已批阅、且教师已公开正确答案**的作业或考试内容，用于个人复习。
- 不接受任何旨在绕过权限、访问未批阅/未公开试卷、自动答题或作弊的功能 PR。
- 代码中不得加入抓取未公开入口（如考试进行中入口）的逻辑；考试两跳逻辑中教师未开放「查看试卷详情」或页面无正确答案时必须保持跳过。

## 文档

- [项目首页](README.md)与[导出器使用说明、Schema 和 API](docs/EXPORTER.md)
- 实现历程与架构演进：[docs/IMPLEMENTATION.md](docs/IMPLEMENTATION.md)
- 测试与独立校验说明：[docs/TESTING.md](docs/TESTING.md)
