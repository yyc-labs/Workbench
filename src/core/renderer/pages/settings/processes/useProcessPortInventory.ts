import { useEffect, useState } from 'react'
import type { ProcessPortInventory } from '../../../../shared/types'

export function useProcessPortInventory() {
  const [inventory, setInventory] = useState<ProcessPortInventory | null>(null)
  const [loading, setLoading] = useState(false)

  const refresh = async () => {
    setLoading(true)
    try {
      const data = await window.electronAPI.listProcessPorts()
      setInventory(data)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void refresh()
  }, [])

  useEffect(() => {
    // 主进程只在订阅期间后台扫描端口，且清单变化才推送；renderer 不再轮询。
    return window.electronAPI.onProcessPortsChanged((next) => {
      setInventory(next)
    })
  }, [])

  return { inventory, loading, refresh }
}
