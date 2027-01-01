# 回归测试

在仓库根目录执行 `npm ci` 后，根据改动选择测试。自动化用例只使用合成数据，无需学习通账号或个人题库。

## 不打开桌面窗口

| 命令 | 检查内容 |
| --- | --- |
| `npm test` | 重新生成 Console 脚本，验证导出与校验，再测试拾题的导入、判分、练习记录、备份和文件传输 |
| `npm test -w exporter` | 只测[导出器与磁盘校验器](../exporter/tests/) |
| `npm test -w quiz-app` | 只测[拾题单元测试](../quiz-app/tests/unit/) |
| `npm run test:rust` | [原生文件操作](../quiz-app/src-tauri/src/bridge/tests.rs)，包括大小限制、中断清理、原子写入和 HTTPS 限制 |
| `npm run test:e2e` | [无头浏览器回归](../quiz-app/tests/web/)，包括拖入 ZIP、补图、答题、刷新续答、分类、窄屏交互和 PWA 安装入口 |

浏览器测试使用本机 Chrome 和 18782 端口。可用环境变量 `QUIZ_BROWSER=msedge` 切换到 Edge。先运行 `npm run build:web` 再设置 `QUIZ_PREVIEW=1`，可验证生产构建和 Service Worker 离线启动（开发服务器模式下该用例自动跳过）。

## 导出器

修改解析逻辑时，先用[合成页面](../exporter/tests/helpers/synthetic.cjs)复现问题。测试会模拟缺页、验证页、答案不完整和文件损坏等场景，日志里会出现预期的失败提示。看最后的汇总和进程退出码判断结果。

需要复核批量包时，先解压到仓库外。例如，列表有 22 项，预期 21 份成功、1 项跳过，可以运行以下命令。

```sh
npm run verify:exports -- "../我的题库" --total=22 --exported=21 --failed=0 --skipped=1
```

核对报告中的失败和跳过原因。考试还要检查 `pagination.complete`。单章包使用导出器自带的校验，不适用此命令。详见[文件格式与校验说明](../exporter/REFERENCE.md)。

## Windows 桌面版

**以下测试会打开拾题窗口。** 请先确认电脑当前方便测试。它们使用独立的 WebView2 用户目录，结束后清理测试数据。

| 目标 | 构建 | 验证 |
| --- | --- | --- |
| 主程序 | `npm run build:desktop` | `npm run test:desktop` |
| 便携版 | `npm run package:win` | `npm run test:portable` |

[桌面脚本](../quiz-app/tests/desktop/smoke.cjs)检查原生命令拒绝无效输入，并模拟成功的文件传输，验证导入、备份、重启续答和跨用户目录恢复。实际的 Windows 文件选择、保存与取消操作需要[单独实测](WINDOWS_QA.md)。
