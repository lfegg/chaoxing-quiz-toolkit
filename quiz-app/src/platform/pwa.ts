import { isTauri } from '@tauri-apps/api/core'

export type StorageInfo = { persistent: boolean | null; usage: number | null; quota: number | null }

export function isStandalone() {
  if (typeof window === 'undefined') return false
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  )
}

export async function storageInfo(): Promise<StorageInfo> {
  const info: StorageInfo = { persistent: null, usage: null, quota: null }
  try {
    if (navigator.storage?.persisted) info.persistent = await navigator.storage.persisted()
    if (navigator.storage?.estimate) {
      const estimate = await navigator.storage.estimate()
      info.usage = estimate.usage ?? null
      info.quota = estimate.quota ?? null
    }
  } catch {
    /* Storage API can be unavailable in private windows. */
  }
  return info
}

export async function requestPersistentStorage() {
  if (isTauri() || !navigator.storage?.persist) return false
  try {
    if (await navigator.storage.persisted?.()) return true
    return await navigator.storage.persist()
  } catch {
    return false
  }
}

export async function registerServiceWorker(onUpdateReady: () => void) {
  if (isTauri() || !('serviceWorker' in navigator)) return
  const registration = await navigator.serviceWorker.register(new URL('sw.js', document.baseURI), {
    scope: new URL('./', document.baseURI).pathname,
    updateViaCache: 'none',
  })
  let announced = false
  const announce = () => {
    if (announced || !navigator.serviceWorker.controller) return
    announced = true
    onUpdateReady()
  }
  if (registration.waiting) announce()
  registration.addEventListener('updatefound', () => {
    const worker = registration.installing
    worker?.addEventListener('statechange', () => {
      if (worker.state === 'installed' && registration.waiting) announce()
    })
  })
  // Look for a new deployment when the user comes back to the installed app.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void registration.update().catch(() => {})
  })
}

export async function applyServiceWorkerUpdate() {
  const registration = await navigator.serviceWorker.getRegistration()
  const waiting = registration?.waiting
  if (!waiting) {
    location.reload()
    return
  }
  let reloaded = false
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloaded) return
    reloaded = true
    location.reload()
  })
  waiting.postMessage('SKIP_WAITING')
}
