'use client'

import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, ArrowLeft, CheckCircle2, GitPullRequest, X } from 'lucide-react'
import { cpFetch, ManagedApiError } from './api'

export type ProposalConfigKind =
  | 'Tenant'
  | 'Team'
  | 'RoleBinding'
  | 'Runtime'
  | 'SharedService'
  | 'ServiceSubscription'

export type ProposalFieldSpec = {
  name: string
  label: string
  type: 'text' | 'number' | 'select' | 'checkbox' | 'textarea' | 'date'
  required?: boolean
  options?: Array<{ value: string; label: string }>
  placeholder?: string
  helper?: string
  min?: number
  max?: number
  readOnly?: boolean
}

export type ProposalIntent = {
  title: string
  subtitle?: string
  scopeType: 'tenant' | 'platform'
  tenantId?: string | null
  environment?: 'DEV' | 'UAT' | 'PROD'
  op: 'create' | 'update' | 'delete'
  kind: ProposalConfigKind
  resourceId: string | ((values: Record<string, string | number | boolean>) => string)
  expectedRevision?: number
  sourceRevision?: number
  configMode?: 'legacy' | 'gitops' | 'versioned'
  tenantWideImpact?: boolean
  destructiveNotice?: string
  fields: ProposalFieldSpec[]
  initialValues: Record<string, string | number | boolean>
  currentDisplay?: Array<{ label: string; value: string }>
  buildDocument: (values: Record<string, string | number | boolean>) => Record<string, unknown>
}

type PlanPreviewResult = {
  planId: string
  baseCommit?: string
  digest: string
  expiresAt: string
  ok: boolean
  decision?: 'direct' | 'review' | 'blocked' | 'no_change'
  diff: Array<{
    op: string
    key: string
    privilegeExpansion: boolean
    isShrinkOrRevoke?: boolean
    changedFields: string[]
    affectedWorkflows?: string[]
  }>
  blockingReasons: Array<{ code: string; path: string; message: string }>
  approvalRequirements: Array<{ rule: string; role: string; tenantId?: string; description: string }>
}

export default function ProposalDialog({
  intent,
  onClose,
  onSubmitted,
  onSessionExpired
}: {
  intent: ProposalIntent
  onClose: () => void
  onSubmitted: (result: { changeId: string; prRef: string; status: string }) => void
  onSessionExpired: () => void
}) {
  const [step, setStep] = useState<'edit' | 'preview' | 'done'>('edit')
  const [values, setValues] = useState<Record<string, string | number | boolean>>(() => ({
    ...intent.initialValues
  }))
  const [reason, setReason] = useState('')
  const [plan, setPlan] = useState<PlanPreviewResult | null>(null)
  const [submitted, setSubmitted] = useState<{ changeId: string; prRef: string; status: string } | null>(null)
  const [idempotencyKey, setIdempotencyKey] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const triggerRef = useRef<HTMLElement | null>(null)
  const dialogRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    triggerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    dialogRef.current?.focus()
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      triggerRef.current?.focus()
    }
  }, [onClose])

  const basePath =
    intent.scopeType === 'platform'
      ? '/platform/config'
      : `/tenants/${encodeURIComponent(intent.tenantId ?? '')}/config`

  const isVersioned = intent.configMode === 'versioned'

  async function handlePreview() {
    if (!isVersioned && !reason.trim()) {
      setError('請填寫變更原因。')
      return
    }
    for (const f of intent.fields) {
      if (f.required && !String(values[f.name] ?? '').trim()) {
        setError(`請填寫必填欄位：${f.label}`)
        return
      }
    }

    setBusy(true)
    setError(null)
    try {
      let baseCommit: string | undefined
      if (!isVersioned) {
        const syncInfo = await cpFetch<{ appliedCommit: string | null }>(`${basePath}/sync`)
        baseCommit = syncInfo.appliedCommit || 'bootstrap'
      }
      const id = typeof intent.resourceId === 'function' ? intent.resourceId(values) : intent.resourceId
      const changePayload: Record<string, unknown> =
        typeof intent.sourceRevision === 'number'
          ? {
              op: 'update',
              kind: intent.kind,
              id,
              tenantId: intent.kind === 'Tenant' ? undefined : (intent.tenantId ?? undefined),
              environment: intent.environment,
              expectedRevision: intent.expectedRevision,
              sourceRevision: intent.sourceRevision,
              reason: reason.trim() || `回復至 v${intent.sourceRevision}`
            }
          : intent.op === 'delete'
            ? {
                op: 'delete' as const,
                kind: intent.kind,
                id,
                tenantId: intent.kind === 'Tenant' ? undefined : (intent.tenantId ?? undefined),
                environment: intent.environment,
                expectedRevision: intent.expectedRevision,
                reason: reason.trim()
              }
            : {
                op: intent.op,
                kind: intent.kind,
                id,
                tenantId: intent.kind === 'Tenant' ? undefined : (intent.tenantId ?? undefined),
                environment: intent.environment,
                expectedRevision: intent.expectedRevision,
                document: intent.buildDocument(values),
                reason: reason.trim()
              }

      // Override target tenantId when document metadata explicitly sets consumer tenantId (e.g. provider revoke)
      if (intent.op === 'delete' && intent.initialValues.__targetTenantId) {
        changePayload.tenantId = String(intent.initialValues.__targetTenantId)
      }

      const res = await cpFetch<PlanPreviewResult>(`${basePath}/plans`, {
        method: 'POST',
        body: JSON.stringify({
          ...(baseCommit ? { baseCommit } : {}),
          environment: intent.environment,
          changes: [changePayload]
        })
      })
      setPlan(res)
      setIdempotencyKey(`ui-${res.planId.slice(0, 12)}-${res.digest.slice(0, 12)}`)
      setStep('preview')
    } catch (err) {
      if (err instanceof ManagedApiError && err.status === 401 && err.source === 'platform') {
        onSessionExpired()
        return
      }
      setError(
        err instanceof ManagedApiError
          ? `預覽失敗（${err.code}）${err.status === 403 ? '：權限不足或超出委派範圍' : ''}`
          : '無法建立變更預覽。'
      )
    } finally {
      setBusy(false)
    }
  }

  async function handleSubmit() {
    if (!plan || !plan.ok || !idempotencyKey) return
    const isDirectSave = isVersioned && plan.decision === 'direct'
    if (!isDirectSave && !reason.trim()) {
      setError('送審變更必須填寫變更原因。')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const res = await cpFetch<{ changeId: string; prRef?: string; status: string }>(`${basePath}/changes`, {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify({
          planId: plan.planId,
          digest: plan.digest,
          ...(isVersioned ? { intent: isDirectSave ? 'save' : 'submit' } : {}),
          reason: reason.trim()
        })
      })
      setSubmitted({ changeId: res.changeId, prRef: res.prRef ?? res.changeId.slice(0, 8), status: res.status })
      setStep('done')
      onSubmitted({ changeId: res.changeId, prRef: res.prRef ?? res.changeId.slice(0, 8), status: res.status })
    } catch (err) {
      if (err instanceof ManagedApiError && err.status === 401 && err.source === 'platform') {
        onSessionExpired()
        return
      }
      if (err instanceof ManagedApiError && (err.status === 409 || err.status === 412)) {
        setError(`送審衝突（${err.code}）：基準或修訂版本已更新，草稿已保留，請返回修改後重新預覽。`)
        return
      }
      setError(err instanceof ManagedApiError ? `送審失敗（${err.code}）` : '無法送出變更申請。')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#0f172a]/50 p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="proposal-dialog-title"
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="flex max-h-[90dvh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-[#dbe3ea] bg-white text-[#172536] shadow-xl outline-none"
      >
        <div className="flex items-start justify-between gap-3 border-b border-[#eaf0f5] px-4 py-3 sm:px-5">
          <div className="min-w-0">
            <h3 id="proposal-dialog-title" className="text-sm font-bold sm:text-base">
              {intent.title}
            </h3>
            {intent.subtitle && <p className="mt-0.5 text-xs text-[#5a6d82]">{intent.subtitle}</p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="關閉提案視窗"
            className="rounded-md p-1 text-[#5a6d82] hover:bg-[#f1f5f9] hover:text-[#172536]"
          >
            <X size={16} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-4 py-3 text-xs sm:px-5 sm:py-4 space-y-3">
          {intent.tenantWideImpact && (
            <div className="flex items-start gap-2 rounded-lg border border-[#f5d08a] bg-[#fffbeb] p-2.5 text-[#92400e]">
              <AlertTriangle size={14} className="mt-0.5 shrink-0" />
              <span>此變更影響整個租戶（Tenant），送出後須經獨立平台審核。</span>
            </div>
          )}

          {intent.destructiveNotice && (
            <div className="flex items-start gap-2 rounded-lg border border-[#f5c2c7] bg-[#fff5f5] p-2.5 text-[#b42318]">
              <AlertTriangle size={14} className="mt-0.5 shrink-0" />
              <span>{intent.destructiveNotice}</span>
            </div>
          )}

          {error && (
            <div role="alert" className="rounded-lg border border-[#f5c2c7] bg-[#fff5f5] px-3 py-2 text-[#b42318]">
              {error}
            </div>
          )}

          {step === 'edit' && (
            <div className="space-y-3">
              {intent.currentDisplay && intent.currentDisplay.length > 0 && (
                <div className="rounded-lg border border-[#eaf0f5] bg-[#f8fafc] p-2.5">
                  <div className="mb-1 font-medium text-[#3b4f66]">目前生效值（送出不會直接改寫）</div>
                  <dl className="grid grid-cols-1 gap-1 sm:grid-cols-2">
                    {intent.currentDisplay.map((d) => (
                      <div key={d.label} className="flex gap-1.5">
                        <dt className="text-[#5a6d82]">{d.label}：</dt>
                        <dd className="font-mono font-medium">{d.value}</dd>
                      </div>
                    ))}
                  </dl>
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {intent.fields.map((f) => (
                  <label
                    key={f.name}
                    className={`flex flex-col gap-1 ${f.type === 'textarea' ? 'sm:col-span-2' : ''}`}
                  >
                    <span className="font-medium text-[#3b4f66]">
                      {f.label}
                      {f.required && <span className="ml-0.5 text-[#b42318]">*</span>}
                    </span>
                    {f.type === 'select' ? (
                      <select
                        value={String(values[f.name] ?? '')}
                        disabled={f.readOnly}
                        onChange={(e) => setValues((prev) => ({ ...prev, [f.name]: e.target.value }))}
                        className="h-8 rounded-md border border-[#c7d3dd] bg-white px-2 text-xs disabled:bg-[#f1f5f9]"
                      >
                        {(f.options ?? []).map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    ) : f.type === 'textarea' ? (
                      <textarea
                        rows={3}
                        value={String(values[f.name] ?? '')}
                        readOnly={f.readOnly}
                        placeholder={f.placeholder}
                        onChange={(e) => setValues((prev) => ({ ...prev, [f.name]: e.target.value }))}
                        className="rounded-md border border-[#c7d3dd] bg-white p-2 text-xs read-only:bg-[#f1f5f9]"
                      />
                    ) : f.type === 'number' ? (
                      <input
                        type="number"
                        min={f.min}
                        max={f.max}
                        value={String(values[f.name] ?? '')}
                        readOnly={f.readOnly}
                        onChange={(e) => setValues((prev) => ({ ...prev, [f.name]: Number(e.target.value) }))}
                        className="h-8 rounded-md border border-[#c7d3dd] bg-white px-2 text-xs read-only:bg-[#f1f5f9]"
                      />
                    ) : (
                      <input
                        type={f.type === 'date' ? 'date' : 'text'}
                        value={String(values[f.name] ?? '')}
                        readOnly={f.readOnly}
                        placeholder={f.placeholder}
                        onChange={(e) => setValues((prev) => ({ ...prev, [f.name]: e.target.value }))}
                        className="h-8 rounded-md border border-[#c7d3dd] bg-white px-2 text-xs read-only:bg-[#f1f5f9]"
                      />
                    )}
                    {f.helper && <span className="text-[11px] text-[#5a6d82]">{f.helper}</span>}
                  </label>
                ))}
              </div>

              <label className="flex flex-col gap-1">
                <span className="font-medium text-[#3b4f66]">
                  變更原因 <span className="text-[#b42318]">*</span>
                </span>
                <textarea
                  rows={2}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="說明此次申請目的、影響範圍或保留計畫"
                  className="rounded-md border border-[#c7d3dd] bg-white p-2 text-xs"
                />
              </label>
            </div>
          )}

          {step === 'preview' && plan && (
            <div className="space-y-3">
              <div className="rounded-lg border border-[#dbe3ea] bg-[#f8fafc] p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold">
                    預覽差異 · 摘要 <span className="font-mono">{plan.digest.slice(0, 12)}</span>
                  </span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                      plan.decision === 'direct'
                        ? 'bg-[#e8f7ee] text-[#146c43]'
                        : plan.decision === 'no_change'
                          ? 'bg-[#f1f5f9] text-[#5a6d82]'
                          : plan.ok
                            ? 'bg-[#eef4ff] text-[#0f62fe]'
                            : 'bg-[#fff1f2] text-[#b42318]'
                    }`}
                  >
                    {plan.decision === 'direct'
                      ? '可立即儲存（無須審核）'
                      : plan.decision === 'no_change'
                        ? '無實際變更'
                        : plan.ok
                          ? '需獨立審核'
                          : '存在阻擋項目'}
                  </span>
                </div>
                <div className="mt-2 space-y-1.5">
                  {plan.diff.map((d) => (
                    <div key={d.key} className="rounded border border-[#e2e8f0] bg-white p-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="rounded bg-[#eef4ff] px-1.5 py-0.5 font-mono text-[11px] font-medium text-[#0f62fe]">
                          {d.op}
                        </span>
                        <span className="font-mono text-[11px]">{d.key}</span>
                        {d.privilegeExpansion && (
                          <span className="rounded bg-[#fffbeb] px-1.5 py-0.5 text-[11px] font-medium text-[#92400e]">
                            擴權／新增
                          </span>
                        )}
                      </div>
                      <div className="mt-1 text-[11px] text-[#5a6d82]">
                        變更欄位：{d.changedFields.join(', ') || '—'}
                        {d.affectedWorkflows?.length ? ` · 受影響流程：${d.affectedWorkflows.join(', ')}` : ''}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {plan.blockingReasons.length > 0 && (
                <div className="rounded-lg border border-[#f5c2c7] bg-[#fff5f5] p-3 text-[#b42318]">
                  <div className="font-semibold">阻擋原因（請返回修改）</div>
                  <ul className="mt-1 list-disc pl-5 space-y-0.5">
                    {plan.blockingReasons.map((b, i) => (
                      <li key={i}>
                        [{b.code}] {b.message}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {plan.approvalRequirements.length > 0 && (
                <div className="rounded-lg border border-[#dbe3ea] bg-white p-3">
                  <div className="font-semibold text-[#3b4f66]">必要審核要求</div>
                  <ul className="mt-1 list-disc pl-5 text-[#5a6d82] space-y-0.5">
                    {plan.approvalRequirements.map((r, i) => (
                      <li key={i}>{r.description}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          {step === 'done' && submitted && (
            <div className="rounded-lg border border-[#badbcc] bg-[#e8f7ee] p-4 text-[#146c43] space-y-1.5">
              <div className="flex items-center gap-2 font-semibold">
                <CheckCircle2 size={16} />
                {submitted.status === 'applied' ? '已儲存並立即生效' : '已送出變更申請（尚未變更生效值）'}
              </div>
              <div className="font-mono text-[11px]">
                申請編號：{submitted.prRef}（狀態：{submitted.status}）
              </div>
              <p className="text-[11px]">
                {submitted.status === 'applied'
                  ? '新版本已寫入資料庫並留存不可變歷史紀錄。'
                  : isVersioned
                    ? '請由另一位具備審核權限的人員在「變更中心 → 待我審核」核准。'
                    : '請透過外部審核與同步程序套用變更。'}
              </p>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#eaf0f5] bg-[#f8fafc] px-4 py-2.5 sm:px-5">
          {step === 'edit' && (
            <>
              <button
                type="button"
                onClick={onClose}
                className="rounded-md border border-[#c7d3dd] bg-white px-3 py-1.5 text-xs font-medium hover:bg-[#f2f5f9]"
              >
                取消
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handlePreview()}
                className="rounded-md bg-[#0f62fe] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#0353e9] disabled:opacity-50"
              >
                {busy ? '驗證中…' : '下一步：預覽差異'}
              </button>
            </>
          )}
          {step === 'preview' && (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setStep('edit')
                  setError(null)
                }}
                className="inline-flex items-center gap-1 rounded-md border border-[#c7d3dd] bg-white px-3 py-1.5 text-xs font-medium hover:bg-[#f2f5f9]"
              >
                <ArrowLeft size={13} />
                返回修改
              </button>
              <button
                type="button"
                disabled={busy || !plan?.ok}
                onClick={() => void handleSubmit()}
                className="inline-flex items-center gap-1.5 rounded-md bg-[#0f62fe] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#0353e9] disabled:opacity-50"
              >
                <GitPullRequest size={13} />
                {busy
                  ? '處理中…'
                  : isVersioned && plan?.decision === 'direct'
                    ? '儲存變更（立即生效）'
                    : '確認送審'}
              </button>
            </>
          )}
          {step === 'done' && (
            <button
              type="button"
              onClick={onClose}
              className="ml-auto rounded-md bg-[#0f62fe] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#0353e9]"
            >
              完成
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
