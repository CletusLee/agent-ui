import type { WorkItemSummary } from '@/providers/types'

export class ProviderRouteError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string
  ) {
    super(message)
    this.name = 'ProviderRouteError'
  }
}

export function checkProviderServerAuth(request: Request): void {
  const required = process.env.AGENT_UI_PROVIDER_TOKEN?.trim()
  if (!required) return
  const auth = request.headers.get('authorization') || ''
  const custom = request.headers.get('x-provider-token') || ''
  const provided = auth.startsWith('Bearer ') ? auth.slice(7).trim() : custom.trim()
  if (!provided || provided !== required) {
    throw new ProviderRouteError(
      401,
      'unauthorized',
      'Provider server authorization is required.'
    )
  }
}

export function parseAllowlist(raw: string | undefined): string[] {
  if (!raw) return []
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
}

export function assertAllowedTarget(
  target: string,
  allowlistEnv: string | undefined,
  label: string
): string {
  const clean = target.trim()
  if (!clean || clean.includes('..') || /[\s?#\\]/.test(clean)) {
    throw new ProviderRouteError(400, 'invalid_target', `Invalid ${label} target.`)
  }
  const allowlist = parseAllowlist(allowlistEnv)
  if (allowlist.length > 0 && !allowlist.includes(clean)) {
    throw new ProviderRouteError(
      403,
      'target_not_allowed',
      `${label} "${clean}" is not in the server allowlist.`
    )
  }
  return clean
}

export function safeHttpsOrLoopbackUrl(raw: string, label: string): URL {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    throw new ProviderRouteError(503, 'not_configured', `${label} URL is invalid.`)
  }
  const loopback =
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    throw new ProviderRouteError(
      503,
      'not_configured',
      `${label} must use HTTPS (or HTTP on loopback).`
    )
  }
  if (url.username || url.password) {
    throw new ProviderRouteError(
      503,
      'not_configured',
      `${label} URL must not embed credentials.`
    )
  }
  return url
}

export async function fetchUpstreamJson<T>(
  url: string,
  init: RequestInit,
  serviceLabel: string
): Promise<T> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 15_000)
  const signal = init.signal
    ? AbortSignal.any([init.signal, controller.signal])
    : controller.signal
  try {
    const response = await fetch(url, {
      ...init,
      redirect: 'error',
      cache: 'no-store',
      signal
    })
    if (response.status === 401) {
      throw new ProviderRouteError(
        401,
        'upstream_unauthorized',
        `${serviceLabel} rejected the configured server credentials.`
      )
    }
    if (response.status === 403) {
      throw new ProviderRouteError(
        403,
        'upstream_restricted',
        `${serviceLabel} denied access to the requested resource.`
      )
    }
    if (response.status === 404) {
      throw new ProviderRouteError(
        404,
        'not_found',
        `${serviceLabel} resource was not found.`
      )
    }
    if (!response.ok) {
      throw new ProviderRouteError(
        response.status >= 500 ? 502 : response.status,
        'upstream_error',
        `${serviceLabel} returned HTTP ${response.status}.`
      )
    }
    return (await response.json()) as T
  } catch (error) {
    if (error instanceof ProviderRouteError) throw error
    if (controller.signal.aborted) {
      throw new ProviderRouteError(
        504,
        'timeout',
        `${serviceLabel} request timed out.`
      )
    }
    throw new ProviderRouteError(
      502,
      'upstream_unreachable',
      `${serviceLabel} could not be reached.`
    )
  } finally {
    clearTimeout(timeout)
  }
}

export function errorJsonResponse(error: unknown): Response {
  if (error instanceof ProviderRouteError) {
    return Response.json(
      { code: error.code, detail: error.message },
      { status: error.status, headers: { 'Cache-Control': 'no-store' } }
    )
  }
  return Response.json(
    { code: 'internal_error', detail: 'Provider request failed.' },
    { status: 500, headers: { 'Cache-Control': 'no-store' } }
  )
}

function splitAcceptanceCriteria(body: string): string[] {
  return body
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^[-*]\s+/.test(line))
    .map((line) => line.replace(/^[-*]\s+(?:\[[ xX]\]\s+)?/, '').trim())
    .filter(Boolean)
    .slice(0, 12)
}

export async function fetchGitHubIssues(
  repoInput: string,
  signal?: AbortSignal
): Promise<WorkItemSummary[]> {
  const token = process.env.GITHUB_TOKEN?.trim()
  if (!token) {
    throw new ProviderRouteError(
      503,
      'not_configured',
      'GitHub provider token is not configured on the UI server.'
    )
  }
  const repo = assertAllowedTarget(
    repoInput || process.env.GITHUB_DEFAULT_REPO || '',
    process.env.GITHUB_ALLOWED_REPOS,
    'GitHub repository'
  )
  const parts = repo.split('/')
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new ProviderRouteError(
      400,
      'invalid_target',
      'GitHub repository must use owner/repo format.'
    )
  }
  const apiBase = (
    process.env.GITHUB_API_URL?.trim() || 'https://api.github.com'
  ).replace(/\/+$/, '')
  const baseUrl = safeHttpsOrLoopbackUrl(apiBase, 'GitHub API')
  const url = `${baseUrl.origin}${baseUrl.pathname.replace(/\/+$/, '')}/repos/${encodeURIComponent(parts[0])}/${encodeURIComponent(parts[1])}/issues?state=open&per_page=25`
  const issues = await fetchUpstreamJson<Array<Record<string, unknown>>>(
    url,
    {
      method: 'GET',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'User-Agent': 'agent-ui-provider'
      },
      signal
    },
    'GitHub'
  )
  if (!Array.isArray(issues)) {
    throw new ProviderRouteError(502, 'invalid_format', 'Unexpected GitHub issues payload.')
  }
  return issues
    .filter((issue) => !issue.pull_request)
    .map((issue) => {
      const num = String(issue.number ?? '')
      const title = typeof issue.title === 'string' ? issue.title : `Issue #${num}`
      const body = typeof issue.body === 'string' ? issue.body : ''
      return {
        id: `GH-${num}`,
        title,
        problem: body.slice(0, 1200) || title,
        acceptance_criteria: splitAcceptanceCriteria(body),
        scenarios: [],
        sourceLabel: `GitHub ${repo}#${num}`,
        externalUrl: typeof issue.html_url === 'string' ? issue.html_url : undefined
      }
    })
}

export async function fetchGitLabIssues(
  projectInput: string,
  signal?: AbortSignal
): Promise<WorkItemSummary[]> {
  const token = process.env.GITLAB_TOKEN?.trim()
  if (!token) {
    throw new ProviderRouteError(
      503,
      'not_configured',
      'GitLab provider token is not configured on the UI server.'
    )
  }
  const project = assertAllowedTarget(
    projectInput || process.env.GITLAB_DEFAULT_PROJECT || '',
    process.env.GITLAB_ALLOWED_PROJECTS,
    'GitLab project'
  )
  const apiBase = (
    process.env.GITLAB_BASE_URL?.trim() || 'https://gitlab.com'
  ).replace(/\/+$/, '')
  const baseUrl = safeHttpsOrLoopbackUrl(apiBase, 'GitLab')
  const url = `${baseUrl.origin}/api/v4/projects/${encodeURIComponent(project)}/issues?state=opened&per_page=25`
  const issues = await fetchUpstreamJson<Array<Record<string, unknown>>>(
    url,
    {
      method: 'GET',
      headers: {
        'PRIVATE-TOKEN': token
      },
      signal
    },
    'GitLab'
  )
  if (!Array.isArray(issues)) {
    throw new ProviderRouteError(502, 'invalid_format', 'Unexpected GitLab issues payload.')
  }
  return issues.map((issue) => {
    const iid = String(issue.iid ?? '')
    const title = typeof issue.title === 'string' ? issue.title : `Issue #${iid}`
    const description = typeof issue.description === 'string' ? issue.description : ''
    return {
      id: `GL-${iid}`,
      title,
      problem: description.slice(0, 1200) || title,
      acceptance_criteria: splitAcceptanceCriteria(description),
      scenarios: [],
      sourceLabel: `GitLab ${project}#${iid}`,
      externalUrl: typeof issue.web_url === 'string' ? issue.web_url : undefined
    }
  })
}

export async function fetchJiraIssues(
  projectInput: string,
  signal?: AbortSignal
): Promise<WorkItemSummary[]> {
  const baseRaw = process.env.JIRA_BASE_URL?.trim()
  const email = process.env.JIRA_EMAIL?.trim()
  const token = process.env.JIRA_API_TOKEN?.trim()
  if (!baseRaw || !token) {
    throw new ProviderRouteError(
      503,
      'not_configured',
      'Jira provider credentials are not configured on the UI server.'
    )
  }
  const project = assertAllowedTarget(
    projectInput || process.env.JIRA_DEFAULT_PROJECT || '',
    process.env.JIRA_ALLOWED_PROJECTS,
    'Jira project'
  )
  if (!/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(project)) {
    throw new ProviderRouteError(400, 'invalid_target', 'Invalid Jira project key.')
  }
  const baseUrl = safeHttpsOrLoopbackUrl(baseRaw, 'Jira')
  const jql = `project = "${project}" ORDER BY updated DESC`
  const url = `${baseUrl.origin}/rest/api/3/search/jql?jql=${encodeURIComponent(jql)}&maxResults=25&fields=summary,description,status`
  const authHeader = email
    ? `Basic ${Buffer.from(`${email}:${token}`).toString('base64')}`
    : `Bearer ${token}`
  const payload = await fetchUpstreamJson<{ issues?: Array<Record<string, unknown>> }>(
    url,
    {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: authHeader
      },
      signal
    },
    'Jira'
  )
  const issues = Array.isArray(payload?.issues) ? payload.issues : []
  return issues.map((issue) => {
    const key = typeof issue.key === 'string' ? issue.key : String(issue.id ?? '')
    const fields =
      issue.fields && typeof issue.fields === 'object'
        ? (issue.fields as Record<string, unknown>)
        : {}
    const summary = typeof fields.summary === 'string' ? fields.summary : key
    const description =
      typeof fields.description === 'string'
        ? fields.description
        : fields.description
          ? JSON.stringify(fields.description)
          : summary
    return {
      id: key,
      title: summary,
      problem: description.slice(0, 1200),
      acceptance_criteria: splitAcceptanceCriteria(description),
      scenarios: [],
      sourceLabel: `Jira ${key}`,
      externalUrl: `${baseUrl.origin}/browse/${encodeURIComponent(key)}`
    }
  })
}

export async function fetchGitManifestFile(
  source: 'github' | 'gitlab',
  params: { target: string; path: string; ref?: string },
  signal?: AbortSignal
): Promise<string> {
  const filePath = params.path.trim().replace(/^\/+/, '')
  if (!filePath || filePath.includes('..') || !filePath.endsWith('.json')) {
    throw new ProviderRouteError(
      400,
      'invalid_path',
      'Manifest path must be a relative .json file path.'
    )
  }
  const ref = params.ref?.trim() || 'main'
  if (!/^[A-Za-z0-9._/-]{1,128}$/.test(ref) || ref.includes('..')) {
    throw new ProviderRouteError(400, 'invalid_ref', 'Invalid Git ref.')
  }

  if (source === 'github') {
    const token = process.env.GITHUB_TOKEN?.trim()
    if (!token) {
      throw new ProviderRouteError(
        503,
        'not_configured',
        'GitHub token is not configured on the UI server.'
      )
    }
    const repo = assertAllowedTarget(
      params.target,
      process.env.GITHUB_ALLOWED_REPOS,
      'GitHub repository'
    )
    const [owner, name] = repo.split('/')
    if (!owner || !name) {
      throw new ProviderRouteError(400, 'invalid_target', 'Expected owner/repo.')
    }
    const apiBase = (
      process.env.GITHUB_API_URL?.trim() || 'https://api.github.com'
    ).replace(/\/+$/, '')
    const baseUrl = safeHttpsOrLoopbackUrl(apiBase, 'GitHub API')
    const url = `${baseUrl.origin}${baseUrl.pathname.replace(/\/+$/, '')}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/contents/${filePath.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(ref)}`
    const payload = await fetchUpstreamJson<{ content?: string; encoding?: string }>(
      url,
      {
        method: 'GET',
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${token}`,
          'User-Agent': 'agent-ui-provider'
        },
        signal
      },
      'GitHub'
    )
    if (typeof payload.content !== 'string' || payload.encoding !== 'base64') {
      throw new ProviderRouteError(502, 'invalid_format', 'GitHub did not return base64 file contents.')
    }
    return Buffer.from(payload.content, 'base64').toString('utf8')
  }

  const token = process.env.GITLAB_TOKEN?.trim()
  if (!token) {
    throw new ProviderRouteError(
      503,
      'not_configured',
      'GitLab token is not configured on the UI server.'
    )
  }
  const project = assertAllowedTarget(
    params.target,
    process.env.GITLAB_ALLOWED_PROJECTS,
    'GitLab project'
  )
  const apiBase = (
    process.env.GITLAB_BASE_URL?.trim() || 'https://gitlab.com'
  ).replace(/\/+$/, '')
  const baseUrl = safeHttpsOrLoopbackUrl(apiBase, 'GitLab')
  const url = `${baseUrl.origin}/api/v4/projects/${encodeURIComponent(project)}/repository/files/${encodeURIComponent(filePath)}/raw?ref=${encodeURIComponent(ref)}`
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 15_000)
  const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: { 'PRIVATE-TOKEN': token },
      redirect: 'error',
      cache: 'no-store',
      signal: combined
    })
    if (!response.ok) {
      throw new ProviderRouteError(
        response.status === 404 ? 404 : response.status === 401 ? 401 : 502,
        'upstream_error',
        `GitLab returned HTTP ${response.status}.`
      )
    }
    return await response.text()
  } finally {
    clearTimeout(timeout)
  }
}
