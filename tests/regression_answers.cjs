'use strict';

module.exports = async function ({ createEnv, buildSyntheticWorkHtml, buildSyntheticExamDetailHtml, assert, assertDeep, ok }) {
  const env = createEnv({ url: 'https://example.invalid/offline' });
  const extract = async (edit, html = buildSyntheticWorkHtml()) => {
    const doc = new env.window.DOMParser().parseFromString(html, 'text/html');
    edit((s) => doc.querySelector(s), (s) => Array.from(doc.querySelectorAll(s)));
    const result = await env.api.extractDocumentBank(doc, { liveMode: false, courseTitle: '合成测试' });
    assert(result.validation.passed, result.validation.errors.join(' | '));
    return result.bank;
  };
  try {
    const gap = await extract(($, all) => {
      const rows = all('#q4 .stuAnswerContent');
      rows[1].closest('dd').remove();
      rows[2].textContent = '（3）答对丙';
    });
    assertDeep(gap.questions[3].user_answer, ['答对甲', '', '答对丙']);
    assert(gap.meta.warnings.some((w) => w.includes('第 2 空') && w.includes('未作答')));
    assert.strictEqual(gap.questions[3].is_correct, null);
    const reordered = await extract(($, all) => {
      const rows = all('#q4 .rightAnswerContent');
      rows[0].before(rows[2]);
    });
    assertDeep(reordered.questions[3].correct_answer, ['答对甲;甲备选', '答对乙', '答对丙']);
    const unnumbered = await extract(() => {}, buildSyntheticExamDetailHtml());
    assertDeep(unnumbered.questions[2].user_answer, ['答甲', '答乙']);
    assertDeep(unnumbered.questions[3].user_answer, ['']);
    const mixed = await extract(($, all) => {
      const rows = all('#q4 .stuAnswerContent');
      rows[1].textContent = '未带编号的乙';
      rows[2].textContent = '(3) 丙';
    });
    assertDeep(mixed.questions[3].user_answer, ['答对甲', '未带编号的乙', '丙']);
    ok('填空序号对齐，缺中间空、乱序、无序号、混合序号和整题未答均按原位置保留');

    for (const invalid of ['(0) 甲', '(2) 甲', '(4) 甲']) {
      await assert.rejects(extract(($) => { $('#q4 .stuAnswerContent').textContent = invalid; }), /Q4.*序号/);
      await assert.rejects(extract(($) => { $('#q4 .rightAnswerContent').textContent = invalid; }), /Q4.*序号/);
    }
    await assert.rejects(extract(($, all) => {
      const rows = all('#q4 .stuAnswerContent');
      rows[1].textContent = '未编号';
      rows[2].closest('dd').remove();
    }), /Q4.*序号/);
    ok('拒绝填空序号重复、越界和混合序号无法消歧的答案');

    const code = 'if x:\n    print(x)\n\n\n    return "__init__"';
    const rich = await extract(($) => {
      $('#q5 .qtContent').innerHTML = '<pre><code class="language-python">' + code + '</code></pre><span>__init__</span>';
      $('#q5 .rightAnswerContent').innerHTML = '<pre>' + code + '</pre>';
      $('#q1 .qtContent').textContent = 'a____b ( )';
      $('#q4 .qtContent').innerHTML = '<span>第一空____ 第二空（ ）</span> 第三空( ) <code>func() ______</code> $f() + x____y$';
    });
    assert(rich.questions[4].stem.includes(code));
    assert(rich.questions[4].correct_answer.includes(code));
    assert(!rich.questions[4].stem.includes('______init______'));
    assert.strictEqual(rich.questions[0].stem, 'a____b ( )');
    const stem = rich.questions[3].stem;
    assert(stem.includes('func() ______') && stem.includes('$f() + x____y$'));
    assert(stem.includes('第一空______ 第二空______ 第三空______'));
    assert(!rich.meta.warnings.some((w) => w.includes('占位空位数')));
    ok('空位归一仅用于填空题干的普通文本，保留代码缩进、空行、标识符与公式');

    const fill = await extract(($, all) => {
      const rows = all('#q4 .rightAnswerContent');
      rows[0].innerHTML = '(1) <p><b>user_id</b></p>';
      rows[1].innerHTML = '(2) <span>2*a  +  b;</span>';
      rows[2].innerHTML = '(3) <p>__init__</p>';
      $('#q4 .stuAnswerContent').textContent = '(1) user_id';
    });
    assertDeep(fill.questions[3].correct_answer, ['user_id', '2*a  +  b;', '__init__']);
    assert.strictEqual(fill.questions[3].user_answer[0], fill.questions[3].correct_answer[0]);
    const media = await extract(($, all) => {
      const rows = all('#q4 .rightAnswerContent');
      rows[0].innerHTML = '(1) <img src="https://example.invalid/test.png">';
      rows[1].innerHTML = '(2) ' + $('#q5 .qtContent img').outerHTML;
      rows[2].innerHTML = '(3) <pre>' + code + '</pre>';
    });
    assert(media.questions[3].correct_answer[0].includes('](assets/'));
    assert.strictEqual(media.questions[3].correct_answer[1], '$x^2 + y_{1}$');
    assert(media.questions[3].correct_answer[2].includes(code));
    ok('普通填空使用未转义的判分文本并保留内部空格，复杂答案保留图片、公式和代码');

    for (const selector of ['.rightAnswerContent', '.stuAnswerContent']) {
      for (const value of ['BD', 'B、D']) {
        await assert.rejects(extract(($) => { $('#q1 ' + selector).textContent = value; }), /Q1.*单选/);
      }
    }
    await assert.rejects(extract(($, all) => {
      all('#q1 li')[1].textContent = 'B. 选项甲';
      $('#q1 .rightAnswerContent').textContent = '选项甲';
    }), /Q1.*同名选项/);
    await assert.rejects(extract(($) => {
      $('#q2 li').textContent = 'A. 错误';
    }), /Q2.*判断题答案对应多个选项/);
    const inverted = await extract(($, all) => {
      $('#q2 .colorShallow').remove();
      const [first, second] = all('#q2 li');
      first.textContent = 'A. 错';
      second.textContent = 'B. 对';
      $('#q2 .rightAnswerContent').textContent = 'A';
    });
    assert.strictEqual(inverted.questions[1].type, 'judge');
    assert.strictEqual(inverted.questions[1].correct_answer, 'A');
    assert.strictEqual(inverted.questions[1].user_answer, 'B');
    ok('单选题多键答案明确拒绝，判断题可按反序选项识别并匹配原键');
  } finally {
    env.close();
  }
};
