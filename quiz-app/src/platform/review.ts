import { invoke, isTauri } from '@tauri-apps/api/core'

export type ReviewConfig = { endpoint: string; model: string; apiKey: string }
export function chatEndpoint(address: string) {
  let url: URL
  try {
    url = new URL(address.trim())
  } catch {
    throw Error('请输入完整的接口地址')
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))
    throw Error('只有本机服务可以使用 HTTP，其他地址请使用 HTTPS')
  if (url.hostname === '[::1]' && url.protocol === 'http:' && !isTauri())
    throw Error('网页版的本机接口请使用 localhost 或 127.0.0.1')
  if (url.username || url.password || /[?#]/.test(url.href))
    throw Error('接口地址不能包含账号、密钥、查询参数或片段')
  let path = url.pathname.replace(/\/+$/, '')
  if (!path) path = '/v1'
  if (!path.endsWith('/chat/completions')) path += '/chat/completions'
  url.pathname = path
  return url.href
}

export async function requestReview(config: ReviewConfig, prompt: string, signal: AbortSignal) {
  const endpoint = chatEndpoint(config.endpoint)
  const model = config.model.trim(),
    apiKey = config.apiKey.trim()
  if (!model || new TextEncoder().encode(model).length > 256) throw Error('请填写有效的模型名称')
  if (!/^[!-~]{0,4096}$/.test(apiKey)) throw Error('请检查密钥格式')
  signal.throwIfAborted()
  if (isTauri()) {
    return invoke<string>('review_questions', { endpoint, model, apiKey, prompt })
  }
  const abort = AbortSignal.any([signal, AbortSignal.timeout(90000)])
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal: abort,
      headers: {
        'Content-Type': 'application/json',
        ...(apiKey ? { Authorization: 'Bearer ' + apiKey } : {}),
      },
      body: JSON.stringify({ model, messages: [{ role: 'user', content: prompt }] }),
    })
    if (!response.ok || !response.body)
      throw Error('校验请求失败（HTTP ' + response.status + '），请检查地址、模型和密钥')
    const reader = response.body.getReader(),
      decoder = new TextDecoder()
    let text = '',
      size = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > 1024 * 1024) {
        await reader.cancel()
        throw Error('校验响应超过 1 MiB')
      }
      text += decoder.decode(value, { stream: true })
    }
    const choice = JSON.parse(text + decoder.decode())?.choices?.[0]
    if (
      typeof choice?.message?.content !== 'string' ||
      (choice.finish_reason !== undefined && choice.finish_reason !== 'stop')
    )
      throw Error('接口没有返回完整的校验结果')
    return choice.message.content as string
  } catch (e) {
    if (abort.aborted) throw Error('请求已停止或超时')
    if (e instanceof SyntaxError) throw Error('接口没有返回有效的 JSON')
    if (e instanceof TypeError) throw Error('无法连接模型。请确认服务允许浏览器跨域请求，或改用手动校验。')
    throw e
  }
}
