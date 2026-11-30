'use client'

import { useEffect, useRef, type RefObject } from 'react'

/**
 * Keep React state in sync when Android / iOS password managers fill the DOM
 * without a reliable React `onChange` (common in Capacitor WebViews).
 * Without this, the next render resets `value=""` and the manager re-prompts.
 */
export function useAutofillDomSync(
  ref: RefObject<HTMLInputElement | null>,
  setValue: (next: string) => void
): void {
  const setValueRef = useRef(setValue)
  setValueRef.current = setValue

  useEffect(() => {
    const el = ref.current
    if (!el) return
    let lastPushed = el.value

    const sync = () => {
      const domValue = el.value
      if (domValue === lastPushed) return
      lastPushed = domValue
      setValueRef.current(domValue)
    }

    el.addEventListener('input', sync)
    el.addEventListener('change', sync)

    const onAnimationStart = (event: AnimationEvent) => {
      // globals.css: input:-webkit-autofill { animation-name: als-on-autofill }
      if (event.animationName === 'als-on-autofill') sync()
    }
    el.addEventListener('animationstart', onAnimationStart as EventListener)

    const onFocus = () => {
      sync()
      window.setTimeout(sync, 50)
      window.setTimeout(sync, 200)
      window.setTimeout(sync, 500)
    }
    el.addEventListener('focus', onFocus)

    // Credential Manager often fills after the sheet closes, with delayed events.
    const timers = [0, 50, 100, 250, 500, 1000, 2000].map((ms) =>
      window.setTimeout(sync, ms)
    )

    return () => {
      el.removeEventListener('input', sync)
      el.removeEventListener('change', sync)
      el.removeEventListener('animationstart', onAnimationStart as EventListener)
      el.removeEventListener('focus', onFocus)
      timers.forEach((id) => window.clearTimeout(id))
    }
  }, [ref])
}

/**
 * Resolve email/password for submit.
 *
 * Prefer React state (user typing + autofill sync) over a stale DOM value.
 * Password managers sometimes overwrite the DOM right before submit without a
 * matching React update; preferring DOM first caused "Invalid login credentials"
 * after a correct signup password was typed.
 * Fall back to the live DOM when state is still empty (autofill-only path).
 */
export function readLoginCredentials(
  form: HTMLFormElement,
  fallback: { email: string; password: string }
): { email: string; password: string } {
  const emailInput = form.querySelector<HTMLInputElement>(
    'input#login-email, input[name="username"], input[name="email"]'
  )
  const passwordInput = form.querySelector<HTMLInputElement>(
    'input#login-password, input[name="password"]'
  )

  const stateEmail = fallback.email.trim()
  const statePassword = fallback.password
  const domEmail = (emailInput?.value ?? '').trim()
  const domPassword = passwordInput?.value ?? ''

  return {
    email: stateEmail || domEmail,
    password: statePassword || domPassword,
  }
}

/** Friendlier copy for GoTrue password failures. */
export function formatSignInError(message: string | null | undefined): string {
  const raw = String(message || '').trim()
  const lower = raw.toLowerCase()
  if (
    lower.includes('invalid login credentials') ||
    lower.includes('invalid_credentials')
  ) {
    return 'Email or password is incorrect. Use the same password you created at sign-up, or tap Forgot password? to set a new one. If you just registered, confirm your email link first.'
  }
  if (lower.includes('email not confirmed')) {
    return 'Confirm your email first — open the verification link we sent, then sign in with your password.'
  }
  return raw || 'Sign in failed.'
}
