import { parseFiles } from '../shared/importer'
import type { Answer, QuestionType, VirtualFile } from '../shared/types'
import { db, importBundle } from './db/database'

const examples = '9e5f3ad8-72bc-4859-8a00-40795f436ac0'
function item(
  type: QuestionType,
  stem: string,
  correct_answer: Answer,
  choices: string[] = [],
  analysis: string | null = null,
  wrong?: Answer,
) {
  return {
    type,
    stem,
    correct_answer,
    options: choices.map((text, i) => ({ key: 'ABCD'[i], text })),
    user_answer:
      wrong ?? (Array.isArray(correct_answer) ? (type === 'fill' ? correct_answer.map(() => '') : []) : ''),
    score: wrong ? 0 : null,
    is_correct: wrong ? false : null,
    analysis,
    max_score: 5,
    assets: [],
  }
}
const single = (s: string, o: string[], a: string, why: string, wrong?: string) =>
  item('single', s, a, o, why, wrong)
const judge = (s: string, yes: boolean, why: string) =>
  item('judge', s, yes ? 'A' : 'B', ['正确', '错误'], why)
const fill = (s: string, ...a: string[]) => item('fill', s, a)
const short = (s: string, a: string) => item('short', s, a)
const banks = [
  {
    title: '数据结构与算法',
    questions: [
      single(
        '对下图所示的二叉树进行中序遍历，正确的访问序列是？\n\n![二叉树](assets/tree.png)',
        ['A → B → D → E → C → F', 'D → B → E → A → C → F', 'D → E → B → F → C → A', 'A → B → C → D → E → F'],
        'B',
        '中序遍历的顺序为 **左子树 → 根节点 → 右子树**。左子树得到 D、B、E，访问根节点 A，最后访问右子树 C、F。',
      ),
      single(
        '以下哪种数据结构遵循先进先出（FIFO）的原则？',
        ['栈', '队列', '二叉树', '堆'],
        'B',
        '队列在队尾插入，在队首移除。',
        'A',
      ),
      single(
        '在长度为 $n$ 的有序数组中进行二分查找，最坏时间复杂度是？',
        ['$O(1)$', '$O(n)$', '$O(\\log n)$', '$O(n^2)$'],
        'C',
        '每次比较至少将候选范围缩小约一半。',
      ),
      single(
        '一个具有 12 个节点的非空树有多少条边？',
        ['10', '11', '12', '13'],
        'B',
        '除根节点外，每个节点都有一条连向双亲的边。',
      ),
      single(
        '下列排序算法中，哪一种通常是不稳定排序？',
        ['直接插入排序', '归并排序', '冒泡排序', '堆排序'],
        'D',
        '堆顶和堆尾交换可能改变相等元素的相对次序。',
        'B',
      ),
      single(
        '用邻接表表示稀疏图，相比邻接矩阵通常能节省哪种资源？',
        ['存储空间', '顶点数量', '边的数量', '路径长度'],
        'A',
        '邻接表只存放实际存在的边。',
      ),
      single(
        '空栈依次执行 push(3)、push(7)、pop()，此时栈顶元素是？',
        ['7', '3', '10', '栈为空'],
        'B',
        '最后入栈的 7 被弹出。',
      ),
      single(
        '无权图中，从一个起点查找到其他顶点的最少边数，可以使用哪种算法？',
        ['深度优先搜索', '直接选择排序', '广度优先搜索', '二分查找'],
        'C',
        '广度优先搜索按距离分层访问。',
        'A',
      ),
      item(
        'multi',
        '下列哪些属于线性数据结构？',
        ['A', 'B', 'D'],
        ['队列', '顺序表', '树', '栈'],
        '线性结构的元素之间存在一对一的逻辑关系。',
      ),
      item(
        'multi',
        '以下哪些算法通常使用分治思想？',
        ['A', 'C'],
        ['快速排序', '冒泡排序', '归并排序', '直接插入排序'],
      ),
      item(
        'multi',
        '下列哪些操作可能导致栈中元素个数发生变化？',
        ['A', 'D'],
        ['入栈', '查看栈顶', '判断栈空', '出栈'],
      ),
      judge('二叉树中的每个节点都恰好有两个孩子。', false, '每个节点最多有两个孩子。'),
      judge('链表中逻辑相邻的节点，在内存中不一定相邻。', true, '链表通过指针或引用建立节点间的关系。'),
      judge('无向图全部顶点的度数之和等于边数的两倍。', true, '每条边贡献两个端点。'),
      judge(
        '哈希函数可以保证任意两个不同的键都映射到不同位置。',
        false,
        '将大键空间映射到小表时会出现冲突。',
      ),
      fill('栈遵循______原则，队列遵循______原则。', '后进先出;先进后出;LIFO', '先进先出;FIFO'),
      fill('高度为 3 的二叉树最多有______个节点（根节点高度为 1）。', '7'),
      fill('在完全无边的图中，每个顶点的度数为______。', '0'),
      short(
        '简述使用双向链表相对于单向链表的一个优点和一个代价。',
        '可以沿前驱指针反向遍历，但每个节点需要多存储一个指针。',
      ),
      short(
        '为什么递归函数通常需要设置终止条件？',
        '终止条件使递归在有限步后返回，避免无限递归导致调用栈耗尽。',
      ),
    ],
  },
  {
    title: '计算机网络',
    questions: [
      single(
        '在网络分层中，IP 协议位于哪一层？',
        ['应用层', '传输层', '网络层', '数据链路层'],
        'C',
        'IP 负责网络层寻址和分组转发。',
      ),
      single(
        '域名解析通常使用哪种协议？',
        ['DNS', 'FTP', 'SMTP', 'SSH'],
        'A',
        'DNS 将域名映射到相应的资源记录。',
        'D',
      ),
      judge('TCP 为应用提供可靠的有序字节流。', true, 'TCP 使用序号、确认和重传机制。'),
      judge('交换机与路由器的转发依据总是完全相同。', false, '二层交换机查看 MAC 地址，路由器查看 IP 地址。'),
      fill('IPv4 地址的长度为______位。', '32'),
      fill('一个字节包含______个二进制位。', '8'),
      item('multi', '以下哪些是传输层协议？', ['A', 'C'], ['TCP', 'HTTP', 'UDP', 'IP']),
      short('解释带宽与时延的区别。', '带宽描述单位时间能传输的数据量，时延描述数据到达目的地所需时间。'),
    ],
  },
  {
    title: '操作系统原理',
    questions: [
      single(
        '以下哪种调度算法为进程轮流分配固定时间片？',
        ['先来先服务', '时间片轮转', '短作业优先', '最高响应比优先'],
        'B',
        '时间片用完且尚未完成的进程重新进入就绪队列。',
      ),
      judge('运行中的进程可能因为等待 I/O 而阻塞。', true, '等待外部事件时进程可进入阻塞状态。'),
      fill('将虚拟地址转换为物理地址的内存管理单元，英文缩写是______。', 'MMU'),
      item('multi', '下列哪些属于进程的基本状态？', ['A', 'B', 'C'], ['就绪', '运行', '阻塞', '编译']),
      judge('同一进程的线程通常共享该进程的地址空间。', true, '每个线程仍有自己的寄存器上下文和栈。'),
      short('什么是临界区？', '进程或线程中访问共享资源、需要互斥执行的代码段。'),
    ],
  },
]

async function treeImage() {
  const canvas = document.createElement('canvas')
  canvas.width = 840
  canvas.height = 402
  const c = canvas.getContext('2d')!
  c.scale(3, 3)
  const points = [
    [140, 19],
    [76, 67],
    [204, 67],
    [36, 115],
    [116, 115],
    [244, 115],
  ]
  c.lineWidth = 2
  c.strokeStyle = '#7f8173'
  for (const [i, j] of [
    [0, 1],
    [0, 2],
    [1, 3],
    [1, 4],
    [2, 5],
  ]) {
    c.beginPath()
    c.moveTo(points[i][0], points[i][1])
    c.lineTo(points[j][0], points[j][1])
    c.stroke()
  }
  c.font = 'bold 15px Arial'
  c.textAlign = 'center'
  c.textBaseline = 'middle'
  points.forEach(([x, y], i) => {
    c.beginPath()
    c.arc(x, y, 16, 0, Math.PI * 2)
    c.fillStyle = i ? '#fffefa' : '#82ab29'
    c.fill()
    c.strokeStyle = '#5a6242'
    c.stroke()
    c.fillStyle = i ? '#272923' : '#fffefa'
    c.fillText('ABCDEF'[i], x, y + 1)
  })
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(Error('示例图片生成失败')))),
  )
}

export async function seedExamples() {
  if ((await db.settings.get('examples.v1')) || (await db.banks.count())) return
  const files: VirtualFile[] = banks.map(({ title, questions }) => ({
    sourceId: 'examples',
    relativePath: title + '.json',
    readBlob: async () =>
      new Blob([
        JSON.stringify({
          meta: {
            schema_version: '1.1.0',
            exporter_version: '2.2.2',
            chapter_title: title,
            course_title: '示例题库',
            total_questions: questions.length,
          },
          questions: questions.map((q, i) => ({ index: i + 1, ...q })),
        }),
      ]),
  }))
  files.push({ sourceId: 'examples', relativePath: 'assets/tree.png', readBlob: treeImage })
  const { bundles, errors } = await parseFiles(files)
  if (errors.length) throw Error(errors.join('\n'))
  await db.categories.put({
    id: examples,
    name: '示例题库',
    sortOrder: -1,
    collapsed: false,
    color: '#6c861f',
  })
  for (const [i, sample] of banks.entries()) {
    const bundle = bundles.find((b) => b.bank.title === sample.title)!
    Object.assign(bundle.bank, { categoryId: examples, sortOrder: i })
    await importBundle(bundle)
  }
  await db.settings.bulkPut([
    { key: 'examples.v1', value: 'yes' },
    { key: 'lastActiveBankId', value: bundles.find((b) => b.bank.title === banks[0].title)!.bank.id },
  ])
}
