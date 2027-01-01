import { configured, enterCode, sendCode, sendReset, setPassword, signIn, signInWithGoogle, signUp } from './auth'

type View = 'signin' | 'signup' | 'code' | 'forgot'

const GOOGLE = `<svg viewBox="0 0 48 48" width="20" height="20" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59A14.5 14.5 0 0 1 9.77 24c0-1.6.28-3.14.76-4.59l-7.98-6.19A23.9 23.9 0 0 0 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>`

const email = (v: string) => `<label>Email<input name="email" type="email" autocomplete="email" autocapitalize="none" required value="${v.replace(/[&"<]/g, (c) => `&#${c.charCodeAt(0)};`)}" /></label>`
const password = (kind: 'current' | 'new') => `<label>Password<input name="password" type="password" autocomplete="${kind}-password" ${kind === 'new' ? 'minlength="8"' : ''} required /></label>${kind === 'new' ? '<small>At least 8 characters.</small>' : ''}`

const VIEWS: Record<View, { title: string; fields: (email: string) => string; submit: string; links: [View, string][] }> = {
  signin: {
    title: 'Sign in', submit: 'Sign in', fields: (e) => email(e) + password('current'),
    links: [['code', 'Email me a code instead'], ['forgot', 'Forgot password'], ['signup', 'Create account']],
  },
  signup: { title: 'Create account', submit: 'Create account', fields: (e) => email(e) + password('new'), links: [['signin', 'I have an account']] },
  code: { title: 'Sign in with a code', submit: 'Send code', fields: email, links: [['signin', 'Use a password']] },
  forgot: { title: 'Reset password', submit: 'Send reset code', fields: email, links: [['signin', 'Back to sign in']] },
}

export function authScreens(app: HTMLElement, setBack: (fn: (() => void) | null) => void) {
  let address = '' // carried between screens so it is typed once

  function frame(title: string, intro: string, form: string, rest = '') {
    app.className = 'auth'
    app.innerHTML = `<header class="mat"><p>Pushup Tracker</p><h1>${title}</h1></header>
      <form>${intro ? '<p class="intro"></p>' : ''}${form}<p class="error" role="alert"></p></form>${rest}`
    if (intro) app.querySelector('.intro')!.textContent = intro
  }

  const showError = (text: string) => {
    const el = app.querySelector('.error')
    if (el) el.textContent = text
  }

  /** Runs one action at a time, with the buttons off until it settles. */
  async function busy(fn: () => Promise<unknown>) {
    const buttons = [...app.querySelectorAll('button')]
    showError('')
    buttons.forEach((b) => (b.disabled = true))
    try {
      await fn()
    } catch (e) {
      showError(e instanceof Error ? e.message : 'Something went wrong. Try again.')
    } finally {
      buttons.forEach((b) => (b.disabled = false))
    }
  }

  function onSubmit(fn: (data: (name: string) => string) => Promise<unknown>) {
    const form = app.querySelector('form')!
    form.addEventListener('submit', (e) => {
      e.preventDefault()
      const d = new FormData(form)
      void busy(() => fn((n) => String(d.get(n) ?? '')))
    })
  }

  function show(view: View = 'signin', error = '') {
    if (!configured) {
      setBack(null)
      frame('Sign-in is not set up', 'This build has no Supabase project. Follow docs/supabase-setup.md, then build again.', '')
      return
    }
    const v = VIEWS[view]
    setBack(view === 'signin' ? null : () => show())
    frame(v.title, '', `${v.fields(address)}<button class="primary">${v.submit}</button>`, `
      ${view === 'signin' || view === 'signup' ? `<button class="google">${GOOGLE}Continue with Google</button>` : ''}
      <nav>${v.links.map(([to, label]) => `<button class="quiet" data-to="${to}">${label}</button>`).join('')}</nav>`)
    showError(error)

    onSubmit(async (get) => {
      address = get('email').trim()
      if (view === 'signin' && (await signIn(address, get('password')))) verify('email')
      if (view === 'signup' && (await signUp(address, get('password')))) verify('email')
      if (view === 'code') { await sendCode(address); verify('email') }
      if (view === 'forgot') { await sendReset(address); verify('recovery') }
    })
    app.querySelector('.google')?.addEventListener('click', () => void busy(signInWithGoogle))
    app.querySelectorAll<HTMLElement>('[data-to]').forEach((b) => b.addEventListener('click', () => {
      address = app.querySelector<HTMLInputElement>('[name=email]')!.value.trim()
      show(b.dataset.to as View)
    }))
  }

  function verify(type: 'email' | 'recovery') {
    setBack(() => show())
    frame('Check your email',
      `We sent an email to ${address}. Enter the code from it, or open its link on this phone.${type === 'recovery' ? ' Nothing arrives if the address has no account.' : ''}`,
      `<label>Code<input class="code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="\\s*[0-9]{6,10}\\s*" title="The digits from the email" required /></label>
       <button class="primary">Continue</button>`,
      `<nav><button class="quiet" id="resend">Send again</button><button class="quiet" id="other">Use another email</button></nav>`)
    onSubmit((get) => enterCode(address, get('code').trim(), type))
    app.querySelector('#other')!.addEventListener('click', () => show())
    app.querySelector('#resend')!.addEventListener('click', () => void busy(async () => {
      await (type === 'recovery' ? sendReset(address) : sendCode(address))
      app.querySelector('.intro')!.textContent = `Sent another email to ${address}. Only the newest code works.`
    }))
  }

  function newPassword(done: () => void) {
    setBack(done)
    frame('Choose a new password', 'You are signed in. Set the password to use next time.',
      `${password('new')}<button class="primary">Save password</button>`,
      `<nav><button class="quiet" id="skip">Not now</button></nav>`)
    onSubmit(async (get) => { await setPassword(get('password')); done() })
    app.querySelector('#skip')!.addEventListener('click', done)
  }

  return { show, newPassword }
}
