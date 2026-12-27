#!/usr/bin/env node
/**
 * 从唯一手维护源码 src/chaoxing_exporter.user.js 生成 dist/export_chaoxing.js。
 * 不复制、不手改核心逻辑：保证单章 Console 脚本与油猴/批量脚本永远是同一版本核心。
 *
 * 用法：node scripts/build_console_export.js
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src', 'chaoxing_exporter.user.js');
const DEST = path.join(ROOT, 'dist', 'export_chaoxing.js');

const src = fs.readFileSync(SRC, 'utf8');
const stripped = src.replace(/^\/\/ ==UserScript==[\s\S]*?\/\/ ==\/UserScript==\r?\n/, '');

if (stripped === src) {
  throw new Error('未找到 ==UserScript== 元数据块，请检查 chaoxing_exporter.user.js');
}

const header = [
  '/*',
  ' * AUTO-GENERATED FILE — 请勿直接编辑本文件的核心逻辑。',
  ' * 唯一手维护源码：src/chaoxing_exporter.user.js（版本号、题型映射、提取器、门禁均在其中）。',
  ' * 重新生成命令：node scripts/build_console_export.js',
  ' *',
  ' * 用法：在已登录 Chrome 的学习通作业详情页打开 DevTools Console，',
  ' *   1) 可选先设置 window.CHAOXING_EXPORT_OPTIONS = { courseTitle, expectedQuestionCount, jsonFilename, mdFilename, bundleFilename, autoDownload: true }',
  ' *   2) 把本文件全文粘贴进 Console 回车，即自动执行 ChaoxingExporter.run(...) 并下载单包 ZIP（JSON + Markdown + assets/）。',
  ' *   也可设 autoRun:false 只注入 API 与按钮，再手动 await ChaoxingExporter.run(options)。',
  ' * 兼容 API：window.ChaoxingExporter === window.CXQuizExporter（run / validate / buildMarkdown / extractDocumentBank）。',
  ' */'
].join('\n');

const autoRunner = [
  '',
  ';(function () {',
  "  if (typeof window === 'undefined') return;",
  '  var exporter = window.ChaoxingExporter || window.CXQuizExporter;',
  '  if (!exporter) return;',
  '  var opts = window.CHAOXING_EXPORT_OPTIONS || {};',
  '  if (opts.autoRun !== false) {',
  "    var isDetailPath = /\\/work\\/(view|task)/.test(location.pathname) || !!document.querySelector('#fanyaMarking');",
  '    if (isDetailPath) {',
  '      exporter.lastPromise = exporter.run(opts);',
  '    }',
  '  }',
  '})();',
  ''
].join('\n');

fs.mkdirSync(path.dirname(DEST), { recursive: true });
fs.writeFileSync(DEST, header + '\n' + stripped.trimEnd() + '\n' + autoRunner, 'utf8');
console.log('Built ' + path.relative(ROOT, DEST) + ' from ' + path.relative(ROOT, SRC) + ' (' + fs.statSync(DEST).size + ' bytes)');
