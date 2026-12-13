import type {
  FactoryAgentDefinition,
  FactoryCatalogSkill,
  FactoryTeamDefinition,
  FactoryTeamMember,
  WorkflowDefinition,
  WorkflowStepDefinition,
  WorkflowStepType
} from '@/types/os'
import type { MatchStatus } from './types'

export const MANIFEST_SCHEMA_VERSION = '1.0'
export const MAX_MANIFEST_BYTES = 2 * 1024 * 1024
export const MAX_MANIFEST_ITEMS = 5000

export type ManifestAgentEntry = {
  id: string
  name?: string
  group?: string
  summary?: string
  inputs?: string
  outputs?: string
  instructions?: string
  skills?: string[]
}

export type ManifestTeamMemberEntry =
  | string
  | {
      id: string
      name?: string
      group?: string
      summary?: string
    }

export type ManifestTeamEntry = {
  id: string
  name?: string
  instructions?: string
  members?: ManifestTeamMemberEntry[]
}

export type ManifestWorkflowEntry = {
  id: string
  name?: string
  description?: string
  steps: WorkflowStepDefinition[]
}

export type ManifestSkillEntry = {
  id: string
  description?: string
  instructions?: string
  agents?: string[]
}

export type MetadataManifestV1 = {
  schema_version: '1.0'
  deployment_id: string
  revision: string
  generated_at: string
  target?: {
    os_id?: string
    agno_version?: string
  }
  agents?: ManifestAgentEntry[]
  teams?: ManifestTeamEntry[]
  workflows?: ManifestWorkflowEntry[]
  skills?: ManifestSkillEntry[]
}

export class ManifestValidationError extends Error {
  constructor(
    public readonly path: string,
    message: string
  ) {
    super(`${path}: ${message}`)
    this.name = 'ManifestValidationError'
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

function hasForbiddenKeys(value: unknown): string | undefined {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const hit = hasForbiddenKeys(value[i])
      if (hit) return `[${i}]${hit}`
    }
    return undefined
  }
  if (isRecord(value)) {
    for (const key of Object.keys(value)) {
      if (FORBIDDEN_KEYS.has(key)) return `.${key}`
      const hit = hasForbiddenKeys(value[key])
      if (hit) return `.${key}${hit}`
    }
  }
  return undefined
}

function requiredId(value: unknown, path: string): string {
  if (typeof value !== 'string' || !SAFE_ID.test(value.trim()) || value.trim() !== value) {
    throw new ManifestValidationError(
      path,
      'Must be a non-empty identifier (1-128 alphanumeric, dot, underscore, colon, or hyphen characters).'
    )
  }
  return value
}

function requiredString(value: unknown, path: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new ManifestValidationError(path, 'Must be a non-empty string.')
  }
  return value.trim()
}

function optionalString(value: unknown, path: string): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') {
    throw new ManifestValidationError(path, 'Must be a string when provided.')
  }
  return value
}

function optionalIdArray(value: unknown, path: string): string[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) {
    throw new ManifestValidationError(path, 'Must be an array of string identifiers.')
  }
  const seen = new Set<string>()
  return value.map((item, idx) => {
    const id = requiredId(item, `${path}[${idx}]`)
    if (seen.has(id)) {
      throw new ManifestValidationError(`${path}[${idx}]`, `Duplicate reference ID "${id}".`)
    }
    seen.add(id)
    return id
  })
}

const VALID_STEP_TYPES = new Set<WorkflowStepType>([
  'agent',
  'team',
  'executor',
  'condition',
  'parallel',
  'runtime_step'
])

function validateWorkflowSteps(steps: unknown, path: string): WorkflowStepDefinition[] {
  if (!Array.isArray(steps)) {
    throw new ManifestValidationError(path, 'Must be an array of workflow steps.')
  }
  return steps.map((raw, idx) => {
    const stepPath = `${path}[${idx}]`
    if (!isRecord(raw)) {
      throw new ManifestValidationError(stepPath, 'Workflow step must be an object.')
    }
    const name = requiredString(raw.name, `${stepPath}.name`)
    const type = requiredString(raw.type, `${stepPath}.type`) as WorkflowStepType
    if (!VALID_STEP_TYPES.has(type)) {
      throw new ManifestValidationError(
        `${stepPath}.type`,
        `Unsupported step type "${type}".`
      )
    }
    const id = optionalString(raw.id, `${stepPath}.id`)
    const step_id = optionalString(raw.step_id, `${stepPath}.step_id`)
    const ref = optionalString(raw.ref, `${stepPath}.ref`)
    if ((type === 'agent' || type === 'team') && !ref) {
      throw new ManifestValidationError(
        `${stepPath}.ref`,
        `Step type "${type}" requires a typed component ref.`
      )
    }
    const nested =
      raw.steps !== undefined
        ? validateWorkflowSteps(raw.steps, `${stepPath}.steps`)
        : undefined
    const elseNested =
      raw.else_steps !== undefined
        ? validateWorkflowSteps(raw.else_steps, `${stepPath}.else_steps`)
        : undefined

    return {
      ...(id ? { id } : {}),
      ...(step_id ? { step_id } : {}),
      name,
      type,
      ...(ref ? { ref } : {}),
      ...(nested ? { steps: nested } : {}),
      ...(elseNested ? { else_steps: elseNested } : {})
    }
  })
}

export function parseMetadataManifestText(rawText: string): MetadataManifestV1 {
  const bytes = new TextEncoder().encode(rawText).byteLength
  if (bytes > MAX_MANIFEST_BYTES) {
    throw new ManifestValidationError(
      'file',
      `Manifest exceeds maximum size (${MAX_MANIFEST_BYTES} bytes).`
    )
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    throw new ManifestValidationError('file', 'Manifest is not valid JSON.')
  }
  return validateMetadataManifest(parsed)
}

export function validateMetadataManifest(raw: unknown): MetadataManifestV1 {
  if (!isRecord(raw)) {
    throw new ManifestValidationError('root', 'Manifest root must be a JSON object.')
  }
  const forbidden = hasForbiddenKeys(raw)
  if (forbidden) {
    throw new ManifestValidationError(forbidden, 'Forbidden key in manifest.')
  }

  const schemaVersion = raw.schema_version
  if (typeof schemaVersion !== 'string' || !schemaVersion.trim()) {
    throw new ManifestValidationError('schema_version', 'Missing schema_version.')
  }
  const major = schemaVersion.trim().split('.')[0]
  if (major !== '1' || schemaVersion.trim() !== MANIFEST_SCHEMA_VERSION) {
    throw new ManifestValidationError(
      'schema_version',
      `Unsupported manifest schema_version "${schemaVersion}". Expected "${MANIFEST_SCHEMA_VERSION}".`
    )
  }

  const deploymentId = requiredId(raw.deployment_id, 'deployment_id')
  const revision = requiredString(raw.revision, 'revision')
  const generatedAt = requiredString(raw.generated_at, 'generated_at')
  if (Number.isNaN(Date.parse(generatedAt))) {
    throw new ManifestValidationError(
      'generated_at',
      'Must be a valid ISO-8601 UTC timestamp.'
    )
  }

  let target: MetadataManifestV1['target']
  if (raw.target !== undefined) {
    if (!isRecord(raw.target)) {
      throw new ManifestValidationError('target', 'Must be an object when provided.')
    }
    const osId = optionalString(raw.target.os_id, 'target.os_id')
    const agnoVersion = optionalString(raw.target.agno_version, 'target.agno_version')
    target = {
      ...(osId !== undefined ? { os_id: osId } : {}),
      ...(agnoVersion !== undefined ? { agno_version: agnoVersion } : {})
    }
  }

  let totalItems = 0
  const countItems = (len: number, path: string) => {
    totalItems += len
    if (totalItems > MAX_MANIFEST_ITEMS) {
      throw new ManifestValidationError(
        path,
        `Manifest exceeds maximum item limit (${MAX_MANIFEST_ITEMS}).`
      )
    }
  }

  let agents: ManifestAgentEntry[] | undefined
  if (raw.agents !== undefined) {
    if (!Array.isArray(raw.agents)) {
      throw new ManifestValidationError('agents', 'Must be an array.')
    }
    countItems(raw.agents.length, 'agents')
    const seen = new Set<string>()
    agents = raw.agents.map((entry, idx) => {
      const path = `agents[${idx}]`
      if (!isRecord(entry)) {
        throw new ManifestValidationError(path, 'Agent entry must be an object.')
      }
      const id = requiredId(entry.id, `${path}.id`)
      if (seen.has(id)) {
        throw new ManifestValidationError(`${path}.id`, `Duplicate agent ID "${id}".`)
      }
      seen.add(id)
      return {
        id,
        name: optionalString(entry.name, `${path}.name`),
        group: optionalString(entry.group, `${path}.group`),
        summary: optionalString(entry.summary, `${path}.summary`),
        inputs: optionalString(entry.inputs, `${path}.inputs`),
        outputs: optionalString(entry.outputs, `${path}.outputs`),
        instructions: optionalString(entry.instructions, `${path}.instructions`),
        skills: optionalIdArray(entry.skills, `${path}.skills`)
      }
    })
  }

  let teams: ManifestTeamEntry[] | undefined
  if (raw.teams !== undefined) {
    if (!Array.isArray(raw.teams)) {
      throw new ManifestValidationError('teams', 'Must be an array.')
    }
    countItems(raw.teams.length, 'teams')
    const seen = new Set<string>()
    teams = raw.teams.map((entry, idx) => {
      const path = `teams[${idx}]`
      if (!isRecord(entry)) {
        throw new ManifestValidationError(path, 'Team entry must be an object.')
      }
      const id = requiredId(entry.id, `${path}.id`)
      if (seen.has(id)) {
        throw new ManifestValidationError(`${path}.id`, `Duplicate team ID "${id}".`)
      }
      seen.add(id)
      let members: ManifestTeamMemberEntry[] | undefined
      if (entry.members !== undefined) {
        if (!Array.isArray(entry.members)) {
          throw new ManifestValidationError(`${path}.members`, 'Must be an array.')
        }
        const memberIds = new Set<string>()
        members = entry.members.map((member, mIdx) => {
          const mPath = `${path}.members[${mIdx}]`
          if (typeof member === 'string') {
            const memberId = requiredId(member, mPath)
            if (memberIds.has(memberId)) {
              throw new ManifestValidationError(
                mPath,
                `Duplicate team member "${memberId}".`
              )
            }
            memberIds.add(memberId)
            return memberId
          }
          if (!isRecord(member)) {
            throw new ManifestValidationError(
              mPath,
              'Team member must be an ID string or member object.'
            )
          }
          const memberId = requiredId(member.id, `${mPath}.id`)
          if (memberIds.has(memberId)) {
            throw new ManifestValidationError(
              `${mPath}.id`,
              `Duplicate team member "${memberId}".`
            )
          }
          memberIds.add(memberId)
          return {
            id: memberId,
            name: optionalString(member.name, `${mPath}.name`),
            group: optionalString(member.group, `${mPath}.group`),
            summary: optionalString(member.summary, `${mPath}.summary`)
          }
        })
      }
      return {
        id,
        name: optionalString(entry.name, `${path}.name`),
        instructions: optionalString(entry.instructions, `${path}.instructions`),
        members
      }
    })
  }

  let workflows: ManifestWorkflowEntry[] | undefined
  if (raw.workflows !== undefined) {
    if (!Array.isArray(raw.workflows)) {
      throw new ManifestValidationError('workflows', 'Must be an array.')
    }
    countItems(raw.workflows.length, 'workflows')
    const seen = new Set<string>()
    workflows = raw.workflows.map((entry, idx) => {
      const path = `workflows[${idx}]`
      if (!isRecord(entry)) {
        throw new ManifestValidationError(path, 'Workflow entry must be an object.')
      }
      const id = requiredId(entry.id, `${path}.id`)
      if (seen.has(id)) {
        throw new ManifestValidationError(`${path}.id`, `Duplicate workflow ID "${id}".`)
      }
      seen.add(id)
      return {
        id,
        name: optionalString(entry.name, `${path}.name`),
        description: optionalString(entry.description, `${path}.description`),
        steps: validateWorkflowSteps(entry.steps, `${path}.steps`)
      }
    })
  }

  let skills: ManifestSkillEntry[] | undefined
  if (raw.skills !== undefined) {
    if (!Array.isArray(raw.skills)) {
      throw new ManifestValidationError('skills', 'Must be an array.')
    }
    countItems(raw.skills.length, 'skills')
    const seen = new Set<string>()
    skills = raw.skills.map((entry, idx) => {
      const path = `skills[${idx}]`
      if (!isRecord(entry)) {
        throw new ManifestValidationError(path, 'Skill entry must be an object.')
      }
      const id = requiredId(entry.id, `${path}.id`)
      if (seen.has(id)) {
        throw new ManifestValidationError(`${path}.id`, `Duplicate skill ID "${id}".`)
      }
      seen.add(id)
      return {
        id,
        description: optionalString(entry.description, `${path}.description`),
        instructions: optionalString(entry.instructions, `${path}.instructions`),
        agents: optionalIdArray(entry.agents, `${path}.agents`)
      }
    })
  }

  return {
    schema_version: '1.0',
    deployment_id: deploymentId,
    revision,
    generated_at: generatedAt,
    ...(target ? { target } : {}),
    ...(agents !== undefined ? { agents } : {}),
    ...(teams !== undefined ? { teams } : {}),
    ...(workflows !== undefined ? { workflows } : {}),
    ...(skills !== undefined ? { skills } : {})
  }
}

export type VerifiedDeploymentRecord = {
  deploymentId?: string
  revision?: string
}

/**
 * Determine manifest alignment against trusted deployment evidence.
 * Name, timestamp, os_id, or Agno version alone never grant "matched".
 */
export function evaluateManifestMatch(
  manifest: MetadataManifestV1 | undefined,
  boundDeploymentId?: string,
  verified?: VerifiedDeploymentRecord
): { status: MatchStatus; reason: string } {
  if (!manifest) {
    return {
      status: 'missing',
      reason: 'No metadata manifest is loaded for this connection.'
    }
  }
  if (boundDeploymentId && manifest.deployment_id !== boundDeploymentId) {
    return {
      status: 'outdated',
      reason: `Manifest deployment "${manifest.deployment_id}" does not match bound deployment "${boundDeploymentId}".`
    }
  }
  if (!verified?.deploymentId || !verified?.revision) {
    return {
      status: 'unverified',
      reason:
        'Unverified design reference: no trusted deployment revision record confirms this snapshot.'
    }
  }
  if (verified.deploymentId !== manifest.deployment_id) {
    return {
      status: 'outdated',
      reason: `Verified deployment "${verified.deploymentId}" differs from manifest deployment "${manifest.deployment_id}".`
    }
  }
  if (verified.revision !== manifest.revision) {
    return {
      status: 'outdated',
      reason: `Manifest revision "${manifest.revision}" differs from deployed revision "${verified.revision}".`
    }
  }
  return {
    status: 'matched',
    reason: `Matched deployment "${manifest.deployment_id}" at revision "${manifest.revision}".`
  }
}

export function manifestAgentToDefinition(
  manifest: MetadataManifestV1,
  entry: ManifestAgentEntry
): FactoryAgentDefinition {
  const skillMap = new Map(
    (manifest.skills ?? []).map((skill) => [skill.id, skill])
  )
  return {
    id: entry.id,
    name: entry.name || entry.id,
    group: entry.group || '',
    summary: entry.summary || '',
    inputs: entry.inputs || '',
    outputs: entry.outputs || '',
    skills: (entry.skills ?? []).map((skillId) => {
      const skill = skillMap.get(skillId)
      return {
        id: skillId,
        description: skill?.description || '',
        instructions: skill?.instructions || ''
      }
    }),
    instructions: entry.instructions || '',
    revision: manifest.revision,
    source: `Manifest v${manifest.schema_version} (${manifest.deployment_id})`
  }
}

export function manifestTeamToDefinition(
  manifest: MetadataManifestV1,
  entry: ManifestTeamEntry
): FactoryTeamDefinition {
  const agentMap = new Map((manifest.agents ?? []).map((agent) => [agent.id, agent]))
  const members: FactoryTeamMember[] = (entry.members ?? []).map((member) => {
    if (typeof member === 'string') {
      const agent = agentMap.get(member)
      return {
        id: member,
        name: agent?.name || member,
        group: agent?.group || '',
        summary: agent?.summary || ''
      }
    }
    const agent = agentMap.get(member.id)
    return {
      id: member.id,
      name: member.name || agent?.name || member.id,
      group: member.group ?? agent?.group ?? '',
      summary: member.summary ?? agent?.summary ?? ''
    }
  })
  return {
    id: entry.id,
    name: entry.name || entry.id,
    members,
    instructions: entry.instructions || '',
    revision: manifest.revision,
    source: `Manifest v${manifest.schema_version} (${manifest.deployment_id})`
  }
}

export function manifestWorkflowToDefinition(
  manifest: MetadataManifestV1,
  entry: ManifestWorkflowEntry
): WorkflowDefinition {
  return {
    id: entry.id,
    name: entry.name || entry.id,
    description: entry.description,
    steps: entry.steps,
    revision: manifest.revision,
    source: 'Factory definition registry'
  }
}

export function manifestToSkillCatalog(
  manifest: MetadataManifestV1
): { revision: string; scope: string; skills: FactoryCatalogSkill[] } | undefined {
  if (manifest.skills === undefined) return undefined
  const agentMap = new Map((manifest.agents ?? []).map((agent) => [agent.id, agent]))
  return {
    revision: manifest.revision,
    scope: `Manifest v${manifest.schema_version} (${manifest.deployment_id})`,
    skills: manifest.skills.map((skill) => {
      const explicitAgents = skill.agents ?? []
      const inferredAgents =
        manifest.agents
          ?.filter((agent) => agent.skills?.includes(skill.id))
          .map((agent) => agent.id) ?? []
      const agentIds = Array.from(new Set([...explicitAgents, ...inferredAgents]))
      return {
        id: skill.id,
        description: skill.description || '',
        instructions: skill.instructions || '',
        agents: agentIds.map((agentId) => ({
          id: agentId,
          name: agentMap.get(agentId)?.name || agentId
        }))
      }
    })
  }
}
