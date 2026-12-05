'use client'

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { api } from '../lib/api'

export type ThreadState = 'approval' | 'meetup' | 'plan' | 'reply' | 'working' | 'done' | 'idle'
export type Thread = { id: string; title: string; requestId: string | null; hasBrief: boolean; updatedAt: string; state: ThreadState }

type Chats = {
  threads: Thread[] | null
  activeId: string | null
  error: string
  select: (id: string) => void
  create: () => Promise<void>
  remove: (thread: Thread) => Promise<void>
  reload: () => void
}

const key = () => Array.from(crypto.getRandomValues(new Uint32Array(4)), part => part.toString(16).padStart(8, '0')).join('')
const write = <T,>(path: string, method: 'POST' | 'DELETE') => api<T>(path, { method, headers: { 'Idempotency-Key': key() } })

const Context = createContext<Chats | null>(null)

export function useChats() {
  const chats = useContext(Context)
  if (!chats) throw new Error('useChats needs a ChatsProvider')
  return chats
}

// The buyer's chats, shared by the sidebar list and the open conversation.
export function ChatsProvider({ userId, children }: { userId: string; children: ReactNode }) {
  const pointer = `buyer-chat-active:${userId}`
  const [threads, setThreads] = useState<Thread[] | null>(null)
  const [activeId, setActiveId] = useState<string | null>(null)
  const [error, setError] = useState('')
  const creating = useRef(false)

  const load = useCallback(async () => {
    const { items } = await api<{ items: Thread[] }>('/v1/chats')
    setThreads(items)
    return items
  }, [])

  const activate = useCallback((id: string) => { setActiveId(id); localStorage.setItem(pointer, id) }, [pointer])

  const open = useCallback(async (items: Thread[], preferred?: string | null) => {
    const wanted = items.find(thread => thread.id === preferred) ?? items[0]
    if (wanted) { activate(wanted.id); return }
    if (creating.current) return
    creating.current = true
    try {
      const created = await write<Thread>('/v1/chats', 'POST')
      setThreads([created]); activate(created.id)
    } finally { creating.current = false }
  }, [activate])

  useEffect(() => {
    load().then(items => open(items, localStorage.getItem(pointer)))
      .catch(err => setError(err instanceof Error ? err.message : 'Could not load your chats.'))
  }, [load, open, pointer])

  // Keep the status colours live while the agents work.
  useEffect(() => {
    const timer = setInterval(() => { if (!document.hidden) void load().catch(() => undefined) }, 6000)
    return () => clearInterval(timer)
  }, [load])

  const value = useMemo<Chats>(() => ({
    threads, activeId, error,
    select: activate,
    reload: () => { void load().catch(() => undefined) },
    async create() {
      const blank = threads?.find(thread => !thread.requestId && !thread.hasBrief && thread.title === 'New chat')
      if (blank) { activate(blank.id); return }
      try {
        const created = await write<Thread>('/v1/chats', 'POST')
        setThreads(items => [created, ...(items ?? [])]); activate(created.id)
      } catch (err) { setError(err instanceof Error ? err.message : 'Could not start a chat.') }
    },
    async remove(thread) {
      if (!confirm('Delete this chat? Anything already sent to sellers keeps running.')) return
      try {
        await write(`/v1/chats/${thread.id}`, 'DELETE')
        const items = await load()
        await open(items, activeId === thread.id ? null : activeId)
      } catch (err) { setError(err instanceof Error ? err.message : 'Could not delete the chat.') }
    },
  }), [threads, activeId, error, activate, load, open])

  return <Context.Provider value={value}>{children}</Context.Provider>
}
