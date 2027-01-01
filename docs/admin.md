# Website and admin page

The landing page is at `/` and the admin page at `/admin/`. Both are in `site/`. Vercel builds them with the
settings in `vercel.json` and publishes them on every push to `master`.

## Set up once

1. In Supabase, open **SQL Editor** and run `supabase/migrations/20270104000000_admin.sql`.
2. Make yourself an admin. Use the email you sign in to the app with:

   ```sql
   insert into private.admins select id from auth.users where email = 'you@example.com';
   ```

   It should say 1 row was added. If not, that email has no account yet.
3. On https://vercel.com/new, import the GitHub repository. Leave the build settings alone. Under **Environment
   Variables**, add `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` with the values from `.env.local`. Add only
   those two: anything else in that file is private. Then click **Deploy**.
4. To sign in to the admin page with Google, add `https://<your-site>.vercel.app/admin/` in Supabase under
   **Authentication > URL Configuration > Redirect URLs**. Email and password work without this.

The download button serves `site/public/pushup-tracker.apk`. `npm run apk` updates that copy.

## Who can use it

The admin page is public, but it can do nothing by itself. The database checks that the account is in
`private.admins` on every request. Only the SQL Editor can add or remove admins:

```sql
delete from private.admins where user_id = (select id from auth.users where email = 'you@example.com');
```

Anyone who can sign in as you can use the admin page, so give that account a strong password, or two-step
verification if you use Google. Signing out, or closing the tab, ends the admin session in that browser.

Every change is listed on the Overview page, with who made it. Admins cannot be blocked or deleted from the page.

## Try it locally

`npm run dev:site` opens the website against the stand-in server (`npm run dev:fake`).
