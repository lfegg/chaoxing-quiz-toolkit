# 拾题 · 学习通题库工具集

**chaoxing-quiz-toolkit** 可以把学习通里已批阅、已公开正确答案的作业和考试导出为 ZIP。将 ZIP 拖进「拾题」，就能在本机练习、重做错题、写笔记和自测。也可以直接阅读包里的 Markdown，或用 JSON 编写自己的工具。

[安装导出器](#安装导出器) · [开始练习](#开始练习) · [校验批量包](#校验批量包) · [开发与测试](#开发与测试) · [参与贡献](CONTRIBUTING.md)

![拾题练习界面，左侧为示例题库，中间为带图单选题，右侧为复习进度和答题卡](docs/quiz-workspace.png)

*图中使用内置示例题库。无需登录学习通即可试用拾题。*

| 组件 | 适用场景 | 运行环境 |
| --- | --- | --- |
| [学习通题库导出器 2.2.3](docs/EXPORTER.md) | 导出单份或整课题库，保存图片，将支持的公式图转为 LaTeX | Chrome + Tampermonkey，也可用 DevTools Console |
| [拾题 1.0.0](quiz-app/README.md) | 练习、自测、错题复习、收藏、笔记和备份 | 浏览器或 Windows x64 |
| [独立磁盘校验器](docs/TESTING.md) | 核对批量报告、JSON、Markdown 和图片 | Node.js |

> [!IMPORTANT]
> 仅处理本人有权查看、已批阅且已公开正确答案的内容。工具不代答、不提交作业或试卷，也不绕过登录、验证或访问权限。请遵守学校和平台的规定。
>
> **请勿公开上传导出包或学习备份。** 文件可能包含个人作答、得分、课程信息和带会话参数的链接。反馈问题时请使用虚构数据，详见[隐私与贡献规范](CONTRIBUTING.md)。

## 安装导出器

只想导出文件时，无需安装 Node.js 或运行拾题。

1. 在 Chrome 中安装并启用 Tampermonkey，按扩展提示允许用户脚本运行。
2. 打开 [chaoxing_exporter.user.js](src/chaoxing_exporter.user.js)，复制完整源码。首次使用时新建脚本并替换默认模板。升级时直接覆盖原脚本内容，避免重复安装。
3. 保存后确认面板显示版本 `2.2.3` 且已启用。登录学习通，刷新课程页，在对应页面点击导出按钮。

| 要导出的内容 | 打开页面 | 点击按钮 |
| --- | --- | --- |
| 一份作业 | 已批阅的作业详情 | 导出本章 |
| 一份考试 | 考试成绩页 → 查看试卷详情 | 导出本章 |
| 整课作业 | 课程 → 作业列表 | 批量导出全部已批阅（N） |
| 整课考试 | 课程 → 考试列表 | 批量导出已公开答案的考试 |

每次导出生成一个 ZIP。单份题库包含 JSON、Markdown 和题目所需的图片。批量包按份分目录，另附 `batch_report.json`，记录成功、跳过、失败及原因。**直接保留原 ZIP**，方便拾题离线显示图片。

临时使用可选择 [Console 脚本](dist/export_chaoxing.js)。使用方法、数据格式（Schema `1.1.0`）和页面 API 见[导出器手册](docs/EXPORTER.md)。

## 开始练习

### 在浏览器中试用

下载并解压本仓库源码，或克隆仓库。在含有 `quiz-app/` 的项目根目录打开终端，使用 Node.js 24 和 npm 运行以下命令。

```sh
npm ci --prefix quiz-app
npm run dev --prefix quiz-app
```

打开 [http://127.0.0.1:18781/](http://127.0.0.1:18781/)，使用期间保持终端运行。首次安装依赖会下载 Electron，仅使用 Web 版时可按[应用说明](quiz-app/README.md)跳过该下载。

1. **试做一道题**。打开内置示例题库，选择答案后点击「提交答案」查看结果。
2. **导入自己的题库**。将单章或批量 ZIP 拖入窗口，核对题量、告警和跳过项，再点击「确认导入」。也支持 JSON 和解压目录。
3. **练习或自测**。练习模式逐题反馈，自测模式交卷后统一判分。可从右侧「待重练」回顾错题，或点击「原卷」核对历史作答。新作答不会改写原卷。

### 在 Windows 上使用

已有本地构建的便携版时，双击 `Shiti-Portable-1.0.0-x64.exe` 即可启动。Git 仓库中不含安装包。在 Windows x64 上安装好上述应用依赖后，可从仓库根目录构建安装版和便携版。

```sh
npm run package:win --prefix quiz-app
```

产物位于 `quiz-app/dist-desktop/`，默认未签名。详见[拾题使用与打包说明](quiz-app/README.md)。

> [!TIP]
> 学习记录保存在当前浏览器站点或桌面应用的本地数据库。更换浏览器、地址、端口或设备时，记录不会自动同步。请先在「备份与恢复」导出完整 ZIP，再到目标环境恢复。只复制便携版 EXE 不会带走进度。

## 校验批量包

单章包在下载前由导出器校验。独立磁盘校验器只检查**已解压且含有 `batch_report.json` 的批量包**。将 ZIP 解压到仓库外的单独目录，在仓库根目录运行以下命令，将示例路径替换为报告所在的文件夹。

```sh
node scripts/verify_disk_exports.cjs "../my-batch"
```

`DISK VERIFICATION PASSED` 表示报告和已导出的文件相互一致。要确认整课是否导全，还需核对以下两项。

- **列表是否完整**。考试批量导出最多读取 50 页。检查 `pagination.complete` 和 `failed_pages`，并将 `summary.total_items` 与页面列表总数对照。
- **每份的处理结果**。查看 `summary.exported`、`failed` 和 `skipped_not_reviewed`。如果有失败或跳过，按 `items` 中的原因逐项核对。实际导出 6 份、失败 1 份的包也可能通过文件校验。

## 常见问题

**为什么「导出本章」是灰色的？**

先确认已进入批阅详情页，并且每道题都能看到正确答案。考试成绩页若没有「查看试卷详情」，请等待教师开放。遇到登录或验证提示时，在浏览器正常完成验证后重试。

**只导入 JSON 后看不到图片怎么办？**

重新选择含图片的原 ZIP，在导入预览中选择「补齐」及对应题库，保留已有练习记录。

**使用 `redactTokens: true` 后可以直接分享导出包吗？**

该选项会遮盖 URL 中的 `enc` 和 `stuenc`。用户标识 `cpi`、课程信息、作答、成绩和图片仍可能包含个人信息。请勿将原包附在公开 Issue 中。

## 开发与测试

导出器和拾题各自维护依赖与版本。建议用 Node.js 24，在仓库根目录依次运行以下命令。自动化测试使用合成数据，无需学习通账号或真实导出包。

```sh
# 导出器与校验器
npm ci
npm test

# 拾题及导入联测
npm ci --prefix quiz-app
npm test --prefix quiz-app
npm run build:web --prefix quiz-app
```

导出器只维护 [src/chaoxing_exporter.user.js](src/chaoxing_exporter.user.js)。`npm test` 会先重新生成 [dist/export_chaoxing.js](dist/export_chaoxing.js)，也可单独运行 `npm run build`。拾题的 Web 构建输出到 `quiz-app/dist/`。

| 文档 | 内容 |
| --- | --- |
| [导出器手册](docs/EXPORTER.md) | 安装、Console、JSON 字段、示例与 API |
| [拾题使用说明](quiz-app/README.md) | 导入、判分、复习、备份与桌面打包 |
| [测试与独立校验](docs/TESTING.md) | 回归用例、命令参数与手动验收 |
| [导出器实现](docs/IMPLEMENTATION.md) · [拾题设计](docs/QUIZ_APP_DESIGN.md) | 数据流、设计取舍与版本演进 |
| [贡献指南](CONTRIBUTING.md) | 提交改动、反馈问题与样本脱敏 |

## 许可

本项目采用 [MIT 许可证](LICENSE)，与学习通官方无隶属或合作关系。仓库不提供真实课程题库。
