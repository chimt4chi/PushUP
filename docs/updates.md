# Updating phones over the air

An update replaces the screens and counting logic without a new APK. It is hosted in your Supabase
project's file storage, in a public bucket called `app-updates`.

## Set up once

1. In the Supabase dashboard, open the project's API keys and create a **secret** key named `ota`.
   It has full access to the project, so it must never go in `.env.local` or the app.
2. Create `.env.ota.local` in the project folder (git ignores it) with one line:

       SUPABASE_SECRET_KEY=sb_secret_...

3. Back up `ota-private-key.pem` somewhere safe, such as a password manager. Git ignores it. Phones only
   accept updates signed with it. If it is lost, everyone needs a new APK. If it leaks along with the
   secret key, someone else could send code to your phones.
   Back up `.android/debug.keystore` from your Windows user folder too. It signs the APK, and phones refuse
   a new APK signed with another key. Never share either file.
4. Install `pushup-tracker.apk` on each phone. APKs from before version 1.1 cannot receive updates.

## Publish from this PC

Commit your changes, then:

    npm run ota                              # silent
    npm run ota -- --notes "New home screen" # shows the message and a restart button

It runs the tests, builds, signs, uploads, and reads the upload back before releasing it.

## Publish from GitHub

`.github/workflows/update-phones.yml` does the same on every push to `master`, silently. To include a
message, use **Actions > Update phones > Run workflow**. Put the project in a **private** repository and add
these under **Settings > Secrets and variables > Actions**:

| Secret | Value |
| --- | --- |
| `OTA_PRIVATE_KEY` | everything in `ota-private-key.pem` |
| `SUPABASE_SECRET_KEY` | the `ota` secret key |
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` | same as in `.env.local` |

## What happens on the phone

- Opening the app looks for an update before anything else. If there is one, it downloads it, shows your
  message if you wrote one, and restarts into it. "Not now" opens the app and leaves the download running.
  With no internet, or no answer within 4 seconds, the app opens as it is.
- It also looks when you return to the app, at most every 15 minutes. **Settings > Check for updates** looks
  right away.
- An update is about 9 MB. On mobile data it waits for Wi-Fi for up to 3 days, unless
  you tap the button.
- An update found later switches over when you leave the app from the home screen, or at the next start.
  Never during a set.
- If the new version does not start within 15 seconds, the phone goes back to the version in its APK and
  skips that update. Publish a fixed one to move it forward again.
- Supabase's free plan includes a limited amount of downloads each month. At 9 MB per phone per update,
  check the usage page if you have hundreds of phones.

## Undo a bad update

    git revert <commit>
    npm run ota

## When an APK is needed

Updates cannot change native code: plugins, permissions, the icon, or anything in `android/` or
`capacitor.config.json`. `npm run ota` stops if any of that changed. Then raise `versionName` in
`android/app/build.gradle`, run `npm run apk`, commit, and install the APK. Phones on the old version
keep working but get no more updates until they install it.

To keep updating an older version, add it to `OLDER_VERSIONS` in `scripts/native.mjs`. Its phones then get
the same updates, plus a notice on the home screen with a link to the new APK on the website. Only do this if
the app works without the new native code, and never for a version that was on Google Play.
