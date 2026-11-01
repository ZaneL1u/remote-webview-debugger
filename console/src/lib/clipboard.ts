import { toast } from 'sonner'

export async function copyText(text: string, label = '已复制到剪贴板') {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text)
    } else {
      // Fallback for plain-http deployments where the async clipboard API is unavailable.
      const ta = document.createElement('textarea')
      ta.value = text
      ta.setAttribute('readonly', '')
      ta.style.position = 'fixed'
      ta.style.opacity = '0'
      document.body.appendChild(ta)
      ta.select()
      const ok = document.execCommand('copy')
      ta.remove()
      if (!ok) throw new Error('copy failed')
    }
    toast.success(label)
    return true
  } catch {
    toast.error('复制失败，请手动选择文本复制')
    return false
  }
}
