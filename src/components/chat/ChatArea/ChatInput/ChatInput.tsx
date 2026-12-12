'use client'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { TextArea } from '@/components/ui/textarea'
import { Button } from '@/components/ui/button'
import { useStore } from '@/store'
import useAIChatStreamHandler from '@/hooks/useAIStreamHandler'
import { useQueryState } from 'nuqs'
import { Paperclip, Send, Square, X } from 'lucide-react'
import { constructEndpointUrl } from '@/lib/constructEndpointUrl'

const ChatInput = ({ canSend, hasHistory }: { canSend: boolean; hasHistory: boolean }) => {
  const { chatInputRef } = useStore()

  const {
    handleStreamResponse,
    continuePausedRun,
    resumeInterruptedRun,
    restoreRecoverableRun,
    stopRun,
    isStopping
  } = useAIChatStreamHandler()
  const [selectedAgent] = useQueryState('agent')
  const [teamId] = useQueryState('team')
  const [sessionId] = useQueryState('session')
  const [runId] = useQueryState('run_id')
  const [inputMessage, setInputMessage] = useState('')
  const [selectedFiles, setSelectedFiles] = useState<File[]>([])
  const [runInBackground, setRunInBackground] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const isStreaming = useStore((state) => state.isStreaming)
  const hasSelectedRunMessages = useStore((state) => {
    const userMessage = state.messages[state.messages.length - 2]
    const agentMessage = state.messages[state.messages.length - 1]
    return Boolean(
      runId &&
        userMessage?.role === 'user' &&
        agentMessage?.role === 'agent' &&
        userMessage.run_id === runId &&
        agentMessage.run_id === runId
    )
  })
  const pausedChatRun = useStore((state) => state.pausedChatRun)
  const recoverableChatRun = useStore((state) => state.recoverableChatRun)
  const selectedEndpoint = useStore((state) => state.selectedEndpoint)
  const currentMode = teamId ? 'team' : 'agent'
  const currentComponentId = teamId ?? selectedAgent
  useEffect(() => {
    restoreRecoverableRun()
  }, [restoreRecoverableRun, hasSelectedRunMessages])

  const canContinuePausedRun = Boolean(
    pausedChatRun &&
      pausedChatRun.runId &&
      pausedChatRun.runId === runId &&
      pausedChatRun.sessionId === sessionId &&
      pausedChatRun.endpoint === constructEndpointUrl(selectedEndpoint) &&
      pausedChatRun.mode === currentMode &&
      pausedChatRun.componentId === currentComponentId
  )
  const canResumeInterruptedRun = Boolean(
    recoverableChatRun &&
      recoverableChatRun.runId &&
      recoverableChatRun.runId === runId &&
      recoverableChatRun.sessionId === sessionId &&
      recoverableChatRun.endpoint === constructEndpointUrl(selectedEndpoint) &&
      recoverableChatRun.mode === currentMode &&
      recoverableChatRun.componentId === currentComponentId
  )

  const handleFileSelection = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.currentTarget.files ?? [])
    if (files.length > 0) {
      setSelectedFiles((currentFiles) => [...currentFiles, ...files])
    }
    event.currentTarget.value = ''
  }

  const removeFile = (fileIndex: number) => {
    setSelectedFiles((currentFiles) =>
      currentFiles.filter((_, index) => index !== fileIndex)
    )
  }
  const handleStop = async () => {
    try {
      const result = await stopRun()
      if (result === 'cancelled') {
        toast.success('Run cancelled')
      } else if (result === 'local-only') {
        toast.warning(
          'Chat stream stopped locally. The AgentOS run may still be running because its run ID was not received.'
        )
      }
    } catch (error) {
      toast.error(
        `Unable to cancel run: ${
          error instanceof Error ? error.message : String(error)
        }`
      )
    }
  }
  const handleSubmit = async () => {
    const messageText = inputMessage.trim()
    if (!canSend || isStopping || useStore.getState().isStreaming || (!messageText && selectedFiles.length === 0)) return

    const fileNames = selectedFiles.map((file) => file.name)
    const message = selectedFiles.length
      ? `${messageText || 'Please review the attached files.'}\n\nAttached files: ${fileNames.join(', ')}`
      : messageText
    const formData = new FormData()
    formData.append('message', message)
    formData.append('background', String(runInBackground && hasHistory))
    selectedFiles.forEach((file) => formData.append('files', file, file.name))

    setInputMessage('')
    setSelectedFiles([])

    try {
      await handleStreamResponse(formData)
    } catch (error) {
      toast.error(
        `Error in handleSubmit: ${
          error instanceof Error ? error.message : String(error)
        }`
      )
    }
  }

  const handleContinue = async () => {
    if (!canContinuePausedRun || selectedFiles.length > 0) return
    const message = inputMessage
    setInputMessage('')
    try {
      await continuePausedRun(message, runInBackground && hasHistory)
    } catch (error) {
      setInputMessage(message)
      toast.error(
        `Unable to continue run: ${
          error instanceof Error ? error.message : String(error)
        }`
      )
    }
  }

  const handleResume = async () => {
    if (!canResumeInterruptedRun) return
    try {
      await resumeInterruptedRun()
    } catch (error) {
      toast.error(
        `Unable to resume run: ${
          error instanceof Error ? error.message : String(error)
        }`
      )
    }
  }

  return (
    <form
      data-unsent={Boolean(inputMessage.trim() || selectedFiles.length)}
      aria-label="Chat composer"
      className="mx-auto w-full min-w-0 max-w-4xl rounded-xl border border-primary/15 bg-background p-2 shadow-sm"
      onSubmit={(event) => {
        event.preventDefault()
        void handleSubmit()
      }}
    >
      {selectedFiles.length > 0 && (
        <ul aria-label="Selected attachments" className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto px-1 pb-2">
          {selectedFiles.map((file, index) => (
            <li key={file.name + '-' + file.size + '-' + index} className="flex min-w-0 max-w-full items-center gap-1 rounded-md border border-primary/10 bg-accent px-2 text-xs text-primary" title={file.name}>
              <Paperclip aria-hidden="true" className="size-3 shrink-0 text-muted" />
              <span className="max-w-56 truncate">{file.name}</span>
              <Button type="button" variant="ghost" size="icon" aria-label={'Remove ' + file.name} onClick={() => removeFile(index)} className="size-6 shrink-0 p-0">
                <X aria-hidden="true" className="size-3.5" />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <TextArea
        aria-label="Message"
        placeholder={canSend ? 'Write a message…' : 'Select an Agent or Team to send a message'}
        value={inputMessage}
        onChange={(event) => setInputMessage(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.shiftKey || isStreaming) return
          event.preventDefault()
          if (canContinuePausedRun && selectedFiles.length === 0) {
            void handleContinue()
          } else {
            void handleSubmit()
          }
        }}
        className="min-w-0 rounded-md border-transparent bg-primaryAccent/35 text-primary shadow-none placeholder:text-muted"
        disabled={!canSend}
        ref={chatInputRef}
      />
      <input
        ref={fileInputRef}
        type="file"
        multiple
        hidden
        aria-label="Choose files to attach"
        disabled={!canSend || isStreaming || isStopping}
        onChange={handleFileSelection}
      />
      <div className="flex flex-wrap items-center justify-between gap-2 px-1 pt-1">
        <div className="flex min-w-0 flex-wrap items-center gap-2 sm:gap-4">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!canSend || isStreaming || isStopping}
            onClick={() => fileInputRef.current?.click()}
            className="h-8 gap-1.5 px-2.5 text-xs"
          >
            <Paperclip aria-hidden="true" className="size-3.5" /> Attach files
          </Button>
          <label className="inline-flex min-w-0 items-center gap-2 text-xs text-muted">
            <input
              type="checkbox"
              checked={runInBackground && hasHistory}
              onChange={(event) => setRunInBackground(event.currentTarget.checked)}
              disabled={!canSend || !hasHistory || isStreaming || isStopping || canResumeInterruptedRun}
              className="shrink-0 accent-brand"
            />
            <span title={!hasHistory ? 'Requires session storage on the selected component' : undefined}>Allow reconnection</span>
          </label>
        </div>
        <div className="flex max-w-full flex-wrap items-center gap-2">
          {isStreaming ? (
            <Button type="button" size="sm" onClick={() => void handleStop()} disabled={isStopping} variant="destructive" className="h-8 gap-1.5">
              <Square aria-hidden="true" className="size-3" /> {isStopping ? 'Stopping…' : 'Stop'}
            </Button>
          ) : (
            <>
              {canContinuePausedRun && (
                <Button type="button" size="sm" onClick={() => void handleContinue()} disabled={isStopping || selectedFiles.length > 0} variant="outline" className="h-8">
                  Continue run
                </Button>
              )}
              {canResumeInterruptedRun && (
                <Button type="button" size="sm" onClick={() => void handleResume()} disabled={isStopping} variant="outline" className="h-8">
                  Resume stream
                </Button>
              )}
              <Button type="submit" size="sm" disabled={!canSend || (!inputMessage.trim() && selectedFiles.length === 0) || isStopping} className="h-8 gap-1.5">
                <Send aria-hidden="true" className="size-3.5" /> Send
              </Button>
            </>
          )}
        </div>
      </div>
    </form>
  )
}

export default ChatInput
