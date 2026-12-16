import { useState } from 'react'
import { Copy, Check } from 'lucide-react'

/** A code the participant copies into a survey; a click copies it. */
export default function ParticipantCode({ label, code }: { label: string; code: string }) {
  const [copied, setCopied] = useState(false)

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code)
    } catch {
      // Older browsers, or a page without clipboard permission
      const textarea = document.createElement('textarea')
      textarea.value = code
      document.body.appendChild(textarea)
      textarea.select()
      document.execCommand('copy')
      document.body.removeChild(textarea)
    }
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  return (
    <button
      type="button"
      onClick={copy}
      className="w-full bg-white/10 backdrop-blur-sm border border-white/20 rounded-xl px-6 py-4 cursor-pointer hover:bg-white/15 transition-colors group text-center"
    >
      <span className="block text-white/40 text-xs uppercase tracking-wider mb-2">{label}</span>
      <span className="flex items-center justify-center gap-3">
        <span className="text-white text-xl font-mono font-medium break-all">{code}</span>
        {copied ? (
          <Check className="w-5 h-5 text-green-400 flex-shrink-0" />
        ) : (
          <Copy className="w-5 h-5 text-white/40 group-hover:text-white/70 transition-colors flex-shrink-0" />
        )}
      </span>
      <span className="block text-white/40 text-xs mt-2">{copied ? 'Copied!' : 'Click to copy'}</span>
    </button>
  )
}
