# Publishing on Google Play

## Set up once

1. Run `supabase/migrations/20270106000000_delete_account.sql` in the Supabase **SQL Editor**. Google Play
   requires that people can delete their account in the app and on a web page. Both use this function.
2. Run `npm run play:key` if `play-upload-key.jks` does not exist yet. Back it up together with
   `.env.play.local`, which holds its password, such as in a password manager. Git ignores both. Never share them.
3. Create a developer account at https://play.google.com/console and verify your identity.
4. Create the app. Under app signing, let Google create the signing key. `play-upload-key.jks` only proves
   that an upload came from you, and Google can replace it if you lose it.

## Build

    npm run play

This makes `pushup-tracker.aab`. Upload it in Play Console. Every build gets a higher version code by itself.
`npm run apk` still makes the APK for the website.

## What Play Console asks for

- **Privacy policy:** `https://push-up-wine.vercel.app/privacy/`
- **Delete account URL:** `https://push-up-wine.vercel.app/delete-account/`
- **App access:** everything is behind sign-in, so give the reviewers an email and password for a test account.
- **Testing:** new personal accounts need a closed test with at least 12 people, opted in for 14 days in a row,
  before the app can go public.

## Website and Play copies

The two are signed with different keys, so neither can replace the other. Someone with the website copy has to
uninstall it before installing from Play. Sets that have synced come back after signing in.

Over-the-air updates (`npm run ota`) reach both copies, as long as the version name matches.
