'use client'

import Link from 'next/link'
import { BookOpen, ChevronRight, History, Wrench } from 'lucide-react'
import { useQueryState } from 'nuqs'
import { useCapabilities } from '@/hooks/useCapabilities'
import { chatHistoryIssue } from '@/control/workspaceRoutes'

import type { ChatMessage, ReferenceData, ToolCall } from '@/types/os'
import { AgentMessage, UserMessage } from './MessageItem'
import ChatBlankState from './ChatBlankState'

const evidenceSummary = 'flex cursor-pointer list-none items-center gap-2 rounded-md px-2.5 py-2 text-xs font-semibold text-primary hover:bg-accent [&::-webkit-details-marker]:hidden'

function ToolEvidence({ tools }: { tools: ToolCall[] }) {
  return (
    <details className="group rounded-md border border-primary/10">
      <summary className={evidenceSummary}>
        <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-muted group-open:rotate-90" />
        <Wrench aria-hidden="true" className="size-3.5 shrink-0 text-brand" />
        Tools and delegation
        <span className="ml-auto text-muted">{tools.length}</span>
      </summary>
      <ul className="space-y-1 border-t border-primary/10 p-2">
        {tools.map((tool, index) => (
          <li key={tool.tool_call_id || tool.tool_name + '-' + index} className="flex min-w-0 flex-wrap items-center gap-2 rounded bg-primaryAccent/55 px-2 py-1.5">
            <span className="min-w-0 flex-1 break-all font-mono text-[11px] text-primary">{tool.tool_name || 'Unnamed tool'}</span>
            {tool.tool_call_error && <span className="text-[11px] font-medium text-destructive">Failed</span>}
          </li>
        ))}
      </ul>
    </details>
  )
}

function ReferenceEvidence({ references }: { references: ReferenceData[] }) {
  const count = references.reduce((total, entry) => total + entry.references.length, 0)
  return (
    <details className="group rounded-md border border-primary/10">
      <summary className={evidenceSummary}>
        <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-muted group-open:rotate-90" />
        <BookOpen aria-hidden="true" className="size-3.5 shrink-0 text-brand" />
        References
        <span className="ml-auto text-muted">{count}</span>
      </summary>
      <ul className="space-y-2 border-t border-primary/10 p-2">
        {references.flatMap((entry, groupIndex) => entry.references.map((reference, index) => (
          <li key={groupIndex + '-' + index} className="rounded bg-primaryAccent/55 p-2 text-xs">
            <p className="break-words font-semibold text-primary [overflow-wrap:anywhere]">{reference.name || 'Unnamed reference'}</p>
            {reference.content && <p className="mt-1 max-h-36 overflow-auto whitespace-pre-wrap break-words text-muted [overflow-wrap:anywhere]">{reference.content}</p>}
          </li>
        )))}
      </ul>
    </details>
  )
}

function Messages({ messages }: { messages: ChatMessage[] }) {
  const [agent] = useQueryState('agent')
  const [team] = useQueryState('team')
  const [session] = useQueryState('session')
  const [dbId] = useQueryState('db_id')
  const componentId = team || agent
  const caps = useCapabilities()
  const canOpenRun = !chatHistoryIssue(caps) && caps.allowed('runDetail')

  if (messages.length === 0) return <ChatBlankState />

  return (
    <ol className="space-y-5">
      {messages.map((message, index) => {
        const key = message.role + '-' + message.created_at + '-' + index
        if (message.role !== 'agent') return <li key={key}><UserMessage message={message} /></li>

        const references = message.extra_data?.references
        const reasoning = message.extra_data?.reasoning_steps
        const runParams = canOpenRun && componentId && session && message.run_id
          ? new URLSearchParams({
              view: 'runs', session_type: team ? 'team' : 'agent', component_id: componentId,
              session_id: session, run_id: message.run_id
            })
          : null
        if (dbId) runParams?.set('db_id', dbId)

        return (
          <li key={key} className="min-w-0 space-y-2 rounded-xl border border-primary/10 bg-card p-3 sm:p-4">
            <AgentMessage message={message} isLastMessage={index === messages.length - 1} />
            <div className="space-y-1.5 sm:pl-9">
              {Boolean(message.tool_calls?.length) && <ToolEvidence tools={message.tool_calls!} />}
              {Boolean(references?.some((entry) => entry.references.length > 0)) && <ReferenceEvidence references={references!} />}
              {Boolean(reasoning?.length) && (
                <details className="group rounded-md border border-primary/10">
                  <summary className={evidenceSummary}>
                    <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-muted group-open:rotate-90" /> Reasoning steps
                    <span className="ml-auto text-muted">{reasoning?.length}</span>
                  </summary>
                  <ol className="list-decimal space-y-1 border-t border-primary/10 py-2 pl-8 pr-2 text-xs text-muted">
                    {reasoning?.map((step, stepIndex) => <li key={stepIndex} className="break-words">{step.title}</li>)}
                  </ol>
                </details>
              )}
              {(runParams || message.run_status) && (
                <div className="flex flex-wrap items-center gap-3 pt-1 text-xs">
                  {message.run_status && (
                    <span className={'rounded-md px-2 py-0.5 font-medium ' + (
                      message.run_status.toUpperCase() === 'COMPLETED' ? 'bg-positive/10 text-positive'
                        : ['ERROR', 'FAILED'].includes(message.run_status.toUpperCase()) ? 'bg-destructive/10 text-destructive'
                          : 'bg-primaryAccent text-muted'
                    )}>{message.run_status}</span>
                  )}
                  {runParams && (
                    <Link
                      href={'/?' + runParams.toString()}
                      className="inline-flex items-center gap-1.5 rounded-sm font-semibold text-brand hover:underline"
                      aria-label={'View run ' + message.run_id}
                    >
                      <History aria-hidden="true" className="size-3.5" /> View run
                    </Link>
                  )}
                </div>
              )}
            </div>
          </li>
        )
      })}
    </ol>
  )
}

export default Messages
