'use strict';

// 只使用虚构条目。模拟正常列表自带的验证码模板、真正的登录页和验证页。
module.exports = async function ({
  createEnv, buildExamListHtml, buildSyntheticExamDetailHtml, mockResponse, assert, assertDeep, ok, unzipStoreZip
}) {
  const url = 'https://example.invalid/exam-ans/mooc2/exam/exam-list?pageNum=1';
  const item = n => ({ oc: "viewExamAnswer('" + n + "','" + (990000 + n) + "')", title: '示例考试' + n, status: '已完成' });
  const template = '<div id="identifyCodeDiv" style="display: none">' +
    '<label>验证码：<input placeholder="输入验证码"></label><p>验证码不正确，请重新输入</p></div>' +
    '<script>const validationHint = "请登录后输入验证码";</script>';
  const withTemplate = html => html.replace('</body>', template + '</body>');
  const page = p => withTemplate(buildExamListHtml(p, 2, [
    item(p), { oc: "goTest('0')", title: '不可抓取' + p, status: '已完成' }
  ]));
  const env = createEnv({url, html:page(1)});
  try {
    await env.api.ready;
    // 走生产使用的 fetch 分支，不在 fetchPageHtml 注入点绕过最终 URL 检查。
    const pages = [];
    const hops = [];
    env.setFetch(async u => {
      const target = new URL(u);
      if (target.pathname.endsWith('/exam-list')) {
        const number = Number(target.searchParams.get('pageNum'));
        pages.push(number);
        return mockResponse(u, 'text/html', page(number));
      }
      hops.push(target.pathname);
      if (target.pathname.endsWith('/look')) {
        return mockResponse(u, 'text/html', '<body class="resultBody"><a href="/detail">查看试卷详情</a></body>');
      }
      assert.strictEqual(target.pathname, '/detail');
      return mockResponse(u, 'text/html', buildSyntheticExamDetailHtml());
    });
    const batch = await env.api.batchExportReviewed({courseTitle:'示例课', listThrottleMs:0});
    assert(!batch.error, batch.error);
    assertDeep(pages, [1, 2]);
    assert.strictEqual(hops.length, 4);
    assert.strictEqual(env.downloads.length, 1);
    const files = unzipStoreZip(await batch.zipBlob.arrayBuffer());
    const report = JSON.parse(files.get('batch_report.json'));
    assertDeep(report.pagination, {expected_pages:2, loaded_pages:[1,2], failed_pages:[], complete:true});
    assertDeep(report.items.map(row=>row.action), ['exported','skipped','exported','skipped']);
    for (const entry of report.items.filter(it => it.action === 'exported')) {
      assert(files.has(entry.markdown));
      assert.strictEqual(JSON.parse(files.get(entry.json)).questions.length, 4);
    }
    ok('考试两页均含隐藏验证码模板，默认请求、两跳、跳过作答入口和单 ZIP 导出正常');

    const parse = html => new env.window.DOMParser().parseFromString(html, 'text/html');
    const many = p => withTemplate(buildExamListHtml(p, 2, [
      ...Array.from({length:11}, (_, i) => item(100 * p + i)),
      {oc:"lookUpPaper('0')", title:'只看题' + p, status:'已过期'}
    ])).replace('示例考试', '安全验证和验证码专题')
      .replace('<body>', '<body><ul><li><div onclick="chooseFilter(1)">筛选</div></li></ul>');
    const list = await env.api.collectExamAssignments(parse(many(1)), {
      throttleMs:0, fetchPageHtml: async p => parse(many(p))
    });
    assert.strictEqual(list.length, 24);
    assert.strictEqual(list.filter(env.api.isReviewed).length, 22);
    assert.strictEqual(list.pagination.complete, true);
    for (const hidden of ['hidden', 'aria-hidden="true"', 'class="hide"', 'class="hidden"', 'style="visibility:hidden"']) {
      const variants = await env.api.collectExamAssignments(env.document, {
        throttleMs:0, fetchPageHtml: async p => page(p).replace('style="display: none"', hidden)
      });
      assert(variants.pagination.complete, hidden + ' 模板不应被误认为验证页');
    }
    ok('考试标题含验证关键词及页面模板文案时仍能解析两页、24 条合成数据');

    const challenge = '<form><label>安全验证：<input name="captcha" placeholder="输入验证码"></label></form>';
    for (const body of [
      '<title>用户登录</title><p>请登录</p>',
      '<div>请输入验证码</div>',
      '<form><input type="password"><button>登录</button></form>',
      page(2).replace('</body>', challenge + '</body>'),
      page(2).replace('</body>', '<p>请登录后继续</p></body>'),
      page(2).replace('style="display: none"', 'style="display: block"'),
      page(2).replace('<title>考试列表</title>', '<title>统一身份认证</title>'),
      page(2).replace('</body>', '<p>请<span>登录</span>后继续</p></body>')
    ]) {
      const mixed = await env.api.collectExamAssignments(env.document, {
        throttleMs:0, fetchPageHtml: async p => p === 1 ? page(1) : body
      });
      assertDeep(mixed.pagination.loaded_pages, [1]);
      assert.strictEqual(mixed.pagination.complete, false);
      assert.strictEqual(mixed.pagination.failed_pages[0].page, 2);
      assert.match(mixed.pagination.failed_pages[0].reason, /登录|验证/);
    }
    env.setFetch(async u => mockResponse('https://example.invalid/login', 'text/html', page(Number(new URL(u).searchParams.get('pageNum')))));
    const blocked = await env.api.batchExportReviewed({listThrottleMs:0});
    assert(blocked.error && blocked.pagination.failed_pages.length === 2);
    assert.strictEqual(env.downloads.length, 1, '重定向至登录页不应额外下载');
    const broken = await env.api.collectExamAssignments(env.document, {
      throttleMs:0, fetchPageHtml: async p => p === 1 ? page(1) : page(2).replace('class="status"', 'class="missing"')
    });
    assertDeep(broken.pagination.loaded_pages, [1]);
    assert.match(broken.pagination.failed_pages[0].reason, /条目结构/);
    ok('真实登录或验证提示、活动验证表单和认证跳转仍报告缺页，不把异常页当正常列表');
  } finally {
    env.close();
  }
};
