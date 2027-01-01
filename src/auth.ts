import { App } from '@capacitor/app'
import { Browser } from '@capacitor/browser'
import { Capacitor } from '@capacitor/core'
import { Preferences } from '@capacitor/preferences'
import { createClient, type AuthError, type Session as AuthSession } from '@supabase/supabase-js'

export interface Account { id: string; email: string }

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined
const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined
export const configured = !!url && !!key

const native = Capacitor.isNativePlatform()
/** Where Google and the links in emails come back to. Must be on Supabase's redirect list. */
const RETURN_URL = native ? 'com.pushuptracker.app://auth' : `${location.origin}/`

export const supabase = createClient(url || 'http://localhost', key || 'missing', {
  auth: {
    flowType: 'pkce',
    detectSessionInUrl: !native,
    storage: {
      getItem: async (k) => (await Preferences.get({ key: k })).value,
      setItem: (k, value) => Preferences.set({ key: k, value }),
      removeItem: (k) => Preferences.remove({ key: k }),
    },
  },
})

const ACCOUNT = 'account'
let account: Account | null = null
export const currentAccount = () => account

interface Handlers {
  onAccount: (a: Account | null) => void
  onNewPassword: () => void
  onLinkError: (message: string) => void
}

/**
 * Restores the signed-in account and reports changes.
 * The account is remembered separately from the session, because without internet an
 * expired session can't be renewed, and that must not lock anyone out of training.
 */
export async function startAuth(h: Handlers): Promise<Account | null> {
  const { value } = await Preferences.get({ key: ACCOUNT })
  account = value ? (JSON.parse(value) as Account) : null

  const signedIn = (s: AuthSession) => {
    const changed = account?.id !== s.user.id
    account = { id: s.user.id, email: s.user.email ?? '' }
    void Preferences.set({ key: ACCOUNT, value: JSON.stringify(account) })
    if (changed) h.onAccount(account)
  }

  supabase.auth.onAuthStateChange((event, session) => {
    if (event === 'SIGNED_OUT') {
      account = null
      void Preferences.remove({ key: ACCOUNT })
      h.onAccount(null)
    } else if (event === 'PASSWORD_RECOVERY' && session) {
      signedIn(session)
      h.onNewPassword()
    } else if (session) signedIn(session)
  })

  if (native) {
    const open = async (link: string) => {
      if (!link.startsWith(RETURN_URL)) return
      Browser.close().catch(() => {})
      const q = new URL(link).searchParams
      const code = q.get('code')
      if (code) {
        const { error } = await supabase.auth.exchangeCodeForSession(code)
        if (error) h.onLinkError(explain(error))
      } else if (q.get('error')) h.onLinkError(linkProblem(q))
    }
    await App.addListener('appUrlOpen', (e) => void open(e.url))
    const launch = await App.getLaunchUrl()
    // After an update restarts the screen, Android still reports the link that first opened the app.
    if (launch?.url && launch.url !== localStorage.getItem('launch-link')) {
      localStorage.setItem('launch-link', launch.url)
      void open(launch.url)
    }
  } else {
    const q = new URLSearchParams(location.search)
    if (q.get('error')) queueMicrotask(() => h.onLinkError(linkProblem(q)))
  }
  return account
}

const linkProblem = (q: URLSearchParams) =>
  q.get('error_code') === 'otp_expired'
    ? 'That link has expired or was already used. Ask for a new one.'
    : q.get('error') === 'access_denied'
      ? 'Sign-in was cancelled.'
      : 'Sign-in did not finish. Try again.'

/** Runs an auth call and turns any failure into a sentence for the screen. */
async function attempt<T extends { error: AuthError | null }>(call: Promise<T>): Promise<T> {
  const r = await call
  if (r.error) throw new Error(explain(r.error))
  return r
}

export function explain(e: AuthError): string {
  switch (e.code) {
    case 'invalid_credentials': return 'Wrong email or password.'
    case 'otp_expired': return 'That code is wrong or has expired. Check it, or send a new one.'
    case 'user_banned': return 'This account has been blocked.'
    case 'user_already_exists':
    case 'email_exists': return 'That email already has an account. Sign in instead.'
    case 'weak_password': return 'Choose a stronger password, at least 8 characters.'
    case 'same_password': return 'Choose a password you have not used here before.'
    case 'email_address_invalid':
    case 'validation_failed': return 'Check the email address.'
    case 'email_address_not_authorized': return 'Email is not set up for this address yet. See the setup guide.'
    case 'over_email_send_rate_limit':
    case 'over_request_rate_limit': return 'Too many tries. Wait a minute, then try again.'
    case 'provider_disabled': return 'This way of signing in is not turned on yet.'
  }
  if (e.name === 'AuthRetryableFetchError') return 'Cannot reach the server. Check your internet connection.'
  if (e.name === 'AuthPKCECodeVerifierMissingError') return 'Open the link on the phone that asked for it, or type the code.'
  return 'Something went wrong. Try again.'
}

/** True when the new account still needs its email confirmed. */
export async function signUp(email: string, password: string): Promise<boolean> {
  const { data } = await attempt(supabase.auth.signUp({ email, password, options: { emailRedirectTo: RETURN_URL } }))
  // Supabase answers this way, without an error, when the email is already registered.
  if (data.user && data.user.identities?.length === 0) throw new Error('That email already has an account. Sign in instead.')
  return !data.session
}

/** True when the account exists but its email was never confirmed. */
export async function signIn(email: string, password: string): Promise<boolean> {
  const { error } = await supabase.auth.signInWithPassword({ email, password })
  if (error?.code === 'email_not_confirmed') {
    await attempt(supabase.auth.resend({ type: 'signup', email, options: { emailRedirectTo: RETURN_URL } }))
    return true
  }
  if (error) throw new Error(explain(error))
  return false
}

export async function signInWithGoogle() {
  const { data } = await attempt(
    supabase.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: RETURN_URL, skipBrowserRedirect: native } }),
  )
  // Google refuses to sign in inside an app's web view, so use the system browser.
  if (native && data.url) await Browser.open({ url: data.url })
}

export const sendCode = (email: string) =>
  attempt(supabase.auth.signInWithOtp({ email, options: { emailRedirectTo: RETURN_URL } }))
export const sendReset = (email: string) =>
  attempt(supabase.auth.resetPasswordForEmail(email, { redirectTo: RETURN_URL }))
export const enterCode = (email: string, token: string, type: 'email' | 'recovery') =>
  attempt(supabase.auth.verifyOtp({ email, token, type }))
export const setPassword = (password: string) => attempt(supabase.auth.updateUser({ password }))
/** Signs out this phone only. Works offline. */
export const signOut = () => supabase.auth.signOut({ scope: 'local' })
