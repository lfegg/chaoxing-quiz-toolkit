import { isTauri } from '@tauri-apps/api/core'
import { openExternal as openDesktopLink } from '../platform/desktop'
import { memo, useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import Markdown from 'react-markdown'
import gfm from 'remark-gfm'
import math from 'remark-math'
import raw from 'rehype-raw'
import sanitize, { defaultSchema } from 'rehype-sanitize'
import katex from 'rehype-katex'
import { ImageOff } from 'lucide-react'
import { db } from '../db/database'
import { resolveImagePath } from '../core/importer'
import { confirmAction, report } from './ui'

const schema = {
  ...defaultSchema,
  tagNames: [
    ...(defaultSchema.tagNames || []).filter((t) => !['input', 'source', 'picture'].includes(t)),
    'sub',
    'sup',
    'mark',
  ],
  attributes: {
    ...defaultSchema.attributes,
    img: ['src', 'alt', 'title'],
    code: [['className', /^language-./, 'math-inline', 'math-display']],
    td: ['colSpan', 'rowSpan', 'align'],
    th: ['colSpan', 'rowSpan', 'align'],
  },
}
function LocalImage({ bankId, src, alt }: { bankId: string; src?: string; alt?: string }) {
  let path = ''
  try {
    path = resolveImagePath(src || '')
  } catch {
    /* blocked reference */
  }
  const image = useLiveQuery(() => (path ? db.assetBlobs.get([bankId, path]) : undefined), [bankId, path])
  const [url, setUrl] = useState('')
  const [broken, setBroken] = useState(false)
  useEffect(() => {
    if (!image) return
    const link = URL.createObjectURL(image.blob)
    setUrl(link)
    setBroken(false)
    return () => URL.revokeObjectURL(link)
  }, [image])
  if (!url || broken)
    return (
      <span className="image-missing">
        <ImageOff />
        {path || '图片不可用'} · 导入原 ZIP 补图
      </span>
    )
  return <img src={url} alt={alt || '题库图片'} onError={() => setBroken(true)} />
}
async function openExternal(href: string) {
  if (!/^https:\/\//i.test(href)) return
  const url = new URL(href)
  if (url.username || url.password) return
  if (isTauri()) await openDesktopLink(url.href)
  else if (await confirmAction('打开外部网站？', url.href, '继续访问'))
    window.open(url.href, '_blank', 'noopener,noreferrer')
}

function markdownText(value: string, fill: boolean) {
  // Leave fenced code, inline code, math and links intact when protecting literal identifiers.
  return value
    .split(/(```[\s\S]*?```|`[^`\n]+`|\$\$[\s\S]*?\$\$|\$[^$\n]+\$|!?\[[^\]]*\]\([^)]*\)|<[^>]+>)/g)
    .map((s, i) =>
      i % 2
        ? s
        : s
            .replace(/__([a-zA-Z][a-zA-Z0-9_]*)__/g, '\\_\\_$1\\_\\_')
            .replace(/(?<![a-zA-Z0-9_\\])_{4,}(?![a-zA-Z0-9_])/g, (match) =>
              fill ? '<mark>　　　　</mark>' : match,
            ),
    )
    .join('')
}
export const Rich = memo(function Rich({
  text,
  bankId,
  fill = false,
}: {
  text: string
  bankId: string
  fill?: boolean
}) {
  return (
    <div className="rich">
      <Markdown
        remarkPlugins={[gfm, math]}
        rehypePlugins={[
          raw,
          [sanitize, schema],
          [katex, { trust: false, maxExpand: 500, maxSize: 12, strict: 'ignore' }],
        ]}
        components={{
          img: ({ src, alt }) => (
            <LocalImage
              key={bankId + src}
              bankId={bankId}
              src={typeof src === 'string' ? src : ''}
              alt={alt}
            />
          ),
          a: ({ href, children }) =>
            href?.startsWith('https://') ? (
              <span
                role="link"
                className="external"
                tabIndex={0}
                onClick={(e) => {
                  e.stopPropagation()
                  void openExternal(href).catch(report)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.stopPropagation()
                    e.preventDefault()
                    void openExternal(href).catch(report)
                  }
                }}
              >
                {children}
              </span>
            ) : (
              <span>{children}</span>
            ),
        }}
      >
        {markdownText(text, fill)}
      </Markdown>
    </div>
  )
})
