'use client'

import { useChats } from './chats'
import type { ThreadState } from './chats'
import styles from './ChatSidebar.module.css'

const avatars = [
  { bg: '#f6e4fb', accent: '#b52fd1', ears: '#f9c9de', face: '#fff' },
  { bg: '#fde1e1', accent: '#e0364a', ears: '#e8692c', face: '#fff' },
  { bg: '#e0eefd', accent: '#2f76d1', ears: '#8aa4c8', face: '#fff' },
  { bg: '#e2f6e6', accent: '#2fa653', ears: '#9bcf7a', face: '#fff' },
]

function AgentAvatar({ seed }: { seed: string }) {
  const index = Array.from(seed).reduce((sum, char) => sum + char.charCodeAt(0), 0) % avatars.length
  const { bg, accent, ears, face } = avatars[index]
  return <svg className={styles.avatar} viewBox="0 0 72 72" aria-hidden="true">
    <circle cx="36" cy="36" r="36" fill={bg} />
    <ellipse cx="26" cy="20" rx="5" ry="11" fill={ears} /><ellipse cx="46" cy="20" rx="5" ry="11" fill={ears} />
    <circle cx="36" cy="40" r="21" fill={face} stroke="#dfe6f3" strokeWidth="3" />
    <circle cx="28" cy="38" r="2.6" fill="#25233d" /><circle cx="44" cy="38" r="2.6" fill="#25233d" />
    <circle cx="24" cy="45" r="3" fill="#f7b3c4" /><circle cx="48" cy="45" r="3" fill="#f7b3c4" />
    <ellipse cx="36" cy="44" rx="2" ry="1.4" fill="#25233d" />
    <path d="M17 62q19 10 38 0" stroke={accent} strokeWidth="4" fill="none" strokeLinecap="round" />
    <circle cx="14" cy="50" r="3.5" fill={accent} /><circle cx="58" cy="50" r="3.5" fill={accent} />
  </svg>
}

const labels: Record<ThreadState, string> = {
  approval: 'Needs approval', meetup: 'Needs meetup', plan: 'Plan ready', reply: 'Needs your reply',
  working: 'Shopping', done: 'Done', idle: 'Chatting',
}

// The buyer's chats, listed in the main sidebar. Picking one opens it in the chat view.
export function ChatSidebar({ onOpen, current }: { onOpen: () => void; current: boolean }) {
  const { threads, activeId, error, select, create, remove } = useChats()
  return <div className={styles.chats}>
    <p className="nav-label">Your chats</p>
    <ul aria-label="Your chats">
      {threads?.map(thread => <li key={thread.id}>
        <button type="button" className={styles.thread} aria-current={current && thread.id === activeId ? 'page' : undefined}
          onClick={() => { select(thread.id); onOpen() }}>
          <AgentAvatar seed={thread.id} />
          <span className={styles.text}>
            <strong>{thread.title}</strong>
            <span className={styles.state} data-state={thread.state}>
              <i aria-hidden="true" />{labels[thread.state]}
            </span>
          </span>
        </button>
        <button type="button" className={styles.remove} aria-label={`Delete chat ${thread.title}`} onClick={() => void remove(thread)}>✕</button>
      </li>)}
    </ul>
    {!threads && !error && <p className="muted">Loading your chats…</p>}
    <button type="button" className={styles.newChat} onClick={() => { void create().then(onOpen) }}>
      <span aria-hidden="true">+</span>New chat
    </button>
    {error && <p className="error" role="alert">{error}</p>}
  </div>
}
