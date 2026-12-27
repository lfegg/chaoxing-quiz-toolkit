/*
 * AUTO-GENERATED FILE — 请勿直接编辑本文件的核心逻辑。
 * 唯一手维护源码：src/chaoxing_exporter.user.js（版本号、题型映射、提取器、门禁均在其中）。
 * 重新生成命令：node scripts/build_console_export.js
 *
 * 用法：在已登录 Chrome 的学习通作业详情页打开 DevTools Console，
 *   1) 可选先设置 window.CHAOXING_EXPORT_OPTIONS = { courseTitle, expectedQuestionCount, jsonFilename, mdFilename, bundleFilename, autoDownload: true }
 *   2) 把本文件全文粘贴进 Console 回车，即自动执行 ChaoxingExporter.run(...) 并下载单包 ZIP（JSON + Markdown + assets/）。
 *   也可设 autoRun:false 只注入 API 与按钮，再手动 await ChaoxingExporter.run(options)。
 * 兼容 API：window.ChaoxingExporter === window.CXQuizExporter（run / validate / buildMarkdown / extractDocumentBank）。
 */
/*
 * chaoxing_exporter.user.js — 学习通题库导出唯一手维护源码
 *
 * 本文件同时支持两种运行方式：
 * 1) 油猴（Tampermonkey / Violentmonkey）用户脚本：按 @match 自动在详情页、作业列表 iframe 注入按钮，并在课程顶层页做课程名桥接。
 * 2) DevTools Console 直接粘贴/注入：在详情页注入「导出本章」按钮，也可调用 await ChaoxingExporter.run(options) 或 CXQuizExporter.run(options)。
 *
 * dist/export_chaoxing.js 由 scripts/build_console_export.js 从本文件自动生成（粘贴到详情页 Console 后默认立即导出），
 * 不要直接修改生成文件中的核心逻辑。
 *
 * 核心约束：不写死任何章节题干、答案、课程名、文件名或题量；只依赖页面结构、通用题型映射与校验门禁。
 */
(function () {
  'use strict';

  // 若旧版本已注入过，先清理旧 UI、定时器和事件监听，保证重复粘贴/热更新不冲突。
  if (window.CXQuizExporter && typeof window.CXQuizExporter.destroy === 'function') {
    try { window.CXQuizExporter.destroy(); } catch (_) { /* ignore cleanup errors */ }
  }

  const VERSION = '2.2.3';
  const SCHEMA_VERSION = '1.1.0';
  const BATCH_REPORT_SCHEMA_VERSION = '1.1.0';
  const BLANK_PLACEHOLDER = '______';
  const BATCH_THROTTLE_MS = 800;
  const REVIEWED_STATUSES = new Set(['已完成', '已批阅']);
  const BRIDGE_TAG = '__cxq_exporter_v2__';
  const GUARD_KEY = '__CXQ_EXPORTER_V2_LOADED__';

  const DEFAULT_OPTIONS = Object.freeze({
    jsonFilename: null,
    mdFilename: null,
    assetsDir: 'assets',
    courseTitle: null,
    exportedAt: null,
    expectedQuestionCount: null,
    autoDownload: true,
    downloadAssets: true,
    bundleZip: true,
    bundleFilename: null,
    autoRun: true,
    allowUnknownTypes: false,
    redactTokens: false
  });

  const TYPE_MAP = Object.freeze({
    '单选题': 'single',
    '单项选择题': 'single',
    '单选': 'single',
    '多选题': 'multi',
    '多项选择题': 'multi',
    '多选': 'multi',
    '不定项选择题': 'multi',
    '不定项': 'multi',
    '判断题': 'judge',
    '判断': 'judge',
    '填空题': 'fill',
    '填空': 'fill',
    '简答题': 'short',
    '简答': 'short',
    '论述题': 'short',
    '论述': 'short',
    '名词解释': 'short',
    '计算题': 'short',
    '计算': 'short',
    '应用题': 'short',
    '证明题': 'short',
    '综合题': 'short',
    '分析题': 'short',
    '材料分析题': 'short',
    '编程题': 'short'
  });
  const ALLOWED_TYPES = new Set(['single', 'multi', 'judge', 'fill', 'short', 'unknown']);
  const TYPE_LABELS = Object.freeze({
    single: '单选题',
    multi: '多选题',
    judge: '判断题',
    fill: '填空题',
    short: '简答题/主观题',
    unknown: '未知题型'
  });
  const EXPECTED_QUESTION_FIELDS = ['index', 'type', 'stem', 'options', 'user_answer', 'correct_answer', 'is_correct', 'score', 'max_score', 'analysis', 'assets'].slice().sort();
  const GENERIC_TITLES = new Set(['作业详情', '作业列表', '查看详情', '考试列表', '查看试卷', '提示', '个人空间', '学习通', '课程', '任务']);

  const state = {
    mode: 'idle', running: false, courseTitle: null, courseId: null, ui: null,
    listObserver: null, detailObserver: null, detailObserverTimer: null, detailUngradedDisabled: false,
    messageHandlers: [], bridgeTimers: []
  };
  let api;

  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function normalizeText(value) {
    return String(value == null ? '' : value)
      .replace(/[\u200b\ufeff]/g, '')
      .replace(/\s+/gu, ' ')
      .trim();
  }

  function textOf(element) {
    return normalizeText(element ? element.textContent : '');
  }

  function normalizeWhitespaceKeepEdges(value) {
    return String(value == null ? '' : value).replace(/[\u200b\ufeff]/g, '').replace(/\s+/gu, ' ');
  }

  function padNumber(value, width) {
    return String(value).padStart(width, '0');
  }

  function errorMessage(error) {
    return String(error && error.message ? error.message : error);
  }

  function escapeMarkdownText(value) {
    return value.replace(/\\/g, '\\\\').replace(/([`*_[\]<>$~])/g, '\\$1');
  }

  function wrapInline(prefix, suffix, inner) {
    const match = inner.match(/^(\s*)([\s\S]*?)(\s*)$/);
    if (!match[2]) return inner;
    return match[1] + prefix + match[2] + suffix + match[3];
  }

  function maxBacktickRun(text) {
    let max = 0;
    for (const match of text.matchAll(/`+/g)) max = Math.max(max, match[0].length);
    return max;
  }

  function serializeInlineCode(raw) {
    const code = raw.replace(/\r\n?/g, '\n').replace(/\n/g, ' ');
    const ticks = '`'.repeat(maxBacktickRun(code) + 1);
    const needsSpace = /^`|`$/.test(code) || (/^ /.test(code) && / $/.test(code));
    return needsSpace ? ticks + ' ' + code + ' ' + ticks : ticks + code + ticks;
  }

  function languageFromClass(className) {
    const text = String(className || '');
    const match = text.match(/(?:language|lang)-([\w+#.-]+)/i) || text.match(/brush:\s*([\w+#.-]+)/i);
    return match ? match[1] : '';
  }

  function serializePre(element) {
    const codeEl = element.querySelector('code') || element;
    const code = String(codeEl.textContent || '').replace(/\r\n?/g, '\n').replace(/\n+$/g, '');
    const language = languageFromClass(element.className) || languageFromClass(codeEl.className);
    const ticks = '`'.repeat(Math.max(3, maxBacktickRun(code) + 1));
    return '\n\n' + ticks + language + '\n' + code + '\n' + ticks + '\n\n';
  }

  // 学习通公式图片 <img class="ans-latex-moudle" data="..."> 的 data 是 URL 编码的 JSON 字符串 LaTeX 源码。
  function formulaLatexFromImg(img) {
    if (!img || typeof img.getAttribute !== 'function') return '';
    const raw = img.getAttribute('data') || '';
    if (!raw) return '';
    const cls = String(img.getAttribute('class') || '').toLowerCase();
    if (!cls.includes('latex')) return '';
    let decoded = '';
    try { decoded = decodeURIComponent(raw); } catch (_) { return ''; }
    let tex = '';
    try {
      const parsed = JSON.parse(decoded);
      if (typeof parsed === 'string') tex = parsed;
    } catch (_) { /* fallback below */ }
    if (!tex) tex = decoded.replace(/^"|"$/g, '').replace(/\\\\/g, '\\');
    return tex.trim();
  }

  const MATH_SPAN_SPLIT = /(\$\$[\s\S]+?\$\$|\$[^$\n]+?\$)/g;

  function isMathSpanPart(part) {
    if (!part || part[0] !== '$') return false;
    if (part.startsWith('$$')) return part.endsWith('$$') && part.length > 4;
    return part.endsWith('$') && part.length > 2;
  }

  function cleanMathBackslashes(text) {
    return String(text || '').split(MATH_SPAN_SPLIT).map((part) => (isMathSpanPart(part) ? part.replace(/\\\\(?=[a-zA-Z])/g, '\\') : part)).join('');
  }

  // 纯文本中的 $...$ / $$...$$ 公式片段保留 LaTeX 原文（不转义 $、\、_ 等），非公式片段按普通 Markdown 文本转义。
  function escapeTextPreservingMath(rawText) {
    const raw = String(rawText || '');
    if (!raw.includes('$')) return escapeMarkdownText(raw);
    return raw.split(MATH_SPAN_SPLIT).map((part) => {
      if (!part) return '';
      if (isMathSpanPart(part)) return cleanMathBackslashes(part);
      return escapeMarkdownText(part);
    }).join('');
  }

  // 只处理填空题干的文字节点。代码、公式、图片路径及标识符中的下划线不是空位。
  function normalizeBlankTokens(text, escapeMarkdown, fillStem) {
    return text.split(MATH_SPAN_SPLIT).map((part) => {
      if (isMathSpanPart(part)) return cleanMathBackslashes(part);
      return part.split(/((?<![A-Za-z0-9_])_{2,}(?![A-Za-z0-9_])|[（(]\s*[）)])/g).map((token, i) => {
        if (i % 2) {
          fillStem.count++;
          return BLANK_PLACEHOLDER;
        }
        return escapeMarkdown ? escapeMarkdownText(token) : token;
      }).join('');
    }).join('');
  }

  function countBlankPlaceholders(stemMarkdown) {
    const s = String(stemMarkdown || '');
    let count = 0;
    let idx = s.indexOf(BLANK_PLACEHOLDER);
    while (idx !== -1) { count += 1; idx = s.indexOf(BLANK_PLACEHOLDER, idx + BLANK_PLACEHOLDER.length); }
    return count;
  }

  function isBlankUnderlineElement(element) {
    if (!element || !element.getAttribute) return false;
    const tag = element.tagName.toLowerCase();
    if (!['span', 'u', 'font', 'i', 'em'].includes(tag)) return false;
    const style = element.getAttribute('style') || '';
    const hasUnderline = /text-decoration(?:-line)?\s*:[^;]*\bunderline\b/i.test(style) || tag === 'u';
    if (!hasUnderline) return false;
    const rawText = element.textContent || '';
    if (!rawText || !/^[\s\u00a0]+$/.test(rawText)) return false;
    if (element.querySelector('img, table, input, svg, math')) return false;
    return true;
  }

  function mathFromElement(element) {
    const annotation = element.querySelector('annotation[encoding="application/x-tex"], annotation[encoding="application/x-latex"]');
    if (annotation && annotation.textContent.trim()) return annotation.textContent.trim();
    const scripts = element.querySelectorAll('script[type^="math/tex"]');
    if (scripts.length) {
      return Array.from(scripts).map((s) => s.textContent.trim()).filter(Boolean).join('\n');
    }
    if (element.matches('math')) {
      const tex = element.querySelector('annotation');
      if (tex && tex.textContent.trim()) return tex.textContent.trim();
    }
    return '';
  }

  function serializeMath(element, context) {
    const tex = mathFromElement(element);
    if (tex) {
      const display = element.matches('.katex-display, .MathJax_Display, [display="true"]') ||
        !!element.querySelector('.MathJax_Display, script[type*="mode=display"]') ||
        (element.parentElement && element.parentElement.matches('.katex-display'));
      if (display) return '\n\n$$' + tex + '$$\n\n';
      return '$' + tex.replace(/\n/g, ' ') + '$';
    }
    if (element.matches('math')) return element.outerHTML;
    const aria = element.getAttribute('aria-label');
    if (aria && aria.trim()) return aria.trim();
    context.warnings.add('math_without_tex_source');
    return normalizeText(element.textContent);
  }

  // HTML 表格需要保留合并关系。直接复制外层 HTML 会绕过图片路径重写，
  // 还会把原页面的 srcset 和懒加载地址带进离线包。
  function serializeHtmlTable(table, context) {
    const copy = table.cloneNode(true);
    const originals = table.querySelectorAll('img');
    copy.querySelectorAll('img').forEach((img, i) => {
      const original = originals[i];
      const formula = formulaLatexFromImg(original);
      if (formula) {
        img.replaceWith('$' + formula.replace(/\s+/g, ' ') + '$');
        return;
      }
      const asset = context.assetByImg.get(original);
      const local = copy.ownerDocument.createElement('img');
      local.setAttribute('alt', original.getAttribute('alt') || '图片');
      if (asset && asset.local_path) local.setAttribute('src', asset.local_path);
      img.replaceWith(local);
    });
    copy.querySelectorAll('source, script, style, noscript, template').forEach((node) => node.remove());
    for (const node of [copy, ...copy.querySelectorAll('*')]) {
      for (const { name } of Array.from(node.attributes)) {
        if (/^on|^(style|srcset|background)$/i.test(name)) node.removeAttribute(name);
      }
    }
    return copy.outerHTML;
  }

  function serializeTable(table, context) {
    const caption = table.querySelector(':scope > caption');
    const captionText = caption ? normalizeRich(serializeChildren(caption, context)) : '';
    const rows = Array.from(table.rows || []);
    const complex = rows.some((row) => Array.from(row.cells).some((cell) => cell.colSpan > 1 || cell.rowSpan > 1));
    if (!rows.length || complex) return serializeHtmlTable(table, context);
    let matrix = rows.map((row) => Array.from(row.cells).map((cell) => {
      const content = serializeChildren(cell, Object.assign({}, context, { inTable: true }));
      return normalizeRich(content).replace(/\n+/g, '<br>').replace(/\|/g, '\\|');
    }));
    let columns = Math.max(...matrix.map((row) => row.length));
    if (!columns) return serializeHtmlTable(table, context);
    for (const row of matrix) while (row.length < columns) row.push('');
    // 清理编辑器残留的尾部全空列与全空尾行，不丢任何非空内容
    while (matrix[0].length > 1 && matrix.every((row) => !String(row[row.length - 1] || '').trim())) {
      matrix.forEach((row) => row.pop());
    }
    while (matrix.length > 2 && matrix[matrix.length - 1].every((cell) => !String(cell || '').trim())) {
      matrix.pop();
    }
    columns = matrix[0].length;
    const lines = [];
    if (captionText) lines.push(captionText, '');
    lines.push('| ' + matrix[0].join(' | ') + ' |');
    lines.push('| ' + matrix[0].map(() => '---').join(' | ') + ' |');
    for (let i = 1; i < matrix.length; i++) lines.push('| ' + matrix[i].join(' | ') + ' |');
    return '\n\n' + lines.join('\n') + '\n\n';
  }

  function serializeList(element, context) {
    const ordered = element.tagName.toLowerCase() === 'ol';
    let number = Number(element.getAttribute('start') || 1);
    const lines = [];
    const items = Array.from(element.children).filter((child) => child.tagName.toLowerCase() === 'li');
    for (const item of items) {
      const marker = ordered ? String(number++) + '. ' : '- ';
      const indent = ' '.repeat(marker.length);
      const inner = serializeChildren(item, Object.assign({}, context, { listDepth: (context.listDepth || 0) + 1 }));
      lines.push(marker + normalizeRich(inner).replace(/\n/g, '\n' + indent));
    }
    return '\n' + lines.join('\n') + '\n';
  }

  function serializeImage(element, context) {
    const alt = normalizeText(element.getAttribute('alt') || '图片').replace(/\]/g, '\\]');
    const asset = context.assetByImg ? context.assetByImg.get(element) : null;
    if (asset && asset.local_path) return '![' + alt + '](' + asset.local_path + ')';
    if (asset && asset.source_url) return '![' + alt + '](' + asset.source_url + ')';
    const src = normalizeText(element.getAttribute('src') || '');
    return src ? '![' + alt + '](' + src + ')' : '![' + alt + ']';
  }

  function serializeChildren(element, context) {
    let output = '';
    for (const node of element.childNodes) output += serializeNode(node, context);
    return output;
  }

  function serializeNode(node, context) {
    if (node.nodeType === 3) {
      const text = normalizeWhitespaceKeepEdges(node.nodeValue);
      return context.fillStem ? normalizeBlankTokens(text, true, context.fillStem) : escapeTextPreservingMath(text);
    }
    if (node.nodeType !== 1) return '';
    const element = node;
    const tag = element.tagName.toLowerCase();
    if (element.matches('mjx-container, .MathJax, .katex, .katex-display')) return serializeMath(element, context);
    if (tag === 'script' || tag === 'style' || tag === 'noscript' || tag === 'template') return '';
    if (tag === 'input') {
      const inputType = String(element.getAttribute('type') || 'text').toLowerCase();
      if (inputType === 'hidden' || !context.fillStem) return '';
      context.fillStem.count++;
      return BLANK_PLACEHOLDER;
    }
    if (context.fillStem && isBlankUnderlineElement(element)) {
      context.fillStem.count++;
      return BLANK_PLACEHOLDER;
    }
    if (tag === 'img') {
      const tex = formulaLatexFromImg(element);
      if (tex) return '$' + tex.replace(/\s+/g, ' ') + '$';
      return serializeImage(element, context);
    }
    if (tag === 'br') return '\n';
    if (tag === 'hr') return '\n\n---\n\n';
    if (tag === 'pre') return serializePre(element);
    if (tag === 'code') return serializeInlineCode(element.textContent || '');
    if (tag === 'table') return serializeTable(element, context);
    if (tag === 'math') return serializeMath(element, context);
    if (tag === 'svg') return element.outerHTML;
    if (tag === 'ul' || tag === 'ol') return serializeList(element, context);
    if (tag === 'sup' || tag === 'sub') {
      const inner = serializeChildren(element, context);
      return '<' + tag + '>' + inner + '</' + tag + '>';
    }
    if (tag === 'iframe' || tag === 'video' || tag === 'audio' || tag === 'canvas' || tag === 'object' || tag === 'embed') {
      context.warnings.add('unsupported_embedded_media:' + tag);
      return '';
    }
    const inner = serializeChildren(element, context);
    if (tag === 'strong' || tag === 'b') return wrapInline('**', '**', inner);
    if (tag === 'em' || tag === 'i') return wrapInline('*', '*', inner);
    if (tag === 'del' || tag === 's' || tag === 'strike') return wrapInline('~~', '~~', inner);
    if (tag === 'a') {
      const href = normalizeText(element.getAttribute('href') || '');
      if (!href || /^javascript:/i.test(href)) return inner;
      return wrapInline('[', '](' + href + ')', inner);
    }
    if (tag === 'blockquote') {
      return '\n\n' + normalizeRich(inner).split('\n').map((line) => '> ' + line).join('\n') + '\n\n';
    }
    if (tag === 'p' || tag === 'div' || tag === 'section' || tag === 'article' || tag === 'header' || tag === 'footer' || tag === 'li' || tag === 'dt' || tag === 'dd') {
      return inner + '\n\n';
    }
    return inner;
  }

  function normalizeRich(value) {
    // 普通文字节点已单独整理空白，不能再逐行清理代码块的缩进与内部空行。
    return String(value || '').replace(/\r\n?/g, '\n').trim();
  }

  function renderRichText(root, context) {
    if (!root) return '';
    if (root.querySelector('*')) return normalizeRich(serializeChildren(root, context));
    const text = normalizeText(root.textContent);
    return context.fillStem ? normalizeBlankTokens(text, false, context.fillStem) : cleanMathBackslashes(text);
  }

  function chooseImageSource(img) {
    const lazyAttrs = ['data-original', 'data-src', 'data-url', 'data-lazy-src', 'data-actualsrc'];
    for (const attr of lazyAttrs) {
      const value = normalizeText(img.getAttribute(attr) || '');
      if (value && !/^data:image\/gif;base64,R0lGODlhAQABA/i.test(value)) return value;
    }
    return normalizeText(img.currentSrc || img.getAttribute('src') || '');
  }

  function absoluteUrl(raw, baseUrl) {
    try { return new URL(raw, baseUrl || document.baseURI).href; } catch (_) { return raw; }
  }

  async function imageExtension(blob, contentType) {
    const mime = String(contentType || blob.type || '').split(';')[0].trim().toLowerCase();
    if (mime && !mime.startsWith('image/') && !['application/octet-stream', 'binary/octet-stream'].includes(mime)) {
      throw new Error('非图片响应类型：' + mime);
    }
    // 有的图床只返回 octet-stream，也有错误页伪装成 image/png。以文件内容确定扩展名。
    const bytes = new Uint8Array(await blob.slice(0, 64).arrayBuffer());
    const head = String.fromCharCode(...bytes);
    const n = blob.size;
    if (n > 40 && head.startsWith('\x89PNG\r\n\x1a\n') && head.slice(12, 16) === 'IHDR') {
      const end = new Uint8Array(await blob.slice(-12).arrayBuffer());
      if (String.fromCharCode(...end.slice(4, 8)) === 'IEND') return 'png';
    }
    if (n > 10 && head.startsWith('\xff\xd8\xff')) {
      const end = new Uint8Array(await blob.slice(-64).arrayBuffer());
      if (String.fromCharCode(...end).includes('\xff\xd9')) return 'jpg';
    }
    if (n > 13 && /^GIF8[79]a/.test(head)) return 'gif';
    if (n > 20 && head.startsWith('RIFF') && head.slice(8, 15) === 'WEBPVP8') return 'webp';
    if (n > 26 && head.startsWith('BM') && new DataView(bytes.buffer).getUint32(10, true) < n) return 'bmp';
    if (n > 8 && /^(II[*+]\0|MM\0[*+])/.test(head)) return 'tiff';
    if (n > 22 && head.startsWith('\0\0\x01\0') && (bytes[4] || bytes[5])) return 'ico';
    if (n > 16 && head.slice(4, 8) === 'ftyp' && /avi[fs]/.test(head.slice(8))) return 'avif';
    if (mime === 'image/svg+xml' || /^\s*</.test(new TextDecoder().decode(bytes))) {
      const svg = new DOMParser().parseFromString(await blob.text(), 'image/svg+xml');
      if (svg.documentElement.localName === 'svg' && !svg.querySelector('parsererror')) return 'svg';
    }
    throw new Error('响应内容没有可识别的图片签名');
  }

  function requestOptions(extra) {
    const opts = Object.assign({ credentials: 'include', cache: 'no-store', redirect: 'follow' }, extra);
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') opts.signal = AbortSignal.timeout(20000);
    return opts;
  }

  function assetsDirectory(options) {
    return String(options.assetsDir || 'assets').replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '') || 'assets';
  }

  // 公网图床常返回 Access-Control-Allow-Origin: *（不支持凭据）：先带 Cookie 请求，失败后用 credentials:'omit' 重试。
  async function fetchImageOnce(url, credentialsMode) {
    const response = await fetch(url, requestOptions({ credentials: credentialsMode }));
    if (!response.ok) {
      const err = new Error('HTTP ' + response.status + ' ' + (response.statusText || ''));
      err.httpStatus = response.status;
      throw err;
    }
    const contentType = response.headers.get('content-type') || '';
    if (/text\/html/i.test(contentType)) throw new Error('响应不是图片而是 HTML（' + contentType + '），可能被重定向到登录/验证页');
    const blob = await response.blob();
    if (!blob.size) throw new Error('empty response body');
    return { blob, extension: await imageExtension(blob, contentType), mode: credentialsMode };
  }

  async function fetchImageWithFallback(sourceUrl, assetContext) {
    const networkCache = assetContext.networkCache;
    if (networkCache.has(sourceUrl)) return networkCache.get(sourceUrl);
    const promise = (async () => {
      let firstError = '';
      try {
        return Object.assign({ ok: true }, await fetchImageOnce(sourceUrl, 'include'));
      } catch (e1) {
        firstError = 'include: ' + errorMessage(e1);
      }
      try {
        return Object.assign({ ok: true }, await fetchImageOnce(sourceUrl, 'omit'));
      } catch (e2) {
        const statusCode = (e2 && e2.httpStatus) || '';
        return { ok: false, error: firstError + '；omit: ' + errorMessage(e2), httpStatus: statusCode };
      }
    })();
    networkCache.set(sourceUrl, promise);
    const result = await promise;
    if (!result.ok && networkCache.get(sourceUrl) === promise) networkCache.delete(sourceUrl);
    return result;
  }

  function createAssetContext(options, doc, liveMode) {
    return {
      baseUrl: options.baseUrl || doc.URL || (typeof location !== 'undefined' ? location.href : ''),
      liveMode,
      downloadAssets: options.downloadAssets !== false,
      networkCache: options.sharedNetworkCache || new Map(),
      recordBySource: new Map(),
      usedPaths: new Set(),
      blobsByPath: new Map(),
      failureDetails: []
    };
  }

  async function prepareQuestionAssets(question, index, options, assetContext) {
    const directory = assetsDirectory(options);
    const baseUrl = assetContext.baseUrl;
    const liveMode = assetContext.liveMode;
    const rootSelector = '.qtContent, .qtDetail li, .mark_letter li, .qtAnalysis, .rightAnswerContent, .stuAnswerContent';
    const roots = Array.from(question.querySelectorAll(rootSelector))
      .filter((node) => !node.parentElement.closest(rootSelector));
    const assetByImg = new WeakMap();
    const referenced = [];
    const seenInQuestion = new Set();
    const newRecords = [];
    const errors = [];
    let latexCount = 0;

    for (const root of roots) {
      for (const img of root.querySelectorAll('img')) {
        const tex = formulaLatexFromImg(img);
        if (tex) {
          latexCount += 1;
          assetByImg.set(img, { type: 'latex', local_path: null, source_url: '', status: 'converted_to_tex' });
          continue;
        }
        const raw = chooseImageSource(img);
        if (!raw) {
          const missing = { type: 'image', local_path: null, source_url: '', status: 'missing_source', error: '缺少 src/data-original 地址' };
          assetByImg.set(img, missing);
          if (!seenInQuestion.has(missing)) {
            seenInQuestion.add(missing);
            referenced.push(missing);
          }
          errors.push('Q' + index + ' image missing source');
          assetContext.failureDetails.push({ question_index: index, source_url: '', status: 'missing_source', error: missing.error });
          continue;
        }
        const sourceUrl = absoluteUrl(raw, baseUrl);
        let record = assetContext.recordBySource.get(sourceUrl);
        if (!record) {
          record = { type: 'image', local_path: null, source_url: sourceUrl, status: 'pending', error: '', firstQuestionIndex: index, seqInFirstQuestion: 0 };
          assetContext.recordBySource.set(sourceUrl, record);
          newRecords.push(record);
        }
        assetByImg.set(img, record);
        if (!seenInQuestion.has(record)) {
          seenInQuestion.add(record);
          referenced.push(record);
        }
      }
    }

    // 按首次出现顺序给本章新图片编号命名并下载（跨题相同 URL 只下载一次、共用本地路径）
    let seqInThisQuestion = 0;
    for (const record of newRecords) {
      if (record.status !== 'pending') continue;
      seqInThisQuestion += 1;
      record.seqInFirstQuestion = seqInThisQuestion;
      if (!assetContext.downloadAssets) {
        record.status = 'download_disabled';
        record.error = 'options.downloadAssets=false，未下载资源';
        errors.push('Q' + index + ' image download disabled: ' + record.source_url);
        assetContext.failureDetails.push({ question_index: index, source_url: record.source_url, status: record.status, error: record.error });
        continue;
      }
      const result = await fetchImageWithFallback(record.source_url, assetContext);
      if (!result.ok) {
        record.status = result.httpStatus ? ('http_' + result.httpStatus) : 'download_failed';
        record.error = result.error || 'unknown fetch error';
        errors.push('Q' + index + ' image fetch failed (' + record.status + '): ' + record.source_url + ' — ' + record.error);
        assetContext.failureDetails.push({ question_index: index, source_url: record.source_url, status: record.status, error: record.error });
        continue;
      }
      const extension = result.extension;
      let candidate = directory + '/q' + padNumber(index, 2) + '_img' + seqInThisQuestion + '.' + extension;
      let suffix = 1;
      while (assetContext.usedPaths.has(candidate)) {
        suffix += 1;
        candidate = directory + '/q' + padNumber(index, 2) + '_img' + seqInThisQuestion + '_' + suffix + '.' + extension;
      }
      assetContext.usedPaths.add(candidate);
      record.local_path = candidate;
      record.status = 'downloaded';
      assetContext.blobsByPath.set(candidate, result.blob);
    }

    for (const root of roots) {
      for (const element of root.querySelectorAll('iframe, video, audio, canvas, object, embed')) {
        const tag = element.tagName.toLowerCase();
        const src = normalizeText(element.currentSrc || element.getAttribute('src') || element.getAttribute('data') || '');
        const entry = { type: tag, local_path: null, source_url: src, status: 'unsupported_embedded_media' };
        referenced.push(entry);
        errors.push('Q' + index + ' contains unsupported embedded media <' + tag + '>');
        assetContext.failureDetails.push({ question_index: index, source_url: src, status: entry.status, error: '不支持的嵌入媒体标签 <' + tag + '>' });
      }
      if (liveMode) {
        const view = root.ownerDocument && root.ownerDocument.defaultView ? root.ownerDocument.defaultView : window;
        const nodes = [root, ...root.querySelectorAll('*')];
        for (const node of nodes) {
          const background = (view.getComputedStyle(node) || {}).backgroundImage || '';
          const match = background.match(/url\(["']?([^"')]+)["']?\)/i);
          if (match) {
            const sourceUrl = absoluteUrl(match[1], baseUrl);
            const entry = { type: 'background_image', local_path: null, source_url: sourceUrl, status: 'unsupported_css_background' };
            referenced.push(entry);
            errors.push('Q' + index + ' contains CSS background image that requires separate handling: ' + sourceUrl);
            assetContext.failureDetails.push({ question_index: index, source_url: sourceUrl, status: entry.status, error: 'CSS 背景图未自动离线化' });
          }
        }
      }
    }

    return {
      assets: referenced.map((asset) => ({
        type: asset.type,
        local_path: asset.local_path,
        source_url: asset.source_url,
        status: asset.status
      })),
      assetByImg,
      errors,
      latexCount
    };
  }

  function normalizeChoiceAnswer(raw, options, type, index) {
    const text = normalizeText(raw);
    if (!text) return type === 'multi' ? [] : '';
    const keys = options.map((item) => item.key);
    if (type === 'judge') {
      if (keys.includes(text)) return text;
      const positive = new Set(['对', '正确', '是', '√', '✓', 'T', 'TRUE', 'True', 'true', '1']);
      const negative = new Set(['错', '错误', '否', '×', '✗', 'X', 'F', 'FALSE', 'False', 'false', '0']);
      const aliases = positive.has(text) ? positive : negative.has(text) ? negative : new Set([text]);
      const matches = options.filter((option) => aliases.has(normalizeText(option.text)));
      if (matches.length > 1) throw new Error('Q' + index + ' 判断题答案对应多个选项，请核对');
      return matches.length ? matches[0].key : text;
    }
    if (type === 'single' || type === 'multi') {
      if (keys.includes(text)) return type === 'single' ? text : [text];
      const cleaned = text.replace(/[\s,，、;；/|]+/g, '');
      const isKeyList = cleaned && Array.from(cleaned).every((char) => keys.includes(char));
      if (type === 'single' && isKeyList && new Set(cleaned).size > 1) {
        throw new Error('Q' + index + ' 单选题答案含多个不同选项，无法确定唯一答案，请核对');
      }
      const matches = options.filter((option) => normalizeText(option.text) === text);
      if (matches.length > 1) throw new Error('Q' + index + ' 答案对应多个同名选项，请核对');
      if (matches.length === 1) return type === 'single' ? matches[0].key : [matches[0].key];
      if (isKeyList) {
        const selected = keys.filter((key) => cleaned.includes(key));
        return type === 'single' ? selected[0] : selected;
      }
      return type === 'single' ? text : [text];
    }
    return text;
  }

  function normalizeTypeLabelText(rawLabel) {
    const cleaned = normalizeText(rawLabel).replace(/^[（(]\s*|\s*[）)]$/g, '').trim();
    return cleaned.split(/[,，;；\n(（]/)[0].replace(/^\d+\s*[.．、]\s*/, '').trim();
  }

  function mapTypeLabel(labelText) {
    const text = normalizeText(labelText);
    if (!text) return null;
    const head = normalizeTypeLabelText(text);
    if (TYPE_MAP[head]) return TYPE_MAP[head];
    if (/多选|不定项/.test(head)) return 'multi';
    if (/单选/.test(head)) return 'single';
    if (/判断/.test(head)) return 'judge';
    if (/填空/.test(head)) return 'fill';
    if (/简答|论述|名词解释|计算|应用|证明|综合|分析|材料|编程/.test(head)) return 'short';
    return null;
  }

  function findSectionHeaderInfo(question) {
    let node = question;
    for (let depth = 0; depth < 6 && node; depth++) {
      let sib = node.previousElementSibling;
      let hops = 0;
      while (sib && hops < 500) {
        if (sib.matches && sib.matches('.type_tit')) {
          const title = textOf(sib);
          const typeMatch = title.match(/(单项选择题|单选题|多项选择题|多选题|不定项选择题|判断题|填空题|简答题|论述题|名词解释|计算题|应用题|证明题|综合题|分析题)/);
          const countMatch = title.match(/共\s*(\d+)\s*题/);
          const scoreMatch = title.match(/[，,]\s*(\d+(?:\.\d+)?)\s*分/);
          return { title, typeLabel: typeMatch ? typeMatch[1] : '', declaredCount: countMatch ? Number(countMatch[1]) : null, sectionScore: scoreMatch ? Number(scoreMatch[1]) : null };
        }
        sib = sib.previousElementSibling;
        hops += 1;
      }
      node = node.parentElement;
      if (node && node.id === 'fanyaMarking') break;
    }
    // 兜底：在整个文档里按文档顺序找最后一个位于当前题之前的 .type_tit
    const doc = question.ownerDocument;
    if (doc && doc.defaultView && question.compareDocumentPosition) {
      const heads = Array.from(doc.querySelectorAll('#fanyaMarking .type_tit'));
      let found = null;
      for (const h of heads) {
        const pos = question.compareDocumentPosition(h);
        if (pos & 2) found = h; // DOCUMENT_POSITION_PRECEDING：h 在 question 之前
      }
      if (found) {
        const title = textOf(found);
        const typeMatch = title.match(/(单项选择题|单选题|多项选择题|多选题|不定项选择题|判断题|填空题|简答题|论述题|名词解释|计算题|应用题|证明题|综合题|分析题)/);
        return { title, typeLabel: typeMatch ? typeMatch[1] : '', declaredCount: null, sectionScore: null };
      }
    }
    return { title: '', typeLabel: '', declaredCount: null, sectionScore: null };
  }

  function detectQuestionType(question, correctRaw, options) {
    const labelNode = question.querySelector('.mark_name .colorShallow') || question.querySelector('.colorShallow');
    const rawLabel = labelNode ? normalizeText(labelNode.textContent) : '';
    let type = mapTypeLabel(rawLabel);
    if (type) return { type, rawLabel, inferredBy: 'label' };

    const titleNode = question.querySelector('.mark_name');
    const titleHead = titleNode ? normalizeText(titleNode.textContent).slice(0, 60) : '';
    const parenMatch = titleHead.match(/^[0-9]+\s*[.．、]?\s*[（(]([^)）]+)[）)]/);
    if (parenMatch) {
      type = mapTypeLabel(parenMatch[1]);
      if (type) return { type, rawLabel: rawLabel || parenMatch[1], inferredBy: 'mark_name_prefix' };
    }

    const section = findSectionHeaderInfo(question);
    if (section.typeLabel) {
      type = mapTypeLabel(section.typeLabel);
      if (type) return { type, rawLabel, inferredBy: 'section_title', sectionTitle: section.title };
    }

    const keys = options.map((o) => o.key);
    if (options.length >= 2) {
      const clean = String(correctRaw || '').replace(/[\s,，、;；/|]+/g, '');
      if (options.length === 2 && options.some((o) => /^(对|正确)$/.test(o.text)) && options.some((o) => /^(错|错误)$/.test(o.text))) return { type: 'judge', rawLabel, inferredBy: 'structure', sectionTitle: section.title };
      if (/^[A-Z]{2,}$/.test(clean) && Array.from(clean).every((c) => keys.includes(c))) return { type: 'multi', rawLabel, inferredBy: 'structure', sectionTitle: section.title };
      if (clean.length === 1 && keys.includes(clean)) return { type: 'single', rawLabel, inferredBy: 'structure', sectionTitle: section.title };
    } else {
      if (/^[（(]\s*1\s*[）)]/.test(String(correctRaw || ''))) return { type: 'fill', rawLabel, inferredBy: 'structure', sectionTitle: section.title };
      if (String(correctRaw || '').length >= 8) return { type: 'short', rawLabel, inferredBy: 'structure', sectionTitle: section.title };
    }
    return { type: 'unknown', rawLabel, inferredBy: 'unresolved', sectionTitle: section.title };
  }

  function extractMaxScore(question, labelText) {
    const fromLabel = String(labelText || '').match(/(\d+(?:\.\d+)?)\s*分/);
    if (fromLabel) return Number(fromLabel[1]);
    const candidates = [
      question.getAttribute('data-max-score'), question.getAttribute('data-full-score'), question.getAttribute('data-score'),
      ...Array.from(question.querySelectorAll('[data-max-score], [data-full-score], .maxScore, .fullScore')).map((el) => el.getAttribute('data-max-score') || el.getAttribute('data-full-score') || textOf(el))
    ];
    for (const candidate of candidates) {
      if (candidate == null || candidate === '') continue;
      const match = String(candidate).match(/\d+(?:\.\d+)?/);
      if (match) return Number(match[0]);
    }
    return null;
  }

  // 普通填空要能与学生的纯文本输入比较，保留标点和内部空格，不作 Markdown 转义。
  function plainFillText(node) {
    if (node.nodeType === 3) return node.nodeValue.replace(/[\u200b\ufeff]/g, '');
    if (node.nodeType !== 1 || node.matches('script, style, noscript, template')) return '';
    if (node.matches('br')) return '\n';
    const inner = Array.from(node.childNodes, plainFillText).join('');
    return node.matches('p, div, li, section') ? '\n' + inner + '\n' : inner;
  }

  function cleanFillBlankText(node, context) {
    const rich = node.querySelector('img, math, mjx-container, .MathJax, .katex, .katex-display, svg, pre, code, table, sup, sub');
    const text = rich ? renderRichText(node, context) : plainFillText(node).trim().replace(/[ \t]*\n[\t \n]*/g, '\n');
    const prefix = text.match(/^[（(]\s*(\d+)\s*[）)]\s*/);
    return { number: prefix ? Number(prefix[1]) : null, text: prefix ? text.slice(prefix[0].length) : text };
  }

  function alignFillBlanks(nodes, count, context, label, warnings) {
    const rows = nodes.map((node) => cleanFillBlankText(node, context));
    if (rows.length > count) throw new Error(label + '条数超过正确答案空位数，请核对');
    const slots = Array(count).fill(null);
    const numbered = rows.filter((row) => row.number !== null);
    if (!numbered.length) {
      if (rows.length && rows.length < count) warnings.push('学生作答记录不足且没有空位序号，按页面顺序排列并在末尾补空，请人工核对');
      rows.forEach((row, i) => { slots[i] = row.text; });
      return slots;
    }
    for (const { number, text } of numbered) {
      if (!Number.isInteger(number) || number < 1 || number > count) throw new Error(label + '序号越界，请核对');
      if (slots[number - 1] !== null) throw new Error(label + '序号重复，请核对第 ' + number + ' 空');
      slots[number - 1] = text;
    }
    if (numbered.length === rows.length) return slots;

    // 混合格式下，只有相邻序号间的空位与未编号记录一一对应时才能定位。
    let previous = 0;
    let pending = [];
    for (const row of rows.concat({ number: count + 1 })) {
      if (row.number === null) {
        pending.push(row.text);
        continue;
      }
      if (row.number <= previous || (pending.length && row.number - previous - 1 !== pending.length)) {
        throw new Error(label + '序号不完整，无法确定未编号记录的位置，请核对');
      }
      pending.forEach((text, i) => { slots[previous + i] = text; });
      previous = row.number;
      pending = [];
    }
    return slots;
  }

  function answerNodesRawText(nodes) {
    return Array.from(nodes).map((el) => textOf(el)).filter(Boolean).join(' ').trim();
  }

  function computeFillIsCorrect(question, userNodes, blankCount) {
    const states = userNodes.map((node) => {
      const box = node.closest('dd') || node.parentElement;
      if (!box) return null;
      if (box.querySelector('.marking_cuo')) return 'wrong';
      if (box.querySelector('[class*="marking_ban"], .marking_half')) return 'partial';
      if (box.querySelector('.marking_dui')) return 'correct';
      return null;
    });
    if (states.some((s) => s === 'wrong' || s === 'partial')) return false;
    if (blankCount > 0 && states.length >= blankCount && states.slice(0, blankCount).every((s) => s === 'correct')) return true;
    // 没有按空图标时，看是否有不在 <dd> 内的整题对错图标
    const outsideIcons = Array.from(question.querySelectorAll('.marking_dui, .marking_cuo')).filter((el) => !el.closest('dd'));
    if (outsideIcons.some((el) => el.classList.contains('marking_cuo'))) return false;
    if (outsideIcons.some((el) => el.classList.contains('marking_dui'))) return true;
    return null;
  }

  // 只取非嵌套的顶层题目块，避免分组外层容器（同样带 .questionLi）被误当成一道题
  function topLevelQuestionNodes(root) {
    if (!root) return [];
    return Array.from(root.querySelectorAll('.questionLi')).filter((el) => {
      const firstMarkName = el.querySelector('.mark_name');
      // 仅当该 .questionLi 自己拥有 .mark_name（不是单纯分组容器）时才算一道题
      return firstMarkName && firstMarkName.closest('.questionLi') === el;
    });
  }

  // JR/T 0253—2022 表 A.3：旧 GBK 双码字 FE80 的 PUA 为 E844，标准字为 䜣 (4723)。
  // 私用码没有通用字义。只处理已核对的人名，跳过代码、公式、链接和嵌入标记。
  const LEGACY_NAME_NOTICE = '中的人名旧字形 U+E844 已还原为“䜣”（U+4723），请核对';

  function repairLegacyOptionName(option, warnings) {
    const text = option.text;
    if (!text.includes('奕\uE844') || /[`$<>]|\]\(|:\/\//.test(text)) return;
    option.text = text.replaceAll('奕\uE844', '奕䜣');
    warnings.push('选项 ' + option.key + LEGACY_NAME_NOTICE);
  }

  function extractQuestion(question, domPosition, prepared) {
    const titleNode = question.querySelector('.mark_name');
    if (!titleNode) throw new Error('question #' + (domPosition + 1) + ' missing .mark_name');
    const titleText = textOf(titleNode);
    const numberMatch = titleText.match(/^(\d+)\s*[.．、]/);
    const index = numberMatch ? Number(numberMatch[1]) : domPosition + 1;
    const labelNode = question.querySelector('.colorShallow');
    const labelText = labelNode ? normalizeText(labelNode.textContent) : '';
    const context = { assetByImg: prepared.assetByImg, warnings: new Set(), inTable: false, listDepth: 0 };
    const extraWarnings = [];

    const stemRoots = Array.from(question.querySelectorAll('.qtContent')).filter((el) => !(el.parentElement && el.parentElement.closest('.qtContent')));
    if (!stemRoots.length) throw new Error('Q' + index + ' missing .qtContent');

    const optionContainer = question.querySelector('.qtDetail') || question.querySelector('ul.mark_letter') || question.querySelector('.mark_letter');
    const optionNodes = optionContainer ? Array.from(optionContainer.children).filter((el) => el.tagName.toLowerCase() === 'li') : [];
    const options = optionNodes.map((node, optionIndex) => {
      let value = renderRichText(node, context);
      let key = '';
      const prefix = value.match(/^([A-Z])\s*[.．、:：]\s*/);
      if (prefix) {
        key = prefix[1];
        value = value.slice(prefix[0].length).trim();
      }
      if (!key) key = String.fromCharCode(65 + optionIndex);
      if (!value) throw new Error('Q' + index + ' option ' + key + ' is empty');
      return { key, text: value };
    });

    const correctNodes = getPublishedAnswerNodes(question);
    const userNodes = Array.from(question.querySelectorAll('.stuAnswerContent'));
    if (!correctNodes.length) throw new Error('Q' + index + ' has no .rightAnswerContent (page may be ungraded)');

    const correctRaw = answerNodesRawText(correctNodes) || correctNodes.map((n) => renderRichText(n, context)).filter(Boolean).join(' ');
    const userRaw = answerNodesRawText(userNodes) || userNodes.map((n) => renderRichText(n, context)).filter(Boolean).join(' ');
    const typeInfo = detectQuestionType(question, correctRaw, options);
    const type = typeInfo.type;
    // 在插入时计数，避免把代码或公式中原有的六个下划线也算作空位。
    const stemContext = Object.assign({}, context, { fillStem: type === 'fill' ? { count: 0 } : null });
    const stem = stemRoots.map((node) => renderRichText(node, stemContext)).filter(Boolean).join('\n\n').trim();
    if (!stem) throw new Error('Q' + index + ' has an empty stem');
    if (typeInfo.inferredBy !== 'label' && type !== 'unknown') {
      extraWarnings.push('题型标签未直接识别（原文 "' + (typeInfo.rawLabel || '空') + '"），已按 ' + typeInfo.inferredBy + ' 推断为 ' + type);
    }

    if ((type === 'single' || type === 'multi' || type === 'judge') && options.length < 2) {
      throw new Error('Q' + index + ' objective question has fewer than 2 options');
    }

    let userAnswer;
    let correctAnswer;
    let isCorrect = null;

    if (type === 'fill') {
      const correctList = alignFillBlanks(correctNodes, correctNodes.length, context, 'Q' + index + ' 正确答案', extraWarnings);
      const userList = alignFillBlanks(userNodes, correctList.length, context, 'Q' + index + ' 学生作答', extraWarnings);
      const undefinedBlankNums = [];
      const missing = [];
      userList.forEach((value, i) => {
        if (value === null) {
          missing.push(i + 1);
          userList[i] = '';
        } else if (value === 'undefined' || value === 'null') {
          undefinedBlankNums.push(i + 1);
          userList[i] = '';
        }
      });
      if (undefinedBlankNums.length) extraWarnings.push('第 ' + undefinedBlankNums.join('、') + ' 空在源页面显示为 ' + 'undefined/null（未作答），已标准化为空字符串');
      if (missing.length) extraWarnings.push('源页未提供第 ' + missing.join('、') + ' 空的学生作答记录（未作答或未显示作答），已填入空字符串');
      const underlineBlanks = stemContext.fillStem.count;
      if (underlineBlanks !== correctList.length) {
        extraWarnings.push('题干下划线占位空位数(' + underlineBlanks + ')与页面答案空位数(' + correctList.length + ')不一致（源卷录入格式差异），已按页面答案空位数结构化');
      }
      correctAnswer = correctList;
      userAnswer = userList;
      isCorrect = computeFillIsCorrect(question, userNodes, correctList.length);
    } else if (type === 'short') {
      let correctText = correctNodes.map((n) => renderRichText(n, context)).filter(Boolean).join('\n\n').trim();
      let userText = userNodes.map((n) => renderRichText(n, context)).filter(Boolean).join('\n\n').trim();
      if (correctText === 'undefined' || correctText === 'null') correctText = '';
      if (userText === 'undefined' || userText === 'null') userText = '';
      correctAnswer = correctText;
      userAnswer = userText;
      const outsideIcons = Array.from(question.querySelectorAll('.marking_dui, .marking_cuo')).filter((el) => !el.closest('dd'));
      if (outsideIcons.some((el) => el.classList.contains('marking_cuo'))) isCorrect = false;
      else if (outsideIcons.some((el) => el.classList.contains('marking_dui'))) isCorrect = true;
      else isCorrect = null;
    } else {
      correctAnswer = normalizeChoiceAnswer(correctRaw, options, type, index);
      userAnswer = normalizeChoiceAnswer(userRaw, options, type, index);
      // 页面可能以选项全文给出答案，必须先按原文匹配键。后续字体诊断、校验与导出共用修复后的副本。
      for (const option of options) repairLegacyOptionName(option, extraWarnings);
      if (question.querySelector('.marking_dui')) isCorrect = true;
      else if (question.querySelector('.marking_cuo')) isCorrect = false;
    }

    if (Array.isArray(correctAnswer) ? (!correctAnswer.length || correctAnswer.some((x) => !String(x).trim())) : !String(correctAnswer || '').trim()) {
      throw new Error('Q' + index + ' correct answer normalized to empty');
    }

    const scoreText = textOf(question.querySelector('.totalScore'));
    const scoreMatch = scoreText.match(/-?\d+(?:\.\d+)?/);
    const score = scoreMatch ? Number(scoreMatch[0]) : null;
    const maxScore = extractMaxScore(question, labelText);
    // 客观题未显示对勾/叉图标时（部分考试判断题页面只给分、不提供对错图标）：按实得分是否达到满分推断
    if (isCorrect === null && (type === 'single' || type === 'judge') && score !== null && maxScore !== null && maxScore > 0) {
      isCorrect = score >= maxScore;
    }

    const analysisRoots = Array.from(question.querySelectorAll('.qtAnalysis'));
    const analysisText = analysisRoots.map((node) => renderRichText(node, context)).filter(Boolean).join('\n\n').trim();
    const analysis = analysisText || null;

    const warnings = Array.from(context.warnings).concat(extraWarnings);

    return {
      value: {
        index,
        type,
        stem,
        options,
        user_answer: userAnswer,
        correct_answer: correctAnswer,
        is_correct: isCorrect,
        score,
        max_score: maxScore,
        analysis,
        assets: prepared.assets
      },
      meta: { typeLabel: labelText, rawTypeLabel: typeInfo.rawLabel, typeInferredBy: typeInfo.inferredBy, warnings, rawUser: userRaw, rawCorrect: correctRaw }
    };
  }

  function parseHeaderCount(root) {
    const info = root.querySelector('.infoHead');
    const text = textOf(info);
    const count = text.match(/题量\s*[:：]\s*(\d+)/);
    const full = text.match(/满分\s*[:：]\s*(\d+(?:\.\d+)?)/);
    return { count: count ? Number(count[1]) : null, fullScore: full ? Number(full[1]) : null, text };
  }

  function scanSuspiciousText(text) {
    const result = { pua: [], replacement: [], controls: [], unassigned: [], noncharacters: [] };
    for (const char of String(text || '')) {
      const cp = char.codePointAt(0);
      if ((cp >= 0xE000 && cp <= 0xF8FF) || (cp >= 0xF0000 && cp <= 0xFFFFD) || (cp >= 0x100000 && cp <= 0x10FFFD)) result.pua.push(cp);
      if (cp === 0xFFFD) result.replacement.push(cp);
      if ((cp < 0x20 && ![9, 10, 13].includes(cp)) || (cp >= 0x7F && cp <= 0x9F)) result.controls.push(cp);
      if ((cp >= 0xFDD0 && cp <= 0xFDEF) || (cp & 0xFFFF) === 0xFFFE || (cp & 0xFFFF) === 0xFFFF) result.noncharacters.push(cp);
      if (/[\p{Cn}\p{Cs}]/u.test(char)) result.unassigned.push(cp);
    }
    return result;
  }

  function uniqueNumbers(numbers) {
    return Array.from(new Set(numbers)).map((cp) => 'U+' + cp.toString(16).toUpperCase().padStart(4, '0'));
  }

  function diagnoseFonts(root, questions, doc, win, liveMode) {
    const fields = {
      stem: questions.map((q) => q.stem).join(''),
      options: questions.flatMap((q) => q.options.map((o) => o.text)).join(''),
      answers: questions.map((q) => [q.user_answer, q.correct_answer].flat().join('')).join(''),
      analysis: questions.map((q) => q.analysis || '').join('')
    };
    const scans = {};
    for (const [name, text] of Object.entries(fields)) scans[name] = scanSuspiciousText(text);
    const fieldDiagnostics = {};
    for (const [name, text] of Object.entries(fields)) {
      fieldDiagnostics[name] = {
        chars: text.length,
        pua: uniqueNumbers(scans[name].pua),
        replacement: uniqueNumbers(scans[name].replacement),
        controls: uniqueNumbers(scans[name].controls),
        unassigned: uniqueNumbers(scans[name].unassigned),
        noncharacters: uniqueNumbers(scans[name].noncharacters)
      };
    }
    let primaryFamilies = [];
    let loadedRemoteFamilies = [];
    let remoteLoadedOnContent = [];
    const iconGlyphs = [];
    const fontFaces = [];
    if (liveMode) {
      const view = win || window;
      const contentNodes = Array.from(root.querySelectorAll('.qtContent, .qtDetail li, .rightAnswerContent, .stuAnswerContent, .qtAnalysis'));
      primaryFamilies = Array.from(new Set(contentNodes.map((node) => {
        const family = view.getComputedStyle(node).fontFamily || '';
        return family.split(',')[0].trim().replace(/^["']|["']$/g, '');
      }).filter(Boolean)));
      for (const sheet of Array.from(doc.styleSheets || [])) {
        let rules;
        try { rules = sheet.cssRules; } catch (_) { continue; }
        const walk = (list) => {
          for (const rule of Array.from(list || [])) {
            if (rule.type === 5 || (rule.constructor && rule.constructor.name === 'CSSFontFaceRule')) {
              fontFaces.push({ family: (rule.style.getPropertyValue('font-family') || '').replace(/^["']|["']$/g, ''), src: rule.style.getPropertyValue('src') || '' });
            }
            if (rule.cssRules) walk(rule.cssRules);
          }
        };
        walk(rules);
      }
      const remoteFamilies = Array.from(new Set(fontFaces.filter((face) => /url\(/i.test(face.src)).map((face) => face.family).filter(Boolean)));
      loadedRemoteFamilies = Array.from(doc.fonts || []).filter((face) => face.status === 'loaded' && remoteFamilies.includes(face.family.replace(/^["']|["']$/g, ''))).map((face) => face.family.replace(/^["']|["']$/g, ''));
      remoteLoadedOnContent = primaryFamilies.filter((family) => loadedRemoteFamilies.includes(family));
      for (const cls of ['marking_dui', 'marking_cuo']) {
        const el = root.querySelector('.' + cls);
        if (!el) continue;
        const content = view.getComputedStyle(el, '::before').content || '';
        for (const char of content.replace(/^["']|["']$/g, '')) {
          const cp = char.codePointAt(0);
          if (cp >= 0xE000 && cp <= 0xF8FF) iconGlyphs.push('U+' + cp.toString(16).toUpperCase());
        }
      }
    }
    const suspiciousCount = Object.values(scans).reduce((sum, scan) => sum + scan.pua.length + scan.replacement.length + scan.controls.length + scan.unassigned.length + scan.noncharacters.length, 0);
    return {
      detected: suspiciousCount > 0 || remoteLoadedOnContent.length > 0,
      fields: {
        mode: liveMode ? 'computed_style_and_unicode' : 'text_only_unicode',
        scannedFields: fieldDiagnostics,
        contentFontFamilies: primaryFamilies,
        remoteLoadedFontFamilies: Array.from(new Set(loadedRemoteFamilies)),
        remoteLoadedFontsUsedOnContent: remoteLoadedOnContent,
        uiIconGlyphsOutsideContent: Array.from(new Set(iconGlyphs)),
        fontFaces: fontFaces.map((face) => ({ family: face.family, remote: /url\(/i.test(face.src) }))
      }
    };
  }

  function contentStats(root) {
    const stat = (selector) => {
      const nodes = Array.from(root.querySelectorAll(selector));
      const counts = { nodes: nodes.length, chars: nodes.reduce((sum, n) => sum + normalizeText(n.textContent).length, 0), img: 0, table: 0, pre: 0, code: 0, sup: 0, sub: 0, math: 0, svg: 0, br: 0 };
      for (const node of nodes) {
        counts.img += node.querySelectorAll('img').length;
        counts.table += node.querySelectorAll('table').length;
        counts.pre += node.querySelectorAll('pre').length;
        counts.code += node.querySelectorAll('code').length;
        counts.sup += node.querySelectorAll('sup').length;
        counts.sub += node.querySelectorAll('sub').length;
        counts.math += node.querySelectorAll('mjx-container, .MathJax, .katex, math').length;
        counts.svg += node.querySelectorAll('svg').length;
        counts.br += node.querySelectorAll('br').length;
      }
      return counts;
    };
    return {
      stem: stat('#fanyaMarking .questionLi .qtContent'),
      options: stat('#fanyaMarking .questionLi .qtDetail li'),
      analysis: stat('#fanyaMarking .questionLi .qtAnalysis')
    };
  }

  async function diagnoseRendering(liveRoot) {
    try {
      const response = await fetch(location.href, requestOptions());
      const contentType = response.headers.get('content-type') || '';
      const raw = await response.text();
      const rawDoc = new DOMParser().parseFromString(raw, 'text/html');
      const rawRoot = rawDoc.querySelector('#fanyaMarking');
      const fields = ['.mark_title', '.qtContent', '.qtDetail li', '.rightAnswerContent', '.stuAnswerContent', '.totalScore', '.qtAnalysis'];
      const comparisons = {};
      let allEqual = !!rawRoot;
      for (const selector of fields) {
        const a = rawRoot ? Array.from(rawRoot.querySelectorAll(selector)) : [];
        const b = Array.from(liveRoot.querySelectorAll(selector));
        const equal = a.length === b.length && a.every((node, i) => normalizeText(node.textContent) === normalizeText(b[i].textContent));
        comparisons[selector] = { raw: a.length, live: b.length, equal };
        if (!equal) allEqual = false;
      }
      const same = response.ok && allEqual && raw.includes('rightAnswerContent');
      return {
        dynamicRenderingDetected: same ? false : true,
        renderMode: same ? 'server_rendered_html' : 'client_or_mixed_rendering',
        diagnostics: {
          raw_fetch_status: response.status,
          raw_content_type: contentType,
          raw_html_chars: raw.length,
          raw_html_matches_live_dom: same,
          comparisons
        }
      };
    } catch (error) {
      return {
        dynamicRenderingDetected: null,
        renderMode: 'unknown_raw_fetch_failed',
        diagnostics: { error: String(error && error.message || error) }
      };
    }
  }

  function buildMarkdown(bank) {
    const meta = bank.meta;
    const liveMode = meta.extraction_method === 'browser_live_dom';
    const methodNote = liveMode ? '浏览器上下文活 DOM' : '浏览器内同源 fetch + DOMParser（服务端直出 HTML）';
    const lines = [];
    lines.push('# ' + meta.chapter_title, '');
    lines.push('- **课程：** ' + (meta.course_title || '（源页面未提供课程名）'));
    lines.push('- **章节/作业标题：** ' + meta.chapter_title);
    lines.push('- **来源 URL：** <' + meta.source_url + '>');
    lines.push('- **导出时间：** ' + meta.exported_at);
    lines.push('- **总题数：** ' + meta.total_questions);
    lines.push('- **提取方式：** `' + meta.extraction_method + '`（' + methodNote + '）');
    lines.push('- **字体混淆：** ' + (meta.font_obfuscation_detected ? '检测到异常，需人工核查' : liveMode ? '未检测到' : '导出文本的 Unicode 扫描未发现异常（原始 HTML 模式不做 computed font 检测）'));
    lines.push('- **动态渲染：** ' + (liveMode ? (meta.dynamic_rendering_detected === false ? '未检测到；核心题目为服务端直出 HTML，与活 DOM 一致' : meta.dynamic_rendering_detected === true ? '检测到客户端渲染/与原始响应不一致' : '原始响应不可用，未确认') : '直接解析同源 fetch 得到的服务端原始 HTML，未执行前端脚本'));
    lines.push('- **富文本表示：** `' + meta.rich_text_format + '`；学习通公式图片已优先还原为 `$...$` LaTeX，普通图片下载到本地目录（详情见 JSON `meta.diagnostics`）');
    const anyMax = meta.max_score_exposed_by_page;
    const allMax = bank.questions.every((q) => q.max_score !== null);
    lines.push('- **每题满分：** ' + (allMax ? '页面题型标签已明确给出逐题满分，`max_score` 已全部填入' : anyMax ? '仅部分题目的题型标签明确给出满分，其余未明确暴露逐题满分的题保持 `max_score = null`（不猜值）' : '源页面只显示实得分，未暴露逐题满分，`max_score` 如实为 `null`'));
    if (meta.warnings && meta.warnings.length) {
      lines.push('- **提示 / 警告（不影响已通过门禁的数据完整性）：**');
      for (const warning of meta.warnings) lines.push('  - ' + warning);
    }
    lines.push('', '---', '');
    for (const q of bank.questions) {
      lines.push('## ' + q.index + '. ' + (TYPE_LABELS[q.type] || q.type), '');
      lines.push('**题干：**', '', q.stem, '');
      if (q.options.length) {
        lines.push('**选项：**', '');
        for (const option of q.options) lines.push('- **' + option.key + '.** ' + option.text);
        lines.push('');
      }
      const displayChoice = (value) => {
        if (Array.isArray(value)) {
          if (!value.length) return '（未作答）';
          return value.map((key) => displayChoice(key)).join('、');
        }
        if (value === null || value === undefined || value === '') return '（未作答）';
        const text = String(value);
        const option = q.options.find((item) => item.key === text);
        return option ? text + '. ' + option.text : text;
      };
      const displayFill = (value) => {
        if (!Array.isArray(value)) return displayChoice(value);
        if (!value.length) return '（无作答记录）';
        return value.map((item, i) => '第' + (i + 1) + '空：' + (item ? item : '（未作答）')).join('；');
      };
      const formatter = q.type === 'fill' ? displayFill : displayChoice;
      lines.push('**你的答案：** ' + formatter(q.user_answer));
      lines.push('');
      lines.push('**正确答案：** ' + formatter(q.correct_answer));
      lines.push('');
      const resultLabel = q.is_correct === true ? '完全正确' : q.is_correct === false ? '未全对（错误或部分正确）' : '源页面未标记对错';
      lines.push('**作答结果：** ' + resultLabel + '　**得分：** ' + (q.score === null ? '页面未提供' : q.score) + (q.max_score === null ? '（满分未标注）' : ' / ' + q.max_score));
      lines.push('');
      lines.push('**解析：** ' + (q.analysis === null ? '（源页面未提供解析）' : q.analysis));
      lines.push('');
      if (q.assets.length) {
        lines.push('**离线资源：**', '');
        for (const asset of q.assets) {
          lines.push('- `' + (asset.local_path || '未下载') + '` — ' + asset.status + '（原 URL：' + (asset.source_url || '无') + '）');
        }
        lines.push('');
      }
      lines.push('---', '');
    }
    return lines.join('\n').replace(/\n+$/, '\n');
  }

  function imageReferences(markdown) {
    // 忽略行内代码与围栏代码块里演示的图片语法。
    const text = String(markdown || '').replace(/(?<![\x60\\])(\x60+)(?!\x60)[\s\S]*?(?<!\x60)\1(?!\x60)/g, '');
    const paths = [];
    for (const m of text.matchAll(/(?<!\\)!\[(?:\\.|[^\]\\])*\]\(([^)\n]*)\)/g)) paths.push(m[1]);
    for (const m of text.matchAll(/<img\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi)) {
      const src = m[0].match(/\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
      paths.push(src ? (src[1] || src[2] || src[3] || '') : '');
    }
    return paths;
  }

  function validateBank(bank, options) {
    options = options || {};
    const errors = [];
    if (!bank || typeof bank !== 'object' || !bank.meta || !Array.isArray(bank.questions)) {
      return { passed: false, errors: ['bank 结构非法：缺少 meta 或 questions 数组'], stats: {} };
    }
    const questions = bank.questions;
    if (bank.meta.schema_version !== SCHEMA_VERSION) errors.push('不支持的 meta.schema_version');
    if (!questions.length) errors.push('题库没有题目');
    const expected = options.expectedQuestionCount;
    if (expected !== null && expected !== undefined && questions.length !== expected) errors.push('题目数 ' + questions.length + ' != 期望 ' + expected);
    if (bank.meta.total_questions !== questions.length) errors.push('meta.total_questions 与 questions.length 不一致');
    const declared = bank.meta.diagnostics && bank.meta.diagnostics.declared_question_count;
    if (declared !== null && declared !== undefined && declared !== questions.length) errors.push('页头声明题量 ' + declared + ' != 实际题量 ' + questions.length);
    if (!bank.meta.chapter_title || !String(bank.meta.chapter_title).trim()) errors.push('meta.chapter_title 为空');
    if (bank.meta.font_obfuscation_detected) errors.push('检测到字体混淆/异常 Unicode，必须人工处理后再交付');
    const allowUnknown = options.allowUnknownTypes === true;
    let assetsTotal = 0;
    let assetsDownloaded = 0;
    let nonEmptyStems = 0;
    let nonEmptyCorrect = 0;
    let unknownCount = 0;
    const typeCounts = {};
    questions.forEach((q, pos) => {
      const prefix = 'Q' + (q && q.index != null ? q.index : pos + 1) + ': ';
      if (!q || typeof q !== 'object') { errors.push(prefix + '题目不是对象'); return; }
      const keysActual = Object.keys(q).slice().sort();
      if (keysActual.join(',') !== EXPECTED_QUESTION_FIELDS.join(',')) errors.push(prefix + '字段集合不符合固定 Schema 的 11 个字段');
      if (!Number.isInteger(q.index) || q.index < 1 || q.index !== pos + 1) errors.push(prefix + 'index 必须从 1 连续递增（位置 ' + (pos + 1) + '，实际 ' + q.index + '）');
      if (!ALLOWED_TYPES.has(q.type)) errors.push(prefix + 'type 非法：' + q.type);
      typeCounts[q.type] = (typeCounts[q.type] || 0) + 1;
      if (q.type === 'unknown') { unknownCount += 1; if (!allowUnknown) errors.push(prefix + '题型未能识别（type=unknown），门禁拒绝静默通过'); }
      if (typeof q.stem !== 'string' || !q.stem.trim()) errors.push(prefix + 'stem 为空'); else nonEmptyStems++;
      if (!Array.isArray(q.options)) { errors.push(prefix + 'options 不是数组'); return; }
      const keys = new Set();
      for (const option of q.options) {
        if (!option || typeof option.key !== 'string' || !/^[A-Z]$/.test(option.key)) {
          errors.push(prefix + 'option.key 非法');
          continue;
        }
        if (keys.has(option.key)) errors.push(prefix + 'option.key 重复');
        keys.add(option.key);
        if (typeof option.text !== 'string' || !option.text.trim()) errors.push(prefix + 'option.text 为空');
      }
      if ((q.type === 'single' || q.type === 'multi' || q.type === 'judge') && q.options.length < 2) errors.push(prefix + '客观题选项少于 2 个');

      const hasBlank = (v) => typeof v === 'string' && v.trim().length > 0;
      const hasNoUndefinedLiteral = (v) => {
        const list = Array.isArray(v) ? v : [v];
        return list.every((x) => x !== 'undefined' && x !== 'null');
      };

      if (q.type === 'single' || q.type === 'judge') {
        if (typeof q.correct_answer !== 'string' || !keys.has(q.correct_answer)) errors.push(prefix + '客观题 correct_answer 应为存在的选项 key 字符串');
        if (typeof q.user_answer !== 'string' || (q.user_answer !== '' && !keys.has(q.user_answer))) errors.push(prefix + '客观题 user_answer 应为存在的选项 key 字符串（未作答为空字符串）');
        if (nonEmptyCorrectIf(q.correct_answer)) nonEmptyCorrect++;
        if ((q.is_correct === true || q.is_correct === false) && typeof q.user_answer === 'string' && q.user_answer) {
          const expectedCorrect = q.user_answer === q.correct_answer;
          if (q.is_correct !== expectedCorrect) errors.push(prefix + 'is_correct 与 user_answer/correct_answer 不一致');
        }
      } else if (q.type === 'multi') {
        if (!Array.isArray(q.correct_answer) || !q.correct_answer.length || !q.correct_answer.every((k) => typeof k === 'string' && keys.has(k)) || new Set(q.correct_answer).size !== q.correct_answer.length) {
          errors.push(prefix + '多选题 correct_answer 应为非空且不重复的选项 key 数组');
        } else nonEmptyCorrect++;
        if (!Array.isArray(q.user_answer) || !q.user_answer.every((k) => keys.has(k)) || new Set(q.user_answer).size !== q.user_answer.length) {
          errors.push(prefix + '多选题 user_answer 应为不重复的有效选项 key 数组');
        } else if (typeof q.is_correct === 'boolean' && Array.isArray(q.correct_answer)) {
          const equal = q.user_answer.length === q.correct_answer.length && q.user_answer.every((k) => q.correct_answer.includes(k));
          if (equal !== q.is_correct) errors.push(prefix + '多选题 is_correct 与答案集合不一致');
        }
      } else if (q.type === 'fill') {
        if (!Array.isArray(q.correct_answer) || !q.correct_answer.length || !q.correct_answer.every(hasBlank)) {
          errors.push(prefix + '填空题 correct_answer 应为非空数组且每空答案非空');
        } else nonEmptyCorrect++;
        if (!Array.isArray(q.user_answer) || !q.user_answer.every((x) => typeof x === 'string') || q.user_answer.length !== q.correct_answer?.length) errors.push(prefix + '填空题 user_answer 应为与答案等长的字符串数组（未作答的空为 ""）');
      } else if (q.type === 'short') {
        if (!hasBlank(q.correct_answer)) errors.push(prefix + '简答题 correct_answer 应为非空字符串'); else nonEmptyCorrect++;
        if (typeof q.user_answer !== 'string') errors.push(prefix + '简答题 user_answer 应为字符串');
      } else {
        // unknown（仅在显式 allowUnknownTypes 时可能放行）
        const ok = Array.isArray(q.correct_answer) ? q.correct_answer.length > 0 && q.correct_answer.every((x) => hasBlank(x)) : hasBlank(q.correct_answer);
        if (!ok) errors.push(prefix + 'correct_answer 为空'); else nonEmptyCorrect++;
      }
      if (!hasNoUndefinedLiteral(q.correct_answer) || !hasNoUndefinedLiteral(q.user_answer)) errors.push(prefix + '答案中残留未清理的 undefined/null 字面量');

      if (!(q.is_correct === null || typeof q.is_correct === 'boolean')) errors.push(prefix + 'is_correct 类型非法');
      if (!(q.score === null || (typeof q.score === 'number' && Number.isFinite(q.score)))) errors.push(prefix + 'score 类型非法');
      if (!(q.max_score === null || (typeof q.max_score === 'number' && Number.isFinite(q.max_score)))) errors.push(prefix + 'max_score 类型非法');
      if (!(q.analysis === null || typeof q.analysis === 'string')) errors.push(prefix + 'analysis 类型非法');
      if (!Array.isArray(q.assets)) { errors.push(prefix + 'assets 不是数组'); return; }
      const localPaths = new Set();
      for (const asset of q.assets) {
        assetsTotal++;
        if (!asset || asset.type !== 'image' || !hasBlank(asset.source_url) || asset.status !== 'downloaded') {
          errors.push(prefix + '存在未下载成功的资源：' + (asset && asset.status) + '（' + (asset && asset.source_url || '无 URL') + '）');
        } else if (!hasBlank(asset.local_path) || /[:\\]|(^|\/)\.{0,2}(\/|$)/.test(asset.local_path) ||
          localPaths.has(asset.local_path) || (options.assetBlobs && !options.assetBlobs.has(asset.local_path))) {
          errors.push(prefix + '图片路径重复、不合法或缺少实际文件：' + asset.local_path);
        } else {
          localPaths.add(asset.local_path);
          assetsDownloaded++;
        }
      }
      const answerStrings = [].concat(q.user_answer == null ? [] : q.user_answer, q.correct_answer == null ? [] : q.correct_answer).map((x) => String(x));
      const fields = [q.stem, ...q.options.map((o) => o?.text), q.analysis || '', ...answerStrings];
      for (const field of fields) {
        for (const path of imageReferences(field)) {
          if (!localPaths.has(path)) errors.push(prefix + '正文图片未关联本题离线资源：' + path);
        }
        if (typeof field === 'string' && field !== field.normalize('NFC')) errors.push(prefix + '存在非 NFC 规范化文本');
      }
      const bad = scanSuspiciousText(fields.join('\n'));
      const suspicious = uniqueNumbers(Object.values(bad).flat());
      if (suspicious.length) {
        const codes = suspicious.slice(0, 8).join('、') + (suspicious.length > 8 ? '…' : '');
        errors.push(prefix + '检测到乱码/私有区/未分配/控制字符（' + codes + '）');
      }
    });
    return {
      passed: errors.length === 0,
      errors,
      warnings: Array.isArray(bank.meta.warnings) ? bank.meta.warnings : [],
      stats: {
        totalQuestions: questions.length,
        expectedQuestions: expected === undefined ? null : expected,
        nonEmptyStems,
        nonEmptyCorrectAnswers: nonEmptyCorrect,
        types: typeCounts,
        unknownTypes: unknownCount,
        assetsTotal,
        assetsDownloaded,
        failedAssets: assetsTotal - assetsDownloaded,
        warningsCount: Array.isArray(bank.meta.warnings) ? bank.meta.warnings.length : 0,
        fontObfuscationDetected: bank.meta.font_obfuscation_detected,
        dynamicRenderingDetected: bank.meta.dynamic_rendering_detected
      }
    };
  }

  function nonEmptyCorrectIf(value) {
    return typeof value === 'string' && value.trim().length > 0;
  }

  function triggerDownload(filename, content, mimeType) {
    const blob = content instanceof Blob ? content : new Blob([content], { type: mimeType || 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    setTimeout(() => {
      try { anchor.remove(); URL.revokeObjectURL(url); } catch (_) { /* no-op */ }
    }, 15000);
  }

  function crc32(bytes) {
    let crc = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) {
      crc ^= bytes[i];
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xEDB88320 & -(crc & 1));
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

  function utf8Bytes(text) {
    return new TextEncoder().encode(String(text));
  }

  function makeZipBlob(entries) {
    const seenNames = new Set();
    for (const entry of entries) {
      if (!entry || typeof entry.name !== 'string' || !entry.name) throw new Error('ZIP 条目缺少合法 name');
      if (seenNames.has(entry.name)) throw new Error('ZIP 内部路径重复（不允许重复条目）：' + entry.name);
      seenNames.add(entry.name);
    }
    const parts = [];
    const central = [];
    let offset = 0;
    const now = new Date();
    const dosTime = ((now.getHours() & 0x1F) << 11) | ((now.getMinutes() & 0x3F) << 5) | ((now.getSeconds() >> 1) & 0x1F);
    const dosDate = (((Math.max(now.getFullYear(), 1980) - 1980) & 0x7F) << 9) | (((now.getMonth() + 1) & 0x0F) << 5) | (now.getDate() & 0x1F);
    const u16 = (view, at, value) => view.setUint16(at, value, true);
    const u32 = (view, at, value) => view.setUint32(at, value >>> 0, true);

    for (const entry of entries) {
      const name = utf8Bytes(entry.name);
      const data = entry.data instanceof Uint8Array ? entry.data : utf8Bytes(entry.data);
      const crc = crc32(data);
      const local = new Uint8Array(30 + name.length);
      const lv = new DataView(local.buffer);
      u32(lv, 0, 0x04034B50);
      u16(lv, 4, 20);
      u16(lv, 6, 0x0800);
      u16(lv, 8, 0);
      u16(lv, 10, dosTime);
      u16(lv, 12, dosDate);
      u32(lv, 14, crc);
      u32(lv, 18, data.length);
      u32(lv, 22, data.length);
      u16(lv, 26, name.length);
      u16(lv, 28, 0);
      local.set(name, 30);
      parts.push(local, data);

      const header = new Uint8Array(46 + name.length);
      const cv = new DataView(header.buffer);
      u32(cv, 0, 0x02014B50);
      u16(cv, 4, 20);
      u16(cv, 6, 20);
      u16(cv, 8, 0x0800);
      u16(cv, 10, 0);
      u16(cv, 12, dosTime);
      u16(cv, 14, dosDate);
      u32(cv, 16, crc);
      u32(cv, 20, data.length);
      u32(cv, 24, data.length);
      u16(cv, 28, name.length);
      u16(cv, 30, 0);
      u16(cv, 32, 0);
      u16(cv, 34, 0);
      u16(cv, 36, 0);
      u32(cv, 38, 0);
      u32(cv, 42, offset);
      header.set(name, 46);
      central.push(header);
      offset += local.length + data.length;
    }
    const centralSize = central.reduce((sum, item) => sum + item.length, 0);
    const end = new Uint8Array(22);
    const ev = new DataView(end.buffer);
    u32(ev, 0, 0x06054B50);
    u16(ev, 4, 0);
    u16(ev, 6, 0);
    u16(ev, 8, entries.length);
    u16(ev, 10, entries.length);
    u32(ev, 12, centralSize);
    u32(ev, 16, offset);
    u16(ev, 20, 0);
    return new Blob([...parts, ...central, end], { type: 'application/zip' });
  }

  async function waitFor(finder, timeoutMs, intervalMs) {
    const started = Date.now();
    const timeout = timeoutMs == null ? 15000 : timeoutMs;
    const interval = intervalMs == null ? 250 : intervalMs;
    while (Date.now() - started <= timeout) {
      const value = finder();
      if (value) return value;
      await delay(interval);
    }
    return null;
  }

  function safeFilePart(title, maxLength) {
    const limit = maxLength || 80;
    let value = normalizeText(title || '')
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
      .replace(/\s+/g, '_')
      .replace(/_+/g, '_')
      .replace(/^[._]+|[._]+$/g, '');
    if (value.length > limit) value = value.slice(0, limit).replace(/[._]+$/g, '');
    return value;
  }

  function detectChapterTitle(doc) {
    if (!doc) return '';
    const selectors = [
      '#fanyaMarking .mark_title', '.mark_title', 'meta[name="chapterName"]', 'meta[property="og:title"]',
      '.breadcrumb .active', '.breadcrumb .current', '.crumbs .current', '.posCur .current', '[data-chapter-title]'
    ];
    for (const selector of selectors) {
      const node = doc.querySelector(selector);
      if (!node) continue;
      const value = normalizeText(node.getAttribute && node.getAttribute('content') ? node.getAttribute('content') : node.textContent);
      if (value && !GENERIC_TITLES.has(value)) return value;
    }
    const pageTitle = normalizeText(doc.title || '');
    if (pageTitle && !GENERIC_TITLES.has(pageTitle) && !/^https?:/i.test(pageTitle)) return pageTitle;
    return '';
  }

  function detectCourseTitle(doc) {
    if (!doc) return null;
    const selectors = ['meta[name="courseName"]', 'meta[property="course:title"]', '[data-course-name]', '.course-title', '.courseName', '.course-name', '#courseName', '.course_name'];
    for (const selector of selectors) {
      const node = doc.querySelector(selector);
      if (!node) continue;
      const value = normalizeText(node.getAttribute && node.getAttribute('content') ? node.getAttribute('content') : node.textContent || node.getAttribute('data-course-name'));
      if (value && !GENERIC_TITLES.has(value)) return value;
    }
    return null;
  }

  function getCourseIdFromUrl(urlLike) {
    try {
      const u = new URL(urlLike || '', typeof location !== 'undefined' ? location.href : undefined);
      return u.searchParams.get('courseId') || u.searchParams.get('courseid') || null;
    } catch (_) { return null; }
  }

  function getGlobalCourseId() {
    try { if (window.courseId) return String(window.courseId); } catch (_) { /* ignore */ }
    try {
      const doc = document;
      const input = doc.querySelector('input[name="courseId"], input[name="courseid"]');
      if (input && input.value) return String(input.value);
    } catch (_) { /* ignore */ }
    return null;
  }

  function readCachedCourseTitle(courseId) {
    if (!courseId) return null;
    try {
      const val = localStorage.getItem('cxq_course_title_' + courseId);
      return val ? normalizeText(val) || null : null;
    } catch (_) { return null; }
  }

  function writeCachedCourseTitle(courseId, title) {
    if (!courseId || !title) return;
    try { localStorage.setItem('cxq_course_title_' + courseId, title); } catch (_) { /* storage disabled/full */ }
  }

  function redactUrlTokens(rawUrl) {
    if (!rawUrl) return rawUrl;
    try {
      const u = new URL(rawUrl, typeof location !== 'undefined' ? location.href : undefined);
      for (const key of new Set(u.searchParams.keys())) {
        if (/^(enc|stuenc)$/i.test(key)) u.searchParams.set(key, 'REDACTED');
      }
      return u.href;
    } catch (_) { return redactEmbeddedTokens(rawUrl); }
  }

  // 只在构造输出时清理，包括 HTML 属性、Markdown 链接和错误描述中的 URL。
  // 不更改用于请求/去重的 URL，或任何原始 DOM 属性。
  function redactEmbeddedTokens(text) {
    return String(text).replace(/((?:\?|&(?:amp;)?)(?:enc|stuenc)=)[^\s&#<>"')）\x60，；]*/gi, '$1REDACTED');
  }

  function redactExportFields(record) {
    for (const [key, value] of Object.entries(record)) {
      if (typeof value === 'string') record[key] = redactEmbeddedTokens(value);
      else if (value && typeof value === 'object') redactExportFields(value);
    }
  }

  function formatTypeCounts(types) {
    return Object.entries(types || {}).filter(([, count]) => count > 0).map(([type, count]) => (TYPE_LABELS[type] || type) + ' ' + count).join('、') || '无';
  }

  function fileTimestamp(date) {
    const d = date || new Date();
    const p = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
  }

  async function extractDocumentBank(doc, rawOptions) {
    const options = Object.assign({}, DEFAULT_OPTIONS, rawOptions || {});
    const liveMode = options.liveMode !== false;
    const root = doc.querySelector('#fanyaMarking');
    if (!root) throw new Error('找不到 #fanyaMarking：当前页面不是学习通作业/考试批阅详情页');
    const questionNodes = topLevelQuestionNodes(root);
    if (!questionNodes.length) throw new Error('没有找到 .questionLi 题目块');
    // 在请求任何资源前逐题确认，避免将未显示的答案图片纳入批量下载。
    const missing = questionNodes.findIndex((question) => !getPublishedAnswerNodes(question).length);
    if (missing >= 0) throw new Error('Q' + (missing + 1) + ' 未显示完整的正确答案，已停止提取');
    const chapterTitle = normalizeText(options.chapterTitle || detectChapterTitle(doc));
    if (!chapterTitle) throw new Error('无法从页面标题/面包屑提取章节名');
    const header = parseHeaderCount(root);
    let rendering;
    if (liveMode) {
      rendering = await diagnoseRendering(root);
    } else {
      rendering = {
        dynamicRenderingDetected: false,
        renderMode: 'server_rendered_html',
        diagnostics: {
          source: 'same_origin_fetch_domparser',
          raw_fetch_status: options.rawFetchStatus == null ? null : options.rawFetchStatus,
          raw_content_type: options.rawContentType || 'text/html',
          raw_html_chars: options.rawHtmlChars == null ? null : options.rawHtmlChars,
          raw_html_matches_live_dom: null,
          note: '批量模式直接解析同源 fetch 得到的服务端 HTML，不执行页面脚本'
        }
      };
    }
    const assetContext = createAssetContext(options, doc, liveMode);
    const prepared = [];
    for (let i = 0; i < questionNodes.length; i++) {
      const title = textOf(questionNodes[i].querySelector('.mark_name'));
      const match = title.match(/^(\d+)\s*[.．、]/);
      const index = match ? Number(match[1]) : i + 1;
      prepared.push(await prepareQuestionAssets(questionNodes[i], index, options, assetContext));
    }
    const extracted = questionNodes.map((node, i) => extractQuestion(node, i, prepared[i]));
    const questions = extracted.map((item) => item.value);
    const fontDiagnostics = diagnoseFonts(root, questions, doc, doc.defaultView || window, liveMode);
    const warnings = prepared.flatMap((item) => item.errors);
    for (const item of extracted) for (const warning of item.meta.warnings) warnings.push('Q' + item.value.index + ': ' + warning);
    if (header.count !== null && header.count !== questions.length) warnings.push('页头声明题量 ' + header.count + ' 与实际解析 ' + questions.length + ' 不一致');
    if (liveMode && rendering.dynamicRenderingDetected === true) warnings.push('原始 HTML 与活 DOM 不一致或原始响应不可用；请核查动态渲染');

    const courseId = options.courseId || getCourseIdFromUrl(options.sourceUrl) || getCourseIdFromUrl(options.baseUrl) || getCourseIdFromUrl(doc.URL) || (liveMode ? getGlobalCourseId() : null);
    const courseTitle = normalizeText(options.courseTitle || detectCourseTitle(doc) || readCachedCourseTitle(courseId) || '') || null;
    if (!courseTitle) warnings.push('未自动识别到课程名（meta.course_title=null）；可通过 courseTitle 选项指定，或从课程页打开一次以自动同步课程名');

    const rawUrl = options.sourceUrl || doc.URL || location.href;
    const now = options.exportedAt || new Date().toISOString();
    const rawLabelCounts = {};
    for (const item of extracted) {
      const key = item.meta.rawTypeLabel || '(空)';
      rawLabelCounts[key] = (rawLabelCounts[key] || 0) + 1;
    }
    const inferredTypes = questions.filter((q, i) => extracted[i].meta.typeInferredBy !== 'label').map((q) => q.index);
    const bank = {
      meta: {
        schema_version: SCHEMA_VERSION,
        exporter_version: VERSION,
        course_title: courseTitle,
        chapter_title: chapterTitle,
        source_url: options.redactTokens ? redactUrlTokens(rawUrl) : rawUrl,
        exported_at: now,
        total_questions: questions.length,
        extraction_method: liveMode ? 'browser_live_dom' : 'same_origin_fetch_domparser',
        font_obfuscation_detected: fontDiagnostics.detected,
        dynamic_rendering_detected: rendering.dynamicRenderingDetected,
        render_mode: rendering.renderMode,
        network_question_api_detected: rendering.renderMode === 'server_rendered_html' ? false : null,
        rich_text_format: 'markdown',
        full_score: header.fullScore,
        max_score_exposed_by_page: questions.some((q) => q.max_score !== null),
        assets_directory: assetsDirectory(options),
        warnings,
        diagnostics: {
          paper_kind: options.paperKind || (
            (typeof options.baseUrl === 'string' && options.baseUrl.indexOf('reVersionPaperMarkContentNew') !== -1) ||
            (typeof options.sourceUrl === 'string' && options.sourceUrl.indexOf('reVersionPaperMarkContentNew') !== -1) ||
            isExamDetailLocation(doc) ? 'exam' : 'work'
          ),
          declared_question_count: header.count,
          info_header_text: header.text,
          course_id: courseId || null,
          raw_type_label_counts: rawLabelCounts,
          inferred_question_indices: inferredTypes,
          latex_images_converted: prepared.reduce((sum, item) => sum + item.latexCount, 0),
          content_stats: contentStats(root),
          font: fontDiagnostics.fields,
          rendering: rendering.diagnostics,
          asset_failures: assetContext.failureDetails
        }
      },
      questions
    };
    if (options.redactTokens) redactExportFields(bank);
    const expected = options.expectedQuestionCount == null ? questions.length : options.expectedQuestionCount;
    const validation = validateBank(bank, { expectedQuestionCount: expected, allowUnknownTypes: options.allowUnknownTypes, assetBlobs: assetContext.blobsByPath });
    const markdown = buildMarkdown(bank);
    return { bank, validation, prepared, markdown, options, assetBlobs: assetContext.blobsByPath, assetFailures: assetContext.failureDetails };
  }

  const UI_CSS = `
    #cxq-root{position:fixed;right:22px;bottom:22px;z-index:2147483646;font-family:"Microsoft YaHei","PingFang SC",Arial,sans-serif;text-align:right}
    .cxq-btn{appearance:none;border:0;border-radius:11px;padding:12px 19px;background:#2563eb;color:#fff;font-size:15px;font-weight:700;line-height:1.2;letter-spacing:.2px;cursor:pointer;box-shadow:0 8px 24px rgba(37,99,235,.34);transition:transform .12s ease,background .12s ease,opacity .12s ease}
    .cxq-btn:hover{background:#1d4ed8;transform:translateY(-1px)}
    .cxq-btn:active{transform:translateY(0)}
    .cxq-btn:disabled{opacity:.72;cursor:wait;transform:none}
    .cxq-inline{display:inline-block;margin-top:8px;max-width:360px;padding:7px 11px;border-radius:9px;background:#fff;color:#1e3a8a;border:1px solid #bfdbfe;font-size:12px;line-height:1.5;box-shadow:0 4px 14px rgba(15,23,42,.12);white-space:normal}
    .cxq-inline[hidden]{display:none}
    .cxq-mask{position:fixed;inset:0;z-index:2147483647;background:rgba(15,23,42,.48);display:flex;align-items:center;justify-content:center;padding:20px;box-sizing:border-box;font-family:"Microsoft YaHei","PingFang SC",Arial,sans-serif}
    .cxq-modal{width:min(700px,calc(100vw - 32px));max-height:82vh;overflow:auto;box-sizing:border-box;background:#fff;color:#0f172a;border-radius:16px;padding:22px 24px 20px;box-shadow:0 24px 70px rgba(15,23,42,.32);text-align:left}
    .cxq-modal-head{display:flex;align-items:center;gap:10px;margin:0 0 14px}
    .cxq-modal-title{font-size:19px;font-weight:800;margin:0;color:#0f172a}
    .cxq-badge{font-size:12px;font-weight:700;border-radius:999px;padding:4px 9px}
    .cxq-badge-success{background:#dcfce7;color:#166534}.cxq-badge-error{background:#fee2e2;color:#991b1b}.cxq-badge-warning{background:#fef3c7;color:#92400e}
    .cxq-row{padding:7px 0;border-top:1px solid #e2e8f0;font-size:13px;line-height:1.65;word-break:break-word}
    .cxq-row:first-child{border-top:0}
    .cxq-row-ok{color:#166534}.cxq-row-error{color:#b91c1c}.cxq-row-info{color:#334155}.cxq-row-muted{color:#64748b}
    .cxq-modal-foot{display:flex;justify-content:flex-end;margin-top:16px}
    .cxq-close{border:0;border-radius:9px;padding:9px 20px;background:#2563eb;color:#fff;font-size:14px;font-weight:700;cursor:pointer}
    .cxq-close:hover{background:#1d4ed8}
  `;

  function ensureStyles() {
    if (document.getElementById('cxq-style')) return;
    const style = document.createElement('style');
    style.id = 'cxq-style';
    style.textContent = UI_CSS;
    (document.head || document.documentElement).appendChild(style);
  }

  function ensureLauncher(label, onClick) {
    ensureStyles();
    let root = document.getElementById('cxq-root');
    if (root) {
      const existingButton = document.getElementById('cxq-main-btn');
      if (existingButton) { existingButton.textContent = label; existingButton.dataset.idleLabel = label; }
      return { root, button: document.getElementById('cxq-main-btn'), inline: document.getElementById('cxq-inline-status') };
    }
    root = document.createElement('div');
    root.id = 'cxq-root';
    root.setAttribute('data-cxq-exporter', 'launcher');
    const button = document.createElement('button');
    button.id = 'cxq-main-btn';
    button.type = 'button';
    button.className = 'cxq-btn';
    button.textContent = label;
    button.dataset.idleLabel = label;
    button.addEventListener('click', () => { Promise.resolve(onClick()).catch((error) => console.error('[学习通题库导出]', error)); });
    const inline = document.createElement('div');
    inline.id = 'cxq-inline-status';
    inline.className = 'cxq-inline';
    inline.hidden = true;
    root.appendChild(button);
    root.appendChild(inline);
    document.body.appendChild(root);
    return { root, button, inline };
  }

  function setInlineStatus(text, visible) {
    const inline = state.ui && state.ui.inline;
    if (!inline) return;
    inline.textContent = text || '';
    inline.hidden = visible === false || !text;
  }

  function setLauncherBusy(busy, busyLabel) {
    const button = state.ui && state.ui.button;
    if (!button) return;
    button.disabled = !!busy || (state.mode === 'detail' && !!state.detailUngradedDisabled);
    button.textContent = busy ? (busyLabel || '正在导出…') : (button.dataset.idleLabel || '导出');
  }

  function closeModal() {
    const mask = document.getElementById('cxq-modal-mask');
    if (mask) mask.remove();
  }

  function showModal(title, tone, rows) {
    ensureStyles();
    closeModal();
    const mask = document.createElement('div');
    mask.id = 'cxq-modal-mask';
    mask.className = 'cxq-mask';
    const card = document.createElement('div');
    card.className = 'cxq-modal';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    card.setAttribute('aria-label', title);
    const head = document.createElement('div');
    head.className = 'cxq-modal-head';
    const h2 = document.createElement('h2');
    h2.className = 'cxq-modal-title';
    h2.textContent = title;
    const badge = document.createElement('span');
    badge.className = 'cxq-badge cxq-badge-' + (tone || 'info');
    badge.textContent = tone === 'success' ? '校验通过' : tone === 'warning' ? '部分完成' : tone === 'error' ? '需处理' : '结果';
    head.appendChild(h2);
    head.appendChild(badge);
    card.appendChild(head);
    for (const row of rows || []) {
      const line = document.createElement('div');
      const info = typeof row === 'string' ? { text: row, kind: 'info' } : row;
      line.className = 'cxq-row cxq-row-' + (info.kind || 'info');
      line.textContent = info.text;
      card.appendChild(line);
    }
    const foot = document.createElement('div');
    foot.className = 'cxq-modal-foot';
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'cxq-close';
    close.id = 'cxq-modal-close';
    close.textContent = '关闭';
    close.addEventListener('click', closeModal);
    foot.appendChild(close);
    card.appendChild(foot);
    mask.appendChild(card);
    mask.addEventListener('click', (event) => { if (event.target === mask) closeModal(); });
    document.body.appendChild(mask);
    return { mask, card, close };
  }

  async function buildSingleChapterZipEntries(result) {
    const options = result.options;
    const entries = [
      { name: options.jsonFilename, data: JSON.stringify(result.bank, null, 2) + '\n' },
      { name: options.mdFilename, data: result.markdown }
    ];
    if (result.assetBlobs) {
      for (const [localPath, blob] of result.assetBlobs.entries()) {
        entries.push({ name: localPath, data: new Uint8Array(await blob.arrayBuffer()) });
      }
    }
    return entries;
  }

  // 兼容 v1 ChaoxingExporter.run(options)，同时供详情页「导出本章」按钮复用。
  function nameRepairRows(warnings) {
    const repairs = warnings.filter(text => text.endsWith(LEGACY_NAME_NOTICE));
    if (!repairs.length) return [];
    const more = repairs.length > 1 ? '（共 ' + repairs.length + ' 处，详见题库警告）' : '';
    return [{ text: repairs[0] + more, kind: 'info' }];
  }

  async function run(rawOptions) {
    const options = Object.assign({}, DEFAULT_OPTIONS, window.CHAOXING_EXPORT_OPTIONS || {}, rawOptions || {});
    if (state.running) {
      api.lastStatus = { stage: 'error', mode: 'detail', error: '正在导出，请稍候' };
      return { error: '正在导出，请稍候' };
    }
    state.running = true;
    state.mode = 'detail';
    api.lastStatus = { stage: 'starting', mode: 'detail' };
    setLauncherBusy(true, '正在导出本章…');
    setInlineStatus('正在读取活 DOM、校验题目与资源…', true);
    try {
      const root = document.querySelector('#fanyaMarking');
      if (!root) throw new Error('找不到 #fanyaMarking：请确认当前标签是学习通作业/考试详情页');
      const questionNodes = topLevelQuestionNodes(root);
      if (!questionNodes.length) throw new Error('页面没有可导出的题目');
      if (!hasVisibleCorrectAnswers(root)) throw new Error('当前作业没有显示正确答案（未批阅、答案未公开或页面尚未加载完成）');
      const chapterTitle = options.chapterTitle || detectChapterTitle(document);
      if (!chapterTitle) throw new Error('无法自动识别章节标题');
      const slug = safeFilePart(chapterTitle) || ('学习通作业_' + (window.workId || Date.now()));
      const courseId = getCourseIdFromUrl(location.href) || getGlobalCourseId();
      const resolvedCourseTitle = options.courseTitle || state.courseTitle || detectCourseTitle(document) || readCachedCourseTitle(courseId) || null;
      if (resolvedCourseTitle) writeCachedCourseTitle(courseId, resolvedCourseTitle);
      const merged = Object.assign({}, options, {
        jsonFilename: options.jsonFilename || (slug + '.json'),
        mdFilename: options.mdFilename || (slug + '.md'),
        bundleFilename: options.bundleFilename || (slug + '.zip'),
        courseTitle: resolvedCourseTitle,
        courseId,
        exportedAt: options.exportedAt || new Date().toISOString(),
        expectedQuestionCount: options.expectedQuestionCount == null ? (questionNodes.length) : options.expectedQuestionCount,
        liveMode: true,
        sourceUrl: options.sourceUrl || location.href
      });
      const result = await extractDocumentBank(document, merged);
      result.zipName = merged.bundleFilename;
      result.downloads = [];
      api.lastResult = result;
      if (!result.validation.passed) {
        api.lastStatus = { stage: 'validation_failed', mode: 'detail', errors: result.validation.errors, validation: result.validation };
        setInlineStatus('校验未通过，详见弹窗或 Console', true);
        showModal('校验未通过', 'error', result.validation.errors.slice(0, 40).map((text) => ({ text, kind: 'error' })));
        console.error('[学习通题库导出] 单章校验未通过：', result.validation.errors);
        return result;
      }
      if (merged.autoDownload !== false) {
        if (merged.bundleZip !== false) {
          const entries = await buildSingleChapterZipEntries(result);
          triggerDownload(merged.bundleFilename, makeZipBlob(entries), 'application/zip');
          result.downloads.push(merged.bundleFilename);
        } else {
          triggerDownload(merged.jsonFilename, JSON.stringify(result.bank, null, 2) + '\n', 'application/json;charset=utf-8');
          await delay(500);
          triggerDownload(merged.mdFilename, result.markdown, 'text/markdown;charset=utf-8');
          result.downloads.push(merged.jsonFilename, merged.mdFilename);
        }
      }
      const stats = result.validation.stats;
      api.lastStatus = {
        stage: 'done',
        mode: 'detail',
        zipName: merged.bundleZip !== false ? merged.bundleFilename : null,
        jsonName: merged.jsonFilename,
        mdName: merged.mdFilename,
        downloads: result.downloads,
        validation: result.validation,
        stats
      };
      setInlineStatus(merged.autoDownload !== false ? ('已下载：' + result.downloads.join('、')) : '已生成到内存（autoDownload=false）', true);
      showModal('导出完成', 'success', [
        { text: '课程：' + (result.bank.meta.course_title || '未识别（不影响题库数据）'), kind: 'info' },
        { text: '章节：' + result.bank.meta.chapter_title, kind: 'info' },
        { text: '校验：通过（' + stats.totalQuestions + '/' + stats.totalQuestions + ' 题，题型全部识别，题干与正确答案非空）', kind: 'ok' },
        { text: '题型：' + formatTypeCounts(stats.types), kind: 'info' },
        ...nameRepairRows(result.bank.meta.warnings),
        { text: '离线普通图片 ' + stats.assetsDownloaded + '/' + stats.assetsTotal + ' 张，公式图片转 LaTeX ' + result.bank.meta.diagnostics.latex_images_converted + ' 处', kind: 'info' },
        { text: merged.autoDownload !== false ? ('下载文件：' + result.downloads.join('、')) : '已生成在 ChaoxingExporter.lastResult（未下载）', kind: 'ok' }
      ]);
      console.info('[学习通题库导出] 单章导出完成', { zip: merged.bundleFilename, chapter: result.bank.meta.chapter_title, validation: stats });
      return result;
    } catch (error) {
      const message = errorMessage(error);
      api.lastStatus = { stage: 'error', mode: 'detail', error: message };
      setInlineStatus('导出失败：' + message, true);
      showModal('导出失败', 'error', [{ text: message, kind: 'error' }]);
      console.error('[学习通题库导出] 单章导出失败：', error);
      return { error: message };
    } finally {
      state.running = false;
      setLauncherBusy(false);
    }
  }

  async function exportLiveChapter() {
    return run({ autoDownload: true, bundleZip: true, liveMode: true });
  }

  function isExamListDoc(doc) {
    if (!doc) return false;
    const scope = doc.nodeType === 9 ? doc : doc.ownerDocument;
    if (!scope) return false;
    const path = (scope.defaultView && scope.defaultView.location && scope.defaultView.location.pathname) || '';
    if (/\/exam-ans\/mooc2\/exam\/exam-list/.test(path)) return true;
    if (/\/work\/list/.test(path)) return false;
    // DOMParser 文档或跨上下文文档用结构判断：没有 goTask li，但有 role=option 的考试块
    return scope.querySelectorAll('li[onclick*="goTask"][data]').length === 0 && !!scope.querySelector('div[role="option"][onclick]');
  }

  function isExamDetailLocation(docOrLoc) {
    try {
      if (!docOrLoc) return false;
      const path = typeof docOrLoc.pathname === 'string' ? docOrLoc.pathname : ((docOrLoc.defaultView && docOrLoc.defaultView.location && docOrLoc.defaultView.location.pathname) || docOrLoc.URL || '');
      return path.indexOf('reVersionPaperMarkContentNew') !== -1;
    } catch (_) { return false; }
  }

  // 从隐藏 input 读取基础参数（不执行页面 JS），用于按官方函数规则拼查看链接
  function readExamHiddenInputs(scope) {
    const pick = (id) => {
      const el = scope.getElementById ? scope.getElementById(id) : scope.querySelector('#' + id);
      if (!el) return '';
      return String((typeof el.value === 'string' && el.value) || el.getAttribute('value') || '');
    };
    return { courseId: pick('courseId'), classId: pick('classId'), cpi: pick('cpi'), openc: pick('openc') };
  }

  // 纯字符串解析 onclick 中的 "fn('arg1',123,...)"，不使用 eval/Function
  function parseOnclickCall(onclickText) {
    const text = String(onclickText || '').trim().replace(/;\s*$/, '');
    const m = text.match(/^([a-zA-Z_$][\w$]*)\s*\(([\s\S]*)\)$/);
    if (!m) return { fn: '', args: [] };
    const args = [];
    const re = /'([^']*)'|"([^"]*)"|(-?\d+(?:\.\d+)?)/g;
    let mm;
    while ((mm = re.exec(m[2]))) {
      if (mm[1] !== undefined) args.push(mm[1]);
      else if (mm[2] !== undefined) args.push(mm[2]);
      else args.push(mm[3]);
    }
    return { fn: m[1], args };
  }

  function buildExamResultPageUrl(args, hidden, baseUrl) {
    // 对应官方 viewExamAnswer(examId, answerId): window.open(_HOST_CP2_ + "/exam/test/look?...")
    // 实测 _HOST_CP2_ 为 '/exam-ans'，相对于当前页面 origin（mooc1.chaoxing.com）
    const examId = args[0] || '';
    const answerId = args[1] || '';
    const path = '/exam-ans/exam/test/look?courseId=' + encodeURIComponent(hidden.courseId) +
      '&classId=' + encodeURIComponent(hidden.classId) +
      '&examId=' + encodeURIComponent(examId) +
      '&examAnswerId=' + encodeURIComponent(answerId) +
      '&cpi=' + encodeURIComponent(hidden.cpi);
    try { return new URL(path, baseUrl || location.href).href; } catch (_) { return path; }
  }

  function discoverExamListItems(doc, baseUrl) {
    const scope = doc || document;
    const hidden = readExamHiddenInputs(scope);
    const base = baseUrl || (scope.defaultView && scope.defaultView.location && scope.defaultView.location.href) || scope.URL || (typeof location !== 'undefined' ? location.href : '');
    const out = [];
    const lis = Array.from(scope.querySelectorAll('li'));
    for (const li of lis) {
      const btnDiv = li.querySelector(':scope > div[role="option"][onclick]') || li.querySelector(':scope > div[onclick]');
      if (!btnDiv) continue;
      const p = parseOnclickCall(btnDiv.getAttribute('onclick'));
      // 旧版列表的考试入口可能没有 role，普通筛选菜单也可能是 li > div[onclick]。
      if (btnDiv.getAttribute('role') !== 'option' && !['viewExamAnswer', 'lookUpPaper', 'goTest'].includes(p.fn)) continue;
      const titleEl = li.querySelector('.overHidden2') || li.querySelector('.right-content p') || li.querySelector('p');
      const title = normalizeText(titleEl ? titleEl.textContent : (li.getAttribute('aria-label') || '').split(';')[0]);
      const status = normalizeText((li.querySelector('.status') || {}).textContent || '');
      let dataUrl = '';
      let workId = '';
      let answerId = '';
      if (p.fn === 'viewExamAnswer') {
        workId = p.args[0] || '';
        answerId = p.args[1] || '';
        dataUrl = buildExamResultPageUrl(p.args, hidden, base);
      }
      out.push({ sourceKind: 'exam', examFn: p.fn, title, status, dataUrl, workId, answerId, domOrder: out.length + 1 });
    }
    return out;
  }

  function discoverAssignments(doc) {
    const scope = doc || document;
    if (isExamListDoc(scope)) return discoverExamListItems(scope);
    return Array.from(scope.querySelectorAll('li[onclick*="goTask"][data]')).map((li, i) => {
      const title = normalizeText((li.querySelector('.right-content .overHidden2') || li.querySelector('.right-content p') || li.querySelector('p'))?.textContent || (li.getAttribute('aria-label') || '').split(';')[0]);
      const status = normalizeText((li.querySelector('.status') || li.querySelector('.right-content .status'))?.textContent || '');
      const rawUrl = normalizeText(li.getAttribute('data') || '');
      let dataUrl = '';
      let workId = '';
      let answerId = '';
      try {
        const base = /^https?:/i.test(scope.baseURI || '') ? scope.baseURI : location.href;
        const url = new URL(rawUrl, base);
        if (rawUrl && /^https?:$/.test(url.protocol)) dataUrl = url.href;
        workId = url.searchParams.get('workId') || '';
        answerId = url.searchParams.get('answerId') || '';
      } catch (_) { /* report will expose missing data */ }
      return { sourceKind: 'work', domOrder: i + 1, title, status, dataUrl, workId, answerId };
    });
  }

  function isReviewed(item) {
    if (!item || !REVIEWED_STATUSES.has(item.status)) return false;
    if (item.sourceKind === 'exam') {
      // 只把 viewExamAnswer（查看答卷入口）且状态已完成的考试列入候选；goTest 等作答入口一律排除
      return item.examFn === 'viewExamAnswer' && /^https?:/i.test(item.dataUrl || '');
    }
    return /^https?:/i.test(item.dataUrl || '');
  }

  function parseExamListPaging(doc) {
    const scripts = Array.from(doc.querySelectorAll('script')).map((s) => s.textContent || '').join('\n');
    const mTotal = scripts.match(/\.paging\s*\(\s*\{[\s\S]{0,500}?\bpageNum\s*:\s*(\d+)/);
    const mNow = scripts.match(/\.paging\s*\(\s*\{[\s\S]{0,500}?\bnowPage\s*:\s*(\d+)/);
    const totalPages = mTotal ? Number(mTotal[1]) : 1;
    const nowPage = mNow ? Number(mNow[1]) : 1;
    if (!Number.isSafeInteger(totalPages) || !Number.isSafeInteger(nowPage) || nowPage < 1 || nowPage > totalPages ||
        (/\.paging\s*\(/.test(scripts) && (!mTotal || !mNow))) {
      throw new Error('无法确认考试列表分页配置，请刷新后重试');
    }
    return { totalPages, nowPage };
  }

  async function collectExamAssignments(currentDoc, rawOptions) {
    const options = rawOptions || {};
    const scope = currentDoc || document;
    const curUrl = options.pageUrl || scope.defaultView?.location.href || location.href;
    const { totalPages } = parseExamListPaging(scope);
    const limit = Math.min(50, totalPages);
    const pagination = { expected_pages: totalPages, loaded_pages: [], failed_pages: [], complete: false };
    if (limit < totalPages) pagination.page_limit = limit;
    const fetchPageHtml = options.fetchPageHtml || (async (pageNum) => {
      const u = new URL(curUrl, location.href);
      u.searchParams.set('pageNum', String(pageNum));
      const r = await fetch(u.href, requestOptions());
      if (!r.ok) throw new Error('HTTP ' + r.status);
      if (isAuthUrl(r.url || u.href)) throw new Error('重定向至登录或验证页');
      return r.text();
    });
    const merged = [];
    const seen = new Set();
    for (let p = 1; p <= limit; p++) {
      if (p > 1 && options.throttleMs !== 0) await delay(options.throttleMs ?? 300);
      try {
        const html = await fetchPageHtml(p);
        const doc = typeof html === 'string' ? new DOMParser().parseFromString(html, 'text/html') : html;
        if (isAuthUrl(curUrl) || hasExamListAuthPrompt(doc)) throw new Error('收到登录或验证页');
        const actual = parseExamListPaging(doc);
        if (actual.nowPage !== p || actual.totalPages !== totalPages) {
          throw new Error('页码不符，实际返回第 ' + actual.nowPage + '/' + actual.totalPages + ' 页');
        }
        const items = discoverExamListItems(doc, curUrl);
        if (!items.length || items.some((it) => !it.examFn || !it.status || !it.title)) {
          throw new Error('考试列表为空或条目结构不完整');
        }
        const before = merged.length;
        for (const it of items) {
          const key = it.dataUrl || (it.examFn + '|' + it.title + '|' + it.status);
          if (seen.has(key)) continue;
          seen.add(key);
          merged.push({ ...it, pageNum: p, domOrder: merged.length + 1 });
        }
        if (before === merged.length) throw new Error('整页条目与前面页面重复');
        pagination.loaded_pages.push(p);
      } catch (error) {
        pagination.failed_pages.push({ page: p, reason: errorMessage(error) });
      }
    }
    pagination.complete = pagination.loaded_pages.length === totalPages;
    // 保持原有 API 的数组返回值。页级状态与已读到的试卷数独立统计。
    Object.defineProperty(merged, 'pagination', { value: pagination });
    return merged;
  }

  function paginationWarnings(paging) {
    if (!paging || paging.complete) return [];
    const messages = paging.failed_pages.map(({page, reason}) => '第 ' + page + ' 页未收集：' + reason);
    if (paging.page_limit) messages.push('共 ' + paging.expected_pages + ' 页，达到 ' + paging.page_limit + ' 页上限，未收集后续页面');
    return messages;
  }

  // 考试两跳：结果页 -> 找「查看试卷详情」链接 -> 跟随 transfer 到批阅详情页。
  // 任何一步显示教师未开放查看/未展示正确答案，返回 skipped:true（不抛错、不视为失败）。
  async function resolveExamPaperDetail(item, rawOptions) {
    const options = rawOptions || {};
    const fetchImpl = options.fetchImpl || ((u, o) => fetch(u, o));
    if (!item || !item.dataUrl) throw new Error('考试项缺少结果页 URL');

    const r1 = await fetchImpl(item.dataUrl, requestOptions());
    if (!r1.ok) throw new Error('考试结果页请求 HTTP ' + r1.status);
    const raw1 = await r1.text();
    const r1Url = r1.url || item.dataUrl;
    if (looksLikeLoginOrAuthPage(r1Url, raw1)) throw new Error(describeAuthOrStructureFailure(r1, raw1));
    const doc1 = new DOMParser().parseFromString(raw1, 'text/html');
    const link = Array.from(doc1.querySelectorAll('a[href]')).find((a) =>
      textOf(a).includes('查看试卷详情') && hasVisibleContent(a));
    if (!link) {
      return { skipped: true, reason: '成绩结果页未提供“查看试卷详情”入口（教师未开放查看试卷或答案未公开）', resultUrl: r1Url };
    }
    const detailUrl = new URL(link.getAttribute('href'), r1Url).href;

    const r2 = await fetchImpl(detailUrl, requestOptions());
    if (!r2.ok) throw new Error('试卷详情页请求 HTTP ' + r2.status);
    const raw2 = await r2.text();
    const r2Url = r2.url || detailUrl;
    const doc2 = new DOMParser().parseFromString(raw2, 'text/html');
    const root2 = doc2.querySelector('#fanyaMarking');
    if (!root2 || !hasVisibleCorrectAnswers(root2)) {
      if (looksLikeLoginOrAuthPage(r2Url, raw2)) throw new Error(describeAuthOrStructureFailure(r2, raw2));
      return { skipped: true, reason: '查看试卷页未展示正确答案（教师未公开答案或页面结构不符）', resultUrl: r2Url };
    }
    return {
      skipped: false,
      doc: doc2,
      raw: raw2,
      response: r2,
      finalUrl: r2Url,
      contentType: (r2.headers && r2.headers.get) ? (r2.headers.get('content-type') || 'text/html;charset=UTF-8') : 'text/html;charset=UTF-8',
      rawChars: raw2.length
    };
  }

  function isAuthUrl(urlStr) {
    try {
      const url = new URL(urlStr, location.href);
      return /^(passport|login|sso|captcha|verify)\./i.test(url.hostname) ||
        /passport|login|sso|captcha|verify/i.test(url.pathname);
    } catch (_) { return false; }
  }

  // 正常考试列表也会内置验证码弹窗。只读取页面当前展示的提示，
  // 跳过隐藏容器的整个子树，避免把模板、脚本字符串和考试标题当成登录要求。
  function hasExamListAuthPrompt(doc) {
    const prompt = /请登录|用户登录|统一身份认证|安全验证|验证码/;
    if (prompt.test(doc.title)) return true;
    const text = [];
    function visit(node) {
      if (node.nodeType === 3) { text.push(node.nodeValue); return false; }
      if (node.nodeType !== 1 || node.matches('script, style, template, noscript, dialog:not([open])') ||
          isExplicitlyHidden(node)) return false;
      // DOMParser 不加载站点样式表，兼容模板使用的常见隐藏类。显式展开时仍要检查。
      if (!node.ownerDocument.defaultView && !node.style?.display && node.matches('.hide, .hidden, .d-none')) return false;
      if (node.matches('li .overHidden2, li .right-content p:not(.status)')) return false;
      if (node.matches('input[type="password"]')) return true;
      if (node.matches('input:not([type="hidden"])') && prompt.test(node.placeholder)) return true;
      return Array.from(node.childNodes).some(visit);
    }
    return !!doc.body && (visit(doc.body) || prompt.test(text.join('')));
  }

  function looksLikeLoginOrAuthPage(urlStr, raw) {
    if (isAuthUrl(urlStr)) return true;
    const head = String(raw || '').slice(0, 30000);
    return /请登录|用户登录|统一身份认证|安全验证|验证码/.test(head) && !/fanyaMarking|resultBody|查看试卷详情/.test(raw || '');
  }

  function refreshListButton() {
    if (!state.ui || !state.ui.button || state.running) return;
    if (isExamListDoc(document)) {
      const label = '批量导出已公开答案的考试';
      state.ui.button.dataset.idleLabel = label;
      state.ui.button.textContent = label;
      return;
    }
    const reviewed = discoverAssignments(document).filter(isReviewed);
    const label = '批量导出全部已批阅（' + reviewed.length + '）';
    state.ui.button.dataset.idleLabel = label;
    state.ui.button.textContent = label;
  }

  function addManagedMessageListener(handler) {
    window.addEventListener('message', handler);
    state.messageHandlers.push(handler);
  }

  function initCourseBridge() {
    state.mode = 'bridge';
    const frames = () => Array.from(document.querySelectorAll('iframe')).filter((frame) => /\/mooc2\/work\/list|\/exam-ans\/mooc2\/exam\/exam-list/.test(frame.src || ''));
    const sendTitle = (target) => {
      try {
        const title = normalizeText(document.title);
        if (title && target) target.postMessage({ [BRIDGE_TAG]: true, type: 'course-title', title }, '*');
      } catch (_) { /* cross-origin frames can still receive postMessage */ }
    };
    addManagedMessageListener((event) => {
      const data = event.data;
      if (!data || data[BRIDGE_TAG] !== true || data.type !== 'request-course-title') return;
      if (frames().some((frame) => frame.contentWindow === event.source)) sendTitle(event.source);
    });
    const broadcast = () => { for (const frame of frames()) sendTitle(frame.contentWindow); };
    broadcast();
    let ticks = 0;
    const timer = setInterval(() => {
      ticks += 1;
      broadcast();
      if (ticks >= 60) clearInterval(timer);
    }, 1000);
    state.bridgeTimers.push(timer);
    api.lastStatus = { stage: 'bridge', title: normalizeText(document.title) };
  }

  async function requestCourseTitleFromParent(timeoutMs) {
    if (window.parent === window) return null;
    return new Promise((resolve) => {
      let done = false;
      const finish = (val) => {
        if (done) return;
        done = true;
        window.removeEventListener('message', onMsg);
        resolve(val);
      };
      const onMsg = (event) => {
        const data = event.data;
        if (event.source === window.parent && data && data[BRIDGE_TAG] === true && data.type === 'course-title' && normalizeText(data.title)) {
          state.courseTitle = normalizeText(data.title);
          writeCachedCourseTitle(state.courseId, state.courseTitle);
          finish(state.courseTitle);
        }
      };
      window.addEventListener('message', onMsg);
      try { window.parent.postMessage({ [BRIDGE_TAG]: true, type: 'request-course-title' }, '*'); } catch (_) { /* ignore */ }
      setTimeout(() => finish(state.courseTitle || readCachedCourseTitle(state.courseId) || null), timeoutMs || 1500);
    });
  }

  function describeAuthOrStructureFailure(response, raw) {
    let pathname = '';
    try { pathname = new URL(response.url || '', location.href).pathname.toLowerCase(); } catch (_) { /* no-op */ }
    if (/passport|login|sso|captcha|verify|auth/.test(pathname)) return '被重定向到登录/鉴权/验证页：' + pathname;
    const head = String(raw || '').slice(0, 30000);
    if (/请登录|用户登录|统一身份认证|安全验证|验证码|无权限/.test(head) && !/id="fanyaMarking"/.test(raw || '')) return '响应疑似登录/鉴权/验证页面，未取得题目';
    return '响应不含 #fanyaMarking，可能未批阅、被重定向、鉴权失效或页面结构变化';
  }

  async function batchExportReviewed(rawBatchOptions) {
    if (state.running) return { error: '正在导出，请稍候' };
    const batchOpts = rawBatchOptions || {};
    const listKind = isExamListDoc(document) ? 'exam' : 'work';
    state.running = true;
    state.mode = 'batch';
    const generatedAt = new Date().toISOString();
    try {
      setLauncherBusy(true, '正在读取列表…');
      const all = listKind === 'exam'
        ? await collectExamAssignments(document, { fetchPageHtml: batchOpts.fetchPageHtml, throttleMs: batchOpts.listThrottleMs == null ? 300 : batchOpts.listThrottleMs })
        : discoverAssignments(document);
      if (batchOpts.redactTokens && all.pagination) redactExportFields(all.pagination);
      const pageWarnings = paginationWarnings(all.pagination);
      if (pageWarnings.length && !all.some(isReviewed)) {
        const error = '考试列表不完整，已读取的页面中无可导出项。' + pageWarnings.join('；');
        api.lastStatus = { stage: 'error', mode: 'batch', error, pagination: all.pagination };
        showModal('批量导出失败', 'error', [{ text: error, kind: 'error' }]);
        return { error, pagination: all.pagination };
      }
      if (!all.length) {
        const msg = listKind === 'exam'
          ? '未在当前考试列表中找到考试项 div[role="option"][onclick]。请确认已打开课程“考试”列表且列表已加载。'
          : '未在当前页面找到作业列表项 li[onclick*="goTask"][data]。请确认已打开课程“作业”列表页，且列表已加载。';
        showModal('批量导出失败', 'error', [{ text: msg, kind: 'error' }]);
        return { error: 'no assignment items' };
      }
      const reviewed = all.filter(isReviewed);
      const initialSkipped = all.filter((item) => !isReviewed(item));
      if (!reviewed.length) {
        const message = listKind === 'exam'
          ? '列表里没有状态为“已完成/已批阅”且提供查看答卷入口的考试，未发起抓取。'
          : '列表里没有状态为“已完成/已批阅”的作业，未发起抓取。';
        api.lastStatus = { stage: 'error', mode: 'batch', error: message };
        showModal(listKind === 'exam' ? '没有可导出的已公开考试' : '没有可导出的已批阅作业', 'warning', [{ text: message, kind: 'warning' }]);
        return { error: message };
      }

      setLauncherBusy(true, '正在批量导出 0/' + reviewed.length + '…');
      if (!state.courseTitle) await requestCourseTitleFromParent(1500);
      const courseId = state.courseId || getCourseIdFromUrl(location.href);
      const courseTitle = batchOpts.courseTitle || state.courseTitle || detectCourseTitle(document) || readCachedCourseTitle(courseId) || null;
      if (courseTitle) writeCachedCourseTitle(courseId, courseTitle);
      const sharedNetworkCache = new Map();
      const reportItems = [];
      const dynamicSkipped = [];
      const succeeded = [];
      let exported = 0;
      let failed = 0;
      const updateProgress = (doneCount) => {
        api.lastStatus = { stage: 'batch_running', mode: 'batch', total: reviewed.length, completed: doneCount, exported, failed };
      };
      api.lastStatus = { stage: 'batch_running', mode: 'batch', total: reviewed.length, completed: 0 };
      for (let i = 0; i < reviewed.length; i++) {
        const item = reviewed[i];
        if (i > 0) await delay(BATCH_THROTTLE_MS);
        const started = Date.now();
        setLauncherBusy(true, '正在批量导出 ' + (i + 1) + '/' + reviewed.length + '…');
        setInlineStatus('正在抓取 ' + (i + 1) + '/' + reviewed.length + '：' + item.title, true);
        let finalUrl = null;
        let rawChars = null;
        let result = null;
        try {
          let doc = null;
          let raw = null;
          let statusCode = 200;
          let contentType = 'text/html;charset=UTF-8';
          if (listKind === 'exam' || item.sourceKind === 'exam') {
            const det = await resolveExamPaperDetail(item, { fetchImpl: batchOpts.fetchImpl });
            if (det.skipped) {
              dynamicSkipped.push({ item, reason: det.reason, resultUrl: det.resultUrl || null });
              updateProgress(i + 1);
              continue;
            }
            doc = det.doc;
            raw = det.raw;
            finalUrl = det.finalUrl;
            statusCode = det.response.status || 200;
            contentType = det.contentType;
          } else {
            const response = await (batchOpts.fetchImpl || fetch)(item.dataUrl, requestOptions());
            finalUrl = response.url || item.dataUrl;
            contentType = response.headers.get('content-type') || '';
            statusCode = response.status;
            if (!response.ok) throw new Error('HTTP ' + response.status + ' ' + response.statusText);
            raw = await response.text();
            if (!/text\/html/i.test(contentType)) throw new Error('响应不是 HTML：' + (contentType || '未知 Content-Type'));
            if (!/id=["']fanyaMarking["']/.test(raw)) throw new Error(describeAuthOrStructureFailure(response, raw));
            doc = new DOMParser().parseFromString(raw, 'text/html');
          }
          rawChars = raw ? raw.length : null;
          const docRoot = doc.querySelector('#fanyaMarking');
          const actualCount = topLevelQuestionNodes(docRoot).length;
          if (!actualCount) throw new Error('解析到的 .questionLi 为 0');
          const actualTitle = detectChapterTitle(doc) || item.title;
          const slug = safeFilePart(actualTitle) || safeFilePart(item.title) || ((listKind === 'exam' ? '考试_' : '作业_') + (item.workId || i + 1));
          const options = Object.assign({}, DEFAULT_OPTIONS, batchOpts, {
            jsonFilename: slug + '.json',
            mdFilename: slug + '.md',
            courseTitle,
            courseId: item.dataUrl ? (getCourseIdFromUrl(item.dataUrl) || courseId) : courseId,
            exportedAt: new Date().toISOString(),
            expectedQuestionCount: actualCount,
            liveMode: false,
            downloadAssets: batchOpts.downloadAssets !== false,
            baseUrl: finalUrl,
            sourceUrl: finalUrl,
            rawFetchStatus: statusCode,
            rawContentType: contentType,
            rawHtmlChars: rawChars,
            sharedNetworkCache,
            chapterTitle: actualTitle,
            paperKind: listKind
          });
          result = await extractDocumentBank(doc, options);
          result.slug = slug;
          const duration = Date.now() - started;
          if (!result.validation.passed) {
            failed += 1;
            reportItems.push({
              order: item.domOrder, reviewed_index: i + 1, title: actualTitle, list_title: item.title, status: item.status,
              work_id: item.workId, answer_id: item.answerId, action: 'failed',
              question_count: result.bank.questions.length, types: result.validation.stats.types,
              validation_passed: false, errors: result.validation.errors, warnings: result.bank.meta.warnings,
              asset_failures: result.assetFailures, final_url: options.redactTokens ? redactUrlTokens(finalUrl) : finalUrl, duration_ms: duration
            });
            console.warn('[学习通题库导出] 第 ' + (i + 1) + ' 篇校验未通过：' + actualTitle, result.validation.errors);
            updateProgress(i + 1);
            continue;
          }
          exported += 1;
          succeeded.push({ item, actualTitle, slug, result, duration, reviewedIndex: i + 1 });
        } catch (error) {
          failed += 1;
          const message = batchOpts.redactTokens ? redactEmbeddedTokens(errorMessage(error)) : errorMessage(error);
          reportItems.push({
            order: item.domOrder, reviewed_index: i + 1, title: item.title, list_title: item.title, status: item.status,
            work_id: item.workId, answer_id: item.answerId, action: 'failed', validation_passed: false, errors: [message],
            final_url: batchOpts.redactTokens ? redactUrlTokens(finalUrl) : finalUrl, raw_html_chars: rawChars, duration_ms: Date.now() - started
          });
          console.error('[学习通题库导出] ' + (i + 1) + '/' + reviewed.length + ' 抓取失败：' + item.title + ' — ' + message);
        }
        updateProgress(i + 1);
      }

      const paperEntries = [];
      for (const [idx, entry] of succeeded.entries()) {
        const exportOrder = idx + 1;
        const directory = padNumber(exportOrder, 2) + '_' + entry.slug;
        const jsonPath = directory + '/' + entry.result.options.jsonFilename;
        const mdPath = directory + '/' + entry.result.options.mdFilename;
        paperEntries.push({ name: jsonPath, data: JSON.stringify(entry.result.bank, null, 2) + '\n' });
        paperEntries.push({ name: mdPath, data: entry.result.markdown });
        for (const [localPath, blob] of entry.result.assetBlobs.entries()) {
          paperEntries.push({ name: directory + '/' + localPath, data: new Uint8Array(await blob.arrayBuffer()) });
        }
        reportItems.push({
          order: entry.item.domOrder,
          export_order: exportOrder,
          reviewed_index: entry.reviewedIndex,
          title: entry.actualTitle,
          list_title: entry.item.title,
          status: entry.item.status,
          work_id: entry.item.workId,
          answer_id: entry.item.answerId,
          action: 'exported',
          directory,
          json: jsonPath,
          markdown: mdPath,
          question_count: entry.result.bank.questions.length,
          types: entry.result.validation.stats.types,
          max_score_exposed: entry.result.bank.meta.max_score_exposed_by_page,
          assets_total: entry.result.validation.stats.assetsTotal,
          assets_downloaded: entry.result.validation.stats.assetsDownloaded,
          assets_failed: entry.result.validation.stats.failedAssets,
          latex_images_converted: entry.result.bank.meta.diagnostics.latex_images_converted,
          validation_passed: true,
          errors: [],
          warnings: entry.result.bank.meta.warnings,
          final_url: entry.result.options.redactTokens ? redactUrlTokens(entry.result.bank.meta.source_url) : entry.result.bank.meta.source_url,
          duration_ms: entry.duration
        });
      }

      for (const item of initialSkipped) {
        let reason = '列表状态为“' + (item.status || '未知') + '”，不属于已批阅，未抓取详情';
        if (item.sourceKind === 'exam' && item.examFn && item.examFn !== 'viewExamAnswer' && REVIEWED_STATUSES.has(item.status)) {
          reason = '列表点击入口为 ' + item.examFn + '（非查看答卷入口，可能是只看题或作答入口），已跳过';
        }
        reportItems.push({
          order: item.domOrder, title: item.title, list_title: item.title, status: item.status,
          work_id: item.workId, answer_id: item.answerId, action: 'skipped',
          reason
        });
      }
      for (const entry of dynamicSkipped) {
        reportItems.push({
          order: entry.item.domOrder, title: entry.item.title, list_title: entry.item.title, status: entry.item.status,
          work_id: entry.item.workId, answer_id: entry.item.answerId, action: 'skipped',
          reason: entry.reason,
          final_url: entry.resultUrl ? (batchOpts.redactTokens ? redactUrlTokens(entry.resultUrl) : entry.resultUrl) : undefined
        });
      }
      reportItems.sort((a, b) => a.order - b.order);
      const skippedReportItems = reportItems.filter((entry) => entry.action === 'skipped');

      const report = {
        schema_version: BATCH_REPORT_SCHEMA_VERSION,
        generator: 'chaoxing_exporter.user.js',
        exporter_version: VERSION,
        generated_at: generatedAt,
        course_title: courseTitle,
        list_url: batchOpts.redactTokens ? redactUrlTokens(location.href) : location.href,
        source_method: 'same_origin_fetch_domparser',
        throttle_ms: BATCH_THROTTLE_MS,
        reviewed_statuses: Array.from(REVIEWED_STATUSES),
        list_kind: listKind,
        ...(all.pagination ? { pagination: all.pagination } : {}),
        summary: {
          total_items: all.length,
          reviewed_found: reviewed.length,
          exported,
          failed,
          skipped_not_reviewed: skippedReportItems.length,
          skipped_unavailable: dynamicSkipped.length
        },
        items: reportItems
      };
      if (batchOpts.redactTokens) redactExportFields(report);
      const zipEntries = [{ name: 'batch_report.json', data: JSON.stringify(report, null, 2) + '\n' }, ...paperEntries];
      const zipName = '学习通题库_' + (safeFilePart(courseTitle) || '课程') + '_' + fileTimestamp(new Date()) + '.zip';
      const zipBlob = makeZipBlob(zipEntries);
      triggerDownload(zipName, zipBlob, 'application/zip');
      api.lastBatchResult = { zipName, report, zipBytes: zipBlob.size, zipBlob };
      const complete = !pageWarnings.length && failed === 0;
      const tone = complete ? 'success' : exported > 0 ? 'warning' : 'error';
      const title = complete ? '批量导出完成' : exported > 0 ? '批量导出部分完成' : '批量导出失败';
      api.lastStatus = { stage: complete ? 'done' : exported ? 'partial' : 'error', mode: 'batch',
        zipName, summary: report.summary, pagination: report.pagination, exported, failed };
      setInlineStatus('已下载：' + zipName, true);
      const summaryLine = listKind === 'exam'
        ? '已读取 ' + all.pagination.loaded_pages.length + '/' + all.pagination.expected_pages + ' 页，共 ' + all.length + ' 项，成功 ' + exported + '，失败 ' + failed + '，跳过 ' + skippedReportItems.length + ' 项'
        : '已批阅候选 ' + reviewed.length + ' 篇：成功 ' + exported + '，失败 ' + failed + '；另跳过非已批阅 ' + skippedReportItems.length + ' 项';
      const rows = [
        { text: summaryLine, kind: 'info' },
        ...pageWarnings.map((text) => ({ text, kind: 'error' })),
        { text: '课程：' + (courseTitle || '（未识别课程名，不影响题库数据）'), kind: 'info' },
        { text: '节流：' + BATCH_THROTTLE_MS + ' ms/篇；下载：' + zipName, kind: 'info' }
      ];
      for (const entry of reportItems) {
        if (entry.action === 'exported') {
          rows.push({ text: '✓ ' + entry.directory + '：' + entry.question_count + ' 题（' + formatTypeCounts(entry.types) + '），离线图片 ' + entry.assets_downloaded + '/' + entry.assets_total + '，公式转 LaTeX ' + (entry.latex_images_converted || 0) + ' 处', kind: 'ok' });
          rows.push(...nameRepairRows(entry.warnings));
        }
        else if (entry.action === 'failed') rows.push({ text: '✗ ' + entry.list_title + '：' + entry.errors.slice(0, 4).join('；') + (entry.errors.length > 4 ? ' 等 ' + entry.errors.length + ' 条（详见 batch_report.json）' : ''), kind: 'error' });
        else rows.push({ text: '— 跳过「' + entry.list_title + '」：' + (entry.reason || ('状态 ' + entry.status)), kind: 'muted' });
      }
      showModal(title, tone, rows);
      console.info('[学习通题库导出] ' + title, report.summary, { zip: zipName, throttle_ms: BATCH_THROTTLE_MS });
      if (console.table) console.table(reportItems.map((entry) => ({ order: entry.order, title: entry.title, status: entry.status, action: entry.action, questions: entry.question_count || '', error: entry.errors && entry.errors[0] || '' })));
      return api.lastBatchResult;
    } catch (error) {
      const message = errorMessage(error);
      api.lastStatus = { stage: 'error', mode: 'batch', error: message };
      setInlineStatus('批量导出失败：' + message, true);
      showModal('批量导出失败', 'error', [{ text: message, kind: 'error' }]);
      console.error('[学习通题库导出] 批量导出异常：', error);
      return { error: message };
    } finally {
      state.running = false;
      refreshListButton();
      setLauncherBusy(false);
    }
  }

  function isExplicitlyHidden(el) {
    if (el.hidden || el.getAttribute('aria-hidden') === 'true') return true;
    const view = el.ownerDocument.defaultView;
    // DOMParser 的离线文档没有布局和外部样式表，至少检查 HTML 属性与内联样式。
    const style = view ? view.getComputedStyle(el) : el.style;
    return style && (style.display === 'none' || /^(hidden|collapse)$/.test(style.visibility) ||
      style.opacity === '0' || style.contentVisibility === 'hidden');
  }

  function hasVisibleContent(node) {
    if (!textOf(node) && !node.querySelector('img, svg, math')) return false;
    for (let el = node; el; el = el.parentElement) {
      if (isExplicitlyHidden(el)) return false;
    }
    for (const child of node.querySelectorAll('*')) {
      if ((textOf(child) || child.matches('img, svg, math')) && isExplicitlyHidden(child)) return false;
    }
    return true;
  }

  function getPublishedAnswerNodes(question) {
    const nodes = Array.from(question.querySelectorAll('.rightAnswerContent'));
    // 不把隐藏的填空行当成可删掉的一部分，否则会改变答案的含义。
    return nodes.every(hasVisibleContent) ? nodes : [];
  }

  function hasVisibleCorrectAnswers(root) {
    const questions = topLevelQuestionNodes(root);
    return questions.length > 0 && questions.every((q) => getPublishedAnswerNodes(q).length > 0);
  }

  // 详情页按钮状态随 DOM 同步：没有可见正确答案正文时置灰禁用，答案出现后自动恢复。
  function refreshDetailButtonState() {
    if (state.mode !== 'detail' || !state.ui || !state.ui.button) return;
    const root = document.querySelector('#fanyaMarking');
    const graded = hasVisibleCorrectAnswers(root);
    const btn = state.ui.button;
    const questionCount = root ? root.querySelectorAll('.questionLi').length : 0;
    if (graded) {
      const wasDisabled = !!state.detailUngradedDisabled;
      state.detailUngradedDisabled = false;
      btn.dataset.idleLabel = '导出本章';
      if (!state.running) {
        btn.disabled = false;
        btn.textContent = '导出本章';
      }
      setInlineStatus('', false);
      if (wasDisabled || !api.lastStatus || api.lastStatus.stage !== 'ready') {
        api.lastStatus = { stage: 'ready', mode: 'detail', title: detectChapterTitle(document), questions: questionCount, courseTitle: state.courseTitle };
      }
    } else {
      state.detailUngradedDisabled = true;
      btn.dataset.idleLabel = '未批阅 · 暂无答案可导';
      if (!state.running) {
        btn.disabled = true;
        btn.textContent = '未批阅 · 暂无答案可导';
      }
      setInlineStatus('当前页面未显示正确答案（可能为待批阅、未交或答案未公开），已禁用导出。老师批阅公布后按 F5 刷新页面即可导出。', true);
      api.lastStatus = { stage: 'disabled_ungraded', mode: 'detail', reason: '页面未显示正确答案（未批阅或未公开）', title: detectChapterTitle(document), questions: questionCount };
    }
  }

  async function initDetailPage() {
    state.mode = 'detail';
    state.courseId = getCourseIdFromUrl(location.href) || getGlobalCourseId();
    state.courseTitle = detectCourseTitle(document) || readCachedCourseTitle(state.courseId);
    const root = await waitFor(() => document.querySelector('#fanyaMarking'), 15000, 250);
    if (!root) {
      api.lastStatus = { stage: 'idle', mode: 'detail', reason: '未等到 #fanyaMarking' };
      return;
    }
    // 多给题目与批阅节点一点渲染时间；若后续才异步出现正确答案，MutationObserver 会自动把按钮改回可用。
    await waitFor(() => document.querySelector('#fanyaMarking .questionLi'), 8000, 250);
    state.ui = ensureLauncher('导出本章', exportLiveChapter);
    refreshDetailButtonState();
    state.detailObserver = new MutationObserver(() => {
      if (state.detailObserverTimer) clearTimeout(state.detailObserverTimer);
      state.detailObserverTimer = setTimeout(() => {
        state.detailObserverTimer = null;
        refreshDetailButtonState();
      }, 150);
    });
    state.detailObserver.observe(root, {
      childList: true, subtree: true, characterData: true,
      attributes: true, attributeFilter: ['class', 'style', 'hidden', 'aria-hidden']
    });
  }

  async function initListPage() {
    state.mode = 'list';
    const listKind = isExamListDoc(document) ? 'exam' : 'work';
    state.courseId = getCourseIdFromUrl(location.href);
    state.courseTitle = readCachedCourseTitle(state.courseId);
    addManagedMessageListener((event) => {
      const data = event.data;
      if (event.source === window.parent && data && data[BRIDGE_TAG] === true && data.type === 'course-title') {
        const title = normalizeText(data.title);
        if (title) {
          state.courseTitle = title;
          writeCachedCourseTitle(state.courseId || getCourseIdFromUrl(location.href), title);
        }
      }
    });
    try { window.parent.postMessage({ [BRIDGE_TAG]: true, type: 'request-course-title' }, '*'); } catch (_) { /* top bridge may be absent */ }
    const firstSelector = listKind === 'exam' ? 'div[role="option"][onclick]' : 'li[onclick*="goTask"][data]';
    const first = await waitFor(() => document.querySelector(firstSelector), 15000, 250);
    if (!first) {
      state.ui = ensureLauncher(listKind === 'exam' ? '批量导出已公开答案的考试' : '批量导出全部已批阅（0）', batchExportReviewed);
      state.ui.button.disabled = true;
      setInlineStatus(listKind === 'exam' ? '未发现考试列表项：列表可能尚未加载、改版或当前不是考试列表页。' : '未发现作业列表项：列表可能尚未加载、改版或当前不是作业列表页。', true);
      api.lastStatus = { stage: 'idle', mode: 'list', listKind, reason: '未发现 ' + firstSelector };
      return;
    }
    state.ui = ensureLauncher(listKind === 'exam' ? '批量导出已公开答案的考试' : '批量导出全部已批阅', batchExportReviewed);
    refreshListButton();
    const observed = first.closest('.bottomList') || (first.tagName === 'DIV' ? (first.parentElement && first.parentElement.parentElement) || document.body : first.parentElement) || document.body;
    state.listObserver = new MutationObserver(() => refreshListButton());
    state.listObserver.observe(observed, { childList: true, subtree: true });
    api.lastStatus = { stage: 'ready', mode: 'list', listKind, assignments: discoverAssignments(document).length, reviewed: discoverAssignments(document).filter(isReviewed).length, courseTitle: state.courseTitle };
  }

  function destroy() {
    closeModal();
    const root = document.getElementById('cxq-root');
    if (root) root.remove();
    if (state.listObserver) { try { state.listObserver.disconnect(); } catch (_) { /* ignore */ } }
    state.listObserver = null;
    if (state.detailObserver) { try { state.detailObserver.disconnect(); } catch (_) { /* ignore */ } }
    state.detailObserver = null;
    if (state.detailObserverTimer) { clearTimeout(state.detailObserverTimer); state.detailObserverTimer = null; }
    state.detailUngradedDisabled = false;
    for (const h of state.messageHandlers.splice(0)) window.removeEventListener('message', h);
    for (const t of state.bridgeTimers.splice(0)) clearInterval(t);
    state.ui = null;
    state.running = false;
    try { delete window[GUARD_KEY]; } catch (_) { window[GUARD_KEY] = false; }
  }

  api = {
    version: VERSION,
    schemaVersion: SCHEMA_VERSION,
    state,
    lastStatus: { stage: 'defined' },
    lastResult: null,
    lastBatchResult: null,
    lastPromise: null,
    ready: null,
    run,
    validate: validateBank,
    buildMarkdown,
    extractDocumentBank,
    exportLiveChapter,
    batchExportReviewed,
    discoverAssignments: (doc) => discoverAssignments(doc || document),
    isReviewed,
    isExamListDoc,
    discoverExamListItems,
    collectExamAssignments,
    resolveExamPaperDetail,
    parseExamListPaging,
    parseOnclickCall,
    detectChapterTitle,
    safeFilePart,
    redactUrlTokens,
    makeZipBlobForTest: makeZipBlob,
    destroy,
    helpers: {
      normalizeText,
      scanSuspiciousText,
      serializeInlineCode,
      serializePre,
      formulaLatexFromImg,
      normalizeTypeLabelText,
      mapTypeLabel,
      countBlankPlaceholders,
      renderRichTextForTest(root) {
        return renderRichText(root, { assetByImg: new WeakMap(), warnings: new Set(), inTable: false, listDepth: 0 });
      }
    }
  };
  window.CXQuizExporter = api;
  window.ChaoxingExporter = api;

  async function init() {
    try { delete window[GUARD_KEY]; } catch (_) { window[GUARD_KEY] = false; }
    window[GUARD_KEY] = true;
    const path = location.pathname;
    if (window.top === window && /\/mycourse\/stu/.test(path)) {
      initCourseBridge();
      return state.mode;
    }
    if (/\/work\/list/.test(path) || /\/exam-ans\/mooc2\/exam\/exam-list/.test(path)) {
      await initListPage();
      return state.mode;
    }
    if (/\/work\/(view|task)/.test(path) || isExamDetailLocation(location)) {
      await initDetailPage();
      return state.mode;
    }
    api.lastStatus = { stage: 'idle', reason: '当前页面不是支持的作业/考试详情或列表页（仍可通过 API 调用）' };
    return state.mode;
  }

  api.ready = init();
})();

;(function () {
  if (typeof window === 'undefined') return;
  var exporter = window.ChaoxingExporter || window.CXQuizExporter;
  if (!exporter) return;
  var opts = window.CHAOXING_EXPORT_OPTIONS || {};
  if (opts.autoRun !== false) {
    var isDetailPath = /\/work\/(view|task)/.test(location.pathname) || !!document.querySelector('#fanyaMarking');
    if (isDetailPath) {
      exporter.lastPromise = exporter.run(opts);
    }
  }
})();
