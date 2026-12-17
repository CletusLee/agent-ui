import { readFile } from 'node:fs/promises'
import { enforceManagedLegacyRoute } from '@/lib/server/controlPlane/http'
import {
  checkProviderServerAuth,
  errorJsonResponse,
  fetchGitHubIssues,
  fetchGitLabIssues,
  fetchJiraIssues,
  fetchUpstreamJson,
  ProviderRouteError,
  safeHttpsOrLoopbackUrl
} from '@/lib/server/thirdPartyAdapters'
import type { WorkItemSummary } from '@/providers/types'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

function normalizeWorkItems(raw: unknown, sourceLabel: string): WorkItemSummary[] {
  const record =
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {}
  const rows = Array.isArray(raw)
    ? raw
    : Array.isArray(record.work_items)
      ? record.work_items
      : []
  return rows.flatMap((row) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return []
    const item = row as Record<string, unknown>
    if (typeof item.id !== 'string' || !item.id.trim()) return []
    const scenarios = Array.isArray(item.scenarios)
      ? item.scenarios.flatMap((s) => {
          if (!s || typeof s !== 'object' || Array.isArray(s)) return []
          const sr = s as Record<string, unknown>
          if (typeof sr.id !== 'string' || !sr.id.trim()) return []
          return [
            {
              id: sr.id,
              recommendation:
                typeof sr.recommendation === 'string' ? sr.recommendation : '',
              reason: typeof sr.reason === 'string' ? sr.reason : ''
            }
          ]
        })
      : []
    return [
      {
        id: item.id,
        title: typeof item.title === 'string' ? item.title : item.id,
        problem: typeof item.problem === 'string' ? item.problem : '',
        acceptance_criteria: Array.isArray(item.acceptance_criteria)
          ? item.acceptance_criteria.filter(
              (c): c is string => typeof c === 'string'
            )
          : [],
        scenarios,
        sourceLabel:
          typeof item.sourceLabel === 'string' ? item.sourceLabel : sourceLabel,
        externalUrl:
          typeof item.externalUrl === 'string' ? item.externalUrl : undefined
      }
    ]
  })
}

export async function GET(request: Request) {
  const blocked = await enforceManagedLegacyRoute(request, 'provider.read')
  if (blocked) return blocked
  try {
    checkProviderServerAuth(request)
    const incomingUrl = new URL(request.url)
    const source = incomingUrl.searchParams.get('source')?.trim() || 'server'
    const target = incomingUrl.searchParams.get('target')?.trim() || ''

    if (source === 'github') {
      const items = await fetchGitHubIssues(target, request.signal)
      return Response.json(
        { scope: `GitHub (${target || 'default'})`, work_items: items },
        { headers: { 'Cache-Control': 'no-store' } }
      )
    }

    if (source === 'gitlab') {
      const items = await fetchGitLabIssues(target, request.signal)
      return Response.json(
        { scope: `GitLab (${target || 'default'})`, work_items: items },
        { headers: { 'Cache-Control': 'no-store' } }
      )
    }

    if (source === 'jira') {
      const items = await fetchJiraIssues(target, request.signal)
      return Response.json(
        { scope: `Jira (${target || 'default'})`, work_items: items },
        { headers: { 'Cache-Control': 'no-store' } }
      )
    }

    if (source !== 'server') {
      throw new ProviderRouteError(400, 'invalid_source', `Unsupported work item source "${source}".`)
    }

    const configuredUrl = process.env.AGENT_UI_WORK_ITEMS_URL?.trim()
    if (configuredUrl) {
      const url = safeHttpsOrLoopbackUrl(configuredUrl, 'Work items URL')
      const headers: HeadersInit = { Accept: 'application/json' }
      const token = process.env.AGENT_UI_WORK_ITEMS_TOKEN?.trim()
      if (token) headers['Authorization'] = `Bearer ${token}`
      const payload = await fetchUpstreamJson<unknown>(
        url.href,
        { method: 'GET', headers, signal: request.signal },
        'Work items service'
      )
      return Response.json(
        {
          scope: 'Configured server work items service',
          work_items: normalizeWorkItems(payload, 'Work items service')
        },
        { headers: { 'Cache-Control': 'no-store' } }
      )
    }

    const configuredFile = process.env.AGENT_UI_WORK_ITEMS_FILE?.trim()
    if (configuredFile) {
      const raw = await readFile(configuredFile, 'utf8')
      const parsed = JSON.parse(raw) as unknown
      return Response.json(
        {
          scope: 'Server work items snapshot',
          work_items: normalizeWorkItems(parsed, 'Server snapshot')
        },
        { headers: { 'Cache-Control': 'no-store' } }
      )
    }

    throw new ProviderRouteError(
      503,
      'not_configured',
      'No server-side work item source is configured.'
    )
  } catch (error) {
    return errorJsonResponse(error)
  }
}
