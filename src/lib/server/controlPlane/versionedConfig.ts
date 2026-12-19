import {
  type ApprovalRequirement,
  type ConfigResourceDocument,
  type PlanDiffItem,
  type ValidationIssue
} from './configAsCode'
import type { ConfigPlanDecision, TenantQuotaLimits } from './types'

export const DEFAULT_TENANT_QUOTA_LIMITS: TenantQuotaLimits = {
  approvedMaxConcurrentRuns: 30,
  hardMaxConcurrentRuns: 100
}

export function resolveTenantQuotaLimits(
  rawLimits?: Partial<TenantQuotaLimits> | null
): TenantQuotaLimits {
  const approved =
    typeof rawLimits?.approvedMaxConcurrentRuns === 'number' &&
    Number.isInteger(rawLimits.approvedMaxConcurrentRuns) &&
    rawLimits.approvedMaxConcurrentRuns >= 1
      ? rawLimits.approvedMaxConcurrentRuns
      : DEFAULT_TENANT_QUOTA_LIMITS.approvedMaxConcurrentRuns
  const hard =
    typeof rawLimits?.hardMaxConcurrentRuns === 'number' &&
    Number.isInteger(rawLimits.hardMaxConcurrentRuns) &&
    rawLimits.hardMaxConcurrentRuns >= approved
      ? rawLimits.hardMaxConcurrentRuns
      : Math.max(approved, DEFAULT_TENANT_QUOTA_LIMITS.hardMaxConcurrentRuns)
  return {
    approvedMaxConcurrentRuns: approved,
    hardMaxConcurrentRuns: hard
  }
}

export type RiskClassificationResult = {
  decision: ConfigPlanDecision
  blockingReasons: ValidationIssue[]
  approvalRequirements: ApprovalRequirement[]
}

/**
 * CFG-10: Shared risk classifier for Versioned Configuration mode.
 * Pure, deterministic function used by Plan, Direct Save, Review Submit, Decision, and Rollback.
 *
 * Rules:
 * - Empty diff -> 'no_change'
 * - Any blocking error -> 'blocked'
 * - Display name / description only on existing Tenant/Team/Runtime -> 'direct'
 * - Tenant quota within approved limit (positive integer <= approved) -> 'direct'
 * - Tenant quota above approved but <= hard ceiling -> 'review' (independent platform_reviewer)
 * - Tenant quota <= 0, non-integer, or > hard ceiling -> 'blocked'
 * - RoleBinding / ServiceSubscription / SharedService / Tenant create or delete / PROD sensitive -> 'review'
 * - Mixed batch -> strictest decision wins; never splits low-risk items to save early.
 */
export function classifyVersionedPlanRisk(params: {
  diff: PlanDiffItem[]
  blockingReasons: ValidationIssue[]
  approvalRequirements: ApprovalRequirement[]
  existingDocuments: ConfigResourceDocument[]
  nextDocuments: ConfigResourceDocument[]
  tenantQuotaLimitsMap?: Map<string, TenantQuotaLimits>
}): RiskClassificationResult {
  const blocking = [...params.blockingReasons]
  const reqMap = new Map<string, ApprovalRequirement>()
  for (const r of params.approvalRequirements) {
    reqMap.set(`${r.rule}:${r.role}:${r.tenantId ?? ''}`, r)
  }

  // Filter out no-op updates (zero changedFields)
  const effectiveDiff = params.diff.filter(
    (d) => d.op !== 'update' || d.changedFields.length > 0
  )

  if (blocking.length > 0) {
    return {
      decision: 'blocked',
      blockingReasons: blocking,
      approvalRequirements: [...reqMap.values()]
    }
  }

  if (effectiveDiff.length === 0) {
    return {
      decision: 'no_change',
      blockingReasons: [],
      approvalRequirements: []
    }
  }

  const prevByKey = new Map<string, ConfigResourceDocument>()
  for (const doc of params.existingDocuments) {
    const key = [doc.kind, doc.metadata.tenantId ?? '_platform', doc.metadata.environment ?? '_global', doc.metadata.id].join(':')
    prevByKey.set(key, doc)
  }
  const nextByKey = new Map<string, ConfigResourceDocument>()
  for (const doc of params.nextDocuments) {
    const key = [doc.kind, doc.metadata.tenantId ?? '_platform', doc.metadata.environment ?? '_global', doc.metadata.id].join(':')
    nextByKey.set(key, doc)
  }

  let needsReview = false

  for (const item of effectiveDiff) {
    const prev = prevByKey.get(item.key)
    const next = nextByKey.get(item.key)

    // Tenant rules (CFG-10)
    if (item.kind === 'Tenant') {
      if (item.op === 'create' || item.op === 'delete') {
        needsReview = true
        reqMap.set('tenant_lifecycle:platform_reviewer:', {
          rule: item.op === 'delete' ? 'tenant_removal' : 'tenant_create',
          role: 'platform_reviewer',
          minCount: 1,
          description: item.op === 'delete'
            ? '移除租戶須獨立平台審核並附相依清單與資料保留計畫。'
            : '新增租戶須獨立平台審核。'
        })
        continue
      }

      // Tenant update: check every changed field
      const limits = resolveTenantQuotaLimits(params.tenantQuotaLimitsMap?.get(item.id))
      const nonTrivialFields = item.changedFields.filter((f) => f !== 'name' && f !== 'quota')

      if (nonTrivialFields.length > 0) {
        needsReview = true
        reqMap.set('tenant_policy:platform_reviewer:', {
          rule: 'tenant_sensitive_update',
          role: 'platform_reviewer',
          minCount: 1,
          description: `變更租戶欄位（${nonTrivialFields.join(', ')}）須獨立平台審核。`
        })
      }

      if (item.changedFields.includes('quota') && next) {
        const nextQuotaObj = (next.spec.quota ?? {}) as Record<string, unknown>
        const rawMax = nextQuotaObj.maxConcurrentRuns
        if (rawMax === undefined || rawMax === null || rawMax === '') {
          blocking.push({
            code: 'invalid_quota_value',
            path: `${item.key}.spec.quota.maxConcurrentRuns`,
            message: '並行配額不得為空，且必須為正整數。'
          })
          continue
        }
        const num = Number(rawMax)
        if (!Number.isFinite(num) || !Number.isInteger(num) || num < 1) {
          blocking.push({
            code: 'invalid_quota_value',
            path: `${item.key}.spec.quota.maxConcurrentRuns`,
            message: '並行配額必須為大於或等於 1 的正整數。'
          })
          continue
        }
        if (num > limits.hardMaxConcurrentRuns) {
          blocking.push({
            code: 'quota_exceeds_hard_limit',
            path: `${item.key}.spec.quota.maxConcurrentRuns`,
            message: `並行配額 ${num} 超過系統硬上限 ${limits.hardMaxConcurrentRuns}，無法申請。`
          })
          continue
        }
        if (num > limits.approvedMaxConcurrentRuns) {
          needsReview = true
          reqMap.set('quota_exceeds_approved:platform_reviewer:', {
            rule: 'quota_exceeds_approved',
            role: 'platform_reviewer',
            minCount: 1,
            description: `並行配額 ${num} 超過核定額度 ${limits.approvedMaxConcurrentRuns}（硬上限 ${limits.hardMaxConcurrentRuns}），須獨立平台審核。`
          })
        }
      }
      continue
    }

    // Team / Runtime pure display updates can save directly (if non-PROD or name/description only)
    if ((item.kind === 'Team' || item.kind === 'Runtime') && item.op === 'update' && prev && next) {
      const displayOnly = item.changedFields.every((f) => f === 'name' || f === 'description')
      if (displayOnly) {
        continue
      }
      needsReview = true
      continue
    }

    // Everything else (RoleBinding, ServiceSubscription, SharedService, Runtime/Team create/delete) requires review
    needsReview = true
  }

  if (blocking.length > 0) {
    return {
      decision: 'blocked',
      blockingReasons: blocking,
      approvalRequirements: [...reqMap.values()]
    }
  }

  if (needsReview) {
    return {
      decision: 'review',
      blockingReasons: [],
      approvalRequirements: [...reqMap.values()]
    }
  }

  return {
    decision: 'direct',
    blockingReasons: [],
    approvalRequirements: []
  }
}

export type ApprovalProgressResult = {
  satisfied: boolean
  missing: ApprovalRequirement[]
  matchedRoles: string[]
}

/**
 * CFG-12: Check whether recorded active approval decisions satisfy all approvalRequirements.
 * Rules:
 * - No self-approval (reviewerId !== authorId).
 * - One person CANNOT satisfy both consumer & provider cross-tenant approvals (distinct reviewers).
 * - Rejections are handled before calling this helper.
 */
export function evaluateApprovalProgress(params: {
  authorId: string
  requirements: ApprovalRequirement[]
  approvals: Array<{ reviewerId: string; role: string; tenantId?: string | null; decision: 'approve' | 'reject' }>
}): ApprovalProgressResult {
  const validApproves = params.approvals.filter(
    (a) => a.decision === 'approve' && a.reviewerId !== params.authorId
  )
  const usedForCrossTenant = new Set<string>()
  const missing: ApprovalRequirement[] = []
  const matchedRoles: string[] = []

  for (const req of params.requirements) {
    const isCrossParty =
      req.rule === 'cross_tenant_consumer_approval' || req.rule === 'cross_tenant_provider_approval'
    const candidate = validApproves.find((a) => {
      if (a.role !== req.role) return false
      if (req.tenantId && a.tenantId !== req.tenantId) return false
      if (isCrossParty && usedForCrossTenant.has(a.reviewerId)) return false
      return true
    })
    if (!candidate) {
      missing.push(req)
    } else {
      matchedRoles.push(req.role + (req.tenantId ? `:${req.tenantId}` : ''))
      if (isCrossParty) usedForCrossTenant.add(candidate.reviewerId)
    }
  }

  return {
    satisfied: missing.length === 0,
    missing,
    matchedRoles
  }
}
