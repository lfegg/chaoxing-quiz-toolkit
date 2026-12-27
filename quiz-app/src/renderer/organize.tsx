import { useState, type FormEvent } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { ArrowDown, ArrowUp, Pencil, Plus, Trash2 } from 'lucide-react'
import type { BankRecord, Category } from '../shared/types'
import { db, deleteBank, deleteCategory } from './db/database'
import { backupDialog } from './transfer'
import { confirmAction, IconButton, notify, report, show, titleOf } from './ui'
import { flush, openBank, useWorkspace } from './workspace'

const categories = () => db.categories.orderBy('sortOrder').toArray()

function CategoryEditor({ category, close }: { category?: Category; close: () => void }) {
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const name = String(data.get('name')).trim()
    const color = String(data.get('color'))
    if (!name) return setError('请输入分类名称')
    setSaving(true)
    try {
      await db.transaction('rw', db.categories, async () => {
        const all = await categories()
        if (all.some((c) => c.id !== category?.id && c.name === name))
          throw Error('已有同名分类，请换一个名称')
        if (category) {
          if (!(await db.categories.update(category.id, { name, color }))) throw Error('分类已被删除')
        } else {
          await db.categories.add({
            id: crypto.randomUUID(),
            name,
            color,
            collapsed: false,
            sortOrder: (all.at(-1)?.sortOrder ?? -1) + 1,
          })
        }
      })
      close()
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败，请重试')
      setSaving(false)
    }
  }
  return (
    <form className="stack" onSubmit={save}>
      <label>
        分类名称
        <input
          autoFocus
          required
          type="text"
          name="name"
          defaultValue={category?.name}
          placeholder="如 期末复习"
        />
      </label>
      <label className="row">
        标识颜色
        <input type="color" name="color" defaultValue={category?.color || '#585de6'} />
      </label>
      {error && (
        <p role="alert" className="warning">
          {error}
        </p>
      )}
      <div className="actions">
        <button type="button" className="btn" onClick={close}>
          取消
        </button>
        <button className="btn primary" disabled={saving}>
          {category ? '保存' : '新建'}
        </button>
      </div>
    </form>
  )
}

function editCategory(category?: Category) {
  return show(category ? '编辑分类' : '新建分类', (close) => (
    <CategoryEditor category={category} close={close} />
  ))
}

async function reorder(id: string, direction: -1 | 1) {
  await db.transaction('rw', db.categories, async () => {
    const all = await categories()
    const i = all.findIndex((c) => c.id === id)
    if (i < 0 || !all[i + direction]) return
    all.splice(i + direction, 0, all.splice(i, 1)[0])
    await db.categories.bulkPut(all.map((c, sortOrder) => ({ ...c, sortOrder })))
  })
}

// Only the instances named in the confirmation may be deleted. A concurrent import
// or move must not silently expand the deletion to a different set of banks.
async function remove(banks: BankRecord[], category?: Category) {
  await flush()
  const ids = banks.map((b) => b.id)
  const attempts = await db.attempts.where('bankId').anyOf(ids).count()
  const manual = await db.categories.get('manual')
  const choice = await show<string>(category ? '删除分类' : '删除题库', (close) => (
    <>
      <p className="explain">
        {category
          ? `「${category.name}」中有 ${banks.length} 份题库。`
          : `确定删除「${titleOf(banks[0])}」？`}
        {category && banks.length > 0 && `默认保留题库和学习记录，并移至「${manual?.name || '未分类'}」。`}
      </p>
      {banks.length > 0 && (
        <>
          {category && (
            <details>
              <summary>查看受影响的题库</summary>
              {banks.map((b) => (
                <p key={b.id}>{titleOf(b)}</p>
              ))}
            </details>
          )}
          <p className="muted">
            删除题库会同时删除 {banks.reduce((n, b) => n + b.questionCount, 0)}{' '}
            题的原卷、图片、草稿、笔记、收藏和 {attempts} 次作答记录。
          </p>
          <button className="link" onClick={() => close('backup')}>
            先备份学习数据
          </button>
        </>
      )}
      <div className="actions">
        <button className="btn" onClick={() => close()}>
          取消
        </button>
        {banks.length > 0 && (
          <button className="btn danger" onClick={() => close('delete')}>
            {category ? '连同题库删除' : '删除题库'}
          </button>
        )}
        {category && (
          <button className="btn primary" onClick={() => close('move')}>
            {banks.length ? '仅删除分类' : '删除分类'}
          </button>
        )}
      </div>
    </>
  ))
  if (!choice) return false
  if (choice === 'backup') {
    await backupDialog()
    return false
  }
  const destroy = choice === 'delete'
  if (
    destroy &&
    !(await confirmAction(
      '确认永久删除？',
      `将永久删除 ${banks.length} 份题库和相关学习记录，无法撤销。`,
      '永久删除',
      true,
    ))
  )
    return false
  await flush()
  await db.transaction('rw', db.tables, async () => {
    if (category) {
      const current = await db.banks.where('categoryId').equals(category.id).primaryKeys()
      const expected = new Set(ids)
      if (destroy && (current.length !== ids.length || current.some((id) => !expected.has(id)))) {
        throw Error('分类下的题库已变化，请重新确认')
      }
      await deleteCategory(category.id, destroy)
    } else {
      await deleteBank(ids[0])
    }
  })
  await openBank(undefined, true)
  return true
}

function Categories({ close }: { close: () => void }) {
  const all = useLiveQuery(categories) ?? []
  const banks = useLiveQuery(() => db.banks.toArray()) ?? []
  return (
    <div className="stack">
      {all.map((category, i) => {
        const items = banks.filter((b) => b.categoryId === category.id)
        return (
          <div className="row" key={category.id}>
            <span style={{ color: category.color }} aria-hidden>
              ●
            </span>
            <span className="mr-auto">
              {category.name} <small>{items.length}</small>
            </span>
            <IconButton
              title={`上移 ${category.name}`}
              disabled={!i}
              onClick={() => reorder(category.id, -1).catch(report)}
            >
              <ArrowUp />
            </IconButton>
            <IconButton
              title={`下移 ${category.name}`}
              disabled={i === all.length - 1}
              onClick={() => reorder(category.id, 1).catch(report)}
            >
              <ArrowDown />
            </IconButton>
            <IconButton title={`编辑 ${category.name}`} onClick={() => editCategory(category)}>
              <Pencil />
            </IconButton>
            <IconButton
              title={`删除 ${category.name}`}
              disabled={category.id === 'manual'}
              onClick={() => remove(items, category).catch(report)}
            >
              <Trash2 />
            </IconButton>
          </div>
        )
      })}
      <div className="actions">
        <button className="btn mr-auto" onClick={() => editCategory()}>
          <Plus />
          新建分类
        </button>
        <button className="btn primary" onClick={close}>
          完成
        </button>
      </div>
    </div>
  )
}

export async function manageCategories(): Promise<void> {
  await show('管理分类', (close) => <Categories close={close} />)
}

function BankEditor({ bank, close }: { bank: BankRecord; close: () => void }) {
  const all = useLiveQuery(categories)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const exam = useWorkspace((s) => s.session?.mode === 'exam' && s.session.status === 'active')
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const title = String(data.get('title')).trim()
    const tags = String(data.get('tags'))
      .split(/[,，;；、]/)
      .map((t) => t.trim())
      .filter(Boolean)
    const categoryId = String(data.get('categoryId'))
    setSaving(true)
    try {
      await db.transaction('rw', db.banks, db.categories, async () => {
        if (!(await db.categories.get(categoryId))) throw Error('分类已不存在，请重新选择')
        const saved = await db.banks.update(bank.id, {
          customTitle: title && title !== bank.title ? title : undefined,
          categoryId,
          tags: [...new Set(tags)],
          pinned: data.has('pinned'),
          favorite: data.has('favorite'),
          gradingOptions: { ignoreCase: data.has('ignoreCase'), ignoreSpaces: data.has('ignoreSpaces') },
          updatedAt: Date.now(),
        })
        if (!saved) throw Error('题库已不存在')
      })
      close()
      notify('题库设置已保存')
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败，请重试')
      setSaving(false)
    }
  }
  return (
    <form className="stack" onSubmit={save}>
      <label>
        题库名称
        <input type="text" name="title" defaultValue={titleOf(bank)} placeholder={bank.title} />
      </label>
      <small>
        {bank.courseTitle && bank.courseTitle + ' · '}
        {bank.sourceFileName} · {bank.questionCount} 题
      </small>
      {all && (
        <label>
          分类
          <select name="categoryId" defaultValue={bank.categoryId}>
            {all.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <label>
        标签
        <input type="text" name="tags" defaultValue={bank.tags.join('，')} placeholder="用逗号分隔多个标签" />
      </label>
      <div className="twos">
        <label>
          <input type="checkbox" name="pinned" defaultChecked={bank.pinned} />
          置顶题库
        </label>
        <label>
          <input type="checkbox" name="favorite" defaultChecked={bank.favorite} />
          收藏题库
        </label>
      </div>
      <h3>填空题判分</h3>
      <div className="twos">
        <label>
          <input type="checkbox" name="ignoreCase" defaultChecked={bank.gradingOptions.ignoreCase} />
          忽略大小写
        </label>
        <label>
          <input type="checkbox" name="ignoreSpaces" defaultChecked={bank.gradingOptions.ignoreSpaces} />
          忽略内部空白
        </label>
      </div>
      <small>从下一轮开始生效，当前练习和已有成绩保持不变。</small>
      {!exam && !!bank.warnings.length && (
        <details>
          <summary>题库警告 · {bank.warnings.length}</summary>
          {bank.warnings.map((warning, i) => (
            <p key={i} className="muted">
              {warning}
            </p>
          ))}
        </details>
      )}
      {!!bank.missingAssets.length && (
        <details>
          <summary>缺少 {bank.missingAssets.length} 张图片，可导入原 ZIP 补齐</summary>
          {bank.missingAssets.map((path) => (
            <p className="muted" key={path}>
              {path}
            </p>
          ))}
        </details>
      )}
      {error && (
        <p role="alert" className="warning">
          {error}
        </p>
      )}
      <div className="actions">
        <button
          type="button"
          className="text-danger mr-auto"
          disabled={saving}
          onClick={() =>
            remove([bank])
              .then((removed) => {
                if (removed) close()
              })
              .catch(report)
          }
        >
          删除题库
        </button>
        <button type="button" className="btn" onClick={close}>
          取消
        </button>
        <button className="btn primary" disabled={!all || saving}>
          保存设置
        </button>
      </div>
    </form>
  )
}

export async function manageBank(bank: BankRecord): Promise<void> {
  await show('题库设置', (close) => <BankEditor bank={bank} close={close} />)
}
