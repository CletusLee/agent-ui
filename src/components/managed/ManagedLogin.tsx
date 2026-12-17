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
          setErrorMsg('嘗試登入次數過多，請稍後再試。')
        } else if (err.status === 503) {
          setErrorMsg('核心認證服務暫時無法使用，請稍後重試。')
        } else if (err.code === 'local_login_disabled') {
          setErrorMsg('本機帳號登入已停用，請使用企業單一登入。')
        } else {
          // MGD-04: Generic invalid credentials error (never reveals whether username exists).
          setErrorMsg('帳號或密碼無效，請重新確認。')
        }
      } else {
        setErrorMsg('無法連線至認證服務，請稍後重試。')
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
          登入團隊工作區
        </h1>
        <p className="mt-1 text-sm text-[#5a6d82]">
          驗證身分後只顯示你獲授權的 AgentOS 連線與管理功能。
        </p>

        {serviceUnavailable ? (
          <div className="mt-5 space-y-4">
            <div role="alert" className="rounded-lg border border-[#ebb7b9] bg-[#fdeceb] p-3 text-sm text-[#8c2228]">
              核心服務暫時無法使用，管理功能已鎖定。請待服務恢復後重試。
            </div>
            <button
              type="button"
              onClick={onRetryCheck}
              className="inline-flex w-full items-center justify-center gap-2 rounded-md bg-[#224fc4] px-4 py-2 text-sm font-medium text-white hover:bg-[#1c41a8]"
            >
              <RefreshCw size={15} />
              重新檢查服務狀態
            </button>
          </div>
        ) : localEnabled ? (
          <form onSubmit={handleSubmit} className="mt-5 space-y-4">
            <label className="block space-y-1 text-sm font-semibold">
              <span>帳號</span>
              <input
                type="text"
                name="username"
                autoComplete="username"
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                className="h-10 w-full rounded-md border border-[#c7d3dd] bg-white px-3 text-sm font-normal text-[#172536] focus:border-[#224fc4] focus:outline-none"
                placeholder="輸入帳號名稱"
              />
            </label>
            <label className="block space-y-1 text-sm font-semibold">
              <span>密碼</span>
              <input
                type="password"
                name="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="h-10 w-full rounded-md border border-[#c7d3dd] bg-white px-3 text-sm font-normal text-[#172536] focus:border-[#224fc4] focus:outline-none"
                placeholder="輸入密碼"
              />
            </label>

            {errorMsg && (
              <div role="alert" className="rounded-lg border border-[#ebb7b9] bg-[#fdeceb] p-3 text-sm text-[#8c2228]">
                {errorMsg}
                {retryAfter ? `（約 ${retryAfter} 秒後可重試）` : ''}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="inline-flex h-10 w-full items-center justify-center rounded-md bg-[#224fc4] px-4 text-sm font-semibold text-white hover:bg-[#1c41a8] disabled:opacity-50"
            >
              {submitting ? '登入中…' : '登入'}
            </button>
            <p className="text-xs text-[#5a6d82]">
              {loginConfig?.label ?? 'PostgreSQL 本機認證'} · 工作階段由伺服器管理。
            </p>
          </form>
        ) : (
          <div className="mt-5 space-y-4">
            <p className="text-sm text-[#36495e]">
              此部署已設定由公司身分提供者驗證，本機帳號密碼登入已停用。
            </p>
            {loginConfig?.ssoLoginUrl && (
              <a
                href={loginConfig.ssoLoginUrl}
                className="inline-flex h-10 w-full items-center justify-center rounded-md bg-[#224fc4] px-4 text-sm font-semibold text-white hover:bg-[#1c41a8]"
              >
                以公司 SSO 登入
              </a>
            )}
            <p className="text-xs text-[#5a6d82]">{loginConfig?.label}</p>
          </div>
        )}
      </section>
    </main>
  )
}
