import { isNativeRuntime } from '../../native/workbenchNetwork'
import { LocalStorageStore } from './localStorageStore'
import { SqliteStore } from './sqliteStore'
import type { LocalStore } from './types'

export async function createLocalStore(): Promise<LocalStore> {
  const store: LocalStore = isNativeRuntime() ? new SqliteStore() : new LocalStorageStore()
  await store.init()
  return store
}
