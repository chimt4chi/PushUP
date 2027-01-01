import { App } from '@capacitor/app'
import { KeepAwake } from '@capacitor-community/keep-awake'
import { TextToSpeech } from '@capacitor-community/text-to-speech'
import '@fontsource/barlow/latin-400.css'
import '@fontsource/barlow/latin-600.css'
import '@fontsource/barlow-condensed/latin-600.css'
import '@fontsource/barlow-condensed/latin-700.css'
import './style.css'
import { PushupCounter, type Cue } from './counter'
import { currentAccount, signOut, startAuth, supabase } from './auth'
import { authScreens } from './auth-screens'
import { addSet, dayKey, lastSevenDays, loadSettings, loadVault, removeSet, repsByDay, saveSettings, saveVault, streak, type Settings, type Vault } from './store'
import { sync } from './sync'
import { CameraTracker, loadModel } from './tracker'
import { applyUpdate, build, buildDate, checkForUpdate, pending, started } from './updates'

const app = document.querySelector<HTMLElement>('#app')!
const $ = <T extends HTMLElement = HTMLElement>(sel: string) => app.querySelector<T>(sel)!
const on = (sel: string, fn: (el: HTMLElement) => void) =>
  app.querySelectorAll<HTMLElement>(sel).forEach((el) => el.addEventListener('click', () => fn(el)))

/** The signed-in account's sets. Null while signed out. */
let vault: Vault | null = null
let owner = '' // the account id `vault` belongs to
let linkError = '' // why the last Google or email-link sign-in failed
let settings: Settings
/** What the Android back button does on the current screen. Null leaves the app. */
let goBack: (() => void) | null = null

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

function speak(text: string) {
  if (!settings.voice) return
  // Flush the queue: on fast sets the newest number matters most.
  TextToSpeech.speak({ text, lang: 'en-US', rate: 1.1, queueStrategy: 0 }).catch(() => {})
}

// ---------- Home ----------

function home() {
  if (!vault || !currentAccount()) {
    vault = null
    return auth.show('signin', linkError)
  }
  const { sessions, unsent, deleted } = vault
  const waiting = unsent.length + deleted.length
  goBack = null
  const now = Date.now()
  const today = repsByDay(sessions).get(dayKey(now)) ?? 0
  const days = streak(sessions, now)
  const week = lastSevenDays(sessions, now)
  const top = Math.max(settings.goal, ...week.map((d) => d.reps))
  const left = settings.goal - today

  app.className = 'home'
  app.innerHTML = `
    <header class="mat">
      <div class="bar"><h1>Today</h1><button class="quiet" id="settings">Settings</button></div>
      <p class="total">${today}</p>
      <div class="tape" role="progressbar" aria-label="Daily goal" aria-valuemin="0" aria-valuemax="${settings.goal}" aria-valuenow="${Math.min(today, settings.goal)}">
        <i style="width:${Math.min(100, (today / settings.goal) * 100)}%"></i>
      </div>
      <p class="sub"><span>${left > 0 ? `${left} to go of ${settings.goal}` : `Goal of ${settings.goal} reached`}</span>
        <span>${days > 0 ? `${days}-day streak` : 'No streak yet'}</span></p>
      <button class="primary" id="start">Start push-ups</button>
    </header>
    ${pending?.notes ? '<section class="update"><h2>Update ready</h2><p></p><button class="quiet" id="update">Restart now</button></section>' : ''}
    <section>
      <h2>Last 7 days: ${plural(week.reduce((sum, d) => sum + d.reps, 0), 'push-up')}</h2>
      <ol class="week">${week.map((d, i) => `
        <li class="${d.reps >= settings.goal ? 'hit' : ''}">
          <b>${d.reps || ''}</b><i style="height:${(d.reps / top) * 84}px"></i>
          <span>${i === 6 ? 'Today' : d.date.toLocaleDateString(undefined, { weekday: 'short' })}</span>
        </li>`).join('')}</ol>
    </section>
    <section>
      <h2>Sets</h2>
      ${waiting > 0 ? `<p class="empty waiting">${plural(waiting, 'change')} waiting to back up</p>` : ''}
      ${sessions.length === 0
        ? '<p class="empty">Your sets show up here. Prop the phone against a wall, get into position, and it counts for you.</p>'
        : `<ul class="sets">${[...sessions].reverse().slice(0, 30).map((s) => `
          <li><b>${s.reps}</b><span>${new Date(s.at).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}<small>${clock(s.seconds)}</small></span>
          <button class="quiet" data-del="${s.id}" aria-label="Delete set of ${s.reps}">Delete</button></li>`).join('')}</ul>`}
    </section>`

  if (pending?.notes) $('.update p').textContent = pending.notes
  on('#update', () => void applyUpdate())
  on('#start', workout)
  on('#settings', settingsScreen)
  on('[data-del]', (el) => {
    // First tap arms the button, second tap deletes.
    if (el.dataset.armed) {
      removeSet(vault!, el.dataset.del!)
      home()
      void backUp()
    } else {
      el.dataset.armed = '1'
      el.textContent = 'Tap to confirm'
      setTimeout(() => {
        delete el.dataset.armed
        el.textContent = 'Delete'
      }, 3000)
    }
  })
}

// ---------- Workout ----------

const CUES: Record<Cue, string> = {
  none: '',
  'get-in-frame': 'Get your head, arms and hips in view',
  'get-in-position': 'Get into push-up position',
  hold: 'Straighten your arms to begin',
  lower: 'Lower',
  'push-up': 'Push up',
  hips: 'Keep your hips in line',
}

function workout() {
  app.className = 'live'
  app.innerHTML = `
    <div class="view ${settings.camera === 'user' ? 'mirror' : ''}"><video playsinline muted loop></video><canvas></canvas></div>
    <div class="gauge" aria-hidden="true"><i></i><u></u></div>
    <p class="count" aria-live="polite">0</p>
    <p class="cue">Starting camera</p>
    <div class="controls"><span class="time">0:00</span><button class="primary" id="finish">Finish</button></div>`

  const counter = new PushupCounter(settings.depth)
  const count = $('.count')
  const cue = $('.cue')
  const marker = $('.gauge i')
  const time = $('.time')
  let startedAt = 0
  let lastRepAt = 0
  let flashUntil = 0
  let done = false

  // The set ends at the last rep, not when you get up and reach the phone.
  const duration = () => Math.round(((lastRepAt || Date.now()) - startedAt) / 1000)

  const show = (text: string) => {
    if (cue.textContent !== text) cue.textContent = text
  }

  const tracker = new CameraTracker($<HTMLVideoElement>('video'), $<HTMLCanvasElement>('canvas'), (body, t) => {
    for (const e of counter.update(body, t)) {
      if (e.type === 'ready') {
        startedAt ||= Date.now()
        show('Go')
        flashUntil = t + 900
        speak('Go')
      } else if (e.type === 'rep') {
        lastRepAt = Date.now()
        count.textContent = String(e.count)
        count.animate([{ transform: 'scale(1.12)' }, { transform: 'none' }], { duration: 220, easing: 'ease-out' })
        speak(String(e.count))
      } else {
        show('Not counted, go lower')
        flashUntil = t + 1500
        speak('Lower')
      }
    }
    const s = counter.current
    app.dataset.phase = s.phase
    marker.style.top = `${(s.depth / 1.15) * 100}%`
    if (t > flashUntil) show(CUES[s.cue])
  }, (e) => fail(e))

  const ticker = setInterval(() => {
    if (startedAt) time.textContent = clock((Date.now() - startedAt) / 1000)
  }, 500)

  const close = () => {
    done = true
    clearInterval(ticker)
    tracker.stop()
    document.removeEventListener('visibilitychange', hidden)
    delete app.dataset.phase
    KeepAwake.allowSleep().catch(() => {})
  }
  const finish = () => {
    if (done) return
    close()
    const reps = counter.current.reps
    if (startedAt) summary(reps, duration())
    else home()
  }
  // A call or app switch stops the camera. Mid-set, finish and keep the reps.
  // Before the first rep, just reopen the camera on return. The permission
  // dialog can also hide the page, so do nothing until the camera is running.
  const hidden = () => {
    if (document.hidden) {
      if (startedAt) finish()
    } else if (!startedAt && tracker.running) {
      close()
      workout()
    }
  }
  const fail = (e: unknown) => {
    if (done) return
    const reps = counter.current.reps
    close()
    if (reps > 0) return summary(reps, duration())
    cameraError(e)
  }

  goBack = finish
  on('#finish', finish)
  document.addEventListener('visibilitychange', hidden)
  KeepAwake.keepAwake().catch(() => {})
  tracker.start(settings.camera).catch(fail)
}

function cameraError(e: unknown) {
  console.error(e)
  const name = e instanceof DOMException ? e.name : ''
  const [title, text] =
    name === 'NotAllowedError'
      ? ['Camera access is off', 'The app counts push-ups by watching your arms. Allow the camera for Pushup Tracker in your phone settings, then try again. Video never leaves your phone.']
      : name === 'NotFoundError' || name === 'OverconstrainedError'
        ? ['No camera found', 'Try the other camera in Settings.']
        : name === 'NotReadableError'
          ? ['The camera is busy', 'Close any other app using the camera, then try again.']
          : ['Tracking could not start', 'Close other apps to free up memory, then try again.']
  app.className = 'sheet'
  app.innerHTML = `<h1>${title}</h1><p>${text}</p>
    <div class="actions"><button class="primary" id="retry">Try again</button><button class="quiet" id="home">Back to today</button></div>`
  goBack = home
  on('#retry', workout)
  on('#home', home)
}

// ---------- Summary ----------

function summary(counted: number, seconds: number) {
  let reps = counted
  const best = Math.max(0, ...vault!.sessions.map((s) => s.reps))
  app.className = 'sheet'
  app.innerHTML = `
    <h1>Set finished</h1>
    <div class="adjust"><button id="less" aria-label="One fewer">&minus;</button><output class="total">${reps}</output><button id="more" aria-label="One more">+</button></div>
    <p class="facts"></p>
    <p>Wrong count? Adjust it before saving.</p>
    <div class="actions"><button class="primary" id="save">Save set</button><button class="quiet" id="discard">Discard</button></div>`
  const draw = () => {
    $('output').textContent = String(reps)
    const pace = reps > 0 ? `, ${(seconds / reps).toFixed(1)} s per rep` : ''
    $('.facts').textContent = `${clock(seconds)}${pace}${best > 0 && reps > best ? `. New best, up from ${best}` : ''}`
    $<HTMLButtonElement>('#save').disabled = reps === 0
  }
  draw()
  speak(`Done. ${plural(reps, 'push-up')}`)
  const save = () => {
    if (reps > 0) addSet(vault!, { id: crypto.randomUUID(), at: Date.now(), reps, seconds })
    void backUp() // first, because home() lets go of the sets if the sign-in has expired
    home()
  }
  goBack = save // never lose a set to the back button
  on('#less', () => { reps = Math.max(0, reps - 1); draw() })
  on('#more', () => { reps++; draw() })
  on('#save', save)
  on('#discard', home)
}

// ---------- Settings ----------

function settingsScreen() {
  const choice = (key: keyof Settings, legend: string, help: string, options: [string, string][]) => `
    <fieldset><legend>${legend}</legend><div class="seg">${options.map(([v, label]) => `
      <label><input type="radio" name="${key}" value="${v}" ${String(settings[key]) === v ? 'checked' : ''}/><span>${label}</span></label>`).join('')}</div>
      <small>${help}</small></fieldset>`

  app.className = 'sheet settings'
  app.innerHTML = `
    <h1>Settings</h1>
    <label class="field">Daily goal<input id="goal" type="number" inputmode="numeric" min="1" max="2000" value="${settings.goal}" /></label>
    ${choice('depth', 'How low counts', 'Standard means elbows bent to about a right angle.', [['110', 'Easy'], ['100', 'Standard'], ['90', 'Strict']])}
    ${choice('camera', 'Camera', 'The front camera lets you see your count while you train.', [['user', 'Front'], ['environment', 'Back']])}
    ${choice('voice', 'Voice count', 'Says each rep out loud.', [['true', 'On'], ['false', 'Off']])}
    <div class="account"><span><b>Account</b><small></small></span><button class="quiet" id="signout">Sign out</button></div>
    ${build ? '<div class="account"><span><b>Version</b><small id="version"></small></span><button class="quiet" id="check">Check for updates</button></div>' : ''}
    <div class="actions"><button class="primary" id="done">Done</button></div>`
  $('.account small').textContent = currentAccount()?.email ?? ''

  const done = () => {
    const picked = (n: string) => $<HTMLInputElement>(`input[name=${n}]:checked`).value
    const goal = Math.round(Number($<HTMLInputElement>('#goal').value))
    settings = {
      goal: goal >= 1 ? Math.min(2000, goal) : settings.goal,
      depth: Number(picked('depth')) as Settings['depth'],
      camera: picked('camera') as Settings['camera'],
      voice: picked('voice') === 'true',
    }
    void saveSettings(settings)
    home()
  }
  goBack = done
  on('#done', done)
  if (build) {
    const label = $('#version')
    const button = $<HTMLButtonElement>('#check')
    label.textContent = buildDate(build).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
    const offerRestart = () => {
      button.textContent = 'Restart to update'
      button.onclick = () => {
        done() // keep any settings changed on this screen
        void applyUpdate()
      }
    }
    button.onclick = async () => {
      button.disabled = true
      button.textContent = 'Checking'
      const result = await checkForUpdate(true).catch((e) => {
        console.warn('Update check failed', e)
        return 'failed' as const
      })
      button.disabled = false
      if (result === 'ready') return offerRestart()
      button.textContent = result === 'failed' ? 'Could not update. Try again' : 'Up to date'
    }
    if (pending) offerRestart()
  }
  on('#signout', async (el) => {
    (el as HTMLButtonElement).disabled = true
    // Anything that can't be sent now stays on this phone for the next sign-in.
    await Promise.race([backUp(), new Promise((ok) => setTimeout(ok, 4000))])
    await signOut()
  })
}

// ---------- Account ----------

const auth = authScreens(app, (fn) => (goBack = fn))

let backingUp: Promise<void> | null = null
let again = false

/** Saves on the phone first, then syncs. Calls made while one is running are folded into one more run. */
function backUp(): Promise<void> {
  const v = vault
  const uid = owner
  if (!v) return Promise.resolve()
  const saved = saveVault(uid, v)
  again = true
  backingUp ??= (async () => {
    await saved
    while (again && vault === v) {
      again = false
      await sync(supabase, uid, v).catch((e) => console.warn('Sync will retry later', e))
      await saveVault(uid, v)
    }
  })().finally(() => {
    backingUp = null
    // Show new data, unless the person is on another screen or about to confirm a delete.
    if (vault === v && app.className === 'home' && !app.querySelector('[data-armed]')) home()
    if (vault && vault !== v) void backUp()
  })
  return backingUp
}

/** Account changes are handled in order, so a quick sign-out and sign-in can't mix up two accounts. */
let switching = Promise.resolve()
function useAccount(id: string | null, then: () => void = home) {
  switching = switching.then(async () => {
    vault = id ? await loadVault(id) : null
    owner = id ?? ''
    if (id) linkError = ''
    then()
    void backUp()
  })
}

// ---------- Updates ----------

/** Looks for an update without bothering anyone. Problems are left for the next check. */
async function updateQuietly() {
  const had = pending
  await checkForUpdate().catch((e) => console.warn('Will check for updates later', e))
  if (pending?.notes && pending !== had && app.className === 'home' && !app.querySelector('[data-armed]')) home()
}

/**
 * Switches to a downloaded update while the app is out of sight. Only from the home screen:
 * elsewhere there may be an unsaved set, or a sign-in that is open in the browser.
 */
async function updateInBackground() {
  const idle = () => pending && document.hidden && app.className === 'home'
  if (!idle()) return
  await backingUp
  if (idle()) await applyUpdate()
}

// ---------- Boot ----------

App.addListener('backButton', () => (goBack ? goBack() : App.exitApp())).catch(() => {})
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return void updateInBackground()
  void backUp()
  void updateQuietly()
})
addEventListener('online', () => void backUp())

settings = await loadSettings()
let resetting = false
const account = await startAuth({
  onAccount: (a) => {
    // If the sign-in expires during a set, let it finish and save. home() then asks to sign in.
    if (!a && (app.className === 'live' || app.querySelector('#save'))) return
    // While a password is being reset, stay on that screen instead of jumping home.
    useAccount(a?.id ?? null, () => {
      if (!resetting) home()
    })
  },
  onNewPassword: () => {
    resetting = true
    switching = switching.then(() => auth.newPassword(() => {
      resetting = false
      home()
    }))
  },
  onLinkError: (message) => {
    linkError = message
    if (!vault) auth.show('signin', message)
  },
})
useAccount(account?.id ?? null)
// Reached only if the first screen was drawn. Otherwise the phone rolls this update back.
void switching.then(started).then(updateQuietly)
loadModel().catch(() => {}) // warm up, so the first set starts quickly
