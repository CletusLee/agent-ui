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
      setError('Enter a reason for the change.')
      return
    }
    for (const f of intent.fields) {
      if (f.required && !String(values[f.name] ?? '').trim()) {
        setError(`Complete the required field ${f.label}`)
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
              reason: reason.trim() || `Restore to v${intent.sourceRevision}`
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
          ? `Preview failed (${err.code})${err.status === 403 ? ' · Insufficient permissions or outside delegated scope' : ''}`
          : 'Could not preview changes.'
      )
    } finally {
      setBusy(false)
    }
  }

  async function handleSubmit() {
    if (!plan || !plan.ok || !idempotencyKey) return
    const isDirectSave = isVersioned && plan.decision === 'direct'
    if (!isDirectSave && !reason.trim()) {
      setError('Enter a reason before submitting for review.')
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
        setError(`Submission conflict (${err.code}). The base version or revision changed. Your draft is saved. Edit and preview it again.`)
        return
      }
      setError(err instanceof ManagedApiError ? `Submission failed (${err.code})` : 'Could not submit the change request.')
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
            aria-label="Close proposal"
            className="rounded-md p-1 text-[#5a6d82] hover:bg-[#f1f5f9] hover:text-[#172536]"
          >
            <X size={16} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-4 py-3 text-xs sm:px-5 sm:py-4 space-y-3">
          {intent.tenantWideImpact && (
            <div className="flex items-start gap-2 rounded-lg border border-[#f5d08a] bg-[#fffbeb] p-2.5 text-[#92400e]">
              <AlertTriangle size={14} className="mt-0.5 shrink-0" />
              <span>This change affects the entire tenant and requires independent platform review.</span>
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
                  <div className="mb-1 font-medium text-[#3b4f66]">Active values (unchanged on submission)</div>
                  <dl className="grid grid-cols-1 gap-1 sm:grid-cols-2">
                    {intent.currentDisplay.map((d) => (
                      <div key={d.label} className="flex gap-1.5">
                        <dt className="text-[#5a6d82]">{d.label}:</dt>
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
                  Reason for change <span className="text-[#b42318]">*</span>
                </span>
                <textarea
                  rows={2}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Describe the purpose, impact or retention plan"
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
                    Change summary <span className="font-mono">{plan.digest.slice(0, 12)}</span>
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
                      ? 'Ready to save without review'
                      : plan.decision === 'no_change'
                        ? 'No changes'
                        : plan.ok
                          ? 'Independent review required'
                          : 'Blocked'}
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
                            New or expanded access
                          </span>
                        )}
                      </div>
                      <div className="mt-1 text-[11px] text-[#5a6d82]">
                        Changed fields {d.changedFields.join(', ') || '—'}
                        {d.affectedWorkflows?.length ? ` · Affected workflows ${d.affectedWorkflows.join(', ')}` : ''}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {plan.blockingReasons.length > 0 && (
                <div className="rounded-lg border border-[#f5c2c7] bg-[#fff5f5] p-3 text-[#b42318]">
                  <div className="font-semibold">Blocking issues (edit to resolve)</div>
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
                  <div className="font-semibold text-[#3b4f66]">Required approvals</div>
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
                {submitted.status === 'applied' ? 'Saved and applied' : 'Request submitted. Active settings are unchanged.'}
              </div>
              <div className="font-mono text-[11px]">
                Request ID {submitted.prRef} (status {submitted.status})
              </div>
              <p className="text-[11px]">
                {submitted.status === 'applied'
                  ? 'The database now contains the new version and an immutable history entry.'
                  : isVersioned
                    ? 'Another authorized reviewer must approve this request in Change Center → Awaiting my review.'
                    : 'Use external review and sync to apply the changes.'}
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
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handlePreview()}
                className="rounded-md bg-[#0f62fe] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#0353e9] disabled:opacity-50"
              >
                {busy ? 'Validating…' : 'Next · Preview changes'}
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
                Back to edit
              </button>
              <button
                type="button"
                disabled={busy || !plan?.ok}
                onClick={() => void handleSubmit()}
                className="inline-flex items-center gap-1.5 rounded-md bg-[#0f62fe] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#0353e9] disabled:opacity-50"
              >
                <GitPullRequest size={13} />
                {busy
                  ? 'Processing…'
                  : isVersioned && plan?.decision === 'direct'
                    ? 'Save and apply'
                    : 'Submit for review'}
              </button>
            </>
          )}
          {step === 'done' && (
            <button
              type="button"
              onClick={onClose}
              className="ml-auto rounded-md bg-[#0f62fe] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#0353e9]"
            >
              Done
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
