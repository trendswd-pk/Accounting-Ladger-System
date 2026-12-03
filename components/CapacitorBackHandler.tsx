'use client'

import { useEffect } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { App as CapApp } from '@capacitor/app'
import { isCapacitorNative } from '@/lib/capacitorNative'
import {
  androidSectionRoot,
  runAndroidBackOverlayHandlers,
} from '@/lib/androidBackStack'

/**
 * Native-style Android back for the Capacitor shell (not WebView history):
 * close overlay → section root → Home → exit app.
 */
export default function CapacitorBackHandler() {
  const pathname = usePathname()
  const router = useRouter()

  useEffect(() => {
    if (!isCapacitorNative()) return

    let handle: { remove: () => Promise<void> } | undefined
    void CapApp.addListener('backButton', () => {
      if (runAndroidBackOverlayHandlers()) return

      const path = (pathname || window.location.pathname || '/').split('?')[0]
      if (path === '/') {
        void CapApp.exitApp()
        return
      }

      const root = androidSectionRoot(path)
      if (root && path !== root && path.startsWith(`${root}/`)) {
        router.replace(root)
        return
      }

      router.replace('/')
    }).then((h) => {
      handle = h
    })

    return () => {
      void handle?.remove()
    }
  }, [pathname, router])

  return null
}
