import { describe, expect, it } from 'vitest'
import { parseDocument } from '../../src/core/documentParser'

describe('文档分题与答案归属', () => {
  it('识别同行和跨行选项、全角字母、大于 D 的选项及解析', () => {
    const { questions, warnings } = parseDocument(`第一章 基础
一、多项选择题
１．请选择（  ）。
Ａ．第一项 B、第二项
续行
C.甲D.乙 E.丙 F.丁 G.戊
【正确答案】a、 E，Ｇ
【解析】第一段
第二段`)
    expect(warnings).toEqual([])
    expect(questions).toHaveLength(1)
    expect(questions[0]).toMatchObject({
      number: '1',
      type: 'multi',
      answer: 'AEG',
      analysis: '第一段\n第二段',
      warnings: [],
    })
    expect(questions[0].options.map((o) => o.key)).toEqual([...'ABCDEFG'])
    expect(questions[0].options[1].text).toBe('第二项\n续行')
    expect(questions[0].raw).toContain('Ａ．第一项')
  })

  it('提取题干括号答案，保留其他括号、年份和小数', () => {
    const { questions } = parseDocument(`1、关于 2024 年（B）的题
3.14 是圆周率的近似值
（A）甲 （B）乙
第2题【判断题】语句成立吗？（×）
3. 【简答题】描述 X（变量）
参考答案：示例
分两行`)
    expect(questions.map((q) => q.answer)).toEqual(['B', 'B', '示例\n分两行'])
    expect(questions[0].stem).toContain('3.14')
    expect(questions[0].stem).not.toContain('B')
    expect(questions[1].options.map((o) => o.text)).toEqual(['正确', '错误'])
    expect(questions[2].stem).toContain('（变量）')
  })

  it('判断题按真实选项顺序匹配，填空题按明确空数拆分', () => {
    const { questions } = parseDocument(`一、判断题
（1）下列说法正确。
A.错误 B.正确
答案：对
二、填空题
1. ____和____
答案：队列；栈`)
    expect(questions.map((q) => q.answer)).toEqual(['B', '队列|栈'])
  })

  it('文末缺失的答案不顺移，跨题型重号由标题消歧', () => {
    const { questions } = parseDocument(`一、单项选择题
1. 甲 A.一 B.二
2. 乙 A.一 B.二
3. 丙 A.一 B.二
二、多项选择题
1. 丁 A.一 B.二 C.三
参考答案
一、单选题
1.B 3.A
二、多选题
1.AC`)
    expect(questions.map((q) => q.answer)).toEqual(['B', '', 'A', 'AC'])
    expect(questions.map((q) => q.type)).toEqual(['single', 'single', 'single', 'multi'])
  })

  it('同号题缺乏明确章节或存在冲突时禁止自动匹配', () => {
    const { questions, warnings } = parseDocument(`第一章
1. 甲 A.一 B.二
第二章
1. 乙 A.一 B.二
2. 丙 A.一 B.二 答案：B
参考答案
1.A 2.A 3.B`)
    expect(questions.map((q) => q.answer)).toEqual(['', '', ''])
    expect(warnings.length).toBeGreaterThan(0)
    expect(questions[2].warnings.length).toBeGreaterThan(0)
    expect(questions[2].raw).toContain('2.A')
  })

  it('只在题号区间长度和单选答案数量一致时分配连续答案', () => {
    const input = '单选题\n1. 甲 A.一 B.二\n2. 乙 A.一 B.二\n参考答案\n1-2 '
    expect(parseDocument(input + 'BA').questions.map((q) => q.answer)).toEqual(['B', 'A'])
    expect(parseDocument(input + 'B').questions.map((q) => q.answer)).toEqual(['', ''])
    expect(parseDocument(input.replace('单选', '多选') + 'BA').questions.map((q) => q.answer)).toEqual([
      '',
      '',
    ])
  })

  it('不从多处括号猜答案，提示重复选项和未匹配的文末内容', () => {
    const { questions, warnings } = parseDocument(
      '1. 请选择（A）或（B）中的一个\nA. 一 A. 二 B. 三\n参考答案\nABCD',
    )
    expect(questions[0].answer).toBe('')
    expect(questions[0].warnings.length).toBeGreaterThan(0)
    expect(warnings.length).toBeGreaterThan(0)
  })

  it('分章集中答案不会跨章覆盖，不会把其他题答案抄进本题原文', () => {
    const source =
      '第一章 内容\n1. 甲 A.一 B.二\n2. 乙 A.一 B.二\n第二章 内容\n1. 丙 A.一 B.二\n参考答案\n第一章\n1.A 2.B\n第二章\n1.B'
    const { questions } = parseDocument(source)
    expect(questions.map((q) => q.answer)).toEqual(['A', 'B', 'B'])
    expect(questions[0].raw).toContain('1.A')
    expect(questions[0].raw).not.toContain('2.B')
    expect(
      parseDocument(
        '第一章\n1. 甲 A.一 B.二\n参考答案\n1.B\n第二章\n1. 乙 A.一 B.二\n参考答案\n1.A',
      ).questions.map((q) => q.answer),
    ).toEqual(['B', 'A'])
  })
  it('表格式答案只按标注的题号匹配，题号和答案数量不符则整行拒绝', () => {
    const input = '第一章\n单选题\n1. 甲 A.一 B.二\n2. 乙 A.一 B.二\n参考答案\n单选题\n题号\t2\t1\n答案\t'
    expect(parseDocument(input + 'A\tB').questions.map((q) => q.answer)).toEqual(['B', 'A'])
    expect(parseDocument(input + 'B').questions.map((q) => q.answer)).toEqual(['', ''])
  })
  it('保留数值型参考答案和文末答案的解析', () => {
    const { questions } = parseDocument(
      '1.【填空题】圆周率的近似值为____。\n答案：3.14\n2. 甲 A.一 B.二\n参考答案及解析\n2.A 解析：示例',
    )
    expect(questions.map((q) => q.answer)).toEqual(['3.14', 'A'])
    expect(questions[1].analysis).toBe('示例')
  })

  it('保留题干中的英文缩写，不把文末小数误识别为其他题号', () => {
    const { questions } = parseDocument(
      '1. 中央处理器（CPU）指（A）。\nA.甲 B.乙\n2. 【填空题】Pi 为____\n3. 丙 A.甲 B.乙\n参考答案\n2. 3.14\n3.A',
    )
    expect(questions[0].stem).toContain('CPU')
    expect(questions.map((q) => q.answer)).toEqual(['A', '3.14', 'A'])
  })
  it('摘要型题目答案可以同一行区分题型', () => {
    const input =
      '第一章\n单选题\n1. 甲 A.一 B.二\n多选题\n1. 乙 A.一 B.二\n参考答案\n单选题：1.A\n多选题：1.AB'
    expect(parseDocument(input).questions.map((q) => q.answer)).toEqual(['A', 'AB'])
  })

  it('独占一行的答案标签和带单位数值不会截断余下题目', () => {
    const { questions } = parseDocument(
      '1. 甲 A.一 B.二\n答案：\nB\n2.乙 A.一 B.二\n答案：A\n填空题\n3. 距离为____\n答案：42 千米',
    )
    expect(questions.map((q) => q.answer)).toEqual(['B', 'A', '42 千米'])
  })
})
