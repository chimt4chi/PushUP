# Setting up sign-in

About 15 minutes for password sign-in, plus 10 for Google.

## 1. Project and database

1. Create a project at https://supabase.com/dashboard.
2. Open **SQL Editor**, paste all of `supabase/migrations/20270101000000_push_sets.sql`, and run it.
   It creates the table for sets and the rules that keep accounts apart. Then do the same with
   `supabase/migrations/20270102000000_groups.sql` (group challenges) and
   `supabase/migrations/20270103000000_profiles.sql` (names). The admin page, the feedback form and deleting accounts need three
   more, see [admin.md](admin.md). Run each file once, in that order.
3. Copy `.env.example` to `.env.local`. Fill in the project URL and the **anon / publishable** key
   from the project's API settings. Never use the `service_role` or secret key: it skips the access rules.

## 2. Return address and email options

1. **Authentication > URL Configuration**: set the Site URL to `com.pushuptracker.app://auth`,
   and add these redirect URLs:
   - `com.pushuptracker.app://auth`
   - `http://localhost:5173/` (for development)
2. **Authentication > Sign In / Providers > Email**: keep "Confirm email" on, set the minimum
   password length to 8.

## 3. Email sending

Supabase's built-in sender only delivers to members of your Supabase organization, about 2 emails an
hour. That is enough to try it yourself. For anyone else, add your own sender under custom SMTP.

Emails contain a link by default. Opened on the same phone, the link signs you in. To send a code as
well, paste the files in `supabase/templates/` into **Authentication > Emails**:

| Template | File |
| --- | --- |
| Confirm sign up | `confirmation.html` |
| Magic link or OTP | `magic_link.html` |
| Reset password | `recovery.html` |

Free projects created since June 2026 can only edit templates after custom SMTP is set up.

## 4. Google

1. In Google Cloud Console, set up the OAuth consent screen, then create an OAuth client of type
   **Web application** (not Android: sign-in goes through Supabase).
2. Add `https://YOUR-PROJECT.supabase.co/auth/v1/callback` as an authorized redirect URI.
3. In Supabase, **Sign In / Providers > Google**: turn it on and paste the client ID and secret.

Until this is done, the Google button says it is not turned on yet, or shows an error page.

## 5. Build

    npm run apk

Install it over the old app, don't uninstall first: sets already on the phone move into the first
account that signs in.
