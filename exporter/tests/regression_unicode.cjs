'use strict';

// 只使用虚构题目和最小字形片段，不依赖任何登录态或真实课程数据。
module.exports = async function ({
  createEnv, buildSyntheticWorkHtml, buildWorkListHtml, mockResponse, assert, assertDeep, ok,
  unzipStoreZip, writeFilesToDir, VERIFIER_PATH, spawnSync, fs, os, path
}) {
  const legacy = '奕\uE844';
  const fixed = '奕\u4723';
  const work = buildSyntheticWorkHtml();
  const detail = work.replace('B. 乙', 'B. 示例甲、<span>奕</span>&#xE844;、示例乙')
    .replace('stuAnswerContent">A、C', 'stuAnswerContent">A、B、C')
    .replace('rightAnswerContent">AC', 'rightAnswerContent">ABC');

  function live(html) {
    const env = createEnv({ html });
    // jsdom 不支持伪元素计算样式，保留普通元素的实际计算样式。
    const style = env.window.getComputedStyle.bind(env.window);
    env.window.getComputedStyle = (el, pseudo) => pseudo ? { content: '""' } : style(el);
    return env;
  }

  function checkRepair(bank, markdown) {
    const q = bank.questions[2];
    assert.strictEqual(q.options[1].text, '示例甲、' + fixed + '、示例乙');
    assertDeep(q.correct_answer, ['A', 'B', 'C']);
    assertDeep(q.user_answer, ['A', 'B', 'C']);
    assert.strictEqual(bank.meta.font_obfuscation_detected, false);
    assertDeep(bank.meta.diagnostics.font.scannedFields.options.pua, []);
    assert(bank.meta.warnings.some(w => /Q3: .*选项 B.*U\+E844.*U\+4723/.test(w)));
    assert(markdown.includes(fixed) && markdown.includes('U+E844'));
    assert(!JSON.stringify(bank).includes('\uE844') && !markdown.includes('\uE844'));
  }

  {
    const env = live(detail);
    try {
      await env.api.ready;
      const result = await env.api.run({ courseTitle: '合成课程' });
      assert(result.validation.passed, result.validation.errors.join(' | '));
      assert.strictEqual(env.downloads.length, 1);
      checkRepair(result.bank, result.markdown);
      assert.match(env.document.querySelector('.cxq-modal').textContent, /Q3: .*选项 B.*U\+E844/);
      assert(env.document.querySelector('#q3 .qtDetail').textContent.includes(legacy), '保持活 DOM 原样');
      const original = JSON.parse(JSON.stringify(result.bank));
      original.questions[2].options[1].text = legacy;
      assert(!env.api.validate(original).passed, '单独校验不负责修复原始 PUA');
      assertDeep(env.api.helpers.scanSuspiciousText(legacy).pua, [0xE844]);
      ok('单章活 DOM：只在导出副本修复人名，告警可定位，原始 PUA 仍被拒绝');
    } finally { env.close(); }
  }
  {
    const env = createEnv({ url: 'https://example.invalid/offline' });
    try {
      await env.api.ready;
      const extract = (html) => env.api.extractDocumentBank(
        new env.window.DOMParser().parseFromString(html, 'text/html'),
        { liveMode: false, courseTitle: '合成课程' }
      );
      const full = await extract(work.replace('B. 选项乙', 'B. ' + legacy)
        .replace('stuAnswerContent">B', 'stuAnswerContent">' + legacy)
        .replace('rightAnswerContent">B', 'rightAnswerContent">' + legacy));
      assert(full.validation.passed, full.validation.errors.join(' | '));
      assert.strictEqual(full.bank.questions[0].options[1].text, fixed);
      assert.strictEqual(full.bank.questions[0].correct_answer, 'B');
      assert.strictEqual(full.bank.questions[0].user_answer, 'B');
      const clean = await extract(work.replace('B. 选项乙', 'B. ' + fixed));
      assert(clean.validation.passed);
      assert(!clean.bank.meta.warnings.some(w => w.includes('U+E844')));
      ok('按选项全文作答时先核对原文再修复，标准字不重复转换');

      for (const text of ['甲\uE844', '奕\uE845', legacy + '\uE123', '<code>' + legacy + '</code>',
        '$' + legacy + '$', '<a href="https://example.invalid/' + legacy + '">链接</a>']) {
        const bad = await extract(work.replace('B. 选项乙', () => 'B. ' + text));
        assert(!bad.validation.passed, '不明确的字符或位置必须被拦截');
        assert(bad.validation.errors.some(e => /Q1: .*私有区/.test(e)));
      }
      const stem = await extract(work.replace('虚构题干甲', legacy));
      assert(!stem.validation.passed);
      assert(stem.validation.errors.some(e => /Q1: .*U\+E844/.test(e)), '拦截时展示未解决的码点');
    } finally { env.close(); }
    const remote = live('<style>@font-face{font-family:Demo;src:url(/test.woff)} .qtDetail li{font-family:Demo}</style>' + detail);
    try {
      await remote.api.ready;
      // jsdom 27 不保留 @font-face 的 src 描述符，补齐浏览器 CSSOM 和已加载字体信息。
      const face = remote.document.styleSheets[0].cssRules[0].style;
      const read = face.getPropertyValue.bind(face);
      face.getPropertyValue = name => name === 'src' ? 'url(/test.woff)' : read(name);
      Object.defineProperty(remote.document, 'fonts', { value: [{ family: 'Demo', status: 'loaded' }] });
      const result = await remote.api.extractDocumentBank(remote.document, { liveMode: true });
      assertDeep(result.bank.meta.diagnostics.font.remoteLoadedFontsUsedOnContent, ['Demo']);
      assert(!result.validation.passed && result.bank.meta.font_obfuscation_detected);
      ok('非目标私用字、代码、公式、链接及正文远程字体继续阻断');
    } finally { remote.close(); }
  }
  {
    const dataUrl = 'https://mooc1.chaoxing.com/mooc-ans/mooc2/work/view?workId=991001&answerId=991002';
    const html = buildWorkListHtml([{ dataUrl, title: '合成测试', status: '已完成' }]);
    const env = createEnv({ url: 'https://mooc1.chaoxing.com/mooc2/work/list?courseId=990001', html });
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cxq-glyph-'));
    try {
      await env.api.ready;
      env.setFetch(async u => mockResponse(String(u), 'text/html', detail));
      const batch = await env.api.batchExportReviewed({ courseTitle: '合成课程' });
      assert.strictEqual(batch.report.summary.exported, 1);
      assert.strictEqual(batch.report.summary.failed, 0);
      const files = unzipStoreZip(await batch.zipBlob.arrayBuffer());
      const item = JSON.parse(files.get('batch_report.json')).items[0];
      const bank = JSON.parse(files.get(item.json));
      const md = files.get(item.markdown).toString('utf8');
      checkRepair(bank, md);
      assertDeep(item.warnings, bank.meta.warnings);
      assert.match(env.document.querySelector('.cxq-modal').textContent, /Q3: .*选项 B.*U\+E844/);
      const verify = () => {
        writeFilesToDir(files, tmp);
        return spawnSync(process.execPath, [VERIFIER_PATH, tmp], { encoding: 'utf8' });
      };
      const good = verify();
      assert.strictEqual(good.status, 0, good.stderr);
      bank.questions[2].options[1].text = legacy;
      files.set(item.json, JSON.stringify(bank));
      const bad = verify();
      assert.strictEqual(bad.status, 1);
      assert.match(bad.stderr, /异常 Unicode/);
      ok('批量作业 ZIP 与报告保留可追溯告警，磁盘校验通过并拒绝回填私用字');
    } finally {
      env.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
};
