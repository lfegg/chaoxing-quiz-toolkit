'use strict';

module.exports = async function ({
  createEnv, buildSyntheticWorkHtml, buildSyntheticExamDetailHtml, buildExamListHtml, buildWorkListHtml,
  mockResponse, PNG_BYTES, unzipStoreZip, assert, assertDeep, ok, sleep
}) {
  const origin = 'https://course.example.invalid';
  const url = origin + '/mooc-ans/mooc2/work/view?workId=990001';
  const work = buildSyntheticWorkHtml();
  const parse = (env, html) => new env.window.DOMParser().parseFromString(html, 'text/html');
  const extract = (env, html, opts) => env.api.extractDocumentBank(parse(env, html),
    { liveMode: false, courseTitle: '示例课', baseUrl: url, ...opts });

  {
    const html = work.replace('class="colorGreen"', 'class="colorGreen" hidden');
    const env = createEnv({url, html});
    try {
      await env.api.ready;
      const button = env.document.getElementById('cxq-main-btn');
      assert(button.disabled, '仅一题的答案祖先隐藏也不可导出');
      assert((await env.api.run()).error);
      assert.strictEqual(env.downloads.length, 0);
      await assert.rejects(extract(env, html), /Q1|正确答案/);
      await assert.rejects(extract(env, work.replace('rightAnswerContent">B', 'rightAnswerContent"><span style="display:none">B</span>')), /Q1|正确答案/);
      env.document.querySelector('[hidden].colorGreen').hidden = false;
      await sleep(350);
      assert(!button.disabled, '祖先属性改变后自动重新允许导出');
      env.document.querySelector('#q1 .rightAnswerContent').firstChild.nodeValue = '';
      await sleep(350);
      assert(button.disabled, '清空文本后自动禁用');
      const hiddenExam = buildSyntheticExamDetailHtml().replace('class="colorGreen"', 'class="colorGreen" style="visibility:hidden"');
      const detail = await env.api.resolveExamPaperDetail({dataUrl:url}, {
        fetchImpl: async u => mockResponse(u, 'text/html', u.endsWith('/detail') ? hiddenExam : '<a href="/detail">查看试卷详情</a>')
      });
      assert(detail.skipped, '考试详情部分答案不可见应跳过');
    } finally { env.close(); }
    ok('单章、批量和考试详情逐题检查答案及祖先可见性，监听文本和属性变化');
  }

  {
    const env = createEnv({url, html:work});
    try {
      const html = work
        .replace('一般性选择题内容( )', '<table><tr><td colspan="2"><img data-src="/table.png" srcset="/other.png 2x"><img class="ans-latex-moudle" data="x" src="/formula.png"></td></tr></table>')
        .replace('mark_letter colorDeep qtDetail', 'mark_letter colorDeep')
        .replace('选项乙', '选项乙<img src="/option.png">')
        .replace('我的虚构计算过程', '我的过程<img src="/work.png">')
        .replace('参考计算过程：结果为 $x^2+y_1$', '<img src="/answer.png">');
      const r = await extract(env, html);
      assert(r.validation.passed, r.validation.errors.join(' | '));
      const [first,,,,last] = r.bank.questions;
      for (const value of [first.stem, first.options[1].text, last.user_answer, last.correct_answer]) {
        const path = value.match(/assets\/[a-z0-9_]+\.png/i)?.[0];
        assert(path && r.assetBlobs.has(path), '正文引用 ZIP 内的图片 ' + value);
      }
      assert(first.stem.includes('$x$') && !/srcset|data-src|formula.png/.test(first.stem));
      assert.strictEqual(r.assetBlobs.size, 4);
      const copy = JSON.parse(JSON.stringify(r.bank));
      copy.questions[4].correct_answer = '![x](https://img.invalid/missing.png)';
      assert(!env.api.validate(copy).passed, '不能用外链替代已声明的本地图片');
      copy.questions[4].correct_answer = '![x](assets/not-in-package.png)';
      assert(!env.api.validate(copy).passed, '不接受未登记的图片路径');
    } finally { env.close(); }
    ok('答案、作答、回退选项和复杂表格图片离线化，校验正文与附件映射');
  }

  {
    const env = createEnv({url, html:work});
    const html = work.replace('合成解析内容甲', '<img src="/photo.png">');
    try {
      const sharedNetworkCache = new Map();
      for (const type of ['application/json', 'image/png', 'application/octet-stream']) {
        env.setFetch(async u => mockResponse(u, type, '{"message":"not an image"}'));
        const r = await extract(env, html, {sharedNetworkCache});
        assert(!r.validation.passed && !r.assetBlobs.size, type);
        assert.strictEqual(sharedNetworkCache.size, 0, '失败不可污染同批次后续重试');
      }
      env.setFetch(async u => mockResponse(u, 'image/png', PNG_BYTES.subarray(0, -12)));
      const truncated = await extract(env, html, {sharedNetworkCache});
      assert(!truncated.validation.passed && truncated.assetBlobs.size === 0, 'PNG 文件缺少结束块');
      env.setFetch(async u => mockResponse(u, 'application/octet-stream', PNG_BYTES));
      const good = await extract(env, html, {sharedNetworkCache});
      assert(good.validation.passed && good.assetBlobs.size === 1);
    } finally { env.close(); }
    ok('识别 JSON、伪 PNG、二进制响应和真实图片，失败缓存可恢复');
  }

  {
    const list = buildWorkListHtml([
      {title:'图片', status:'已完成', dataUrl:'/mooc-ans/mooc2/work/view?workId=990001&enc=FAKE_VIEW'},
      {title:'登录页', status:'已完成', dataUrl:url+'&enc=FAKE_ERROR'},
      {title:'资源失败', status:'已完成', dataUrl:url+'&enc=FAKE_ASSET'}
    ]);
    const env = createEnv({url:origin+'/mooc2/work/list?enc=FAKE_LIST', html:list});
    try {
      await env.api.ready;
      const seen = [];
      env.setFetch(async u => {
        seen.push(u);
        if (u.includes('FAKE_ERROR')) return mockResponse(u, 'text/html', '<p>请登录</p>');
        if (u.includes('FAKE_IMAGE')) return mockResponse(u, 'image/png', PNG_BYTES);
        if (u.includes('FAKE_BAD')) throw new Error('资源失败 ' + u);
        const image = u.includes('FAKE_ASSET') ? 'FAKE_BAD' : 'FAKE_IMAGE';
        return mockResponse(u, 'text/html', work.replace('合成解析内容甲',
          '<a href="/example?x=1&enc=FAKE_LINK">链接</a><img src="/synthetic.png?stuenc=' + image + '">'));
      });
      const r = await env.api.batchExportReviewed({courseTitle:'演示', redactTokens:true});
      assert.strictEqual(r.report.summary.exported, 1);
      assert.strictEqual(r.report.summary.failed, 2);
      assert(seen.includes(url+'&enc=FAKE_VIEW'), '相对作业链接解析且请求参数完整');
      assert(seen.some(u=>u.includes('FAKE_IMAGE')), '图片请求不脱敏');
      for (const [file, data] of unzipStoreZip(new Uint8Array(await r.zipBlob.arrayBuffer()))) {
        if (/\.(md|json)$/.test(file)) assert(!data.toString('utf8').includes('FAKE_'), '脱敏遗漏 ' + file);
      }
      assert(r.report.items[1].final_url.includes('REDACTED'));
      const single = await extract(env, work.replace('合成解析内容甲','<img src="/x.png?stuenc=FAKE_IMAGE">'), {redactTokens:true});
      assert(!JSON.stringify(single.bank).includes('FAKE_') && !single.markdown.includes('FAKE_'));
    } finally { env.close(); }
    ok('相对链接解析及正常、异常、资源下载失败路径的脱敏，遍历整包文本验证');
  }

  {
    const page = (p, total) => buildExamListHtml(p, total,
      [{oc:"viewExamAnswer('" + (9000+p) + "','1001')", title:'示例考试'+p, status:'已完成'}]);
    const env = createEnv({url:origin+'/exam-ans/mooc2/exam/exam-list?pageNum=1', html:page(1,5)});
    try {
      await env.api.ready;
      const r = await env.api.batchExportReviewed({
        courseTitle:'示例课', listThrottleMs:0,
        fetchPageHtml: async p => {
          if (p===5) throw new Error('模拟网络失败');
          return [null, page(1,5), '<html>请登录</html>', page(1,5), '<body>错误提示</body>'][p];
        },
        fetchImpl: async u => mockResponse(u, 'text/html', u.endsWith('/detail') ?
          buildSyntheticExamDetailHtml() : '<a href="/detail">查看试卷详情</a>')
      });
      assert.strictEqual(r.report.summary.exported, 1);
      assert.strictEqual(r.report.pagination.complete, false);
      assertDeep(r.report.pagination.loaded_pages, [1]);
      assertDeep(r.report.pagination.failed_pages.map(x=>x.page), [2,3,4,5]);
      assert(env.document.querySelector('.cxq-modal-title').textContent.includes('部分完成'));
      assert(env.document.querySelector('.cxq-modal').textContent.includes('第 2 页'));
      let pages = 0;
      const many = await env.api.collectExamAssignments(parse(env, page(1,51)), {
        throttleMs:0, fetchPageHtml: async p => { pages++; return page(p,51); }
      });
      assert.strictEqual(pages, 50);
      assert.strictEqual(many.pagination.expected_pages, 51);
      assert.strictEqual(many.pagination.page_limit, 50);
      assert.strictEqual(many.pagination.complete, false);
      const allFailed = await env.api.batchExportReviewed({
        courseTitle:'示例课', listThrottleMs:0, fetchPageHtml: async () => '<p>请登录</p>'
      });
      assert(allFailed.error && allFailed.pagination.failed_pages.length === 5);
      assert.strictEqual(env.downloads.length, 1, '整批列表都异常时不生成空题库');
    } finally { env.close(); }
    ok('分页缺失、重复首页、登录页和网络异常可定位，超过 50 页明确报告截断');
  }

  {
    const env = createEnv({url, html:work});
    try {
      const {bank} = await extract(env, work);
      for (const edit of [
        b => { b.meta.schema_version = '99.9.9'; },
        b => { b.questions[0].stem = '无效字符' + String.fromCharCode(0xd800); },
        b => { b.questions[0].options = null; },
        b => { b.questions[0].options[1] = null; },
        b => { b.questions[0].assets = {}; },
        b => { b.questions[2].user_answer = ['A', 'A']; },
        b => { b.questions[2].user_answer = ['C']; },
        b => { b.questions[3].user_answer = ['少两空']; }
      ]) {
        const b = JSON.parse(JSON.stringify(bank));
        edit(b);
        assert.strictEqual(env.api.validate(b).passed, false, edit.toString());
      }
    } finally { env.close(); }
    ok('内置校验拒绝未知版本、异常选项与附件、多选对错矛盾及填空错位');
  }

  {
    const env = createEnv({ url, html:work });
    try {
      let requests = 0;
      const result = await env.api.resolveExamPaperDetail({dataUrl:url}, {
        fetchImpl: async u => {
          requests++;
          return mockResponse(u, 'text/html', '<div hidden><a href="/detail">查看试卷详情</a></div>');
        }
      });
      assert(result.skipped);
      assert.strictEqual(requests, 1, '隐藏的查看试卷详情链接不发起第二跳');
    } finally { env.close(); }
    ok('考试结果页隐藏详情入口时直接跳过，无后续请求');
  }
};
