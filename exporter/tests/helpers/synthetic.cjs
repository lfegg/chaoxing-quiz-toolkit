'use strict';

/**
 * 纯合成的测试页面构造器。
 * 所有题干、选项、答案均为虚构占位文本（如“虚构题干甲”），不包含任何真实课程、用户或会话信息。
 * 用于公开开源仓库的自包含回归测试。
 */

function buildSyntheticWorkHtml(opts = {}) {
  const title = opts.title || '合成同步测试甲';
  const fullScore = opts.fullScore == null ? '100' : String(opts.fullScore);
  const includeMaxInLabel = opts.includeMaxInLabel !== false;
  const tag = (t, s) => includeMaxInLabel ? `(${t},${s} 分)` : `(${t})`;

  const q1 = `
    <div class="marBom60 questionLi" id="q1">
      <div class="aiArea"><div class="aiAreaContent">
        <h3 class="mark_name colorDeep">1. <span class="colorShallow">${tag('单选题', 20)}</span><span class="qtContent">虚构题干甲：一般性选择题内容( )</span></h3>
        <ul class="mark_letter colorDeep qtDetail"><li>A. 选项甲</li><li>B. 选项乙</li><li>C. 选项丙</li><li>D. 选项丁</li></ul>
        <div class="mark_answer"><div class="mark_key clearfix"><span class="colorDeep"><span class="stuAnswerContent">B</span></span> <span class="colorGreen"><span class="rightAnswerContent">B</span></span></div>
        <div class="analysisDiv"><div class="analysis"><i style="width:70px">答案解析</i><span class="qtAnalysis">合成解析内容甲</span></div></div>
        <div class="mark_score"><div class="mark_judge_name"><span class="marking_dui" aria-label="答案正确"></span></div><div class="totalScore fr"><i>20</i>分</div></div></div>
      </div></div>
    </div>`;

  const q2 = `
    <div class="marBom60 questionLi" id="q2">
      <div class="aiArea"><div class="aiAreaContent">
        <h3 class="mark_name colorDeep">2. <span class="colorShallow">${tag('判断题', 10)}</span><span class="qtContent">虚构判断题干乙</span></h3>
        <ul class="mark_letter colorDeep qtDetail"><li>A. 对</li><li>B. 错</li></ul>
        <div class="mark_answer"><div class="mark_key clearfix"><span class="colorDeep"><span class="stuAnswerContent">对</span></span> <span class="colorGreen"><span class="rightAnswerContent">错</span></span></div>
        <div class="analysisDiv"><div class="analysis"><i>答案解析</i><span class="qtAnalysis"></span></div></div>
        <div class="mark_score"><div class="mark_judge_name"><span class="marking_cuo" aria-label="答案错误"></span></div><div class="totalScore fr"><i>0</i>分</div></div></div>
      </div></div>
    </div>`;

  const q3 = `
    <div class="marBom60 questionLi" id="q3">
      <div class="aiArea"><div class="aiAreaContent">
        <h3 class="mark_name colorDeep">3. <span class="colorShallow">${tag('多选题', 10)}</span><span class="qtContent">虚构多选题干丙</span></h3>
        <ul class="mark_letter colorDeep qtDetail"><li>A. 甲</li><li>B. 乙</li><li>C. 丙</li><li>D. 丁</li></ul>
        <div class="mark_answer"><div class="mark_key clearfix"><span class="stuAnswerContent">A、C</span> <span class="rightAnswerContent">AC</span></div>
        <div class="mark_score"><div class="mark_judge_name"><span class="marking_dui"></span></div><div class="totalScore fr"><i>10</i>分</div></div></div>
      </div></div>
    </div>`;

  const q4 = `
    <div class="marBom60 questionLi" id="q4">
      <div class="aiArea"><div class="aiAreaContent">
        <h3 class="mark_name colorDeep">4. <span class="colorShallow">${tag('填空题', 20)}</span><span class="qtContent">第一空<span style="text-decoration: underline;">&nbsp;&nbsp;</span>第二空<span style="text-decoration-line: underline;">&nbsp;</span>第三空</span></h3>
        <div class="mark_answer"><dl class="mark_fill colorDeep"><dt>我的答案</dt><dd><span class="stuAnswerContent">(1) 答对甲</span><span class="marking_dui"></span></dd><dd><span class="stuAnswerContent">(2) 答错乙</span><span class="marking_cuo"></span></dd><dd><span class="stuAnswerContent">undefined</span></dd></dl>
        <dl class="mark_fill colorGreen"><dt>正确答案</dt><dd class="rightAnswerContent">(1) 答对甲;甲备选</dd><dd class="rightAnswerContent">(2) 答对乙</dd><dd class="rightAnswerContent">(3) 答对丙</dd></dl>
        <div class="mark_score"><div class="totalScore fr"><i>6.7</i>分</div></div></div>
      </div></div>
    </div>`;

  const q5 = `
    <div class="marBom60 questionLi" id="q5">
      <div class="aiArea"><div class="aiAreaContent">
        <h3 class="mark_name colorDeep">5. <span class="colorShallow">${tag('计算题', 40)}</span><span class="qtContent">虚构计算题干戊，求 $x$ 的公式图：<img class="ans-latex-moudle" data="${encodeURIComponent(JSON.stringify('x^2 + y_{1}'))}" src="https://p.ananas.chaoxing.com/star3/origin/fake-formula1.png"></span></h3>
        <div class="mark_answer"><div class="mark_key"><span class="stuAnswerContent">我的虚构计算过程</span></div>
        <div class="colorGreen"><div class="rightAnswerContent">参考计算过程：结果为 $x^2+y_1$</div></div>
        <div class="mark_score"><div class="mark_judge_name"></div><div class="totalScore fr"><i>35</i>分</div></div></div>
      </div></div>
    </div>`;

  return `<!doctype html><html><head><title>合成详情标题</title></head><body>
    <div id="fanyaMarking">
      <h2 class="mark_title">${title}</h2>
      <div class="infoHead">题量: 5 满分: ${fullScore}</div>
      <div class="mark_table padTop60">
        <div class="mark_item"><h2 class="type_tit">一. 测试题型（共5题）</h2>${q1}${q2}${q3}${q4}${q5}</div>
      </div>
    </div>
  </body></html>`;
}

function buildSyntheticExamDetailHtml() {
  const q1 = `
    <div class="marBom60 questionLi">
      <div class="aiArea"><div class="aiAreaContent">
        <h3 class="mark_name colorDeep">1. <span class="colorShallow">(单选题,2.5 分)</span><span class="qtContent">考试合成题干甲</span></h3>
        <ul class="mark_letter colorDeep qtDetail"><li>A. 甲一</li><li>B. 乙二</li><li>C. 丙三</li><li>D. 丁四</li></ul>
        <div class="mark_answer"><div class="mark_key"><span class="colorDeep"><span class="stuAnswerContent">B</span></span> <span class="colorGreen"><span class="rightAnswerContent">B</span></span></div>
        <div class="analysisDiv"><div class="analysis"><i style="width:70px">答案解析</i><span class="qtAnalysis">考试合成解析正文甲</span></div></div>
        <div class="mark_score"><div class="mark_judge_name"><span class="marking_dui"></span></div><div class="totalScore">2.5分</div></div></div>
      </div></div>
    </div>`;
  const q2 = `
    <div class="marBom60 questionLi">
      <div class="aiArea"><div class="aiAreaContent">
        <h3 class="mark_name colorDeep">2. <span class="colorShallow">(判断题, 2.5分)</span><span class="qtContent">考试合成判断题干（无图标，只看分数）</span></h3>
        <ul class="mark_letter colorDeep qtDetail"><li>A. 对</li><li>B. 错</li></ul>
        <div class="mark_answer"><div class="mark_key"><span class="colorDeep"><span class="stuAnswerContent">对</span></span> <span class="colorGreen"><span class="rightAnswerContent">错</span></span></div>
        <div class="analysisDiv"><div class="analysis"><i>答案解析</i><span class="qtAnalysis"></span></div></div>
        <div class="mark_score"><div class="totalScore">0分</div></div></div>
      </div></div>
    </div>`;
  const q3 = `
    <div class="marBom60 questionLi">
      <div class="aiArea"><div class="aiAreaContent">
        <h3 class="mark_name colorDeep">3. <span class="colorShallow">(填空题,5分)</span><span class="qtContent">括号填空( &nbsp; )与全角括号（　）</span></h3>
        <div class="mark_answer"><dl class="mark_fill colorDeep"><dt>我的答案</dt><dd><span class="stuAnswerContent">答甲</span><span class="marking_dui"></span></dd><dd><span class="stuAnswerContent">答乙</span><span class="marking_dui"></span></dd></dl><dl class="mark_fill colorGreen"><dt>正确答案</dt><dd class="rightAnswerContent">答甲</dd><dd class="rightAnswerContent">答乙</dd></dl>
        <div class="mark_score"><div class="totalScore">5分</div></div></div>
      </div></div>
    </div>`;
  const q4 = `
    <div class="marBom60 questionLi">
      <div class="aiArea"><div class="aiAreaContent">
        <h3 class="mark_name colorDeep">4. <span class="colorShallow">(填空题,5分)</span><span class="qtContent">未作答括号填空( )</span></h3>
        <div class="mark_answer"><dl class="mark_fill colorDeep"><dt>我的答案</dt></dl><dl class="mark_fill colorGreen"><dt>正确答案</dt><dd class="rightAnswerContent">标准答</dd></dl>
        <div class="mark_score"><div class="totalScore">0分</div></div></div>
      </div></div>
    </div>`;
  // 外层分组壳故意带上 .questionLi，验证 topLevelQuestionNodes 不会把内层 4 道真题过滤掉或只留外壳
  return `<!doctype html><html><head><title>查看详情</title></head><body><div id="fanyaMarking"><h2 class="mark_title">合成考试标题甲</h2><div class="infoHead">题量： 4 满分： 100.5 考试时间：01-01 08:00至01-01 09:00</div><div class="mark_table padTop60 questionLi"><div class="mark_item"><h2 class="type_tit">一. 合成题型（共4题，10分）</h2>${q1}${q2}${q3}${q4}</div></div></div></body></html>`;
}

function buildExamListHtml(nowPage, totalPages, items) {
  const lis = items.map((it) => `<li><div tabindex="0" role="option" onclick="${it.oc}"><div class="right-content"><p class="overHidden2">${it.title}</p><p class="status">${it.status}</p></div></div></li>`).join('');
  return `<!doctype html><html><head><title>考试列表</title></head><body><input type="hidden" id="courseId" value="990001"><input type="hidden" id="classId" value="990002"><input type="hidden" id="cpi" value="990003"><div class="bottomList"><ul>${lis}</ul></div><div id="page"></div><script>$("#page").paging({ nowPage : ${nowPage}, pageNum : ${totalPages}, buttonNum : 6, callback : function(num){ location.href='x&pageNum='+num; } });</script></body></html>`;
}

function buildWorkListHtml(items) {
  const lis = items.map((it, i) => `<li onclick="goTask('${1000 + i}','x')" data="${it.dataUrl}"><div class="right-content"><p class="overHidden2">${it.title}</p><p class="status">${it.status}</p></div></li>`).join('');
  return `<!doctype html><html><head><title>作业列表</title></head><body><ul>${lis}</ul></body></html>`;
}

module.exports = {
  buildSyntheticWorkHtml,
  buildSyntheticExamDetailHtml,
  buildExamListHtml,
  buildWorkListHtml
};
