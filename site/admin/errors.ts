/** Turns a Supabase error into a sentence. */
export function explain(e: { code?: string; message: string; name?: string }): string {
  if (e.code === 'P0001') return e.message // written for people, in the migrations
  if (e.code === 'PGRST202') return 'The admin functions are missing. Run the admin migration in Supabase.'
  if (e.code === '42501' || e.code === 'PGRST301' || e.code === 'PGRST303') return 'Your sign-in has expired. Sign out, then sign in again.'
  if (e.code === 'invalid_credentials') return 'Wrong email or password.'
  if (e.code === 'email_not_confirmed') return 'Confirm this email first, using the link that was sent to it.'
  if (e.code === 'over_request_rate_limit') return 'Too many tries. Wait a minute, then try again.'
  if (!e.code || e.name === 'AuthRetryableFetchError') return 'Cannot reach the server. Check your internet connection.'
  return 'Something went wrong. Try again.'
}
