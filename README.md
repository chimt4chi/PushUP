# Pushup Tracker

A phone app that counts push-ups live through the camera. Pose tracking runs on the
phone (MediaPipe Pose Landmarker), so no video is stored or sent.

People sign in with a password, Google, or an emailed code (Supabase). Their sets sync to the account.
Once signed in, the app works offline and sends new sets later. See [docs/supabase-setup.md](docs/supabase-setup.md).

## Using it

Prop the phone upright against a wall, 2-3 m away, to your side, with your whole body
in view from head to feet. Hold the top position until it says "Go".
A rep counts as soon as your shoulders have come down to about elbow height and your arms are straight again. Your knees must be
off the floor, your body straight, and your shoulders must move while your hands stay put. Otherwise the app
says what was wrong and doesn't count it.

## Development

    npm install
    npm run dev          # http://localhost:5173, uses .env.local
    npm test

Without a Supabase project, run `npm run dev:fake` and `npm run dev:fakeapp` side by side. This uses a
stand-in server that prints the codes it would email.

`http://localhost:5173/?sim` replaces the camera with a drawn figure doing push-ups.
Options: `&bottom=125` (elbow angle at the lowest point), `&period=1100` (ms per rep), `&reps=8`,
`&style=knees` (or `feetup`, `sag`, `still`), which should not count.

`src/body.test.ts` tests the counting with realistic body proportions. To see on a phone why push-ups do or don't
count, build with the environment variable `VITE_TEST=1`. The finish screen then lists the measurements. That APK
is only for testing: don't commit the copy in `site/public`.

## Android

Needs JDK 21 and the Android SDK. Then:

    npm run apk

The APK is copied to `pushup-tracker.apk`. To update phones without a new APK, see
[docs/updates.md](docs/updates.md).

## Code

- `src/pose.ts` landmarks to elbow angle, body position and straightness
- `src/counter.ts` rep counting rules and thresholds
- `src/tracker.ts` camera, pose model, skeleton overlay
- `src/store.ts` sets on the phone, settings, streaks
- `src/auth.ts`, `src/auth-screens.ts` sign-in
- `src/sync.ts` sends and fetches sets
- `src/notify.ts` daily reminder and the notification for finishing the day
- `src/updates.ts` finds and installs updates
- `src/theme.ts` light and dark mode
- `scripts/publish.mjs` sends an update to phones
- `supabase/migrations` database table and access rules
- `site/` landing page and admin page, hosted on Vercel. See `docs/admin.md`
- `src/groups.ts`, `src/group-screens.ts` group challenges. The rules are in `supabase/migrations/*_groups.sql`
- `src/main.ts`, `src/ui.ts` the other screens and shared pieces

The model file, `public/models/pose_landmarker_lite.task`, comes from
https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task
