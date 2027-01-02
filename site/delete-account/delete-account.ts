const $ = <T extends Element = HTMLElement>(s: string) => document.querySelector<T>(s)!
const env = import.meta.env
const ask = $<HTMLFormElement>('#ask')
const confirm = $<HTMLFormElement>('#confirm')

type Problem = { code?: string; error_code?: string; message?: string }

/** Calls Supabase. A refusal comes back as `problem`; no connection throws. */
async function post(path: string, body: object, token?: string): Promise<{ data?: { access_token?: string }; problem?: Problem }> {
  const r = await fetch(env.VITE_SUPABASE_URL + path, {
    method: 'POST',
    headers: { apikey: env.VITE_SUPABASE_ANON_KEY, 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: JSON.stringify(body),
  }).catch(() => { throw new Error('Cannot reach the server. Check your internet connection, then try again.') })
  const data = await r.json().catch(() => ({}))
  return r.ok ? { data } : { problem: data }
}

function explain(p: Problem): string {
  console.error(p)
  if (p.code === 'P0001') return p.message! // written for people, in the migrations
  if (p.error_code === 'otp_expired') return 'That code is wrong or has expired. Check it, or reload this page to get a new one.'
  if (p.error_code?.startsWith('over_')) return 'Too many tries. Wait a minute, then try again.'
  return 'Something went wrong. Try again, or email us instead.'
}

/** Runs `fn` when the form is sent, with the button off until it settles. */
function onSubmit(form: HTMLFormElement, fn: (get: (name: string) => string) => Promise<void>) {
  const button = form.querySelector('button')!
  const error = form.querySelector('.error')!
  form.addEventListener('submit', async (e) => {
    e.preventDefault()
    const f = new FormData(form)
    button.disabled = true
    error.textContent = ''
    await fn((n) => String(f.get(n)).trim()).catch((err: Error) => (error.textContent = err.message))
    button.disabled = false
  })
}

let email = ''
let token = '' // a code works once, so if deleting fails the next try goes on from here

onSubmit(ask, async (get) => {
  email = get('email')
  const { problem } = await post('/auth/v1/otp', { email, create_user: false })
  // Unknown addresses get the same answer, so this page can't be used to find out who has an account.
  if (problem && problem.error_code !== 'otp_disabled') throw new Error(explain(problem))
  ask.hidden = true
  confirm.hidden = false
  confirm.querySelector('[role=status]')!.textContent = `If ${email} has an account, a code is on its way there. Enter it to delete the account.`
  confirm.querySelector('input')!.focus()
})

onSubmit(confirm, async (get) => {
  if (!token) {
    const { data, problem } = await post('/auth/v1/verify', { type: 'email', email, token: get('code') })
    if (problem) throw new Error(explain(problem))
    token = data!.access_token!
  }
  const { problem } = await post('/rest/v1/rpc/delete_account', {}, token)
  if (problem) throw new Error(explain(problem))
  confirm.hidden = true
  $('.sent').textContent = 'Your account was deleted.'
})
