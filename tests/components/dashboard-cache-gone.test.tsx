/**
 * @vitest-environment jsdom
 */
import React from 'react'
import { it, expect } from 'vitest'
import { render, act } from '@testing-library/react'
import { DashboardCacheProvider, useDashboardCache } from '@/components/dashboard-cache-provider'
import { notifyPostGone, notifyPostsChanged } from '@/lib/feed-events'

let ctx: ReturnType<typeof useDashboardCache>
function Probe() {
  ctx = useDashboardCache()
  return null
}
const post = (id: string) => ({ id }) as any

it('a post that left the feed is dropped from the saved feed at once, which then reloads', () => {
  localStorage.clear()
  render(<DashboardCacheProvider><Probe /></DashboardCacheProvider>)
  act(() => ctx.setCachedPosts([post('a'), post('b')], 1, false, null, 'me'))
  expect(ctx.isCacheFresh()).toBe(true)

  act(() => notifyPostGone('a'))
  expect(ctx.cache.posts.map((p) => p.id)).toEqual(['b'])
  expect(ctx.isCacheFresh()).toBe(false)
  expect(JSON.parse(localStorage.getItem('dashboard_cache_v2')!).posts).toEqual([{ id: 'b' }])

  act(() => notifyPostsChanged())
  expect(ctx.cache.posts.map((p) => p.id)).toEqual(['b'])
})
