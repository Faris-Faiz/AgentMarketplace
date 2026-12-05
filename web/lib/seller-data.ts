'use client'

import { useEffect, useState } from 'react'
import { api } from './api'
import type { Conversation, Deal, InventoryListing } from './seller-metrics'

export type Agent = { id: string; name: string; role: 'buyer' | 'seller' }
export type ReadState<T> = { data?: T; error?: string; loading: boolean }

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'The request failed. Please try again.'
}

export async function readPages<T>(path: string, init?: RequestInit): Promise<T[]> {
  const items: T[] = []
  let cursor: string | null = null
  do {
    const page: { items: T[]; nextCursor: string | null } = await api(
      `${path}${path.includes('?') ? '&' : '?'}limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, init,
    )
    items.push(...page.items)
    cursor = page.nextCursor
  } while (cursor)
  return items
}

export function useSellerRead<T>(path: string | null, refresh: number, read = api<T>): ReadState<T> {
  const [state, setState] = useState<ReadState<T> & { path: string | null }>({ path: null, loading: false })
  useEffect(() => {
    if (!path) return
    const controller = new AbortController()
    const { signal } = controller
    setState(previous => ({ path, data: previous.path === path ? previous.data : undefined, loading: true }))
    void read(path, { signal }).then(data => {
      if (!signal.aborted) setState({ path, data, loading: false })
    }).catch(error => {
      if (!signal.aborted) setState(previous => ({ ...previous, path, error: errorMessage(error), loading: false }))
    })
    return () => controller.abort()
  }, [path, refresh, read])
  return state.path === path ? state : { loading: Boolean(path) }
}

export function price(amountMinor: number, currency = 'MYR') {
  return new Intl.NumberFormat('en-MY', { style: 'currency', currency, maximumFractionDigits: amountMinor % 100 ? 2 : 0 })
    .format(amountMinor / 100)
}

/** A write with a caller-chosen idempotency key, so a retry of the same step cannot repeat it. */
export function write<T>(path: string, method: 'POST' | 'PATCH' | 'PUT', body: object, key: string = crypto.randomUUID()) {
  return api<T>(path, { method, body: JSON.stringify(body), headers: { 'Idempotency-Key': key } })
}

export type Desk = {
  agent: Agent | undefined
  listings: InventoryListing[]
  deals: Deal[]
  conversations: Conversation[]
  loading: boolean
  error: string | undefined
  reload: () => void
}

/** Everything the seller desk screens share. Polls while `live` so conversations update on their own. */
export function useDesk(live: boolean, refresh: number): Desk {
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (!live) return
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') setTick(value => value + 1)
    }, 5000)
    return () => clearInterval(timer)
  }, [live])
  const stamp = refresh * 1000 + tick
  const agents = useSellerRead<{ items: Agent[] }>('/v1/agents', refresh)
  const inventory = useSellerRead('/v1/my/listings', stamp, readPages<InventoryListing>)
  const workspace = useSellerRead<{ deals: Deal[] }>('/v1/workspace', stamp)
  const conversations = useSellerRead<{ items: Conversation[] }>('/v1/negotiations?limit=100', stamp)
  const states = [agents, inventory, workspace, conversations]
  return {
    agent: agents.data?.items.find(item => item.role === 'seller'),
    listings: (inventory.data ?? []).filter(item => item.status !== 'archived'),
    deals: workspace.data?.deals ?? [],
    conversations: conversations.data?.items ?? [],
    loading: states.some(state => state.loading && !state.data),
    error: states.find(state => state.error)?.error,
    reload: () => setTick(value => value + 1),
  }
}
