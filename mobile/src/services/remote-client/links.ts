import type { SavedHostLink } from './client'

const LINKS_KEY = 'workbenchRemote.links'
const LAST_LINK_KEY = 'workbenchRemote.lastLinkKey'

export function linkKey(link: Pick<SavedHostLink, 'hostId' | 'deviceId'>): string {
  return `${link.hostId}\u0000${link.deviceId}`
}

export function loadLinks(): SavedHostLink[] {
  try {
    const raw = localStorage.getItem(LINKS_KEY)
    const parsed = raw ? (JSON.parse(raw) as SavedHostLink[]) : []
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

export function saveLink(link: SavedHostLink): SavedHostLink[] {
  const links = loadLinks().filter((item) => linkKey(item) !== linkKey(link))
  links.unshift(link)
  localStorage.setItem(LINKS_KEY, JSON.stringify(links.slice(0, 10)))
  return links
}

export function removeLink(link: SavedHostLink): SavedHostLink[] {
  const links = loadLinks().filter((item) => linkKey(item) !== linkKey(link))
  localStorage.setItem(LINKS_KEY, JSON.stringify(links))
  if (localStorage.getItem(LAST_LINK_KEY) === linkKey(link)) localStorage.removeItem(LAST_LINK_KEY)
  return links
}

export function markLastLink(link: SavedHostLink): void {
  localStorage.setItem(LAST_LINK_KEY, linkKey(link))
}

export function lastLink(links: SavedHostLink[]): SavedHostLink | null {
  const key = localStorage.getItem(LAST_LINK_KEY)
  if (!key) return links[0] ?? null
  return links.find((link) => linkKey(link) === key) ?? links[0] ?? null
}
