import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { GitHistoryCommitInfo } from '../../../shared/types'

const COMMIT_HISTORY_PAGE_SIZE = 20

type UseCommitHistoryFeedOptions = {
  repoRoot: string
  snapshotCommits: GitHistoryCommitInfo[]
  snapshotCheckedAt: number
  disabled?: boolean
}

export function useCommitHistoryFeed({ repoRoot, snapshotCommits, snapshotCheckedAt, disabled = false }: UseCommitHistoryFeedOptions): {
  commits: GitHistoryCommitInfo[]
  hasMore: boolean
  loadingMore: boolean
  loadMore: () => void
} {
  const [extraCommits, setExtraCommits] = useState<GitHistoryCommitInfo[]>([])
  const [loadingMore, setLoadingMore] = useState(false)
  const [hasMore, setHasMore] = useState(true)
  const requestSeqRef = useRef(0)
  const loadingRef = useRef(false)

  // 仓库切换或快照刷新后，补页数据可能已过期（新提交会顶掉分页偏移），整体重置。
  useEffect(() => {
    requestSeqRef.current += 1
    loadingRef.current = false
    setExtraCommits([])
    setLoadingMore(false)
    setHasMore(true)
  }, [repoRoot, snapshotCheckedAt])

  const commits = useMemo(() => {
    const seen = new Set<string>()
    const list: GitHistoryCommitInfo[] = []
    for (const commit of [...snapshotCommits, ...extraCommits]) {
      const key = commit.hash.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      list.push(commit)
    }
    return list
  }, [snapshotCommits, extraCommits])

  const loadMore = useCallback(() => {
    if (!repoRoot || disabled || loadingRef.current || !hasMore) return
    const seq = requestSeqRef.current
    loadingRef.current = true
    setLoadingMore(true)
    void (async () => {
      try {
        const page = await window.electronAPI.getCommitHistory(repoRoot, commits.length, COMMIT_HISTORY_PAGE_SIZE)
        if (requestSeqRef.current !== seq) return
        if (page.length < COMMIT_HISTORY_PAGE_SIZE) setHasMore(false)
        if (page.length > 0) {
          setExtraCommits((prev) => {
            const existing = new Set([...snapshotCommits, ...prev].map((commit) => commit.hash.toLowerCase()))
            return [...prev, ...page.filter((commit) => !existing.has(commit.hash.toLowerCase()))]
          })
        }
      } catch {
        // 失败即停止自动补页，避免哨兵可见时反复触发；快照刷新或切换仓库后重置。
        if (requestSeqRef.current === seq) setHasMore(false)
      } finally {
        if (requestSeqRef.current === seq) {
          loadingRef.current = false
          setLoadingMore(false)
        }
      }
    })()
  }, [repoRoot, disabled, hasMore, commits.length, snapshotCommits])

  return { commits, hasMore, loadingMore, loadMore }
}
