# 拾题 Windows 便携版实测任务

请用 CUA 操作真实的拾题窗口和 Windows 文件对话框，验证新版 Tauri 的导入、备份和恢复。只做测试，最后在聊天里报告结果。

## 测试范围

- 当前仓库为 `chaoxing-quiz-toolkit`。从根目录 `release/` 运行 `Shiti-Tauri-Portable-1.0.0-x64.exe`，不要运行安装包或旧版 Electron。找不到便携版就报告缺失，不要自行构建。
- 不修改源码、构建产物、文档或 Git，不打开学习通，不访问真实题库、下载目录或旧版数据。只操作本次启动的实例。不要使用 DevTools、模拟 IPC 或替换文件选择器。
- 测试会弹出原生窗口，开始前确认用户现在方便。每次只打开一个窗口。如果某步失败，记录现场并停止这一项，不要反复弹窗。

## 隔离环境

在系统临时目录创建一个全新文件夹。下面的 PowerShell 命令从仓库根目录执行，启动第一个测试实例。环境变量只在当前测试终端中设置，保留这个终端以便后续启动。

```powershell
$exe = (Resolve-Path -LiteralPath '.\release\Shiti-Tauri-Portable-1.0.0-x64.exe').Path
$testDir = New-Item -ItemType Directory -Path (Join-Path $env:TEMP ('shiti-qa-' + [guid]::NewGuid()))
$env:WEBVIEW2_USER_DATA_FOLDER = Join-Path $testDir.FullName 'profile-a'
$testDir.FullName
Start-Process -FilePath $exe -PassThru
```

确认临时目录生成了 WebView2 数据，并且应用只有内置示例，左上角出现 `SHITI / LOCAL`。如果看到真实题库或隔离未生效，立即停止，不要查看或改动其中的内容。

只在测试目录内准备 UTF-8 合成文件 `练习甲.json`，内容如下。复制一份改名为 `练习乙.json`，同时把标题和题干中的「甲」换成「乙」。再创建子目录 `章节`，放入同样改成「丙」的第三份 JSON。把第三份 JSON 单独打成 ZIP，供另一个空白环境测试拖入。

```json
{
  "meta": { "schema_version": "1.1.0", "chapter_title": "练习甲", "total_questions": 1 },
  "questions": [{
    "index": 1, "type": "single", "stem": "合成题甲，选第一项。",
    "options": [{ "key": "A", "text": "第一项" }, { "key": "B", "text": "第二项" }],
    "user_answer": "", "correct_answer": "A", "is_correct": null,
    "score": null, "max_score": 1, "analysis": null, "assets": []
  }]
}
```

## 操作和预期

1. 先在内置题库答一道题，等「已保存」。点击「导入题库」→「选择 JSON / ZIP」，取消一次，确认没有新题库。再次打开，多选甲、乙，检查两份各一题，再确认导入。
2. 通过「选择文件夹」导入 `章节`，检查丙。回到甲，提交选项 B，确认进入待重练，收藏并添加一条测试笔记。等「已保存」后，正常退出并用同一终端再次启动 `$exe`，检查状态还在。
3. 在「备份与恢复」导出完整备份 ZIP。先取消一次，确认没有成功提示，再保存到测试目录。另存学习进度 JSON。核对文件存在且非空，ZIP 可以解压，JSON 可以解析。不要改写备份内容。
4. 关闭本次实例。在同一终端把 `$env:WEBVIEW2_USER_DATA_FOLDER` 改为 `Join-Path $testDir.FullName 'profile-b'`，再用 `Start-Process -FilePath $exe -PassThru` 打开。确认新环境只有示例。先将丙的题库 ZIP 拖入窗口，核对预览后取消导入。
5. 点「备份与恢复」→「从备份恢复」，通过真实对话框选择完整备份。核对预览后确认恢复。检查甲、乙、丙，甲的错题、收藏、笔记和示例题的图片与作答。正常退出并再次打开核对持久化。

## 报告与清理

逐项列出通过、失败或未测，注明实际 EXE 路径、文件大小、异常提示与最短复现步骤。只关闭本次启动的实例。核实测试目录正是刚才创建的 `shiti-qa-<GUID>` 后，仅清理该目录和本次终端里的临时变量。不要关闭其他窗口或清理用户数据。
