#!/usr/bin/env node
'use strict';

/**
 * 独立磁盘导出产物校验器（不调用导出器内置 validateBank，独立按 Schema 复核磁盘文件）。
 *
 * 用法：
 *   node exporter/scripts/verify_disk_exports.cjs <导出目录> [--total=N --exported=N --failed=N --skipped=N]
 *
 * 支持校验本项目 batchExportReviewed 生成并解压后的标准导出目录（含 batch_report.json）。
 * 不带数值参数时，核对报告内部数量守恒与磁盘文件自洽；传数值参数时额外核对期望值。
 */

const fs = require('fs');
const path = require('path');

function fail(msg) {
  throw new Error('DISK VERIFY FAILED: ' + msg);
}
function check(cond, msg) {
  if (!cond) fail(msg);
}

const EXPECTED_QUESTION_KEYS = [
  'index', 'type', 'stem', 'options', 'user_answer', 'correct_answer',
  'is_correct', 'score', 'max_score', 'analysis', 'assets'
].sort();
const REPORT_VERSIONS = new Set(['1.1.0']);
const BANK_VERSIONS = new Set(['1.1.0']);
const TYPE_NAMES = {
  single: '单选题', multi: '多选题', judge: '判断题', fill: '填空题', short: '简答题/主观题'
};
const SUSPICIOUS_RE = /[\uFFFD\p{Co}\p{Cn}\p{Cs}\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F]/u;

function walkFiles(dir, base) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    const rel = (base ? base + '/' : '') + entry.name;
    if (entry.isDirectory()) out.push(...walkFiles(abs, rel));
    else {
      check(entry.isFile(), `不支持符号链接或非常规文件：${rel}`);
      out.push(rel);
    }
  }
  return out.sort();
}

function checkPath(relPath, label) {
  check(isNonEmptyString(relPath) && !/[\\:\0]/.test(relPath) &&
    relPath.split('/').every((s) => s && s !== '.' && s !== '..'), `${label} 路径非法：${relPath}`);
}

function readText(absPath, label) {
  const raw = fs.readFileSync(absPath);
  check(raw.subarray(0, 3).toString('hex') !== 'efbbbf', `${label} 含 UTF-8 BOM`);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(raw);
  } catch {
    fail(`${label} 不是合法 UTF-8`);
  }
}

function parseJsonFile(absPath, label) {
  const text = readText(absPath, label);
  try {
    return JSON.parse(text);
  } catch (e) {
    fail(`${label} 不是合法 JSON：${e.message}`);
  }
}

function isNonEmptyString(v) {
  return typeof v === 'string' && v.trim().length > 0;
}

function verifyQuestion(q, idx, label) {
  check(q && typeof q === 'object' && !Array.isArray(q), `${label}: 题目不是对象`);
  check(JSON.stringify(Object.keys(q).sort()) === JSON.stringify(EXPECTED_QUESTION_KEYS), `${label}: 字段集合不等于固定 11 字段`);
  check(q.index === idx + 1, `${label}: 题号 ${q.index} 不连续，期望 ${idx + 1}`);
  check(typeof q.type === 'string' && Object.hasOwn(TYPE_NAMES, q.type), `${label}: 题型非法或为 unknown：${q.type}`);
  check(isNonEmptyString(q.stem), `${label}: stem 为空`);
  check(Array.isArray(q.options), `${label}: options 非数组`);
  const optKeys = new Set();
  for (const o of q.options) {
    check(o && typeof o.key === 'string' && /^[A-Z]$/.test(o.key) && !optKeys.has(o.key) &&
      isNonEmptyString(o.text), `${label}: 选项 key 重复或 key/text 非法`);
    optKeys.add(o.key);
  }
  check(Array.isArray(q.assets), `${label}: assets 非数组`);
  check(q.score === null || (typeof q.score === 'number' && Number.isFinite(q.score)), `${label}: score 类型非法`);
  check(q.max_score === null || (typeof q.max_score === 'number' && Number.isFinite(q.max_score)), `${label}: max_score 类型非法`);
  check(q.analysis === null || typeof q.analysis === 'string', `${label}: analysis 应为字符串或 null`);
  check(q.is_correct === null || typeof q.is_correct === 'boolean', `${label}: is_correct 应为布尔或 null`);

  if (['single', 'judge', 'multi'].includes(q.type)) {
    check(optKeys.size >= 2, `${label}: 客观题至少需要两个选项`);
  }
  if (q.type === 'single' || q.type === 'judge') {
    check(typeof q.correct_answer === 'string' && optKeys.has(q.correct_answer), `${label}: 客观题 correct_answer 非法（不在选项 key 内）`);
    check(q.user_answer === '' || optKeys.has(q.user_answer), `${label}: 客观题 user_answer 非法`);
    if (q.user_answer && typeof q.is_correct === 'boolean') {
      check(q.is_correct === (q.user_answer === q.correct_answer), `${label}: 客观题 is_correct 与答案不一致`);
    }
  } else if (q.type === 'multi') {
    const validKeys = (keys) => Array.isArray(keys) && keys.every((k) => optKeys.has(k)) && new Set(keys).size === keys.length;
    check(validKeys(q.correct_answer) && q.correct_answer.length, `${label}: 多选 correct_answer 非法或重复`);
    check(validKeys(q.user_answer), `${label}: 多选 user_answer 非法或重复`);
    if (q.is_correct !== null) {
      const matches = q.user_answer.length === q.correct_answer.length && q.user_answer.every((k) => q.correct_answer.includes(k));
      check(q.is_correct === matches, `${label}: 多选 is_correct 与答案不一致`);
    }
  } else if (q.type === 'fill') {
    check(Array.isArray(q.correct_answer) && q.correct_answer.length > 0 && q.correct_answer.every((s) => isNonEmptyString(s) && s !== 'undefined' && s !== 'null'), `${label}: 填空 correct_answer 含空值或 undefined`);
    check(Array.isArray(q.user_answer), `${label}: 填空 user_answer 非数组（Schema 1.1.0 要求逐空数组）`);
    check(q.user_answer.length === q.correct_answer.length && q.user_answer.every((s) => typeof s === 'string'),
      `${label}: 填空 user_answer 必须逐空提供字符串`);
  } else if (q.type === 'short') {
    check(isNonEmptyString(q.correct_answer), `${label}: 主观题 correct_answer 为空`);
    check(typeof q.user_answer === 'string', `${label}: 主观题 user_answer 非字符串`);
  }

  const answers = [].concat(q.user_answer, q.correct_answer);
  check(!answers.some((s) => ['undefined', 'null'].includes(s)), `${label}: 答案中残留 undefined 或 null`);
  const fields = [q.stem, q.analysis || '', ...answers, ...q.options.map((o) => o.text)];
  check(fields.every((s) => s === s.normalize('NFC')), `${label}: 含非 NFC 文本`);
  check(!fields.some((s) => SUSPICIOUS_RE.test(s)), `${label}: 题目含异常 Unicode 字符`);
  return fields;
}

// 用文件签名及基本结构独立判断资源类型，不依赖原始请求中的 Content-Type。
function imageKind(bytes) {
  const header = bytes.subarray(0, 32).toString('latin1');
  const n = bytes.length;
  if (n > 40 && header.startsWith('\x89PNG\r\n\x1a\n') && header.slice(12, 16) === 'IHDR' &&
    bytes.includes(Buffer.from('IEND'))) return 'png';
  if (n > 10 && header.startsWith('\xff\xd8\xff') && bytes.includes(Buffer.from([0xff, 0xd9]))) return 'jpg';
  if (n > 13 && /^GIF8[79]a/.test(header)) return 'gif';
  if (n > 20 && header.startsWith('RIFF') && header.slice(8, 15) === 'WEBPVP8') return 'webp';
  if (n > 26 && header.startsWith('BM') && bytes.readUInt32LE(10) < n) return 'bmp';
  if (n > 16 && header.slice(4, 8) === 'ftyp' && /avi[fs]/.test(bytes.subarray(8, 64).toString('latin1'))) return 'avif';
  if (n > 8 && /^(II[\x2a\x2b]\0|MM\0[\x2a\x2b])/.test(header)) return 'tiff';
  if (n > 22 && header.startsWith('\0\0\x01\0') && bytes.readUInt16LE(4) > 0) return 'ico';
  const xml = bytes.toString('utf8').replace(/<!--[\s\S]*?-->/g, '').trim();
  if (/^(?:<\?xml[^>]*>\s*)?(?:<!DOCTYPE\s+svg[^>]*>\s*)?<svg\b[^>]*>/i.test(xml) &&
    /(?:<\/svg\s*>|\/>)$/i.test(xml)) return 'svg';
  return null;
}

function verifyAssets(q, fields, label, directory, disk) {
  const localPaths = new Set();
  for (const asset of q.assets) {
    check(asset && asset.type === 'image' && asset.status === 'downloaded' && isNonEmptyString(asset.source_url),
      `${label}: 资源 type/status/source_url 非法`);
    checkPath(asset.local_path, label + ' asset.local_path');
    check(!localPaths.has(asset.local_path), `${label}: 重复的 local_path`);
    localPaths.add(asset.local_path);
    const rel = directory + '/' + asset.local_path;
    if (!disk.verifiedImages.has(rel)) {
      const bytes = fs.readFileSync(disk.file(rel));
      const ext = path.extname(rel).slice(1).toLowerCase();
      const expected = ext === 'jpeg' ? 'jpg' : ext === 'tif' ? 'tiff' : ext;
      check(imageKind(bytes) === expected, `${label}: 图片内容签名无效或与扩展名不符：${rel}`);
      disk.verifiedImages.add(rel);
    }
  }
  for (const field of fields) {
    // 只匹配导出器的 Markdown 图片和复杂表格内的 img，跳过行内/块代码里的示例。
    const prose = field.replace(/(?<![`\\])(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g, '');
    check(!/ananas\.chaoxing\.com/i.test(prose), `${label}: 残留未转换的 ananas 公式图链接`);
    for (const match of prose.matchAll(/(?<!\\)!\[(?:\\.|[^\]\\])*\]\(([^)]*)\)/g)) {
      check(localPaths.has(match[1]), `${label}: Markdown 图片未关联到本题资源`);
    }
    for (const [tag] of prose.matchAll(/<img\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi)) {
      const src = tag.match(/\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
      check(src && localPaths.has(src[1] || src[2] || src[3]), `${label}: 表格图片未关联到本题资源`);
    }
  }
}

function answerText(q, answer) {
  const empty = '（未作答）';
  if (q.type === 'fill') {
    return answer.map((s, i) => `第${i + 1}空：${s || empty}`).join('；');
  }
  const values = Array.isArray(answer) ? answer : [answer];
  return values.map((key) => {
    const option = q.options.find((o) => o.key === key);
    return option ? `${key}. ${option.text}` : key;
  }).join('、') || empty;
}

// 按 JSON 给出的正文长度向前逐段消费，不以正则切分 Markdown。代码、多行答案和
// 表格中也可以出现完整的题号、分隔线或答案标签。
function verifyMarkdown(raw, bank, label) {
  const md = raw.replace(/\r\n/g, '\n');
  const divider = '\n\n---\n\n';
  let pos = md.indexOf(divider);
  check(pos >= 0 && md.startsWith('# ' + bank.meta.chapter_title + '\n'), `${label}: 缺少章节标题或分隔线`);
  const header = md.slice(0, pos);
  check(!/^## \d+\. /m.test(header), `${label}: 首题前存在多余题目标题`);
  check(header.match(/^- \*\*总题数：\*\* (.*)$/m)?.[1] === String(bank.questions.length), `${label}: 总题数与 JSON 不符`);
  pos += divider.length;
  for (const q of bank.questions) {
    const consume = (field, text) => {
      const value = text.replace(/\r\n/g, '\n');
      check(md.startsWith(value, pos), `${label} Q${q.index}: ${field} 与 JSON 不一致`);
      pos += value.length;
    };
    consume('题号或题型', `## ${q.index}. ${TYPE_NAMES[q.type]}\n\n`);
    consume('题干', `**题干：**\n\n${q.stem}\n\n`);
    if (q.options.length) {
      consume('选项', '**选项：**\n\n');
      for (const o of q.options) consume('选项 ' + o.key, `- **${o.key}.** ${o.text}\n`);
      consume('选项分隔行', '\n');
    }
    consume('你的答案', `**你的答案：** ${answerText(q, q.user_answer)}\n\n`);
    consume('正确答案', `**正确答案：** ${answerText(q, q.correct_answer)}\n\n`);
    const result = q.is_correct === null ? '源页面未标记对错' : q.is_correct ? '完全正确' : '未全对（错误或部分正确）';
    const max = q.max_score === null ? '（满分未标注）' : ' / ' + q.max_score;
    consume('作答结果', `**作答结果：** ${result}　**得分：** ${q.score ?? '页面未提供'}${max}\n\n`);
    consume('解析', `**解析：** ${q.analysis ?? '（源页面未提供解析）'}\n\n`);
    if (q.assets.length) {
      consume('离线资源', '**离线资源：**\n\n');
      for (const a of q.assets) {
        consume('资源路径', '- `' + a.local_path + '` — downloaded（原 URL：' + a.source_url + '）\n');
      }
      consume('资源分隔行', '\n');
    }
    consume('题末分隔线', q.index === bank.questions.length ? '---\n' : '---\n\n');
  }
  check(pos === md.length, `${label}: 题目末尾有多余内容`);
}

function verifyPagination(report) {
  if (!Object.hasOwn(report, 'pagination')) return; // 旧版报告没有这一项
  const p = report.pagination;
  check(report.list_kind === 'exam' && p && Number.isSafeInteger(p.expected_pages) && p.expected_pages > 0 &&
    Array.isArray(p.loaded_pages) && Array.isArray(p.failed_pages), 'pagination 格式不合法');
  const limit = p.page_limit ?? p.expected_pages;
  check(Number.isSafeInteger(limit) && limit >= 1 && limit <= p.expected_pages, 'pagination.page_limit 非法');
  const pages = new Set();
  const add = (n) => {
    check(Number.isInteger(n) && n > 0 && n <= limit && !pages.has(n), 'pagination 页码重复或超出范围');
    pages.add(n);
  };
  p.loaded_pages.forEach(add);
  for (const failure of p.failed_pages) {
    check(failure && isNonEmptyString(failure.reason), 'pagination.failed_pages 缺少失败原因');
    add(failure.page);
  }
  check(pages.size === limit && p.complete === (p.loaded_pages.length === p.expected_pages), 'pagination 完整标志或页数统计错误');
  if (!p.complete) {
    const missing = p.failed_pages.map((f) => f.page);
    if (limit < p.expected_pages) missing.push(`${limit + 1}–${p.expected_pages}`);
    console.warn(`警告：考试分页不完整，未取得第 ${missing.join('、')} 页。仅核验已导出的文件。`);
  }
}

function verifyReportMode(exportDir, argv) {
  // 只读取从根目录枚举出的常规文件，先排除软链接与未归一化的路径。
  const actual = new Set(walkFiles(exportDir, ''));
  const disk = {
    expected: new Set(),
    verifiedImages: new Set(),
    file(rel) {
      checkPath(rel, '报告');
      check(actual.has(rel), `磁盘文件缺失：${rel}`);
      this.expected.add(rel);
      return path.join(exportDir, rel);
    }
  };
  const report = parseJsonFile(disk.file('batch_report.json'), 'batch_report.json');
  check(report && Array.isArray(report.items) && report.items.length > 0, 'batch_report.json 缺少非空 items 数组');
  check(REPORT_VERSIONS.has(report.schema_version), '不支持的 batch_report.json schema_version');
  // 2.1.x 已使用 1.1.0 Schema，尚无考试模块和 list_kind 字段。
  const legacyWork = /^2\.1\.\d+$/.test(report.exporter_version);
  const listKind = legacyWork && report.list_kind === undefined ? 'work' : report.list_kind;
  check(['work', 'exam'].includes(listKind), '报告 list_kind 非法');
  check(report.items.every((it) => it && typeof it === 'object'), '报告 items 内存在非法条目');
  verifyPagination(report);

  const N = report.items.length;
  const orders = report.items.map((it) => it.order);
  check(JSON.stringify(orders) === JSON.stringify(Array.from({ length: N }, (_, i) => i + 1)), `报告 order 不是严格 1..${N}（存在重复或错位）`);

  const exported = report.items.filter((it) => it.action === 'exported');
  const skipped = report.items.filter((it) => it.action === 'skipped');
  const failed = report.items.filter((it) => it.action === 'failed');
  check(exported.length + skipped.length + failed.length === N, `items 中存在未知 action 类型`);
  check(report.summary && typeof report.summary === 'object', 'batch_report.json 缺少 summary');

  // Summary 自洽
  check(report.summary.total_items === N, `summary.total_items(${report.summary.total_items}) != items.length(${N})`);
  check(
    report.summary.exported + report.summary.failed + report.summary.skipped_not_reviewed === report.summary.total_items,
    'summary 数量不守恒（exported + failed + skipped_not_reviewed != total_items）：' + JSON.stringify(report.summary)
  );
  check(report.summary.exported === exported.length && report.summary.failed === failed.length && report.summary.skipped_not_reviewed === skipped.length, 'summary 计数与实际 action 分布不符');
  const unavailable = legacyWork ? 0 : report.summary.skipped_unavailable;
  check(Number.isInteger(unavailable) && unavailable >= 0 && unavailable <= skipped.length &&
    ((legacyWork && report.summary.reviewed_found === undefined) ||
     report.summary.reviewed_found === exported.length + failed.length + unavailable), 'summary.reviewed_found 或 skipped_unavailable 异常');

  // 可选命令行期望参数覆盖
  const argVal = (name, fallback) => {
    const hit = argv.find((a) => a.startsWith('--' + name + '='));
    return hit ? Number(hit.split('=')[1]) : fallback;
  };
  const expected = {
    total: argVal('total', report.summary.total_items),
    exported: argVal('exported', report.summary.exported),
    failed: argVal('failed', report.summary.failed),
    skipped: argVal('skipped', report.summary.skipped_not_reviewed)
  };
  check(report.summary.total_items === expected.total && report.summary.exported === expected.exported && report.summary.failed === expected.failed && report.summary.skipped_not_reviewed === expected.skipped,
    `summary 与传入的期望值不符：实际 ${JSON.stringify(report.summary)}，期望 ${JSON.stringify(expected)}`);

  for (const it of skipped) check(isNonEmptyString(it.reason), `跳过的条目缺少 reason：${JSON.stringify(it)}`);
  for (const it of failed) check(Array.isArray(it.errors) && it.errors.length > 0 && it.errors.every(isNonEmptyString), `失败的条目缺少 errors 详情：${it.order}`);

  exported.forEach((it, idx) => {
    check(it.export_order === idx + 1, `exported[${idx}] 的 export_order=${it.export_order} 不连续`);
    check(typeof it.directory === 'string' && it.directory.startsWith(String(idx + 1).padStart(2, '0') + '_'), `${it.directory} 前缀编号不是连续的 ${idx + 1}`);
    check(it.validation_passed === true && Array.isArray(it.errors) && it.errors.length === 0, `导出条目 ${it.directory} validation_passed 或 errors 异常`);
  });

  const rows = [];
  let totalQ = 0;

  for (const it of exported) {
    const jsonAbs = disk.file(it.json);
    const mdAbs = disk.file(it.markdown);
    check(!it.directory.includes('/') && path.posix.dirname(it.json) === it.directory &&
      path.posix.dirname(it.markdown) === it.directory && it.json.endsWith('.json') && it.markdown.endsWith('.md'),
      `${it.directory} 的 JSON 或 Markdown 路径与本题库目录不一致`);

    const bank = parseJsonFile(jsonAbs, it.json);
    check(bank && bank.meta && Array.isArray(bank.questions) && bank.questions.length > 0, `${it.json} 缺少 meta 或非空 questions`);
    check(isNonEmptyString(bank.meta.chapter_title), `${it.json} meta.chapter_title 为空`);
    check(BANK_VERSIONS.has(bank.meta.schema_version), `${it.json} schema_version 异常`);
    check(Array.isArray(bank.meta.warnings) && bank.meta.warnings.every(isNonEmptyString), `${it.json} meta.warnings 非字符串数组`);
    check(!bank.meta.font_obfuscation_detected, `${it.json} 标记了字体混淆`);
    check(bank.questions.length === bank.meta.total_questions, `${it.json} questions.length 与 meta.total_questions 不一致`);
    check(bank.questions.length === it.question_count, `${it.json} 题数与报告 question_count 不一致`);
    const diagnostics = bank.meta.diagnostics;
    if (diagnostics?.declared_question_count != null) {
      check(diagnostics.declared_question_count === bank.questions.length, `${it.json} 页头 declared_question_count 不一致`);
    }
    if (diagnostics?.paper_kind !== undefined) check(diagnostics.paper_kind === listKind, `${it.json} paper_kind 不一致`);

    const types = {};
    let assetCount = 0;
    bank.questions.forEach((q, i) => {
      const label = `${it.directory} Q${i + 1}`;
      const fields = verifyQuestion(q, i, label);
      verifyAssets(q, fields, label, it.directory, disk);
      types[q.type] = (types[q.type] || 0) + 1;
      assetCount += q.assets.length;
    });
    if (!legacyWork || it.types !== undefined) {
      check(it.types && Object.keys(it.types).length === Object.keys(types).length &&
        Object.entries(types).every(([type, count]) => it.types[type] === count), `${it.json} 报告题型统计不一致`);
    }
    for (const [key, n] of Object.entries({ assets_total: assetCount, assets_downloaded: assetCount, assets_failed: 0 })) {
      if (Object.hasOwn(it, key)) check(it[key] === n, `${it.json} 报告 ${key} 不一致`);
    }
    verifyMarkdown(readText(mdAbs, it.markdown), bank, it.markdown);

    totalQ += bank.questions.length;
    rows.push({
      exportOrder: it.export_order,
      directory: it.directory,
      questions: bank.questions.length,
      types: JSON.stringify(types),
      warnings: bank.meta.warnings.length,
      paperKind: (bank.meta.diagnostics && bank.meta.diagnostics.paper_kind) || 'work'
    });
  }

  const extraOnDisk = [...actual].filter((f) => !disk.expected.has(f));
  check(extraOnDisk.length === 0, `磁盘存在未在报告或题目资产中登记的多余文件：${extraOnDisk.join(', ')}`);

  console.log(`DISK VERIFICATION PASSED: ${exported.length} 份成功导出（共 ${totalQ} 题）+ ${skipped.length} 项跳过 + ${failed.length} 项失败，磁盘 JSON/Markdown/资产与 batch_report.json 全部独立复核通过。`);
  console.table(rows);
}

function main() {
  const dirArg = process.argv[2];
  if (!dirArg || dirArg.startsWith('--') || dirArg === '-h' || dirArg === '--help') {
    console.log('用法: node exporter/scripts/verify_disk_exports.cjs <解压后的导出目录> [--total=N --exported=N --failed=N --skipped=N]');
    console.log('示例: node exporter/scripts/verify_disk_exports.cjs ./我的导出包');
    console.log('说明: 不带数值参数时核对报告内部守恒与磁盘一致性；带数值参数时额外核对期望份数/题量统计。');
    process.exit(dirArg && (dirArg === '-h' || dirArg === '--help') ? 0 : 2);
  }
  const exportDir = path.resolve(dirArg);
  check(fs.existsSync(exportDir) && fs.statSync(exportDir).isDirectory(), `导出目录不存在：${exportDir}`);
  verifyReportMode(exportDir, process.argv.slice(3));
}

try {
  main();
} catch (err) {
  console.error(err && err.stack ? err.stack : String(err));
  process.exit(1);
}
