import { useState } from 'react'
import { Archive, FileText, FileUp, FolderOpen, HardDriveDownload, Import } from 'lucide-react'
import { parseFiles } from '../core/importer'
import { createBackup, previewBackup, restoreBackup, type RestorePlan } from '../core/backup'
import { localDay } from '../core/learning'
import type { VirtualFile } from '../core/types'
import { db, importBundle, inspectBundle } from '../db/database'
import { platform } from '../platform/platform'
import { busy, confirmAction, notify, show, titleOf } from './ui'
import { flush, openBank, useWorkspace } from './workspace'
import { PwaBackupInfo } from './Pwa'

export async function importDialog() {
  const mobile = platform.isMobile
  const choice = await show<string>('导入题库', (close) => (
    <>
      <div className={mobile ? 'stack' : 'twos'}>
        <button className="tile" onClick={() => close('files')}>
          <FileUp />
          选择 JSON / ZIP<small>支持多选和整课批量包</small>
        </button>
        {!mobile && (
          <button className="tile" onClick={() => close('directory')}>
            <FolderOpen />
            选择文件夹<small>包含解压后的题库和图片</small>
          </button>
        )}
      </div>
      <button className="tile doc-entry" aria-label="文档转题库" onClick={() => close('document')}>
        <FileText />
        文档转题库
        <small>Word / PDF / 文本 · 导出 JSON 或 AI 校验后导入</small>
      </button>
      <p className="muted">
        {mobile
          ? '也可以导入 Word、PDF 等文档。支持题库格式 1.0.0 和 1.1.0。'
          : '也可以把题库包或单份文档直接拖入窗口。支持题库格式 1.0.0 和 1.1.0。'}
      </p>
      <button className="link" onClick={() => close('restore')}>
        从拾题备份恢复
      </button>
    </>
  ))
  if (choice === 'document') return openConverter()
  if (choice === 'restore') return restore()
  if (choice) await importFiles(platform.openFilesDialog(choice === 'files' ? 'files' : 'directory'))
}
async function openConverter(file?: File) {
  const { convertDocument } = await import('./DocumentConverter')
  await convertDocument(
    async (json) =>
      !!(await importFiles(
        Promise.resolve([
          { relativePath: json.name, sourceId: crypto.randomUUID(), readBlob: async () => json },
        ]),
      )),
    file,
  )
}

export async function importFiles(request: Promise<VirtualFile[]>): Promise<boolean | void> {
  const files = await request
  if (!files.length) return
  const docs = files.filter(
    (f) => !f.relativePath.includes('/') && /\.(docx?|pdf|txt|md)$/i.test(f.relativePath),
  )
  if (docs.length) {
    if (files.length !== 1) throw Error('请单独拖入一份文档转换，不要与其他文件混选')
    const doc = docs[0]
    return openConverter(new File([await doc.readBlob()], doc.relativePath))
  }
  await flush()
  const options = { scan: false, allowUnknown: false }
  while (true) {
    busy('正在检查题库和资源…')
    const { bundles, notices, errors, canScan, hasUnknown } = await parseFiles(files, options).finally(() =>
      busy(),
    )
    const seen = new Set<string>()
    const entries = await Promise.all(
      bundles.map(async (bundle) => {
        const b = bundle.bank
        const repeat = seen.has(b.contentHash)
        seen.add(b.contentHash)
        const matches = await inspectBundle(bundle)
        return { bundle, repeat, matches }
      }),
    )
    const plan = await show<string[]>('导入预览', (close) => (
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          const data = new FormData(e.currentTarget)
          close(entries.map((_, i) => String(data.get(String(i)))))
        }}
      >
        <strong>
          识别到 {entries.length} 份题库，共 {bundles.reduce((n, b) => n + b.bank.questionCount, 0)} 题
        </strong>
        {errors.map((e, i) => (
          <p key={i} className="warning">
            {e}
          </p>
        ))}
        {canScan && !options.scan && (
          <button type="button" className="btn" onClick={() => close(['scan'])}>
            忽略报告，扫描目录
          </button>
        )}
        {hasUnknown && !options.allowUnknown && (
          <button type="button" className="btn" onClick={() => close(['unknown'])}>
            将未识别题型按自评题导入
          </button>
        )}
        {!!notices.length && (
          <details open={notices.length <= 5}>
            <summary>导入提示 · {notices.length}</summary>
            {notices.map((n, i) => (
              <p className="muted" key={i}>
                {n}
              </p>
            ))}
          </details>
        )}
        {entries.map(({ bundle: { bank: b, questions }, matches, repeat }, i) => {
          const duplicate = matches.length > 0 || repeat
          return (
            <div key={i} className="record">
              <strong>{titleOf(b)}</strong>
              <select
                name={String(i)}
                defaultValue={duplicate ? 'skip' : 'add'}
                aria-label={'导入方式 ' + titleOf(b)}
              >
                {duplicate ? <option value="copy">另存副本</option> : <option value="add">新增题库</option>}
                {matches.map(
                  (m) =>
                    !!m.fillable && (
                      <option key={m.bank.id} value={m.bank.id}>
                        补齐 {m.fillable} 张图 · {titleOf(m.bank)}
                      </option>
                    ),
                )}
                <option value="skip">跳过</option>
              </select>
              <small>
                {b.questionCount} 题 · {questions.filter((q) => q.grading.kind === 'self').length} 道自评 ·
                缺图 {b.missingAssets.length} 张
              </small>
              {repeat && <small>同批次有相同内容</small>}
              {matches.map((m) => (
                <small key={m.bank.id}>
                  已有「{titleOf(m.bank)}」 · {m.reason}
                </small>
              ))}
              {!!b.warnings.length && (
                <details>
                  <summary>{b.warnings.length} 条警告</summary>
                  {b.warnings.map((t, j) => (
                    <p key={j}>{t}</p>
                  ))}
                </details>
              )}
            </div>
          )
        })}
        <div className="actions">
          <button type="button" className="btn" onClick={() => close()}>
            取消
          </button>
          <button className="btn primary" disabled={!entries.length}>
            确认导入
          </button>
        </div>
      </form>
    ))
    if (!plan) return
    if (plan[0] === 'scan') {
      options.scan = true
      continue
    }
    if (plan[0] === 'unknown') {
      options.allowUnknown = true
      continue
    }
    const log: string[] = []
    let first = '',
      failed = 0,
      saved = 0
    for (const [i, { bundle }] of entries.entries()) {
      const choice = plan[i]
      const name = titleOf(bundle.bank)
      if (choice === 'skip') {
        log.push('跳过 · ' + name)
        continue
      }
      busy(`正在导入 ${i + 1} / ${entries.length}…`)
      try {
        const b = await importBundle(bundle, choice === 'add' || choice === 'copy' ? choice : 'fill', choice)
        first ||= b.id
        log.push((choice === 'add' ? '新增' : choice === 'copy' ? '已另存' : '已补图') + ' · ' + name)
        saved++
      } catch (e) {
        log.push('失败 · ' + name + ' · ' + String(e))
        failed++
      }
    }
    busy()
    if (first && useWorkspace.getState().session?.bankId !== first) await openBank(first)
    if (failed || entries.length > 1)
      await show('导入结果', (close) => (
        <>
          <strong>
            已写入 {saved} 份，失败 {failed} 份，跳过 {entries.length - saved - failed} 份
          </strong>
          {log.map((l, i) => (
            <div key={i}>{l}</div>
          ))}
          <button className="btn primary" onClick={() => close()}>
            完成
          </button>
        </>
      ))
    else notify(log[0])
    return saved > 0
  }
}

async function exportData(full: boolean) {
  await flush()
  busy('正在创建本地备份…')
  try {
    const blob = await createBackup(full)
    const result = await platform.saveBlobToUser(
      blob,
      '拾题-' + (full ? '完整备份' : '学习进度') + '-' + localDay() + (full ? '.zip' : '.json'),
    )
    if (result !== 'cancelled')
      notify(
        result === 'saved'
          ? '备份已保存'
          : result === 'shared'
            ? '已打开系统分享面板'
            : '已请求下载，请检查浏览器下载记录',
      )
  } finally {
    busy()
  }
}
function Restore({ plan, close }: { plan: RestorePlan; close: (value?: Record<string, string>) => void }) {
  const [choices, set] = useState<Record<string, string>>(() =>
    Object.fromEntries(plan.entries.map((e) => [e.id, e.action])),
  )
  const all = Object.values<string>(choices)
  const copy = all.filter((a) => a === 'copy').length,
    skip = all.filter((a) => a === 'skip').length
  return (
    <>
      <p className="muted">默认保留已有进度。替换会覆盖所选题库的笔记、收藏、历史和草稿。</p>
      {plan.entries.map((e) => (
        <div className="record" key={e.id}>
          <strong>{e.title}</strong>
          <select
            aria-label={'恢复方式 ' + e.title}
            value={choices[e.id]}
            onChange={(event) => set({ ...choices, [e.id]: event.target.value })}
          >
            <option value="skip">跳过</option>
            {plan.full && <option value="copy">新增独立副本</option>}
            {e.targets.map((t) => (
              <option key={t.id} value={t.id}>
                替换 {t.title} · {t.id.slice(0, 6)}
              </option>
            ))}
          </select>
          <small>
            {e.questions} 题 · {e.attempts} 次作答 · {e.reason}
          </small>
        </div>
      ))}
      <p>
        新增 {copy} 份，跳过 {skip} 份，替换 {all.length - copy - skip} 份
      </p>
      <div className="actions">
        <button className="btn" onClick={() => close()}>
          取消
        </button>
        <button className="btn primary" disabled={skip === all.length} onClick={() => close(choices)}>
          确认恢复
        </button>
      </div>
    </>
  )
}
async function restore() {
  await flush()
  const [file] = await platform.openFilesDialog('backup')
  if (!file) return
  busy('正在核验备份…')
  const plan = await file
    .readBlob()
    .then(previewBackup)
    .finally(() => busy())
  const choices = await show<Record<string, string>>('恢复备份', (close) => (
    <Restore plan={plan} close={close} />
  ))
  if (!choices) return
  if (
    Object.values(choices).some((v) => v !== 'copy' && v !== 'skip') &&
    !(await confirmAction(
      '覆盖本机学习记录？',
      '确认后将无法撤销，建议先保存一份现有数据的完整备份。',
      '替换并恢复',
      true,
    ))
  )
    return
  busy('正在恢复…')
  const result = await restoreBackup(plan, choices).finally(() => busy())
  await openBank(undefined, true)
  notify(`已新增 ${result.added} 份，替换 ${result.replaced} 份，跳过 ${result.skipped} 份`)
}
export async function backupDialog() {
  const action = await show<string>('备份与恢复', (close) => (
    <>
      <p className="explain">
        数据仅保存在当前{platform.kind === 'web' ? '浏览器的这个站点' : '桌面应用'}
        。清理数据或更换设备前，请先保存备份。
      </p>
      <PwaBackupInfo />
      <div className="twos">
        <button className="tile" onClick={() => close('full')}>
          <Archive />
          完整备份 ZIP<small>含原始题库、图片和进度</small>
        </button>
        <button className="tile" onClick={() => close('progress')}>
          <HardDriveDownload />
          学习进度 JSON<small>恢复前需导入对应题库</small>
        </button>
      </div>
      <small>备份含作答、成绩和笔记，完整包可能含个人链接参数，请妥善保管。</small>
      <button className="btn" onClick={() => close('restore')}>
        <Import />
        从备份恢复
      </button>
      <button className="text-danger" onClick={() => close('clear')}>
        清空本地数据
      </button>
    </>
  ))
  if (!action) return
  if (action === 'restore') return restore()
  if (action === 'clear') {
    const n = await db.banks.count()
    if (
      (await confirmAction(
        '清空本机数据？',
        `将清空 ${n} 份题库、分类、原卷、图片和全部学习记录。请先通过备份与恢复保存完整 ZIP。`,
        '继续',
        true,
      )) &&
      (await confirmAction('最后确认', '删除后无法找回，设备上已下载的备份不会被删除。', '永久清空', true))
    ) {
      await flush()
      await db.transaction('rw', db.tables, async () => {
        for (const t of db.tables) await t.clear()
        await db.settings.put({ key: 'examples.v1', value: 'yes' })
      })
      location.reload()
    }
  } else await exportData(action === 'full')
}
