'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { App as CapApp } from '@capacitor/app'
import { Fingerprint } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { isCapacitorNative } from '@/lib/capacitorNative'
import {
  applyBiometricAwayPolicy,
  clearBiometricUnlock,
  isBiometricUnlockEnabled,
  isBiometricUnlocked,
  noteBiometricBackgrounded,
  promptBiometricUnlock,
} from '@/lib/biometricUnlock'
import { clearClientSessionCaches } from '@/lib/clearClientSessionCaches'
import { isEmbeddedDemoActive } from '@/lib/embeddedDemo/session'
import { pushAndroidBackHandler } from '@/lib/androidBackStack'

/**
 * Capacitor-only gate. Children stay mounted under an overlay so gallery /
 * app-switch / resume never wipe open forms or filters.
 */
export default function BiometricUnlockGate({
  children,
}: {
  children: React.ReactNode
}) {
  const router = useRouter()
  const [locked, setLocked] = useState(false)
  const [checking, setChecking] = useState(
    () => isCapacitorNative() && !isBiometricUnlocked()
  )
  const [prompting, setPrompting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const busyRef = useRef(false)
  const biometricUiOpenRef = useRef(false)
  const awaitManualUnlockRef = useRef(false)

  const runUnlockFlow = useCallback(async (opts?: { manual?: boolean }) => {
    const manual = opts?.manual === true

    if (!isCapacitorNative()) {
      setChecking(false)
      setLocked(false)
      return
    }
    if (isEmbeddedDemoActive()) {
      setChecking(false)
      setLocked(false)
      return
    }
    if (busyRef.current) return
    if (biometricUiOpenRef.current) return

    // Already unlocked — never flip checking (that used to unmount the tree).
    if (isBiometricUnlocked() && !manual) {
      setLocked(false)
      setChecking(false)
      awaitManualUnlockRef.current = false
      return
    }

    busyRef.current = true
    if (!isBiometricUnlocked()) {
      setChecking(true)
    }
    setError(null)

    try {
      const enabled = await isBiometricUnlockEnabled()
      if (!enabled) {
        setLocked(false)
        awaitManualUnlockRef.current = false
        return
      }

      if (isBiometricUnlocked() && !manual) {
        setLocked(false)
        awaitManualUnlockRef.current = false
        return
      }

      const supabase = createClient()
      const {
        data: { session },
      } = await supabase.auth.getSession()
      if (!session) {
        setLocked(false)
        awaitManualUnlockRef.current = false
        return
      }

      setLocked(true)

      if (awaitManualUnlockRef.current && !manual) {
        return
      }

      awaitManualUnlockRef.current = false
      biometricUiOpenRef.current = true
      setPrompting(true)
      const result = await promptBiometricUnlock()
      biometricUiOpenRef.current = false
      setPrompting(false)

      if (result.ok) {
        setLocked(false)
        setError(null)
        awaitManualUnlockRef.current = false
      } else if (result.cancelled) {
        awaitManualUnlockRef.current = true
        setError(null)
      } else {
        awaitManualUnlockRef.current = true
        setError(result.message || 'Unlock failed. Try again or use your password.')
      }
    } catch (err) {
      biometricUiOpenRef.current = false
      setPrompting(false)
      setLocked(true)
      awaitManualUnlockRef.current = true
      setError(err instanceof Error ? err.message : 'Unlock failed.')
    } finally {
      setChecking(false)
      busyRef.current = false
    }
  }, [])

  useEffect(() => {
    void runUnlockFlow()
  }, [runUnlockFlow])

  useEffect(() => {
    if (!isCapacitorNative()) return
    let handle: { remove: () => Promise<void> } | undefined
    void CapApp.addListener('appStateChange', ({ isActive }) => {
      if (!isActive) {
        if (biometricUiOpenRef.current) return
        noteBiometricBackgrounded()
        return
      }
      if (biometricUiOpenRef.current || awaitManualUnlockRef.current) return
      const lockedByAway = applyBiometricAwayPolicy()
      if (!lockedByAway && isBiometricUnlocked()) {
        // Short pause (gallery / other app) — keep UI mounted, no gate flash.
        setLocked(false)
        setChecking(false)
        return
      }
      void runUnlockFlow()
    }).then((h) => {
      handle = h
    })
    return () => {
      void handle?.remove()
    }
  }, [runUnlockFlow])

  useEffect(() => {
    if (!locked) return
    return pushAndroidBackHandler(() => {
      // Consume back on unlock screen (do not navigate under the gate).
      return true
    })
  }, [locked])

  const fallBackToPasswordLogin = async () => {
    biometricUiOpenRef.current = false
    awaitManualUnlockRef.current = false
    setPrompting(false)
    setError(null)
    try {
      await clearBiometricUnlock()
      const supabase = createClient()
      await supabase.auth.signOut()
    } catch {
      // Still send user to login
    }
    clearClientSessionCaches()
    setLocked(false)
    router.replace('/login')
    router.refresh()
  }

  const showOverlay =
    isCapacitorNative() && (locked || (checking && !isBiometricUnlocked()))

  return (
    <>
      {children}
      {showOverlay ? (
        <div
          className="fixed inset-0 z-[100] flex flex-col items-center justify-center bg-gray-50 px-6 pt-[var(--safe-area-top,0px)] dark:bg-gray-950"
          role="dialog"
          aria-modal="true"
          aria-label={locked ? 'Unlock Ledger' : 'Opening'}
        >
          {checking && !locked ? (
            <p className="text-sm text-gray-500 dark:text-gray-400">Opening…</p>
          ) : (
            <div className="w-full max-w-sm rounded-2xl border border-gray-200 bg-white p-6 text-center shadow-lg dark:border-gray-700 dark:bg-gray-800">
              <span className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-primary-600 text-white">
                <Fingerprint className="h-7 w-7" aria-hidden />
              </span>
              <h1 className="text-lg font-bold text-gray-900 dark:text-gray-100">
                Unlock Ledger
              </h1>
              <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">
                Use your fingerprint or device screen lock to continue. Your session stays
                signed in until you log out.
              </p>
              {error ? (
                <p className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-900/30 dark:text-red-300">
                  {error}
                </p>
              ) : null}
              <button
                type="button"
                disabled={prompting}
                onClick={() => void runUnlockFlow({ manual: true })}
                className="mt-5 inline-flex h-11 w-full items-center justify-center rounded-md bg-primary-600 px-4 text-sm font-medium text-white hover:bg-primary-700 focus:outline-none focus:ring-2 focus:ring-primary-500 disabled:opacity-50"
              >
                {prompting ? 'Waiting for fingerprint…' : 'Unlock with fingerprint'}
              </button>
              <button
                type="button"
                disabled={prompting}
                onClick={() => void fallBackToPasswordLogin()}
                className="mt-3 inline-flex h-11 w-full items-center justify-center rounded-md border border-gray-300 bg-white px-4 text-sm font-medium text-gray-800 hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-primary-500 disabled:opacity-50 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100 dark:hover:bg-gray-600"
              >
                Use password instead
              </button>
            </div>
          )}
        </div>
      ) : null}
    </>
  )
}
