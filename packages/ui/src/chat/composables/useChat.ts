import { onMounted, onUnmounted, shallowRef } from 'vue'
import type { ChatSession, ChatState } from '@nihil/application'

export function useChat(session: ChatSession) {
  const state = shallowRef<ChatState>(session.getState())
  let unsubscribe: (() => void) | undefined

  onMounted(() => {
    unsubscribe = session.subscribe((next) => {
      state.value = next
    })
    void session.connect()
  })

  onUnmounted(() => {
    unsubscribe?.()
    void session.disconnect()
  })

  const sendMessage = (text: string) => session.send(text)
  const markMessagesRead = (messageIds: readonly string[]) => session.markMessagesRead(messageIds)

  return { state, sendMessage, markMessagesRead }
}
