import { useEffect, useRef, useState } from 'react'
import { useParams } from 'react-router-dom'
import { motion } from 'framer-motion'
import { AlertCircle, CheckCircle2, Eye, EyeOff, FileUp, KeyRound } from 'lucide-react'
import { apiClient } from '../services/ApiClient'
import { useAuthStore } from '../store/authStore'
import { OnboardingLayout, OnboardingCard, StellaBranding, GradientButton } from '../components/onboarding'
import type { SecretRequestFillReport, SecretRequestPage as PageView } from '../lib/api-types'

// The backend refuses larger files too; checking here saves the round trip.
const MAX_ENV_FILE_BYTES = 64 * 1024

const CLOSED: Record<Exclude<PageView['state'], 'pending'>, string> = {
  filled: 'This link has already been used.',
  used: 'This link has already been used.',
  expired: 'This link has expired.',
  cancelled: 'A newer link has replaced this one.',
}

/**
 * The page behind a secret request link (#1078). An assistant asked STELLA
 * over MCP for secrets; instead of the user typing them into the chat, it gave
 * them this link. ProtectedRoute has made sure they are signed in; the backend
 * shows the link only to its owner. Values go straight to STELLA, once.
 */
export default function SecretRequestPage() {
  const { token = '' } = useParams()
  const { user } = useAuthStore()
  const [page, setPage] = useState<PageView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [values, setValues] = useState<Record<string, string>>({})
  const [shown, setShown] = useState<Record<string, boolean>>({})
  const [envFile, setEnvFile] = useState<{ name: string; text: string } | null>(null)
  const [fileKey, setFileKey] = useState<string | undefined>(undefined)
  const [filePreview, setPreview] = useState<SecretRequestFillReport | null>(null)
  const [dragging, setDragging] = useState(false)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<SecretRequestFillReport | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)

  useEffect(() => {
    apiClient.getSecretRequest(token)
      .then(setPage)
      .catch(err => setError(err instanceof Error ? err.message : 'Could not load this link'))
  }, [token])

  // Ask the backend what the file would set: it parses .env files the same
  // way for this page and for curl uploads. Nothing is saved yet.
  useEffect(() => {
    if (!envFile) return
    apiClient.previewSecretRequest(token, { envFile: envFile.text, key: fileKey })
      .then(report => {
        setError(null)
        setPreview(report)
      })
      .catch(err => setError(err instanceof Error ? err.message : 'Could not read this file'))
  }, [token, envFile, fileKey])

  const readFile = async (file: File | undefined) => {
    if (!file) return
    if (file.size > MAX_ENV_FILE_BYTES) {
      setError(`${file.name} is larger than 64 KB`)
      return
    }
    setError(null)
    setFileKey(undefined)
    setPreview(null)
    setEnvFile({ name: file.name, text: await file.text() })
  }

  // A preview belongs to the file it was made for; none without a file.
  const preview = envFile ? filePreview : null
  const typed = Object.fromEntries(Object.entries(values).filter(([, v]) => v !== ''))
  const canSave = Object.keys(typed).length > 0 || (preview?.keysSet.length ?? 0) > 0

  const save = async () => {
    setBusy(true)
    setError(null)
    try {
      setDone(await apiClient.fillSecretRequest(token, {
        values: typed,
        ...(envFile ? { envFile: envFile.text, key: fileKey } : {}),
      }))
      // Drop the values from memory as soon as STELLA has them.
      setValues({})
      setEnvFile(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save. Ask the assistant for a new link.')
    } finally {
      setBusy(false)
    }
  }

  const isConnector = page?.kind === 'connector'
  // A connector file with several keys: let the user pick the token.
  const needsKeyChoice = isConnector && !!preview && preview.keysSet.length === 0 && preview.ignored.length > 1

  return (
    <OnboardingLayout>
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.6, ease: 'easeOut' }}
        className="w-full max-w-[520px]"
      >
        <StellaBranding size="sm" />

        <OnboardingCard contentClassName="p-8 sm:p-10">
          {!page && !error && (
            <p className="text-sm text-content-tertiary dark:text-content-inverse-tertiary">Loading…</p>
          )}

          {!page && error && <ErrorLine text={error} />}

          {page && done && (
            <div className="space-y-3">
              <div className="flex items-center gap-3">
                <CheckCircle2 className="w-8 h-8 text-green-600 dark:text-green-400" />
                <h2 className="text-xl font-light text-content dark:text-content-inverse">Saved in STELLA</h2>
              </div>
              <p className="text-sm text-content-secondary dark:text-content-inverse-secondary">
                Set: <span className="font-mono">{done.keysSet.join(', ')}</span>
              </p>
              {done.missing.length > 0 && (
                <p className="text-sm text-amber-700 dark:text-amber-400">
                  Still missing: <span className="font-mono">{done.missing.join(', ')}</span>. Ask the assistant for a
                  new link.
                </p>
              )}
              <p className="text-sm text-content-tertiary dark:text-content-inverse-tertiary">
                You can close this page and go back to your chat.
              </p>
            </div>
          )}

          {page && !done && page.state !== 'pending' && (
            <ErrorLine text={`${CLOSED[page.state]} Ask the assistant for a new link.`} />
          )}

          {page && !done && page.state === 'pending' && (
            <>
              <div className="flex items-center gap-3 mb-5">
                <KeyRound className="w-10 h-10 text-primary-500" />
                <div className="min-w-0">
                  <h2 className="text-xl font-light text-content dark:text-content-inverse">
                    {isConnector ? 'Enter the token' : 'Enter secrets'} for {page.targetName}
                  </h2>
                  <p className="text-xs text-content-tertiary dark:text-content-inverse-tertiary">
                    Signed in as {user?.email} · works once, until{' '}
                    {new Date(page.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </p>
                </div>
              </div>

              <p className="text-sm font-light text-content-secondary dark:text-content-inverse-secondary mb-5">
                An assistant asked for these. What you enter here goes straight to STELLA, encrypted, and never
                into the chat. Nobody, the assistant included, can read it back.
              </p>

              <div className="space-y-4 mb-5">
                {page.keys.map(key => (
                  <label key={key.name} className="block">
                    <span className="block text-sm font-medium text-content dark:text-content-inverse">
                      {key.label ?? key.name}
                      {key.label && <span className="ml-2 font-mono text-xs text-content-tertiary">{key.name}</span>}
                    </span>
                    {key.description && (
                      <span className="block text-xs text-content-tertiary dark:text-content-inverse-tertiary">
                        {key.description}
                      </span>
                    )}
                    <span className="mt-1.5 flex items-center gap-2">
                      <input
                        type={shown[key.name] ? 'text' : 'password'}
                        autoComplete="off"
                        spellCheck={false}
                        value={values[key.name] ?? ''}
                        placeholder={key.isSet ? 'Already set: leave empty to keep it' : ''}
                        onChange={e => setValues(v => ({ ...v, [key.name]: e.target.value }))}
                        className="flex-1 min-w-0 px-3 py-2 rounded-lg font-mono text-sm bg-surface-secondary dark:bg-surface-dark-tertiary text-content dark:text-content-inverse outline-none focus:ring-2 focus:ring-primary-500"
                      />
                      <button
                        type="button"
                        aria-label={shown[key.name] ? `Hide ${key.name}` : `Show ${key.name}`}
                        onClick={() => setShown(s => ({ ...s, [key.name]: !s[key.name] }))}
                        className="p-2 text-content-tertiary hover:text-content dark:hover:text-content-inverse"
                      >
                        {shown[key.name] ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </span>
                  </label>
                ))}
              </div>

              <div
                role="button"
                tabIndex={0}
                onClick={() => fileInput.current?.click()}
                onKeyDown={e => (e.key === 'Enter' || e.key === ' ') && fileInput.current?.click()}
                onDragOver={e => { e.preventDefault(); setDragging(true) }}
                onDragLeave={() => setDragging(false)}
                onDrop={e => { e.preventDefault(); setDragging(false); void readFile(e.dataTransfer.files[0]) }}
                className={`mb-4 p-4 rounded-xl border-2 border-dashed text-center cursor-pointer transition-colors ${
                  dragging
                    ? 'border-primary-500 bg-primary-50 dark:bg-primary-500/10'
                    : 'border-neutral-300 dark:border-neutral-600 hover:border-primary-400'
                }`}
              >
                <FileUp className="w-5 h-5 mx-auto mb-1 text-content-tertiary" />
                <span className="text-sm text-content-secondary dark:text-content-inverse-secondary">
                  {envFile ? envFile.name : 'Or drop a .env file here'}
                </span>
                <input
                  ref={fileInput}
                  type="file"
                  className="hidden"
                  onChange={e => { void readFile(e.target.files?.[0]); e.target.value = '' }}
                />
              </div>

              {preview && (
                <div className="mb-4 text-xs space-y-1 text-content-secondary dark:text-content-inverse-secondary">
                  {preview.keysSet.length > 0 && (
                    <p>From the file: <span className="font-mono">{preview.keysSet.join(', ')}</span></p>
                  )}
                  {preview.extra.length > 0 && (
                    <p className="text-amber-700 dark:text-amber-400">
                      Not asked for, but saved too as custom variables that reach the agent:{' '}
                      <span className="font-mono">{preview.extra.join(', ')}</span>. Use a file with only the keys
                      this link asks for if you don&apos;t want that.
                    </p>
                  )}
                  {preview.ignored.length > 0 && !needsKeyChoice && (
                    <p>Not used: <span className="font-mono">{preview.ignored.join(', ')}</span></p>
                  )}
                  {preview.missing.length > 0 && Object.keys(typed).length === 0 && (
                    <p className="text-amber-700 dark:text-amber-400">
                      Still missing: <span className="font-mono">{preview.missing.join(', ')}</span>
                    </p>
                  )}
                  {needsKeyChoice && (
                    <label className="flex items-center gap-2">
                      Which one is the token?
                      <select
                        value={fileKey ?? ''}
                        onChange={e => setFileKey(e.target.value || undefined)}
                        className="px-2 py-1 rounded bg-surface-secondary dark:bg-surface-dark-tertiary font-mono"
                      >
                        <option value="">Choose…</option>
                        {preview.ignored.map(k => <option key={k} value={k}>{k}</option>)}
                      </select>
                    </label>
                  )}
                  {preview.problems
                    .filter(p => !needsKeyChoice || !p.includes('name the one'))
                    .map(p => <p key={p} className="text-red-500">{p}</p>)}
                </div>
              )}

              {error && <div className="mb-4"><ErrorLine text={error} /></div>}

              <GradientButton
                type="button"
                fullWidth
                disabled={busy || !canSave}
                isLoading={busy}
                loadingText="Saving…"
                onClick={() => void save()}
              >
                Save in STELLA
              </GradientButton>
            </>
          )}
        </OnboardingCard>
      </motion.div>
    </OnboardingLayout>
  )
}

function ErrorLine({ text }: { text: string }) {
  return (
    <div className="flex items-start gap-3 text-sm text-red-500">
      <AlertCircle className="w-5 h-5 flex-shrink-0 mt-0.5" />
      <p>{text}</p>
    </div>
  )
}
