// Read-only synthetic data shared by the manual workspace and frontend suites.
// No browser automation or network access.
window.installControlData = (f, scenario, manual = false) => {
  const { json, page } = f
  const now = Math.floor(Date.now() / 1000)
  const workflow = { id: 'release', name: 'Software Delivery', db_id: 'main' }
  const sessions = ['052', '051', '050', '049', '048', '047'].map((n, i) => ({
    session_id: 'session-' + n,
    session_type: n === '048' ? 'agent' : 'workflow',
    session_name: workflow.name + ' · ' + n,
    workflow_id: workflow.id,
    db_id: 'main',
    created_at: now - 60 * i,
    updated_at: now - 60 * i
  }))
  const makeRun = (n, extra = {}) => {
    const fail = n === '052' || n === '047'
    return {
      ...sessions.find((s) => s.session_id === 'session-' + n),
      run_id: n,
      run_index: 1,
      status: fail ? 'FAILED' : n === '051' ? 'PAUSED' : 'COMPLETED',
      metrics: fail
        ? { duration_ms: 38000 }
        : { duration_seconds: 16, total_tokens: 8240 },
      tools: [{ tool_name: 'verify', name: 'verify', success: !fail }],
      run_input: 'PAY-482',
      content: fail ? 'Verification timed out' : 'Verification passed',
      error: fail ? 'Verification timeout' : null,
      step_results: [
        {
          step_id: 'delivery',
          step_name: 'Delivery',
          success: !fail,
          steps: [
            {
              step_id: 'verify',
              step_name: 'Verify',
              tools: [{ tool_name: 'check-results', success: !fail }],
              content: fail ? 'Check timeout' : 'Checks passed',
              success: !fail,
              metrics: { duration_seconds: fail ? 30 : 9 }
            }
          ]
        },
        {
          step_id: 'audit',
          step_name: 'Audit',
          steps: [{ step_id: 'verify', step_name: 'Verify', success: true }]
        },
        { step_id: 'repeat', step_name: 'Retry' },
        { step_id: 'repeat', step_name: 'Retry' },
        { step_id: 'attempt', step_name: 'Check', attempt: 1 },
        { step_id: 'attempt', step_name: 'Check', attempt: 2 },
        ...(fail ? [] : [{ step_id: 'sign', step_name: 'Sign', success: true }])
      ],
      ...extra
    }
  }
  const argument = 'private-fixture-field'
  f.frontendResponse = ({ id, path, params, method }, body) => {
    const uat = manual ? id === 'C' : id === 'U'
    const agent = {
      id: 'validator',
      name: 'Validation Agent',
      model: { id: uat ? 'Model A' : 'Model B', provider: 'Local' },
      tools: {
        tools: [
          {
            name: 'verify',
            parameters: { argument },
            ...(uat ? { version: 'v3' } : {})
          }
        ]
      },
      system_message: { instructions: argument }
    }
    const sameName = {
      id: 'other',
      name: agent.name,
      model: agent.model,
      tools: [
        { id: 'other-check', name: 'check' },
        { name: 'verify' },
        ...(uat ? [] : [{ id: 'release-check', name: 'check' }])
      ]
    }
    const team = {
      id: 'review',
      name: 'Release Board',
      model: agent.model,
      tools: [],
      members: [
        { id: 'validator', type: 'agent' },
        { id: 'peer', type: 'team' },
        { id: 'validator', type: 'agent' }
      ]
    }
    if (!uat) team.members.push(team.members.shift())
    const peer = {
      id: 'peer',
      name: 'Peer Review',
      model: agent.model,
      tools: [],
      members: [{ type: 'team', id: 'review' }]
    }
    const steps = [
      { name: 'Review', type: 'team', team: { id: 'review' } },
      {
        name: 'Gate',
        type: 'condition',
        steps: [
          { name: 'Validation', type: 'agent', agent: { id: 'validator' } }
        ],
        else_steps: [
          { name: 'Fallback', type: 'agent', agent: { id: 'validator' } }
        ]
      }
    ]
    if (!uat) steps.reverse()
    const config = {
      agents: [
        agent,
        sameName,
        { id: 'review', name: 'Review Agent' },
        ...(uat ? [{ id: 'uat', name: 'Staging Agent' }] : [])
      ],
      teams: [team, peer],
      workflows: [workflow],
      session: { dbs: [{ db_id: 'main' }, { db_id: 'archive' }] },
      private: argument
    }
    if (manual) {
      config.os_id = f.sampleId(id)
      config.agents.unshift({
        id: 'agent',
        name: 'Reviewer ' + id,
        db_id: 'main'
      })
      if (method === 'POST') {
        for (const kind of ['agent', 'team']) {
          const target = config[kind + 's'].find(
            (item) => path === '/' + kind + 's/' + item.id + '/runs'
          )
          if (target) return f.reply(id, kind, target, body)
        }
        return json({ detail: 'Unsupported sample request' }, 404)
      }
      if (path === '/agents/agent') return json(config.agents[0])
      if (path === '/info')
        return json({ os_id: config.os_id, agno_version: '3.2.1' })
    }
    const runLink = {
      workflow_id: 'release',
      session_id: 'session-052',
      run_id: '052'
    }
    const approval = {
      ...runLink,
      id: 'approval',
      source_name: 'PAY-482',
      status: 'pending',
      created_at: now - 12 * 60
    }
    const traces =
      params.get('run_id') === '052'
        ? [1, 2].map((n) => ({
            ...runLink,
            trace_id: 'trace-' + n,
            name: 'Verify trace ' + n,
            status: 'OK',
            total_spans: 1,
            duration: '1s',
            start_time: '2026-12-10T00:00:00Z',
            end_time: '2026-12-10T00:00:01Z',
            error_count: 0
          }))
        : []
    const type = params.get('type')
    const data = {
      '/health': { status: 'ok' },
      '/info': { agno_version: '3.2.1' },
      '/config': config,
      '/agents': config.agents,
      '/teams': config.teams,
      '/workflows': [workflow],
      '/agents/validator': agent,
      '/agents/other': sameName,
      '/agents/review': {
        ...agent,
        id: 'review',
        name: 'Review Agent',
        tools: []
      },
      '/agents/uat': { ...agent, id: 'uat', name: 'Staging Agent', tools: [] },
      '/teams/review': team,
      '/teams/peer': peer,
      '/workflows/release': { ...workflow, steps },
      '/sessions': page(
        params.get('db_id') === 'archive'
          ? []
          : type
            ? sessions.filter((s) => s.session_type === type)
            : sessions.slice(0, Number(params.get('limit')) || 5)
      ),
      '/queue/stats': { counts: { queued: 2 }, oldest_queued_age_seconds: 480 },
      '/queue/jobs': page([
        {
          id: 'job',
          status: 'queued',
          job_type: 'Verification',
          payload: argument,
          error: argument
        }
      ]),
      '/approvals': {
        data:
          params.get('page') === '2'
            ? [{ ...approval, id: 'second', source_name: 'Second page' }]
            : [
                approval,
                {
                  ...approval,
                  id: 'unknown',
                  source_name: 'No timestamp',
                  created_at: undefined
                },
                {
                  ...approval,
                  id: 'future',
                  source_name: 'Future timestamp',
                  created_at: now + 10000
                }
              ],
        meta: {
          page: Number(params.get('page')) || 1,
          total_pages: 2,
          total_count: 4,
          limit: 3
        }
      },
      '/schedules': page([
        {
          id: 'daily',
          name: 'Daily verification',
          target_type: 'workflow',
          target_id: 'release',
          enabled: true
        }
      ]),
      '/schedules/daily/runs': page([
        {
          ...runLink,
          id: 'history',
          schedule_id: 'daily',
          db_id: 'main',
          status: 'failed',
          triggered_at: now - 400
        }
      ]),
      '/trace_session_stats': page([]),
      '/traces': page(traces)
    }
    if (!manual && path === '/agents/review' && !uat) return json({}, 403)
    if (Object.hasOwn(data, path)) return json(data[path])
    const match = path.match(
      /^\/sessions\/session-(\d+)\/(run-previews|runs|compactions)(?:\/(.+))?$/
    )
    if (match) {
      const [, n, section, runId] = match
      if (
        manual &&
        (!sessions.some((s) => s.session_id === 'session-' + n) ||
          (runId && (section !== 'runs' || runId !== n)))
      )
        return json({ detail: 'Unknown sample run' }, 404)
      const run = makeRun(n)
      if (section === 'compactions') return json([])
      if (section === 'run-previews')
        return json([
          run,
          {
            ...run,
            run_id: 'child',
            created_at: now + 1,
            parent_run_id: n,
            status: 'FAILED'
          },
          {
            ...run,
            run_id: 'old-parent',
            created_at: now - 999,
            status: 'FAILED'
          }
        ])
      if (runId)
        return json({
          ...run,
          run_id: runId,
          ...(params.get('db_id') === 'archive'
            ? { db_id: 'archive', workflow_id: 'unrelated' }
            : {})
        })
      if (scenario === 'compare' && params.has('limit')) {
        if (n === '052')
          return json(
            page([
              run,
              { ...run, run_id: 'child', parent_run_id: '052' },
              { ...run, run_id: 'different-db', db_id: 'archive' },
              { ...run, run_id: 'wrong-id', workflow_id: 'another' }
            ])
          )
        if (n === '048') {
          if (params.get('before_run_index') === '1')
            return json(page([{ ...run, run_id: 'earlier', run_index: 0 }]))
          const items = [
            'slow',
            'denied',
            'unknown',
            'zero',
            'negative',
            'version',
            'db',
            'component',
            'session'
          ].map((run_id, i) => ({ ...run, run_id, run_index: i + 2 }))
          const payload = page([run, ...items])
          payload.meta.has_more = true
          return json(payload)
        }
      }
      return json({ ...page([run]), has_more: false })
    }
    return json({}, 404)
  }
  return { now, argument, workflow, makeRun }
}
