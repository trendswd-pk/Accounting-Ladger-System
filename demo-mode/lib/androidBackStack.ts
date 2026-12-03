/**
 * LIFO handlers for Android hardware back (modals, drawers, open menus).
 * Return true if the press was consumed.
 */
type BackHandler = () => boolean

const stack: BackHandler[] = []

export function pushAndroidBackHandler(handler: BackHandler): () => void {
  stack.push(handler)
  return () => {
    const i = stack.lastIndexOf(handler)
    if (i >= 0) stack.splice(i, 1)
  }
}

export function runAndroidBackOverlayHandlers(): boolean {
  for (let i = stack.length - 1; i >= 0; i--) {
    try {
      if (stack[i]()) return true
    } catch {
      // ignore broken handlers
    }
  }
  return false
}

/** Section home for native-style back (not browser history). */
export function androidSectionRoot(pathname: string): string | null {
  if (!pathname || pathname === '/') return null
  const parts = pathname.split('/').filter(Boolean)
  if (parts.length === 0) return null
  const first = parts[0]
  if (first === 'newentry') return '/transactions'
  if (first === 'login' || first === 'forgot-password' || first === 'reset-password') {
    return null
  }
  if (first === 'auth') return '/'
  return `/${first}`
}
