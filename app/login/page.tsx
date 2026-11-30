'use client'

import { FormEvent, Suspense, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { BookOpen, Info } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { enableBiometricUnlockAfterLogin } from '@/lib/biometricUnlock'
import { clearClientSessionCaches } from '@/lib/clearClientSessionCaches'
import { fetchAppSettings, invalidateAppSettingsCache } from '@/lib/appSettings'
import {
  enterEmbeddedDemoMode,
  exitEmbeddedDemoMode,
} from '@/lib/embeddedDemo'
import {
  formatSignInError,
  readLoginCredentials,
  useAutofillDomSync,
} from '@/lib/loginAutofill'
import { authRedirectOrigin } from '@/lib/authPassword'
import { emailVerificationRedirectTo } from '@/lib/authCallback'

function safeNextPath(raw: string | null): string {
  if (!raw) return '/'
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.includes('://')) return '/'
  if (
    raw === '/login' ||
    raw === '/forgot-password' ||
    raw === '/reset-password' ||
    raw.startsWith('/auth/')
  ) {
    return '/'
  }
  return raw
}

async function bootstrapLedger(businessName?: string) {
  const res = await fetch('/api/auth/bootstrap', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ businessName: businessName ?? '' }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error(
      typeof data.error === 'string' ? data.error : 'Could not set up your ledger.'
    )
  }
}

/** Seed ledger quickly, then leave login — settings hydrate in the app shell. */
async function prepareFreshSession(businessName?: string) {
  clearClientSessionCaches()
  await Promise.all([
    bootstrapLedger(businessName).catch(() => undefined),
    enableBiometricUnlockAfterLogin().catch(() => false),
  ])
  invalidateAppSettingsCache()
  const typed = String(businessName ?? '').trim()
  if (!typed) return
  // Do not block navigation on settings round-trips.
  void (async () => {
    const settings = await fetchAppSettings().catch(() => null)
    if (
      settings &&
      (!settings.businessName.trim() ||
        settings.businessName.trim().toLowerCase() === 'trends wd')
    ) {
      const { saveAppSettings } = await import('@/lib/appSettings')
      await saveAppSettings({ businessName: typed }).catch(() => undefined)
    }
  })()
}

function LoginForm() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const nextPath = safeNextPath(searchParams.get('next'))
  const linkError =
    searchParams.get('error') === 'auth_link_invalid'
      ? 'That sign-in link is invalid or expired. Request a new one, or sign in with your password.'
      : null

  const [mode, setMode] = useState<'signin' | 'signup'>('signin')
  const [businessName, setBusinessName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [error, setError] = useState<string | null>(linkError)
  const [info, setInfo] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [demoLoading, setDemoLoading] = useState(false)
  const [headingInfoOpen, setHeadingInfoOpen] = useState(false)
  /** After auth succeeds — full-screen wait so the form does not look “stuck”. */
  const [enteringApp, setEnteringApp] = useState(false)
  const [statusText, setStatusText] = useState('Signing in…')
  const emailRef = useRef<HTMLInputElement>(null)
  const passwordRef = useRef<HTMLInputElement>(null)
  const submitLockRef = useRef(false)
  /** True once we are navigating away — do not re-enable the form. */
  const leavingRef = useRef(false)

  // Android Password Manager fills the DOM; sync into controlled state so React
  // does not wipe the fields or leave submit reading empty strings.
  useAutofillDomSync(emailRef, setEmail)
  useAutofillDomSync(passwordRef, setPassword)

  const busy = loading || demoLoading || enteringApp

  const goToApp = async (businessName?: string) => {
    leavingRef.current = true
    setEnteringApp(true)
    setStatusText('Opening your ledger…')
    setLoading(true)
    try {
      await prepareFreshSession(businessName)
      router.replace(nextPath)
      router.refresh()
      // Keep overlay until this page unmounts — do not clear loading on success.
    } catch (err) {
      leavingRef.current = false
      setEnteringApp(false)
      setLoading(false)
      submitLockRef.current = false
      throw err
    }
  }

  const startDemoMode = async () => {
    if (submitLockRef.current || leavingRef.current) return
    submitLockRef.current = true
    leavingRef.current = true
    setError(null)
    setInfo(null)
    setDemoLoading(true)
    setEnteringApp(true)
    setStatusText('Starting demo…')
    try {
      exitEmbeddedDemoMode({ wipeData: false })
      await enterEmbeddedDemoMode()
      router.replace('/')
      router.refresh()
    } catch (err) {
      leavingRef.current = false
      setError(err instanceof Error ? err.message : 'Could not start Demo Mode.')
      setDemoLoading(false)
      setEnteringApp(false)
      submitLockRef.current = false
    }
  }

  const switchMode = (next: 'signin' | 'signup') => {
    if (busy) return
    setMode(next)
    setError(null)
    setInfo(null)
    setConfirmPassword('')
  }

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (submitLockRef.current || busy) return

    setError(null)
    setInfo(null)

    // Prefer React state (typed / synced); DOM only when state is still empty.
    // Pull latest DOM into state first so a late autofill is not dropped.
    const liveEmail = emailRef.current?.value?.trim()
    const livePassword = passwordRef.current?.value
    if (liveEmail && liveEmail !== email.trim()) setEmail(liveEmail)
    if (livePassword && livePassword !== password) setPassword(livePassword)
    const creds = readLoginCredentials(e.currentTarget, {
      email: liveEmail || email,
      password: livePassword || password,
    })
    const trimmedEmail = creds.email
    const submitPassword = creds.password
    setEmail(trimmedEmail)
    setPassword(submitPassword)

    const trimmedBusiness = businessName.trim()
    const confirmFromDom =
      (
        e.currentTarget.querySelector(
          '#signup-confirm'
        ) as HTMLInputElement | null
      )?.value ?? confirmPassword

    if (!trimmedEmail || !submitPassword) {
      setError('Email and password are required.')
      return
    }

    if (mode === 'signup') {
      if (!trimmedBusiness) {
        setError('Business name is required.')
        return
      }
      if (submitPassword.length < 6) {
        setError('Password must be at least 6 characters.')
        return
      }
      if (submitPassword !== confirmFromDom) {
        setError('Passwords do not match.')
        return
      }
    }

    submitLockRef.current = true
    setLoading(true)
    setStatusText(mode === 'signup' ? 'Creating account…' : 'Signing in…')
    try {
      // Real auth must not keep a demo cookie / localStorage guest session.
      exitEmbeddedDemoMode({ wipeData: false })
      const supabase = createClient()

      if (mode === 'signup') {
        const origin = authRedirectOrigin() || window.location.origin
        const { data, error: signUpError } = await supabase.auth.signUp({
          email: trimmedEmail,
          password: submitPassword,
          options: {
            data: { business_name: trimmedBusiness },
            emailRedirectTo: emailVerificationRedirectTo(origin),
          },
        })
        if (signUpError) {
          setError(signUpError.message || 'Sign up failed.')
          return
        }
        if (!data.session) {
          setInfo(
            'Account created. Check your email and tap the verification link to finish setup. After that, sign in with the same password you just chose (or use Forgot password? if the password manager saved a different one).'
          )
          setMode('signin')
          // Keep email; clear secrets so a stale autofill value is not submitted next.
          setPassword('')
          setConfirmPassword('')
          if (passwordRef.current) passwordRef.current.value = ''
          return
        }
        await goToApp(trimmedBusiness)
        return
      }

      const { error: signError } = await supabase.auth.signInWithPassword({
        email: trimmedEmail,
        password: submitPassword,
      })
      if (signError) {
        setError(formatSignInError(signError.message))
        return
      }
      await goToApp()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Request failed.')
    } finally {
      // Only unlock if we are still on this screen (failed / needs verify email).
      if (!leavingRef.current) {
        setLoading(false)
        submitLockRef.current = false
      }
    }
  }

  return (
    <div className="relative flex min-h-screen items-center justify-center bg-gradient-to-b from-gray-50 to-gray-100 px-4 pt-[var(--safe-area-top,0px)] dark:from-gray-950 dark:to-gray-900">
      {enteringApp ? (
        <div
          className="fixed inset-0 z-[100] flex flex-col items-center justify-center bg-gray-50/95 px-6 dark:bg-gray-950/95"
          role="status"
          aria-live="polite"
          aria-busy="true"
        >
          <span className="mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-primary-600 text-white shadow-sm">
            <BookOpen className="h-6 w-6" aria-hidden />
          </span>
          <div
            className="mb-4 h-9 w-9 animate-spin rounded-full border-2 border-primary-200 border-t-primary-600"
            aria-hidden
          />
          <p className="text-center text-base font-semibold text-gray-900 dark:text-gray-100">
            {statusText}
          </p>
          <p className="mt-1 text-center text-sm text-gray-500 dark:text-gray-400">
            Please wait — do not tap again.
          </p>
        </div>
      ) : null}
      <div
        className={`w-full max-w-md rounded-2xl border border-gray-200 bg-white p-6 shadow-lg dark:border-gray-700 dark:bg-gray-800 sm:p-8 ${
          enteringApp ? 'pointer-events-none opacity-40' : ''
        }`}
      >
        <div className="mb-6 flex flex-col items-center text-center">
          <span className="mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-primary-600 text-white shadow-sm">
            <BookOpen className="h-6 w-6" aria-hidden />
          </span>
          <div className="flex min-w-0 items-center justify-center gap-2">
            <h1 className="truncate text-xl font-bold text-gray-900 dark:text-gray-100">
              {mode === 'signin' ? 'Sign in' : 'Create account'}
            </h1>
            <div className="relative shrink-0">
              <button
                type="button"
                aria-label={
                  mode === 'signin' ? 'About sign in' : 'About create account'
                }
                aria-expanded={headingInfoOpen}
                onClick={() => setHeadingInfoOpen((v) => !v)}
                className="rounded-md p-1 text-gray-500 hover:bg-primary-50 hover:text-primary-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 dark:text-gray-400 dark:hover:bg-gray-700"
              >
                <Info className="h-5 w-5" aria-hidden />
              </button>
              {headingInfoOpen ? (
                <>
                  <div
                    className="fixed inset-0 z-40"
                    onClick={() => setHeadingInfoOpen(false)}
                    aria-hidden
                  />
                  <div
                    role="dialog"
                    className="absolute left-1/2 top-full z-50 mt-2 w-64 -translate-x-1/2 rounded-lg border border-gray-200 bg-white p-3 text-left text-sm text-gray-600 shadow-lg dark:border-gray-600 dark:bg-gray-800 dark:text-gray-300"
                  >
                    {mode === 'signin'
                      ? 'Sign in to your private ledger. Each account only sees its own transactions and settings.'
                      : 'Create your own ledger with a business name. Your data stays private to this login.'}
                  </div>
                </>
              ) : null}
            </div>
          </div>
        </div>

        <form
          id="login-form"
          method="post"
          action="/login"
          autoComplete="on"
          onSubmit={(e) => void handleSubmit(e)}
          className="space-y-4"
        >
          {error ? (
            <div className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-900/30 dark:text-red-300">
              {error}
            </div>
          ) : null}
          {info ? (
            <div className="rounded-md bg-primary-50 px-3 py-2 text-sm text-primary-800 dark:bg-primary-900/40 dark:text-primary-400">
              {info}
            </div>
          ) : null}

          {mode === 'signup' ? (
            <div>
              <label
                htmlFor="signup-business"
                className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300"
              >
                Business name
              </label>
              <input
                id="signup-business"
                name="organization"
                type="text"
                autoComplete="organization"
                value={businessName}
                onChange={(e) => setBusinessName(e.target.value)}
                className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-gray-900 placeholder:text-gray-400 focus:border-primary-500 focus:outline-none focus:ring-2 focus:ring-primary-500 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100"
                placeholder="Your business name"
                required
              />
            </div>
          ) : null}

          <div>
            <label
              htmlFor="login-email"
              className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300"
            >
              Email
            </label>
            <input
              ref={emailRef}
              id="login-email"
              name="username"
              type="email"
              inputMode="email"
              autoComplete={mode === 'signin' ? 'username' : 'email'}
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              onInput={(e) => setEmail((e.target as HTMLInputElement).value)}
              className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-gray-900 placeholder:text-gray-400 focus:border-primary-500 focus:outline-none focus:ring-2 focus:ring-primary-500 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100"
              placeholder="you@example.com"
              required
            />
          </div>
          <div>
            <label
              htmlFor="login-password"
              className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300"
            >
              Password
            </label>
            <input
              ref={passwordRef}
              id="login-password"
              name="password"
              type="password"
              autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              onInput={(e) => setPassword((e.target as HTMLInputElement).value)}
              className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-gray-900 placeholder:text-gray-400 focus:border-primary-500 focus:outline-none focus:ring-2 focus:ring-primary-500 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100"
              placeholder="••••••••"
              required
              minLength={mode === 'signup' ? 6 : undefined}
            />
            {mode === 'signin' ? (
              <div className="mt-1.5 flex justify-end">
                <Link
                  href="/forgot-password"
                  className="text-sm font-medium text-primary-700 hover:underline dark:text-primary-400"
                >
                  Forgot password?
                </Link>
              </div>
            ) : null}
          </div>
          {mode === 'signup' ? (
            <div>
              <label
                htmlFor="signup-confirm"
                className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300"
              >
                Confirm password
              </label>
              <input
                id="signup-confirm"
                name="password_confirm"
                type="password"
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                onInput={(e) =>
                  setConfirmPassword((e.target as HTMLInputElement).value)
                }
                className="w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-gray-900 placeholder:text-gray-400 focus:border-primary-500 focus:outline-none focus:ring-2 focus:ring-primary-500 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-100"
                placeholder="••••••••"
                required
                minLength={6}
              />
            </div>
          ) : null}
          <button
            type="submit"
            disabled={busy}
            aria-busy={busy}
            className="inline-flex h-11 w-full items-center justify-center rounded-md bg-primary-600 px-4 text-sm font-medium text-white transition-colors hover:bg-primary-700 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 dark:focus:ring-offset-gray-800"
          >
            {busy
              ? statusText
              : mode === 'signup'
                ? 'Create account'
                : 'Sign in'}
          </button>
        </form>

        <div className="relative my-5">
          <div className="absolute inset-0 flex items-center" aria-hidden>
            <div className="w-full border-t border-gray-200 dark:border-gray-600" />
          </div>
          <div className="relative flex justify-center text-xs uppercase tracking-wide">
            <span className="bg-white px-2 text-gray-500 dark:bg-gray-800 dark:text-gray-400">
              or
            </span>
          </div>
        </div>

        <button
          type="button"
          disabled={busy}
          aria-busy={demoLoading || enteringApp}
          onClick={() => void startDemoMode()}
          className="inline-flex h-11 w-full items-center justify-center rounded-md border border-primary-300 bg-primary-50 px-4 text-sm font-medium text-primary-800 transition-colors hover:bg-primary-100 focus:outline-none focus:ring-2 focus:ring-primary-500 focus:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 dark:border-primary-600 dark:bg-primary-900/50 dark:text-primary-400 dark:hover:bg-primary-900/70 dark:focus:ring-offset-gray-800"
        >
          {demoLoading ? 'Starting demo…' : 'Try Demo Mode'}
        </button>
        <p className="mt-2 text-center text-xs text-gray-500 dark:text-gray-400">
          Explore with sample ledger data stored only in this browser — no account or database
          writes.
        </p>

        <p className="mt-5 text-center text-sm text-gray-600 dark:text-gray-400">
          {mode === 'signin' ? (
            <>
              New here?{' '}
              <button
                type="button"
                onClick={() => switchMode('signup')}
                className="font-medium text-primary-700 hover:underline dark:text-primary-400"
              >
                Create an account
              </button>
            </>
          ) : (
            <>
              Already have an account?{' '}
              <button
                type="button"
                onClick={() => switchMode('signin')}
                className="font-medium text-primary-700 hover:underline dark:text-primary-400"
              >
                Sign in
              </button>
            </>
          )}
        </p>
      </div>
    </div>
  )
}

export default function LoginPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-gray-100 dark:bg-gray-900">
          <p className="text-sm text-gray-500">Loading…</p>
        </div>
      }
    >
      <LoginForm />
    </Suspense>
  )
}
