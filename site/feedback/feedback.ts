const form = document.querySelector<HTMLFormElement>('form')!
const button = form.querySelector('button')!
const error = form.querySelector('.error')!
const env = import.meta.env

/** Sends it to Supabase. Returns what went wrong, or ''. */
async function send(message: string, reply_to: string): Promise<string> {
  try {
    const r = await fetch(`${env.VITE_SUPABASE_URL}/rest/v1/rpc/send_feedback`, {
      method: 'POST',
      headers: { apikey: env.VITE_SUPABASE_ANON_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ message, reply_to }),
    })
    if (r.ok) return ''
    const e = await r.json().catch(() => ({}))
    if (e.code === 'P0001') return e.message // written for people, in the migration
    console.error(e)
    return 'Your feedback could not be sent. Try again, or email us instead.'
  } catch {
    return 'Cannot reach the server. Check your internet connection, then try again.'
  }
}

form.addEventListener('submit', async (e) => {
  e.preventDefault()
  const f = new FormData(form)
  button.disabled = true
  error.textContent = ''
  const problem = await send(String(f.get('message')), String(f.get('email')))
  button.disabled = false
  if (problem) return void (error.textContent = problem)
  form.remove()
  document.querySelector('.sent')!.textContent = 'Thank you. Your feedback was sent.'
})
