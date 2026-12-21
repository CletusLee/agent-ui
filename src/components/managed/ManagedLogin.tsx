'use client'

import { useState, type FormEvent } from 'react'
import { Layers, RefreshCw } from 'lucide-react'
import { cpFetch, ManagedApiError, setCsrfToken, type LoginConfig } from './api'

type Props = {
  loginConfig: LoginConfig | null
  serviceUnavailable: boolean
  onRetryCheck: () => void
  onLoggedIn: () => void
}

export default function ManagedLogin({
  loginConfig,
  serviceUnavailable,
  onRetryCheck,
  onLoggedIn
}: Props) {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [retryAfter, setRetryAfter] = useState<number | null>(null)

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    setErrorMsg(null)
    setRetryAfter(null)
    setSubmitting(true)
    try {
      const res = await cpFetch<{ csrfToken?: string }>('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username: username.trim(), password })
      })
      if (res.csrfToken) setCsrfToken(res.csrfToken)
      setPassword('')
      onLoggedIn()
    } catch (err) {
      if (err instanceof ManagedApiError) {
        if (err.status === 429) {
          setRetryAfter(err.retryAfterSec ?? 60)
          setErrorMsg('Too many sign-in attempts. Try again later.')
        } else if (err.status === 503) {
          setErrorMsg('Authentication is temporarily unavailable. Try again later.')
        } else if (err.code === 'local_login_disabled') {
          setErrorMsg('Local sign-in is disabled. Use enterprise SSO.')
        } else {
          // MGD-04: Generic invalid credentials error (never reveals whether username exists).
          setErrorMsg('Invalid username or password. Try again.')
        }
      } else {
        setErrorMsg('Cannot reach the authentication service. Try again later.')
      }
    } finally {
      setSubmitting(false)
    }
  }

  const localEnabled = loginConfig ? loginConfig.localLoginEnabled : true

  return (
    <main className="flex min-h-screen items-center justify-center bg-[#f5f7fa] p-4 text-[#172536]">
      <section
        aria-labelledby="managed-login-title"
        className="w-full max-w-[440px] rounded-xl border border-[#dbe3ea] bg-white p-7 shadow-sm"
      >
        <div className="mb-4 flex h-10 w-10 items-center justify-center rounded-lg bg-[#edf2ff] text-[#224fc4]">
          <Layers size={20} aria-hidden="true" />
        </div>
        <p className="font-mono text-[11px] font-semibold uppercase tracking-wider text-[#224fc4]">
          Managed Control Plane
        </p>
        <h1 id="managed-login-title" className="mt-1 text-2xl font-bold tracking-tight">
          Sign in to your workspace
        </h1>
        <p className="mt-1 text-sm text-[#5a6d82]">
          Sign in to see your authorized AgentOS connections and management tools.
        </p>

        {serviceUnavailable ? (
          <div className="mt-5 space-y-4">
            <div role="alert" className="rounded-lg border border-[#ebb7b9] bg-[#fdeceb] p-3 text-sm text-[#8c2228]">
              Core services are unavailable. Management is locked until they recover.
            </div>
            <button
              type="button"
              onClick={onRetryCheck}
              className="inline-flex w-full items-center justify-center gap-2 rounded-md bg-[#224fc4] px-4 py-2 text-sm font-medium text-white hover:bg-[#1c41a8]"
            >
              <RefreshCw size={15} />
              Check service status again
            </button>
          </div>
        ) : localEnabled ? (
          <form onSubmit={handleSubmit} className="mt-5 space-y-4">
            <label className="block space-y-1 text-sm font-semibold">
              <span>Username</span>
              <input
                type="text"
                name="username"
                autoComplete="username"
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                className="h-10 w-full rounded-md border border-[#c7d3dd] bg-white px-3 text-sm font-normal text-[#172536] focus:border-[#224fc4] focus:outline-none"
                placeholder="Enter your username"
              />
            </label>
            <label className="block space-y-1 text-sm font-semibold">
              <span>Password</span>
              <input
                type="password"
                name="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="h-10 w-full rounded-md border border-[#c7d3dd] bg-white px-3 text-sm font-normal text-[#172536] focus:border-[#224fc4] focus:outline-none"
                placeholder="Enter your password"
              />
            </label>

            {errorMsg && (
              <div role="alert" className="rounded-lg border border-[#ebb7b9] bg-[#fdeceb] p-3 text-sm text-[#8c2228]">
                {errorMsg}
                {retryAfter ? `(retry in about ${retryAfter} seconds)` : ''}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="inline-flex h-10 w-full items-center justify-center rounded-md bg-[#224fc4] px-4 text-sm font-semibold text-white hover:bg-[#1c41a8] disabled:opacity-50"
            >
              {submitting ? 'Signing in…' : 'Sign in'}
            </button>
            <p className="text-xs text-[#5a6d82]">
              {loginConfig?.label ?? 'Local PostgreSQL authentication'} · Sessions are managed by the server.
            </p>
          </form>
        ) : (
          <div className="mt-5 space-y-4">
            <p className="text-sm text-[#36495e]">
              Your organization manages authentication. Local password sign-in is disabled.
            </p>
            {loginConfig?.ssoLoginUrl && (
              <a
                href={loginConfig.ssoLoginUrl}
                className="inline-flex h-10 w-full items-center justify-center rounded-md bg-[#224fc4] px-4 text-sm font-semibold text-white hover:bg-[#1c41a8]"
              >
                Sign in with SSO
              </a>
            )}
            <p className="text-xs text-[#5a6d82]">{loginConfig?.label}</p>
          </div>
        )}
      </section>
    </main>
  )
}
