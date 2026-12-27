'use strict';

/**
 * 开源公开仓库自包含离线测试（纯合成数据，零真实试卷、零个人作答与分数、零外部样本依赖）。
 * 运行：npm test（先构建 exporter/dist/export_chaoxing.js 再运行本文件）
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { JSDOM } = require('jsdom');
const assert = require('assert');

const ROOT = path.resolve(__dirname, '..');
const SCRIPT_PATH = path.join(ROOT, 'src', 'chaoxing_exporter.user.js');
const CONSOLE_PATH = path.join(ROOT, 'dist', 'export_chaoxing.js');
const VERIFIER_PATH = path.join(ROOT, 'scripts', 'verify_disk_exports.cjs');
const scriptCode = fs.readFileSync(SCRIPT_PATH, 'utf8');

const {
  buildSyntheticWorkHtml,
  buildSyntheticExamDetailHtml,
  buildExamListHtml,
  buildWorkListHtml
} = require('./helpers/synthetic.cjs');

// 最小合法 1x1 透明 PNG 字节（合成测试资产）
const PNG_BYTES = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const QUESTION_KEYS = ['analysis', 'assets', 'correct_answer', 'index', 'is_correct', 'max_score', 'options', 'score', 'stem', 'type', 'user_answer'];

const plain = (v) => JSON.parse(JSON.stringify(v));
function assertDeep(a, b, msg) { assert.deepStrictEqual(plain(a), plain(b), msg); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function mockResponse(url, contentType, bodyBufOrStr) {
  const isStr = typeof bodyBufOrStr === 'string';
  const buf = isStr ? Buffer.from(bodyBufOrStr, 'utf8') : Buffer.from(bodyBufOrStr);
  return {
    ok: true,
    status: 200,
    statusText: 'OK',
    url,
    headers: { get: (k) => (k.toLowerCase() === 'content-type' ? contentType : null) },
    text: async () => buf.toString('utf8'),
    arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
    blob: async () => new Blob([buf], { type: contentType })
  };
}

function createEnv(options = {}) {
  const url = options.url || 'https://mooc1.chaoxing.com/mooc-ans/mooc2/work/view?courseId=990001&workId=990010&answerId=990020';
  const html = options.html !== undefined ? options.html : '';
  const dom = new JSDOM(html, { url, runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  w.TextEncoder = TextEncoder;
  w.TextDecoder = TextDecoder;
  w.Blob = global.Blob;

  const state = { downloads: [], createObjectCalls: 0 };
  w.URL.createObjectURL = () => {
    state.createObjectCalls += 1;
    return 'blob:synthetic-' + state.createObjectCalls;
  };
  w.URL.revokeObjectURL = () => {};
  w.HTMLAnchorElement.prototype.click = function () {
    state.downloads.push(this.getAttribute('download') || '');
  };

  const defaultFetch = async (reqUrl) => {
    const u = String(reqUrl);
    if (options.fetchHandler) return options.fetchHandler(u, w);
    const cleanReq = u.split('#')[0];
    const cleanLoc = String(w.location.href).split('#')[0];
    if (cleanReq === cleanLoc || options.allowAnyHtmlFetch) {
      return mockResponse(u, 'text/html;charset=UTF-8', html);
    }
    return mockResponse(u, 'image/png', PNG_BYTES);
  };
  w.fetch = defaultFetch;
  w.eval(scriptCode);
  return {
    window: w,
    document: w.document,
    api: w.CXQuizExporter,
    downloads: state.downloads,
    setFetch: (fn) => { w.fetch = fn; },
    close: () => { try { w.CXQuizExporter.destroy(); } catch (_) {} w.close(); }
  };
}

/** Store ZIP 解压器（项目 makeZipBlob 固定使用 Store 方法 0） */
function unzipStoreZip(uint8) {
  const buf = Buffer.from(uint8);
  const files = new Map();
  let off = 0;
  while (off + 30 <= buf.length) {
    if (buf.readUInt32LE(off) !== 0x04034b50) break;
    const method = buf.readUInt16LE(off + 8);
    const compSize = buf.readUInt32LE(off + 18);
    const nameLen = buf.readUInt16LE(off + 26);
    const extraLen = buf.readUInt16LE(off + 28);
    const name = buf.slice(off + 30, off + 30 + nameLen).toString('utf8');
    const dataStart = off + 30 + nameLen + extraLen;
    assert.strictEqual(method, 0, 'Expected Store ZIP method 0');
    files.set(name, buf.slice(dataStart, dataStart + compSize));
    off = dataStart + compSize;
  }
  return files;
}

function writeFilesToDir(filesMap, targetDir) {
  for (const [rel, content] of filesMap.entries()) {
    const abs = path.join(targetDir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
}

function assertTypes(actual, expected) {
  const clean = Object.fromEntries(Object.entries(actual).filter(([, v]) => v > 0).sort(([a], [b]) => a.localeCompare(b)));
  const exp = Object.fromEntries(Object.entries(expected).sort(([a], [b]) => a.localeCompare(b)));
  assertDeep(clean, exp);
}

let passCount = 0;
function ok(name) {
  passCount += 1;
  console.log('  PASS ' + name);
}

async function run() {
  // 1. 多题型合成作业卷完整提取与强校验
  {
    const env = createEnv({ url: 'https://mooc1.chaoxing.com/mooc-ans/mooc2/work/view?workId=990010', html: buildSyntheticWorkHtml() });
    await env.api.ready;
    const doc = new env.window.DOMParser().parseFromString(buildSyntheticWorkHtml(), 'text/html');
    const r = await env.api.extractDocumentBank(doc, { liveMode: false, courseTitle: '示例课程' });
    assert.strictEqual(r.validation.passed, true, 'validation failed: ' + r.validation.errors.join(' | '));
    assert.strictEqual(r.bank.meta.schema_version, '1.1.0');
    assert.strictEqual(r.bank.meta.exporter_version, require('../package.json').version);
    assert.strictEqual(r.bank.meta.chapter_title, '合成同步测试甲');
    assert.strictEqual(r.bank.meta.course_title, '示例课程');
    assert.strictEqual(r.bank.meta.diagnostics.paper_kind, 'work');
    assert.strictEqual(r.bank.questions.length, 5);
    assertTypes(r.validation.stats.types, { single: 1, judge: 1, multi: 1, fill: 1, short: 1 });
    for (const q of r.bank.questions) {
      assertDeep(Object.keys(q).slice().sort(), QUESTION_KEYS);
    }
    assertDeep(plain(r.bank.questions[2].correct_answer), ['A', 'C']);
    assert.strictEqual(r.bank.questions[4].type, 'short');
    assert.strictEqual(r.bank.questions[4].max_score, 40);
    assert.strictEqual(r.bank.questions[4].is_correct, null, 'short without icon must keep is_correct=null');
    assert.strictEqual(r.bank.questions[0].analysis, '合成解析内容甲', 'analysis must come from .qtAnalysis not <i> label');
    assert.strictEqual(r.bank.questions[1].analysis, null);
    env.close();
    ok('合成多题型作业卷提取：11 字段、五种题型、解析标签剥离、version 与 paper_kind');
  }

  // 2. 满分提取规则：标签标注精确提取，未标注保持 null（不猜值）；infoHead 全角冒号与小数满分
  {
    const env = createEnv();
    const docWith = new env.window.DOMParser().parseFromString(buildSyntheticWorkHtml({ includeMaxInLabel: true, fullScore: '100.5' }), 'text/html');
    const r1 = await env.api.extractDocumentBank(docWith, { liveMode: false, courseTitle: '示例课程' });
    assert.strictEqual(r1.bank.meta.full_score, 100.5);
    assert.strictEqual(r1.bank.meta.max_score_exposed_by_page, true);
    assert(r1.bank.questions.every((q) => q.max_score !== null));

    const docWithout = new env.window.DOMParser().parseFromString(buildSyntheticWorkHtml({ includeMaxInLabel: false }), 'text/html');
    const r2 = await env.api.extractDocumentBank(docWithout, { liveMode: false, courseTitle: '示例课程' });
    assert.strictEqual(r2.validation.passed, true, r2.validation.errors.join(' | '));
    assert.strictEqual(r2.bank.meta.max_score_exposed_by_page, false);
    assert(r2.bank.questions.every((q) => q.max_score === null), 'max_score must remain null when label has no explicit score');
    env.close();
    ok('max_score 诚实提取：标注则填（含小数空格），未标注保持 null 不反猜');
  }

  // 3. 非嵌套 .questionLi 过滤：外层分组壳也带 .questionLi 时只取真子题
  {
    const examHtml = buildSyntheticExamDetailHtml();
    const doc = new JSDOM(examHtml).window.document;
    assert(doc.querySelectorAll('.questionLi').length === 5, 'fixture sanity: 1 outer shell + 4 inner questions = 5 .questionLi nodes');
    const env = createEnv();
    const r = await env.api.extractDocumentBank(doc, { liveMode: false, courseTitle: '示例考试课', baseUrl: 'https://mooc1.chaoxing.com/exam-ans/exam/test/reVersionPaperMarkContentNew?courseId=990001&examId=990030' });
    assert.strictEqual(r.validation.passed, true, r.validation.errors.join(' | '));
    assert.strictEqual(r.bank.questions.length, 4);
    assert.strictEqual(r.bank.meta.diagnostics.paper_kind, 'exam');
    assert.strictEqual(r.bank.meta.full_score, 100.5);
    assert.strictEqual(r.bank.questions[0].max_score, 2.5);
    assert.strictEqual(r.bank.questions[2].max_score, 5);
    env.close();
    ok('分组外壳 .questionLi 过滤：保留 4 道真子题、排除外层容器，考试满分提取');
  }

  // 4. 公式图直接解码为 LaTeX（不下载公式图片）
  {
    const html = buildSyntheticWorkHtml();
    const env = createEnv({ html });
    await env.api.ready;
    let requestedUrls = [];
    env.setFetch(async (u) => { requestedUrls.push(String(u)); return mockResponse(String(u), 'image/png', PNG_BYTES); });
    const doc = new env.window.DOMParser().parseFromString(html, 'text/html');
    const r = await env.api.extractDocumentBank(doc, { liveMode: false, courseTitle: '示例课程' });
    assert.strictEqual(r.validation.passed, true);
    assert(r.bank.questions[4].stem.includes('$x^2 + y_{1}$') || r.bank.questions[4].stem.includes('x^2 + y_{1}'), 'formula should be decoded from data attribute');
    assert.strictEqual(r.bank.meta.diagnostics.latex_images_converted, 1);
    assert(r.bank.questions[4].assets.length === 0, 'formula images must not be added to downloaded assets');
    assert(!requestedUrls.some((u) => u.includes('fake-formula1.png')), 'formula PNG must NOT be fetched');
    env.close();
    ok('ans-latex-moudle 公式图免下载还原 LaTeX，计数准确且不请求公式 PNG');
  }

  // 5. 普通图片下载：include 失败自动 omit 回退 + 跨题去重 + HTML 冒充图片拦截
  {
    const imgUrl = 'https://p.ananas.chaoxing.com/star3/origin/synthetic-photo.png';
    const html = buildSyntheticWorkHtml().replace(
      '一般性选择题内容( )',
      `普通插图题一<img src="${imgUrl}">`
    ).replace('虚构判断题干乙', `普通插图题二<img src="${imgUrl}">`);
    // 把 Q2 临时改为单选图题避免题型干扰：直接给两题都下载同一图片即可，不用改题型
    const calls = [];
    const env = createEnv({
      html,
      fetchHandler: async (u, w) => {
        if (u === imgUrl) {
          calls.push('img:' + u);
          // 模拟图床 ACAO:* 拒绝 include 的场景（通过响应头或模拟抛错验证重试逻辑）
          if (calls.length === 1) throw new Error('Simulated CORS credentials include failure');
          return mockResponse(u, 'image/png', PNG_BYTES);
        }
        return mockResponse(u, 'text/html;charset=UTF-8', html);
      }
    });
    const doc = new env.window.DOMParser().parseFromString(html, 'text/html');
    const r = await env.api.extractDocumentBank(doc, { liveMode: false, courseTitle: '示例课程' });
    assert.strictEqual(r.validation.passed, true, r.validation.errors.join(' | '));
    assert.strictEqual(r.assetFailures.length, 0);
    assert.strictEqual(calls.length, 2, 'first include attempt failed, second omit attempt succeeded (retry twice)');
    assert.strictEqual(r.bank.questions[0].assets.length, 1);
    assert.strictEqual(r.bank.questions[1].assets.length, 1);
    assert.strictEqual(r.bank.questions[0].assets[0].local_path, r.bank.questions[1].assets[0].local_path, 'identical image URL across questions must share local_path');
    const localPath = r.bank.questions[0].assets[0].local_path;
    assert(r.bank.questions[0].stem.includes(localPath));
    assert(r.assetBlobs.has(localPath));

    // HTML 伪装 PNG 测试
    const badHtml = buildSyntheticWorkHtml().replace('一般性选择题内容( )', `题<img src="https://p.ananas.chaoxing.com/star3/origin/login-fake.png">`);
    const env2 = createEnv({
      html: badHtml,
      fetchHandler: async (u) => u.includes('login-fake.png') ? mockResponse(u, 'text/html;charset=UTF-8', '<html>login page</html>') : mockResponse(u, 'text/html;charset=UTF-8', badHtml)
    });
    const doc2 = new env2.window.DOMParser().parseFromString(badHtml, 'text/html');
    let rejectedBadAsset = false;
    try {
      const rb = await env2.api.extractDocumentBank(doc2, { liveMode: false, courseTitle: '示例课程' });
      if (rb && rb.validation && rb.validation.passed === false) rejectedBadAsset = true;
    } catch (_) { rejectedBadAsset = true; }
    assert(rejectedBadAsset, 'Asset returned text/html login page must cause extraction rejection or failed validation');
    env.close(); env2.close();
    ok('普通图片 CORS include→omit 回退、跨题去重共享路径、text/html 假图片拒绝');
  }

  // 6. 填空逐空数组、部分对 is_correct、undefined 清理与补空说明
  {
    const html = buildSyntheticWorkHtml();
    const doc = new JSDOM(html).window.document;
    const env = createEnv();
    const r = await env.api.extractDocumentBank(doc, { liveMode: false, courseTitle: '示例课程' });
    const fq = r.bank.questions.find((q) => q.type === 'fill');
    assertDeep(plain(fq.correct_answer), ['答对甲;甲备选', '答对乙', '答对丙'], 'fill alternatives keep ; separator within element without (1) prefix');
    assertDeep(plain(fq.user_answer), ['答对甲', '答错乙', ''], 'undefined student answer must become empty string');
    assert.strictEqual(fq.is_correct, false, '1 of 3 blanks correct must be is_correct=false (per-blank icon)');
    assert(fq.correct_answer.every((s) => !s.startsWith('(')), '(N) prefixes stripped');

    // 源页没有学生作答 <dd> 行的填空 -> 补空字符串表示未作答，不报错
    const examR = await env.api.extractDocumentBank(new env.window.DOMParser().parseFromString(buildSyntheticExamDetailHtml(), 'text/html'), { liveMode: false, courseTitle: '示例课' });
    const q4 = examR.bank.questions[3];
    assertDeep(plain(q4.correct_answer), ['标准答']);
    assertDeep(plain(q4.user_answer), ['']);
    assert.strictEqual(q4.is_correct, null);
    assert(examR.bank.meta.warnings.some((w) => w.includes('未作答')));
    env.close();
    ok('填空逐空 string[] 结构、备选分号保留、undefined 与缺 <dd> 行清理为空串、部分对判 false');
  }

  // 7. 下划线与括号填空占位：仅填空转括号，单选 ( ) 保留
  {
    const env = createEnv();
    const r = await env.api.extractDocumentBank(new env.window.DOMParser().parseFromString(buildSyntheticExamDetailHtml(), 'text/html'), { liveMode: false, courseTitle: '示例课' });
    const q3 = r.bank.questions[2];
    assert.strictEqual((q3.stem.match(/______/g) || []).length, 2, 'two paren blanks become two ______ placeholders');
    assert.strictEqual(q3.is_correct, true);
    const workR = await env.api.extractDocumentBank(new env.window.DOMParser().parseFromString(buildSyntheticWorkHtml(), 'text/html'), { liveMode: false, courseTitle: '示例课' });
    assert(workR.bank.questions[0].stem.includes('( )'), 'choice stem ( ) must stay unchanged');
    assert(workR.bank.questions[3].stem.includes('______'), 'underline spans become ______');
    env.close();
    ok('下划线与括号填空归一：填空转 ______ 而选择题 ( ) 原样保留');
  }

  // 8. 无图标客观题按满分回退推断（score/max_score），有图标优先
  {
    const env = createEnv();
    const r = await env.api.extractDocumentBank(new env.window.DOMParser().parseFromString(buildSyntheticExamDetailHtml(), 'text/html'), { liveMode: false, courseTitle: '示例课' });
    const judgeQ = r.bank.questions[1];
    assert.strictEqual(judgeQ.type, 'judge');
    assert.strictEqual(judgeQ.correct_answer, 'B');
    assert.strictEqual(judgeQ.user_answer, 'A');
    assert.strictEqual(judgeQ.score, 0);
    assert.strictEqual(judgeQ.max_score, 2.5);
    assert.strictEqual(judgeQ.is_correct, false, 'no-icon judge with 0 score inferred false');
    env.close();

    // 单选有图标时优先图标
    const env2 = createEnv();
    const rw = await env2.api.extractDocumentBank(new env2.window.DOMParser().parseFromString(buildSyntheticWorkHtml(), 'text/html'), { liveMode: false, courseTitle: '示例课' });
    assert.strictEqual(rw.bank.questions[0].is_correct, true);
    env2.close();
    ok('客观题 is_correct：无图标按满分推断，有图标图标优先');
  }

  // 9. 单源 API 兼容（ChaoxingExporter === CXQuizExporter）与活 DOM run 不下载模式
  {
    const html = buildSyntheticWorkHtml();
    const env = createEnv({ url: 'https://mooc1.chaoxing.com/mooc-ans/mooc2/work/view?workId=990010', html });
    await env.api.ready;
    assert.strictEqual(env.window.ChaoxingExporter, env.api);
    assert.strictEqual(env.window.CXQuizExporter, env.api);
    const r = await env.api.run({ autoDownload: false, courseTitle: '示例课程' });
    assert.strictEqual(r.error, undefined);
    assert.strictEqual(r.validation.passed, true);
    assert.strictEqual(r.bank.meta.extraction_method, 'browser_live_dom');
    assert.strictEqual(r.bank.meta.dynamic_rendering_detected, false);
    assert.strictEqual(env.downloads.length, 0, 'autoDownload:false must not trigger download');

    // 详情页按钮在正确答案存在时可用
    const btn = env.window.document.getElementById('cxq-main-btn');
    assert(btn, 'detail button must be injected');
    assert.strictEqual(btn.disabled, false);
    assert(btn.textContent.includes('导出本章'));
    env.close();
    ok('单源双入口兼容（ChaoxingExporter===CXQuizExporter）与活 DOM run(autoDownload:false)');
  }

  // 10. 详情页未批阅按钮前置置灰 + 答案异步出现后自动恢复 + 手动 run() 拒绝无答案页
  {
    const html = buildSyntheticWorkHtml().replace(/rightAnswerContent/g, 'notAnswer');
    const env = createEnv({ url: 'https://mooc1.chaoxing.com/mooc-ans/mooc2/work/view?workId=990011', html });
    await env.api.ready;
    const btn = env.window.document.getElementById('cxq-main-btn');
    assert(btn && btn.disabled === true, 'button must be disabled when no correct answers visible');
    assert(btn.textContent.includes('未批阅') || btn.textContent.includes('暂无答案'));

    const runRes = await env.api.run({ autoDownload: false, courseTitle: '示例课' });
    assert(runRes && runRes.error && !runRes.bank, 'manual run() must reject pages without answers by returning { error } without bank');
    assert.strictEqual(env.downloads.length, 0);

    // 模拟页面异步填充答案内容（插入含 .rightAnswerContent 的新节点，触发 childList 变化）
    for (const el of env.window.document.querySelectorAll('.notAnswer')) {
      const span = env.window.document.createElement('span');
      span.className = 'rightAnswerContent';
      span.textContent = 'B';
      el.replaceWith(span);
    }
    await sleep(700);
    assert.strictEqual(btn.disabled, false, 'button should re-enable after correct answers appear via MutationObserver');
    assert(btn.textContent.includes('导出本章'));
    env.close();
    ok('未批阅详情页按钮置灰、答案异步出现后自动恢复、手动 run() 依然拦截');
  }

  // 11. 负向门禁矩阵（全部必须按预期拒绝或按参数显式放行）
  {
    const env = createEnv();
    const baseHtml = buildSyntheticWorkHtml();
    const extractBase = async () => (await env.api.extractDocumentBank(new env.window.DOMParser().parseFromString(baseHtml, 'text/html'), { liveMode: false, courseTitle: '示例课' })).bank;
    const base = await extractBase();
    const reject = (mutator, label) => {
      const b = JSON.parse(JSON.stringify(base));
      mutator(b);
      const v = env.api.validate(b, {});
      assert.strictEqual(v.passed, false, `Expected gate rejection for: ${label}`);
    };
    reject((b) => { b.questions[0].correct_answer = ''; }, 'empty correct_answer');
    reject((b) => { b.questions[0].stem = '   '; }, 'blank stem');
    reject((b) => { b.questions[0].type = 'unknown'; }, 'unknown type');
    reject((b) => { b.questions[1].index = 5; }, 'duplicate/skipped index');
    reject((b) => { b.questions[0].extraField = 1; }, 'extra field (not 11 fields)');
    reject((b) => { b.questions[0].correct_answer = 'Z'; }, 'choice answer outside option keys');
    reject((b) => { b.questions[0].is_correct = false; b.questions[0].user_answer = 'B'; b.questions[0].correct_answer = 'B'; }, 'is_correct contradiction');
    reject((b) => { b.questions[0].assets.push({ type: 'image', local_path: null, source_url: 'https://x/y.png', status: 'download_failed' }); }, 'download_failed asset');
    reject((b) => { b.questions[0].stem = '乱码\uE123测试'; }, 'PUA private-use glyph');
    reject((b) => { b.questions[0].stem = '替换符\ufffd'; }, 'U+FFFD replacement char');
    reject((b) => { b.questions[3].correct_answer = ['答对', 'undefined']; }, 'correct_answer contains literal undefined');
    reject((b) => { b.questions = b.questions.slice(0, 4); }, 'question count mismatch against meta/diagnostics');

    const bUnknown = JSON.parse(JSON.stringify(base));
    bUnknown.questions[0].type = 'unknown';
    assert.strictEqual(env.api.validate(bUnknown, { allowUnknownTypes: true }).passed, true, 'allowUnknownTypes:true explicitly relaxes type gate');

    const expectRejected = async (fn, msg) => {
      let r;
      try { r = await fn(); }
      catch (error) { assert.match(error.message, /正确答案|rightAnswerContent|题量/); return; }
      assert(r?.validation?.passed === false || (r?.error && !r.bank), msg);
    };

    // 源 HTML 结构负向：题量不符（页头写 6 题、实际 5 题 -> validation.passed 必须为 false）
    const shortHtml = baseHtml.replace(/题量: 5/, '题量: 6');
    await expectRejected(
      () => env.api.extractDocumentBank(new env.window.DOMParser().parseFromString(shortHtml, 'text/html'), { liveMode: false, courseTitle: '示例课' }),
      'declared question count mismatch must be rejected'
    );

    // 删除所有正确答案节点 -> 提取抛错或被拒绝
    const noAnsHtml = baseHtml.replace(/class="[^"]*rightAnswerContent[^"]*"/g, 'class="removed"');
    await expectRejected(
      () => env.api.extractDocumentBank(new env.window.DOMParser().parseFromString(noAnsHtml, 'text/html'), { liveMode: false }),
      'HTML without rightAnswerContent must be rejected'
    );

    env.close();
    ok('负向门禁矩阵：空答案/乱码/跳号/多字段/下载失败/HTML 假图/无答案/题量不符 全部拦截');
  }

  // 12. ZIP 生成、重复路径拒绝与 URL 令牌脱敏
  {
    const env = createEnv();
    const blob = env.api.makeZipBlobForTest([{ name: '目录/a.txt', data: 'hello' }]);
    assert(blob && blob.size > 100);
    const unz = unzipStoreZip(await blob.arrayBuffer());
    assert.strictEqual(unz.get('目录/a.txt').toString('utf8'), 'hello', 'Store ZIP roundtrip content matches');

    let dupThrew = false;
    try { env.api.makeZipBlobForTest([{ name: 'dup.txt', data: '1' }, { name: 'dup.txt', data: '2' }]); } catch (_) { dupThrew = true; }
    assert(dupThrew, 'duplicate paths inside ZIP must throw');

    const dirty = 'https://mooc1.chaoxing.com/x?enc=0123456789abcdef0123456789abcdef&stuenc=fedcba9876543210fedcba9876543210&courseId=123';
    const redacted = env.api.redactUrlTokens(dirty);
    assert(!redacted.includes('0123456789abcdef') && !redacted.includes('fedcba9876543210'), 'enc and stuenc values masked');
    assert(redacted.includes('enc=REDACTED') && redacted.includes('stuenc=REDACTED') && redacted.includes('courseId=123'));

    const r = await env.api.extractDocumentBank(new env.window.DOMParser().parseFromString(buildSyntheticWorkHtml(), 'text/html'), { liveMode: false, courseTitle: '示例课', redactTokens: true, baseUrl: dirty, sourceUrl: dirty });
    assert(!r.bank.meta.source_url.includes('0123456789abcdef'), 'redactTokens:true masks source_url in exported bank');
    env.close();
    ok('Store ZIP 打包往返与重名拒绝、enc/stuenc 令牌脱敏');
  }

  // 13. 课程名回退：显式参数优先，空字符串不写空串（写 null）
  {
    const env = createEnv();
    const r1 = await env.api.extractDocumentBank(new env.window.DOMParser().parseFromString(buildSyntheticWorkHtml(), 'text/html'), { liveMode: false, courseTitle: '指定课程' });
    assert.strictEqual(r1.bank.meta.course_title, '指定课程');
    // JSDOM localStorage 可能无缓存，显式给 null 测试不写入空串
    env.window.localStorage.clear();
    const r2 = await env.api.extractDocumentBank(new env.window.DOMParser().parseFromString(buildSyntheticWorkHtml(), 'text/html'), { liveMode: false });
    assert(r2.bank.meta.course_title !== '', 'course_title must never be an empty string (either string or null)');
    env.close();
    ok('课程名处理：优先参数指定，未知时不写空字符串');
  }

  // 14. 考试详情页路由、活 DOM exportLiveChapter 与批量 questions 一致
  {
    const html = buildSyntheticExamDetailHtml();
    const url = 'https://mooc1.chaoxing.com/exam-ans/exam/test/reVersionPaperMarkContentNew?courseId=990001&examId=990030&examAnswerId=990040';
    const env = createEnv({ url, html });
    await env.api.ready;
    const btn = env.window.document.getElementById('cxq-main-btn');
    assert(btn && btn.textContent.includes('导出本章') && !btn.disabled, 'exam detail URL initializes enabled 导出本章 button');
    const live = await env.api.exportLiveChapter();
    assert(live && live.validation && live.validation.passed, 'exportLiveChapter failed: ' + JSON.stringify(live && live.validation && live.validation.errors));
    assert.strictEqual(live.bank.meta.extraction_method, 'browser_live_dom');
    assert(env.downloads.some((n) => n.endsWith('.zip')), 'single export triggers ZIP download');

    const batch = await env.api.extractDocumentBank(new env.window.DOMParser().parseFromString(html, 'text/html'), { liveMode: false, courseTitle: live.bank.meta.course_title });
    assertDeep(plain(live.bank.questions), plain(batch.bank.questions), 'live DOM and batch questions identical on exam detail');
    env.close();
    ok('考试详情页 @match 路由、按钮注入、exportLiveChapter 与批量提取 questions 一致');
  }

  // 15. 考试列表解析、分页配置与跨页合并去重
  {
    const p1 = buildExamListHtml(1, 3, [
      { oc: "viewExamAnswer('1001', '2001')", title: '合成考试A', status: '已完成' },
      { oc: "lookUpPaper('3001', '990001', '4001', 1, 'abc')", title: '只看题B', status: '已过期' }
    ]);
    const p2 = buildExamListHtml(2, 3, [
      { oc: "goTest('990001', '5001', '4001', 1, 'p', false)", title: '作答入口C禁抓', status: '已完成' },
      { oc: "viewExamAnswer('1001', '2001')", title: '重复项A（跨页去重测试）', status: '已完成' }
    ]);
    const p3 = buildExamListHtml(3, 3, [
      { oc: "viewExamAnswer('1002', '2002')", title: '合成考试D', status: '已完成' },
      { oc: "viewExamAnswer('1003', '2003')", title: '待批阅E', status: '待批阅' }
    ]);
    const env = createEnv({ url: 'https://mooc1.chaoxing.com/exam-ans/mooc2/exam/exam-list?courseid=990001&pageNum=1' });
    assert(env.api.isExamListDoc(env.window.document), 'URL on exam-list must be detected');
    const doc1 = new env.window.DOMParser().parseFromString(p1, 'text/html');
    assertDeep(plain(env.api.parseExamListPaging(doc1)), { totalPages: 3, nowPage: 1 });

    const fetched = [];
    const items = await env.api.collectExamAssignments(doc1, {
      throttleMs: 0,
      fetchPageHtml: async (p) => { fetched.push(p); return p === 1 ? p1 : p === 2 ? p2 : p3; }
    });
    assertDeep(fetched, [1, 2, 3]);
    assert.strictEqual(items.length, 5, 'cross-page dedup by dataUrl removes duplicate exam 1001: got ' + items.length);
    assertDeep(plain(items.map((x) => x.domOrder)), [1, 2, 3, 4, 5]);
    const reviewed = plain(items.filter(env.api.isReviewed).map((x) => x.title));
    assertDeep(reviewed, ['合成考试A', '合成考试D'], 'goTest/lookUpPaper/待批阅 all excluded by isReviewed');
    assert(reviewed.every((t) => !t.includes('C')));

    // parseOnclickCall 不执行任意 JS（恶意代码字符串安全按字符串解析）
    const evil = env.api.parseOnclickCall("viewExamAnswer('1', alert(1))");
    assert(evil.fn === 'viewExamAnswer', 'parseOnclickCall extracts function name without executing');
    env.close();
    ok('考试列表跨页合并去重、分页配置解析、作答入口 goTest 严格排除、纯字符串解析 onclick');
  }

  // 16. 考试两跳：正常两跳、无「查看试卷详情」链接（第 2 跳 0 请求）、有链接但详情无正确答案
  {
    const env = createEnv();
    const detailHtml = buildSyntheticExamDetailHtml();
    const item = { sourceKind: 'exam', title: '测试考试', dataUrl: 'https://mooc1.chaoxing.com/exam-ans/exam/test/look?examId=1&examAnswerId=2', workId: '1' };

    let aCalls = 0;
    const a = await env.api.resolveExamPaperDetail(item, {
      fetchImpl: async (u) => {
        aCalls++;
        if (aCalls === 1) return mockResponse(String(u), 'text/html', '<html><body class="resultBody"><a class="btnBlue" href="/exam-ans/mycourse/transfer?x=1">查看试卷详情</a></body></html>');
        return mockResponse('https://mooc1.chaoxing.com/exam-ans/exam/test/reVersionPaperMarkContentNew?final=1', 'text/html', detailHtml);
      }
    });
    assert.strictEqual(a.skipped, false);
    assert.strictEqual(aCalls, 2);
    assert.strictEqual(a.finalUrl, 'https://mooc1.chaoxing.com/exam-ans/exam/test/reVersionPaperMarkContentNew?final=1');

    let bCalls = 0;
    const b = await env.api.resolveExamPaperDetail(item, {
      fetchImpl: async (u) => { bCalls++; return mockResponse(String(u), 'text/html', '<html><body class="resultBody"><p>仅成绩未开放试卷详情</p></body></html>'); }
    });
    assert.strictEqual(b.skipped, true);
    assert.strictEqual(bCalls, 1, 'CRITICAL: when result page lacks 查看试卷详情 link, hop 2 must NEVER be fetched');

    let cCalls = 0;
    const c = await env.api.resolveExamPaperDetail(item, {
      fetchImpl: async (u) => {
        cCalls++;
        if (cCalls === 1) return mockResponse(String(u), 'text/html', '<html><body class="resultBody"><a href="/exam-ans/mycourse/transfer?y=2">查看试卷详情</a></body></html>');
        return mockResponse(String(u), 'text/html', detailHtml.replace(/rightAnswerContent/g, 'notAnswer'));
      }
    });
    assert.strictEqual(c.skipped, true, 'hop 2 without visible correct answers must be skipped, not exported');
    env.close();
    ok('考试两跳三场景：正常 2 请求、无链接第 2 跳 0 请求跳过、详情无正确答案跳过');
  }

  // 17. 考试完整 batchExportReviewed（模拟两跳+跨页+跳过守恒）+ 独立磁盘校验器 PASS/FAIL 自测
  {
    const p1 = buildExamListHtml(1, 2, [
      { oc: "viewExamAnswer('1001', '2001')", title: '考试一可导出', status: '已完成' },
      { oc: "lookUpPaper('3001', '990001', '4001', 1, 'abc')", title: '过期只看题', status: '已过期' },
      { oc: "goTest('990001', '5001', '4001', 1, 'p', false)", title: '作答入口禁抓', status: '已完成' }
    ]);
    const p2 = buildExamListHtml(2, 2, [
      { oc: "viewExamAnswer('1002', '2002')", title: '考试二未开放详情', status: '已完成' },
      { oc: "viewExamAnswer('1003', '2003')", title: '考试三可导出', status: '已完成' }
    ]);
    const detailHtml = buildSyntheticExamDetailHtml();
    const env = createEnv({ url: 'https://mooc1.chaoxing.com/exam-ans/mooc2/exam/exam-list?courseid=990001&pageNum=1', html: p1 });
    await env.api.ready;
    const mainBtn = env.window.document.getElementById('cxq-main-btn');
    assert(mainBtn && mainBtn.textContent.includes('考试'), 'exam list button mentions exam');

    const res = await env.api.batchExportReviewed({
      courseTitle: '合成考试课程',
      fetchPageHtml: async (p) => (p === 1 ? p1 : p2),
      listThrottleMs: 0,
      fetchImpl: async (u) => {
        const url = String(u);
        if (url.includes('1001') || url.includes('1003')) {
          // 第 1 跳 look 页（带 examId=...，不带 mycourse/transfer）返回含中转链接的结果页；第 2 跳 transfer 返回试卷详情
          if (!url.includes('mycourse/transfer')) {
            return mockResponse(url, 'text/html', '<html><body class="resultBody"><a href="/exam-ans/mycourse/transfer?to=' + (url.includes('1001') ? '1001' : '1003') + '">查看试卷详情</a></body></html>');
          }
          return mockResponse('https://mooc1.chaoxing.com/exam-ans/exam/test/reVersionPaperMarkContentNew?done=' + (url.includes('1001') ? '1' : '3'), 'text/html', detailHtml);
        }
        return mockResponse(url, 'text/html', '<html><body class="resultBody">未开放试卷详情</body></html>');
      }
    });
    assert(res && res.report, 'batchExportReviewed failed: ' + JSON.stringify(res));
    const rep = res.report;
    assert.strictEqual(rep.list_kind, 'exam');
    assert.strictEqual(rep.summary.exported, 2);
    assert.strictEqual(rep.summary.failed, 0);
    assert.strictEqual(rep.summary.total_items, 5);
    assert.strictEqual(rep.summary.skipped_not_reviewed, 3); // 已过期 + goTest + 未开放试卷详情
    assert.strictEqual(rep.summary.exported + rep.summary.failed + rep.summary.skipped_not_reviewed, rep.summary.total_items);
    assert(rep.items[0].action === 'exported' || rep.items.some((i) => i.order === 1));
    assertDeep(plain(rep.items.map((i) => i.order)), [1, 2, 3, 4, 5]);
    const expOrders = rep.items.filter((i) => i.action === 'exported').map((i) => i.export_order);
    assertDeep(expOrders, [1, 2], 'export_order continuous 1..2 with no gap from skipped items');

    // 解压总 ZIP 到临时目录 -> 用独立校验器真实子进程验证 PASS
    const filesMap = unzipStoreZip(new Uint8Array(await res.zipBlob.arrayBuffer()));
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'chaoxing-exporter-test-'));
    try {
      const passDir = path.join(tmpBase, 'pass');
      writeFilesToDir(filesMap, passDir);
      const r1 = spawnSync(process.execPath, [VERIFIER_PATH, passDir, '--total=5', '--exported=2', '--failed=0', '--skipped=3'], { encoding: 'utf8' });
      assert.strictEqual(r1.status, 0, 'Verifier must PASS on genuine exported batch ZIP:\n' + r1.stdout + '\n' + r1.stderr);

      // 篡改一份 JSON 的答案为越界字母 -> 校验器必须失败退出
      const tamperDir = path.join(tmpBase, 'tamper');
      writeFilesToDir(filesMap, tamperDir);
      const targetRel = rep.items.find((i) => i.action === 'exported').json;
      const b = JSON.parse(fs.readFileSync(path.join(tamperDir, targetRel), 'utf8'));
      b.questions[0].correct_answer = 'Z';
      fs.writeFileSync(path.join(tamperDir, targetRel), JSON.stringify(b, null, 2), 'utf8');
      const r2 = spawnSync(process.execPath, [VERIFIER_PATH, tamperDir], { encoding: 'utf8' });
      assert.notStrictEqual(r2.status, 0, 'Verifier must FAIL (non-zero exit) on tampered answer');
      assert((r2.stderr || '').includes('DISK VERIFY FAILED'), 'Verifier error message includes DISK VERIFY FAILED');

      // 再验证独立校验器对 ananas 未转换链接残留的拦截（独立于内置门禁）
      const ananasDir = path.join(tmpBase, 'ananas');
      writeFilesToDir(filesMap, ananasDir);
      const b2 = JSON.parse(fs.readFileSync(path.join(ananasDir, targetRel), 'utf8'));
      b2.questions[0].stem += ' https://p.ananas.chaoxing.com/star3/origin/leftover.png';
      fs.writeFileSync(path.join(ananasDir, targetRel), JSON.stringify(b2, null, 2), 'utf8');
      const r3 = spawnSync(process.execPath, [VERIFIER_PATH, ananasDir], { encoding: 'utf8' });
      assert.notStrictEqual(r3.status, 0, 'Independent verifier must also reject leftover ananas image URLs');
    } finally {
      fs.rmSync(tmpBase, { recursive: true, force: true });
    }
    env.close();
    ok('考试完整批量编排（跨页两跳跳过守恒）+ 独立磁盘校验器真包 PASS / 篡改 FAIL 自测');
  }

  // 18. 作业批量失败项不空号、失败详情与 warnings 不丢失、跳过守恒
  {
    const goodHtml = buildSyntheticWorkHtml();
    const listItems = [
      { dataUrl: 'https://mooc1.chaoxing.com/mooc-ans/mooc2/work/view?workId=1001&answerId=2001', title: '作业一', status: '已完成' },
      { dataUrl: 'https://mooc1.chaoxing.com/mooc-ans/mooc2/work/view?workId=1002&answerId=2002', title: '作业二（模拟缺正确答案）', status: '已完成' },
      { dataUrl: 'https://mooc1.chaoxing.com/mooc-ans/mooc2/work/view?workId=1003&answerId=2003', title: '作业三', status: '已完成' },
      { dataUrl: 'https://mooc1.chaoxing.com/mooc-ans/mooc2/work/view?workId=1004&answerId=2004', title: '待批阅作业', status: '待批阅' },
      { dataUrl: 'https://mooc1.chaoxing.com/mooc-ans/mooc2/work/view?workId=1005&answerId=2005', title: '未交作业', status: '未交' }
    ];
    const listHtml = buildWorkListHtml(listItems);
    const env = createEnv({ url: 'https://mooc1.chaoxing.com/mooc2/work/list?courseId=990001', html: listHtml });
    await env.api.ready;
    const discovered = env.api.discoverAssignments(env.window.document);
    assert.strictEqual(discovered.length, 5);

    // Work batch fetches item.dataUrl via global fetch in page context (not fetchImpl unless supported; override window.fetch)
    env.setFetch(async (u) => {
      const url = String(u);
      if (url.includes('workId=1002')) {
        return mockResponse(url, 'text/html;charset=UTF-8', goodHtml.replace(/rightAnswerContent/g, 'notAnswer').replace('id="fanyaMarking"', 'id="fanyaMarking"'));
      }
      return mockResponse(url, 'text/html;charset=UTF-8', goodHtml);
    });

    // Ensure global fetch inside evaluated script resolves to overridden window.fetch: JSDOM window.fetch assignment overrides it
    const res = await env.api.batchExportReviewed({ courseTitle: '合成作业课程' });
    // If workId=1002 failed due to missing answers (or raw HTML check), exported should be 2
    assert(res && res.report, 'work batch returned error: ' + JSON.stringify(res));
    const rep = res.report;
    assert.strictEqual(rep.summary.total_items, 5);
    assert.strictEqual(rep.summary.exported + rep.summary.failed + rep.summary.skipped_not_reviewed, 5);
    assert.strictEqual(rep.summary.exported, 2, 'two good exams exported, summary=' + JSON.stringify(rep.summary));
    assert.strictEqual(rep.summary.failed, 1, 'missing-answer item reported as failed');
    assert.strictEqual(rep.summary.skipped_not_reviewed, 2, '未交 and 待批阅 skipped');

    const exportedItems = rep.items.filter((i) => i.action === 'exported');
    assertDeep(plain(exportedItems.map((i) => i.export_order)), [1, 2], 'directories use continuous export_order without gap after failure');
    assert(exportedItems[0].directory.startsWith('01_') && exportedItems[1].directory.startsWith('02_'));
    const failItem = rep.items.find((i) => i.action === 'failed');
    assert(failItem && Array.isArray(failItem.errors) && failItem.errors.length > 0, 'failed item must carry detailed errors');
    assert(rep.items.some((i) => i.action === 'skipped' && i.status === '待批阅'));
    assert(rep.items.filter((i) => i.action === 'skipped').every((i) => typeof i.reason === 'string' && i.reason.length > 0));
    assert(env.downloads.some((n) => n.endsWith('.zip')), 'work batch downloads single ZIP');
    env.close();
    ok('作业批量：跳过未批阅/未交、失败项带详细 errors、成功目录无空号、summary 守恒');
  }

  // 19. Console 构建产物可用性（dist/export_chaoxing.js 结构完整且版本一致）
  {
    assert(fs.existsSync(CONSOLE_PATH), 'dist/export_chaoxing.js exists after build');
    const code = fs.readFileSync(CONSOLE_PATH, 'utf8');
    assert(!code.includes('==UserScript=='), 'Console bundle must not contain UserScript metadata block');
    const version = require('../package.json').version;
    assert.strictEqual(require('../../package-lock.json').packages.exporter.version, version);
    assert.strictEqual(scriptCode.match(/@version\s+(\S+)/)[1], version);
    assert(code.includes("const VERSION = '" + version + "';"), 'Console bundle built from current VERSION ' + version);
    assert(code.includes('ChaoxingExporter.run(') || code.includes('ChaoxingExporter'), 'Console bundle calls ChaoxingExporter');
    ok('dist/export_chaoxing.js 构建产物由当前源码生成且不含油猴头');
  }

  for (const suite of ['./regression_export.cjs', './regression_answers.cjs', './regression_verifier.cjs', './regression_exam_list.cjs', './regression_unicode.cjs']) {
    await require(suite)(helpers);
  }
  console.log(`\nALL OFFLINE TESTS PASSED (${passCount} groups, 100% synthetic data, zero private fixtures)`);
}

const helpers = { createEnv, buildSyntheticWorkHtml, buildSyntheticExamDetailHtml, buildExamListHtml, buildWorkListHtml,
  assert, assertDeep, ok, mockResponse, PNG_BYTES, unzipStoreZip, writeFilesToDir, VERIFIER_PATH, spawnSync, fs, os, path, sleep };
module.exports = helpers;
if (require.main === module) run().catch((err) => {
  console.error('OFFLINE TEST FAILED:', err);
  process.exit(1);
});
