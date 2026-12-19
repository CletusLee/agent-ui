import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const source = readFileSync(new URL('../src/lib/server/controlPlane/tenantConfigValidation.ts', import.meta.url), 'utf8')
const exports = {}
Function('exports', ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText)(exports)
const validate = exports.validateTenantRoleDocument
const validateSubscription = exports.validateTenantSubscriptionDocument
const fixture = () => ({
  apiVersion: 'agent-platform/v1alpha2', kind: 'RoleBinding',
  metadata: { id: 'binding-1', tenantId: 'payment-dev' },
  spec: { userId: 'user-1', role: 'developer', environments: ['UAT'], runtimeIds: ['runtime-1'] }
})
const runtimes = new Map([['runtime-1', { tenantId: 'payment-dev', environment: 'UAT' }]])

test('valid role document can use an explicitly scoped runtime or all runtimes in allowed environments', () => {
  const doc = fixture()
  assert.deepEqual(validate(doc, runtimes), [])
  delete doc.spec.runtimeIds
  assert.deepEqual(validate(doc, runtimes), [])
})

test('rejects old schema, unsupported role, unknown fields, and duplicate environments', () => {
  const doc = fixture()
  doc.apiVersion = 'agent-platform/v1alpha1'
  doc.spec.role = 'platform_admin'
  doc.spec.teamId = 'old-team'
  doc.spec.environments = ['UAT', 'UAT']
  const codes = validate(doc, runtimes).map(issue => issue.code)
  for (const code of ['unsupported_version', 'invalid_role', 'unknown_field', 'invalid_environments']) assert(codes.includes(code))
})

test('rejects tenant, environment, missing, duplicate, and empty runtime scopes', () => {
  for (const map of [
    new Map(), new Map([['runtime-1', { tenantId: 'other', environment: 'UAT' }]]),
    new Map([['runtime-1', { tenantId: 'payment-dev', environment: 'PROD' }]])
  ]) assert(validate(fixture(), map).some(issue => issue.code === 'runtime_scope_mismatch'))
  const doc = fixture()
  doc.spec.runtimeIds = []
  assert(validate(doc, runtimes).some(issue => issue.code === 'invalid_runtime_ids'))
  doc.spec.runtimeIds = ['runtime-1', 'runtime-1']
  assert(validate(doc, runtimes).some(issue => issue.code === 'invalid_runtime_ids'))
})

const subscription = () => ({
  apiVersion: 'agent-platform/v1alpha2', kind: 'ServiceSubscription',
  metadata: { id: 'subscription-1', tenantId: 'payment-dev', environment: 'UAT' },
  spec: { providerTenantId: 'provider-1', publicationId: 'impact-1', contractVersion: 'v1',
    scope: 'tenant', actions: ['invoke'], maxConcurrentRuns: 5, timeoutSeconds: 30, expiresAt: '2027-12-31T00:00:00Z' }
})
test('tenant subscriptions reject step fields and step subscriptions require every matching field', () => {
  const doc = subscription()
  assert.deepEqual(validateSubscription(doc, runtimes), [])
  doc.spec.stepId = 'step-1'
  assert(validateSubscription(doc, runtimes).some(issue => issue.code === 'step_field_forbidden'))
  doc.spec.scope = 'step'
  assert(validateSubscription(doc, runtimes).some(issue => issue.path === '$.spec.workflowId'))
  doc.spec.workflowId = 'workflow-1'
  doc.spec.consumerRuntimeId = 'runtime-1'
  assert.deepEqual(validateSubscription(doc, runtimes), [])
  assert(validateSubscription(doc, new Map()).some(issue => issue.code === 'runtime_scope_mismatch'))
})
test('subscription shape rejects same tenant, invalid limits, actions, unknown fields and noncanonical expiry', () => {
  const doc = subscription()
  doc.spec.providerTenantId = 'payment-dev'
  doc.spec.actions = ['invoke', 'read']
  doc.spec.timeoutSeconds = 0
  doc.spec.expiresAt = '2027-02-30T00:00:00Z'
  doc.spec.url = 'https://example.invalid'
  const codes = validateSubscription(doc, runtimes).map(issue => issue.code)
  for (const code of ['same_tenant', 'invalid_actions', 'invalid_limit', 'invalid_expiry', 'unknown_field']) assert(codes.includes(code))
})
