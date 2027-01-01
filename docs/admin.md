# Website and admin page

- Landing page: https://chimt4chi.github.io/PushUP/
- Admin page: https://chimt4chi.github.io/PushUP/admin/

Both are in `site/`. `.github/workflows/website.yml` publishes them on every push to `master` that changes them.

## Set up once

1. In Supabase, open **SQL Editor** and run `supabase/migrations/20270104000000_admin.sql`.
2. Make yourself an admin. Use the email you sign in to the app with:

   ```sql
   insert into private.admins select id from auth.users where email = 'you@example.com';
   ```

   It should say 1 row was added. If not, that email has no account yet.
3. On GitHub, open **Settings > Pages** and set **Source** to **GitHub Actions**.
4. To sign in to the admin page with Google, add `https://chimt4chi.github.io/PushUP/admin/` in Supabase under
   **Authentication > URL Configuration > Redirect URLs**. Email and password work without this.
5. For the download button, create a release on GitHub (**Releases > Draft a new release**), attach
   `pushup-tracker.apk` with exactly that name, and publish it. The button always uses the latest release.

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
