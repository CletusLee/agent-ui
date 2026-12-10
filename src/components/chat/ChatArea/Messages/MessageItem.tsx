import Icon from '@/components/ui/icon'
import MarkdownRenderer from '@/components/ui/typography/MarkdownRenderer'
import { useStore } from '@/store'
import type { ChatMessage, InputMediaAttachment } from '@/types/os'
import Videos from './Multimedia/Videos'
import Images from './Multimedia/Images'
import Audios from './Multimedia/Audios'
import { memo } from 'react'
import AgentThinkingLoader from './AgentThinkingLoader'

interface MessageProps {
  message: ChatMessage
  isLastMessage?: boolean
}

const AgentMessage = ({ message, isLastMessage = false }: MessageProps) => {
  const {
    streamingErrorMessage,
    streamingActivityMessage,
    pausedChatRun,
    recoverableChatRun,
    isStreaming
  } = useStore()
  const activityMessage =
    isLastMessage && isStreaming ? streamingActivityMessage : ''
  const activityIndicator = activityMessage ? (
    <div role="status" className="flex items-center gap-2 text-xs text-muted">
      <AgentThinkingLoader />
      <span>{activityMessage}</span>
    </div>
  ) : null
  const pausedNotice =
    isLastMessage && !isStreaming && pausedChatRun && !message.streamingError ? (
      <p className="text-xs text-secondary">
        Run paused. Continue it from the chat composer when ready.
      </p>
    ) : null
  const recoverableNotice =
    isLastMessage && !isStreaming && recoverableChatRun ? (
      <p className="text-xs text-secondary">
        The stream was interrupted. Resume it from the chat composer to continue receiving this run.
      </p>
    ) : null
  const streamingErrorNotice = message.streamingError ? (
    <p className="text-destructive">
      Oops! Something went wrong while streaming.{' '}
      {streamingErrorMessage ? (
        <>{streamingErrorMessage}</>
      ) : (
        'Please try refreshing the page or try again later.'
      )}
    </p>
  ) : null
  let messageContent
  if (message.content || message.videos?.length || message.images?.length || message.audio?.length) {
    messageContent = (
      <div className="flex w-full flex-col gap-4">
        <MarkdownRenderer>{message.content}</MarkdownRenderer>
        {message.videos && message.videos.length > 0 && (
          <Videos videos={message.videos} />
        )}
        {message.images && message.images.length > 0 && (
          <Images images={message.images} />
        )}
        {message.audio && message.audio.length > 0 && (
          <Audios audio={message.audio} />
        )}
        {activityIndicator}
        {pausedNotice}
        {recoverableNotice}
        {streamingErrorNotice}
      </div>
    )
  } else if (message.response_audio) {
    if (!message.response_audio.transcript) {
      messageContent = (
        <div className="mt-2 flex flex-col items-start gap-2">
          {streamingErrorNotice}
          {pausedNotice}
          {recoverableNotice}
          {!streamingErrorNotice &&
            !pausedNotice &&
            !recoverableNotice &&
            (activityIndicator ?? <AgentThinkingLoader />)}
        </div>
      )
    } else {
      messageContent = (
        <div className="flex w-full flex-col gap-4">
          <MarkdownRenderer>
            {message.response_audio.transcript}
          </MarkdownRenderer>
          {message.response_audio.content && message.response_audio && (
            <Audios audio={[message.response_audio]} />
          )}
          {activityIndicator}
          {pausedNotice}
          {recoverableNotice}
          {streamingErrorNotice}
        </div>
      )
    }
  } else if (message.streamingError) {
    messageContent = (
      <div className="flex flex-col gap-2">
        {streamingErrorNotice}
        {recoverableNotice}
      </div>
    )
  } else {
    messageContent = (
      <div className="mt-2">
        {pausedNotice ?? recoverableNotice ?? activityIndicator ?? (isLastMessage && isStreaming
          ? <AgentThinkingLoader />
          : <p className="text-sm text-muted">No text output was recorded.</p>)}
      </div>
    )
  }

  return (
    <div className="flex min-w-0 flex-row items-start gap-2.5 font-geist">
      <div className="grid size-7 shrink-0 place-items-center rounded-md bg-accent">
        <Icon type="agent" size="xs" />
      </div>
      <div className="min-w-0 flex-1 break-words [overflow-wrap:anywhere]">{messageContent}</div>
    </div>
  )
}

const UserMessage = memo(({ message }: MessageProps) => {
  const inlineContentUrl = (attachment: InputMediaAttachment) => {
    const { content, mime_type: mimeType } = attachment
    if (!content || content.length > 4 * 1024 * 1024 || !mimeType) return undefined

    const normalizedMime = mimeType.split(';', 1)[0].trim().toLowerCase()
    if (!/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(normalizedMime)) {
      return undefined
    }

    if (
      normalizedMime.startsWith('text/') ||
      normalizedMime === 'application/json' ||
      normalizedMime.endsWith('+json') ||
      normalizedMime === 'application/xml' ||
      normalizedMime.endsWith('+xml')
    ) {
      return `data:${normalizedMime};charset=utf-8,${encodeURIComponent(content)}`
    }

    const base64 = content.replace(/\s/g, '')
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(base64) || base64.length % 4 === 1) {
      return undefined
    }
    return `data:${normalizedMime};base64,${base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')}`
  }

  const getAttachmentUrl = (attachment: InputMediaAttachment) =>
    attachment.url || inlineContentUrl(attachment)

  const imageAttachments = (message.attachments ?? [])
    .filter((attachment) => attachment.kind === 'image' && getAttachmentUrl(attachment))
    .map((attachment) => ({
      url: getAttachmentUrl(attachment) as string,
      revised_prompt: attachment.name
    }))
  const videoAttachments = (message.attachments ?? [])
    .filter((attachment) => attachment.kind === 'video' && getAttachmentUrl(attachment))
    .map((attachment, index) => ({ id: index, eta: 0, url: getAttachmentUrl(attachment) as string }))
  const audioAttachments = (message.attachments ?? [])
    .filter((attachment) => attachment.kind === 'audio' && getAttachmentUrl(attachment))
    .map((attachment) => ({
      id: attachment.name,
      mime_type: attachment.mime_type,
      url: getAttachmentUrl(attachment)
    }))

  return (
    <div className="ml-auto flex w-fit max-w-full min-w-0 gap-2.5 rounded-xl border border-brand/15 bg-accent p-3 sm:max-w-[92%]">
      <div className="grid size-7 shrink-0 place-items-center rounded-md bg-white/80">
        <Icon type="user" size="xs" />
      </div>
      <div className="flex min-w-0 flex-col gap-3 text-secondary">
        {message.content && (
          <p className="whitespace-pre-wrap break-words text-sm leading-6 text-primary [overflow-wrap:anywhere]">{message.content}</p>
        )}
        {message.images?.length ? <Images images={message.images} /> : null}
        {imageAttachments.length > 0 ? <Images images={imageAttachments} /> : null}
        {message.videos?.length ? <Videos videos={message.videos} /> : null}
        {videoAttachments.length > 0 ? <Videos videos={videoAttachments} /> : null}
        {message.audio?.length ? <Audios audio={message.audio} /> : null}
        {audioAttachments.length > 0 ? <Audios audio={audioAttachments} /> : null}
        {message.response_audio ? <Audios audio={[message.response_audio]} /> : null}
        {message.attachments && message.attachments.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {message.attachments.map((attachment, index) => (
              <div
                key={`${attachment.kind}-${attachment.name}-${index}`}
                className="flex max-w-full items-center gap-2 rounded-lg border border-accent bg-primaryAccent px-3 py-2 text-xs"
                title={attachment.mime_type ?? attachment.kind}
              >
                <span className="uppercase text-muted">{attachment.kind}</span>
                {attachment.url ? (
                  <a
                    href={attachment.url}
                    target="_blank"
                    rel="noreferrer"
                    className="max-w-56 truncate underline underline-offset-2"
                  >
                    {attachment.name}
                  </a>
                ) : inlineContentUrl(attachment) ? (
                  <a
                    href={inlineContentUrl(attachment)}
                    download={attachment.name}
                    className="max-w-56 truncate underline underline-offset-2"
                  >
                    {attachment.name}
                  </a>
                ) : (
                  <span className="max-w-56 truncate">{attachment.name}</span>
                )}
                {attachment.size !== undefined && (
                  <span className="text-muted">
                    {Math.ceil(attachment.size / 1024)} KB
                  </span>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
})

AgentMessage.displayName = 'AgentMessage'
UserMessage.displayName = 'UserMessage'
export { AgentMessage, UserMessage }
