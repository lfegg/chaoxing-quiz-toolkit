# 参与贡献（Contributing）

感谢你对本项目的关注！这是一个纯浏览器端的学习通题库导出工具（油猴脚本 / Console 脚本），我们非常重视**代码单源原则**、**测试自包含无隐私**与**合规边界**。

## 开发与提交前流程

1. 环境要求：Node.js >= 20.19（建议使用 LTS 版本），`npm install` 安装唯一开发依赖 `jsdom`。
2. **只修改唯一手维护源码**：[src/chaoxing_exporter.user.js](src/chaoxing_exporter.user.js)。
   - **不要直接手改 `dist/export_chaoxing.js`**，它由构建脚本自动生成。
3. 运行构建与测试：
   ```bash
   npm run build   # 从 src/ 生成 dist/export_chaoxing.js
   npm test        # 先自动 build，再运行全部纯合成离线测试
   ```
4. 所有测试必须全部通过（退出码 0）后再提交 PR。

## 测试与样本隐私规范（强制）

- 测试文件（`tests/`）**只允许使用纯合成数据或彻底虚构的 DOM**，由 `tests/helpers/synthetic.cjs` 提供构造器。
- **严禁**在仓库中提交包含以下任何内容的 HTML 快照或导出文件：
  - 真实的题干、考试/作业题目原文与标准答案（如有隐私或版权顾虑）；
  - 个人作答（`stuAnswerContent`）、个人得分（`.totalScore` / `score`）；
  - URL 参数中的 `cpi`（用户标识）、`enc`、`stuenc`（会话参数）或真实 `courseId` / `classId` / `workId` / `answerId`；
  - 个人浏览器扩展列表、本地机器上的用户目录绝对路径。
- 需要测试新的页面结构时，请用 `tests/helpers/synthetic.cjs` 中的合成构造器复现该结构的标签层级与类名。

## 提交 Issue 时的脱敏要求

如果你遇到页面结构变化或按钮不工作，需要附带 HTML 片段或截图帮助排查时，**请先自行脱敏**：

1. 不要直接分享完整来源 URL（里面常带 `enc`、`stuenc`、`cpi`）；如附链接，请使用脚本导出的 `redactTokens: true` 结果或手动删除 `enc`/`stuenc`/`cpi` 参数值。
2. 截图遮挡你的姓名、头像、学号、分数、课程名（如课程名不便公开）。
3. 粘贴 DOM 片段时，优先只贴容器层级、标签与 `class` 结构，把正文文本替换为占位文本。
4. 本地个人导出文件建议放在公开项目目录之外保存，仓库 `.gitignore` 默认忽略 `/exports/` 与 `学习通题库_*.zip`。

## 合规边界（必须遵守）

- 本工具只用于提取**你自己账号下已批阅、且教师已公开正确答案**的作业或考试内容，用于个人复习。
- 不接受任何旨在绕过权限、访问未批阅/未公开试卷、自动答题或作弊的功能 PR。
- 代码中不得加入抓取未公开入口（如考试进行中入口）的逻辑；考试两跳逻辑中教师未开放「查看试卷详情」或页面无正确答案时必须保持跳过。

## 文档

- 使用说明与 Schema：[README.md](README.md)
- 实现历程与架构演进：[docs/IMPLEMENTATION.md](docs/IMPLEMENTATION.md)
- 测试与独立校验说明：[docs/TESTING.md](docs/TESTING.md)
