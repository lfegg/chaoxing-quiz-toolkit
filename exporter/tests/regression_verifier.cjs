'use strict';

// 用导出器真实生成的一份合成 ZIP 做基准。每次只改一个位置，独立进程判断磁盘文件。
module.exports = async function ({
  createEnv, buildSyntheticWorkHtml, buildWorkListHtml, assert, ok, mockResponse, PNG_BYTES,
  unzipStoreZip, writeFilesToDir, VERIFIER_PATH, spawnSync, fs, os, path
}) {
  const url = 'https://mooc1.chaoxing.com/mooc2/work/list?courseId=990001';
  const dataUrl = 'https://mooc1.chaoxing.com/mooc-ans/mooc2/work/view?workId=991001&answerId=991002';
  const html = buildWorkListHtml([{ dataUrl, title: '合成作业', status: '已完成' }]);
  const env = createEnv({ url, html });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cxq-verify-'));
  try {
    await env.api.ready;
    // 代码中出现同名标题、答案标签、图片示例时，不应被当成真实题目或外部图片。
    const sample = '<pre>## 2. 判断题\n**正确答案：** X\n![示例](fake.png)</pre>';
    const pic = '<img alt="图" src="https://example.invalid/shared.png">';
    const detail = buildSyntheticWorkHtml()
      .replace('虚构题干甲', pic + '虚构题干甲')
      .replace('虚构判断题干乙', pic + '虚构判断题干乙')
      .replace('合成解析内容甲', '合成解析内容甲' + sample);
    env.setFetch(async (u) => String(u).includes('shared.png')
      ? mockResponse(String(u), 'image/png', PNG_BYTES)
      : mockResponse(String(u), 'text/html', detail));
    const res = await env.api.batchExportReviewed({ courseTitle: '合成课程' });
    assert.strictEqual(res.report.summary.exported, 1);
    const files = unzipStoreZip(await res.zipBlob.arrayBuffer());
    const item = res.report.items[0];
    const originalMd = files.get(item.markdown).toString('utf8');
    assert(originalMd.includes('## 2. 判断题\n**正确答案：** X'), '保留代码里的标题与答案标签');
    const image = Array.from(files.keys()).find((file) => file.endsWith('.png'));
    assert(image, '导出 ZIP 应有共享图片');
    const run = (label, edit, expectedFailure) => {
      const test = {
        report: JSON.parse(files.get('batch_report.json')),
        bank: JSON.parse(files.get(item.json)),
        md: originalMd,
        image: files.get(image)
      };
      edit(test);
      const changed = new Map([
        ['batch_report.json', JSON.stringify(test.report)], [item.json, JSON.stringify(test.bank)],
        [item.markdown, test.md]
      ]);
      if (test.image) changed.set(image, test.image);
      const dir = path.join(tmp, label);
      writeFilesToDir(changed, dir);
      const check = spawnSync(process.execPath, [VERIFIER_PATH, dir], { encoding: 'utf8' });
      assert.strictEqual(check.status, expectedFailure ? 1 : 0, label + '\n' + check.stdout + check.stderr);
      if (expectedFailure) {
        assert.match(check.stderr, /DISK VERIFY FAILED/, label);
        assert.match(check.stderr, expectedFailure, label + '\n' + check.stderr);
      }
      return check;
    };
    run('valid', () => {});
    run('legacy', ({ bank, report }) => {
      report.exporter_version = bank.meta.exporter_version = '2.2.0';
      report.list_kind = bank.meta.diagnostics.paper_kind = 'exam';
    });
    run('legacy-work', ({ bank, report }) => {
      report.exporter_version = bank.meta.exporter_version = '2.1.1';
      delete report.list_kind;
      delete report.summary.skipped_unavailable;
      delete bank.meta.diagnostics.paper_kind;
    });
    run('report-schema', ({ report }) => { report.schema_version = '99.9.9'; }, /schema_version/);
    run('bank-schema', ({ bank }) => { bank.meta.schema_version = '99.9.9'; }, /schema_version/);
    run('wrong-count', ({ report }) => { report.items[0].question_count = '5'; }, /question_count/);
    run('wrong-types', ({ report }) => { report.items[0].types.single++; }, /题型统计/);
    run('declared-count', ({ bank }) => { bank.meta.diagnostics.declared_question_count++; }, /declared_question_count/);
    run('single-user', ({ bank }) => { bank.questions[0].user_answer = 'Z'; }, /user_answer/);
    run('duplicate-key', ({ bank }) => { bank.questions[0].options[2].key = 'A'; }, /key/);
    run('multi-user', ({ bank }) => { bank.questions[2].user_answer = ['Z']; }, /user_answer/);
    run('multi-empty', ({ bank }) => { bank.questions[2].user_answer = []; }, /is_correct/);
    run('multi-user-duplicate', ({ bank }) => { bank.questions[2].user_answer = ['A', 'A']; }, /user_answer/);
    run('multi-duplicate', ({ bank }) => { bank.questions[2].correct_answer = ['A', 'A']; }, /correct_answer/);
    run('fill-short', ({ bank }) => { bank.questions[3].user_answer.pop(); }, /user_answer/);
    run('invalid-short', ({ bank }) => { bank.questions[4].correct_answer = 'undefined'; }, /undefined/);
    run('private-char', ({ bank }) => { bank.questions[0].options[0].text += '\u{F0111}'; }, /Unicode/);
    ok('独立校验报告与题库版本、题数、选项及各题型答案，兼容无分页信息的旧包');

    const replace = (before, after) => (test) => {
      test.md = test.md.replace(before, after);
      assert.notStrictEqual(test.md, originalMd, '应成功修改 Markdown');
    };
    run('bad-utf8', (test) => { test.md = Buffer.concat([Buffer.from(test.md), Buffer.from([0xff])]); }, /UTF-8/);
    run('wrong-md-count', replace('**总题数：** 5', '**总题数：** 4'), /总题数/);
    run('wrong-answer', replace('**正确答案：** B.', '**正确答案：** D.'), /Q1.*正确答案/);
    run('wrong-user', replace('**你的答案：** B.', '**你的答案：** C.'), /Q1.*你的答案/);
    run('wrong-option', replace('**A.** 选项甲', '**A.** 选项乙'), /Q1.*选项/);
    run('extra-heading', replace('## 1. 单选题', '## 0. 多选题\n## 1. 单选题'), /Q1/);
    run('swapped-stems', (test) => {
      const [first, second] = test.bank.questions.map((q) => q.stem);
      test.md = test.md.replace(first, 'TEMP').replace(second, first).replace('TEMP', second);
    }, /Q1.*题干/);
    ok('独立校验 Markdown 逐题镜像，拦截题干错位、选项和答案改写，允许代码内伪标题');

    run('missing-image', (test) => { test.image = null; }, /缺失|不存在/);
    run('fake-image', (test) => { test.image = Buffer.from('{"error":"not an image"}'); }, /图片/);
    run('truncated-image', (test) => { test.image = PNG_BYTES.subarray(0, 24); }, /图片/);
    run('non-image-path', ({ bank }) => { bank.questions[0].assets[0].local_path = path.basename(item.json); }, /图片/);
    run('missing-path', ({ bank }) => { bank.questions[0].assets[0].local_path = null; }, /local_path/);
    run('failed-image', ({ bank }) => { bank.questions[0].assets[0].status = 'http_403'; }, /status/);
    run('remote-image', ({ bank }) => { bank.questions[4].correct_answer += '![图](https://example.invalid/x.png)'; }, /图片/);
    run('undeclared-image', ({ bank }) => { bank.questions[0].stem += '<table><tr><td><img src="assets/missing.png"></td></tr></table>'; }, /图片/);
    run('bad-path', ({ bank }) => { bank.questions[0].assets[0].local_path = '../other/a.png'; }, /路径/);
    ok('独立校验共享图片、资源状态、内容签名、题库内路径及正文离线图片引用');

    const exam = (pagination) => ({ bank, report }) => {
      report.list_kind = bank.meta.diagnostics.paper_kind = 'exam';
      report.pagination = pagination;
    };
    const page = { expected_pages: 2, loaded_pages: [1], failed_pages: [{ page: 2, reason: '未加载' }], complete: false };
    const partial = run('partial-pages', exam(page));
    assert.match(partial.stderr, /分页.*不完整/);
    run('bad-complete', exam({ ...page, complete: true }), /pagination/);
    run('duplicate-page', exam({ ...page, loaded_pages: [1, 1] }), /pagination/);
    const limited = run('page-limit', exam({
      expected_pages: 55, loaded_pages: Array.from({ length: 50 }, (_, i) => i + 1),
      failed_pages: [], page_limit: 50, complete: false
    }));
    assert.match(limited.stderr, /分页.*不完整/);
    ok('独立校验分页记录，警示缺页与页数上限，拒绝重复页或错误的完整标志');
  } finally {
    env.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
};
