import { App } from '@capacitor/app'
import { KeepAwake } from '@capacitor-community/keep-awake'
import { TextToSpeech } from '@capacitor-community/text-to-speech'
import '@fontsource/barlow/latin-400.css'
import '@fontsource/barlow/latin-600.css'
import '@fontsource/barlow-condensed/latin-600.css'
import '@fontsource/barlow-condensed/latin-700.css'
import './style.css'
import { setTheme } from './theme'
import { groupScreens, standing } from './group-screens'
import { call, fetchBoard, latest, left, loadBoard, outdated, waiting, withLocal, type Board } from './groups'
import { askToNotify, canNotify, notifyDone, planReminders, type Due } from './notify'
import { PushupCounter, type Cue, type Fault } from './counter'
import { currentAccount, signOut, startAuth, supabase } from './auth'
import { authScreens } from './auth-screens'
import { addSet, dayKey, forget, lastSevenDays, loadSettings, loadVault, removeSet, repsByDay, saveSettings, saveVault, streak, type Settings, type Vault } from './store'
import { sync } from './sync'
import { CameraTracker, loadModel } from './tracker'
import { esc, ICONS, plural, stairs, tabs, type Tab } from './ui'
import { APK_URL, applyUpdate, build, checkForUpdate, needsNewApk, pending, started, updateFirst } from './updates'

const app = document.querySelector<HTMLElement>('#app')!
const $ = <T extends HTMLElement = HTMLElement>(sel: string) => app.querySelector<T>(sel)!
const on = (sel: string, fn: (el: HTMLElement) => void) =>
  app.querySelectorAll<HTMLElement>(sel).forEach((el) => el.addEventListener('click', () => fn(el)))

/** The signed-in account's sets. Null while signed out. */
let vault: Vault | null = null
let owner = '' // the account id `vault` belongs to
/** The account's groups, as last heard from the server. */
let board: Board | null = null
let boardProblem = ''
let linkError = '' // why the last Google or email-link sign-in failed
let settings: Settings
/** A build for trying out the counting: VITE_TEST=1 npm run apk */
const TESTING = !!import.meta.env.VITE_TEST
let oldApk = false // a newer APK has to be installed by hand
/** What the Android back button does on the current screen. Null leaves the app. */
let goBack: (() => void) | null = null

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`

function speak(text: string) {
  if (!settings.voice) return
  // Flush the queue: on fast sets the newest number matters most.
  TextToSpeech.speak({ text, lang: 'en-US', rate: 1.1, queueStrategy: 0 }).catch(() => {})
}

// ---------- Screens ----------

const repsToday = () => repsByDay(vault?.sessions ?? []).get(dayKey(Date.now())) ?? 0
/** Groups, with push-ups the server hasn't seen yet counted in. */
const liveBoard = (): Board | null => board && { ...board, groups: withLocal(board.groups, owner, repsToday()) }

/** My day in each group I'm still in, or none while today's targets aren't known. */
function myChallenges() {
  const b = liveBoard()
  if (!b) return []
  return b.groups.map((g) => ({ g, me: g.members.find((m) => m.id === owner)! }))
}

/** Push-ups that finish today's target in every group. The same push-ups count in all of them. */
function challengeLeft(): number {
  if (!board || outdated(board)) return 0
  return Math.max(0, ...myChallenges().filter(({ me }) => latest(me).state === 'open').map(({ me }) => left(latest(me))))
}

/** In a group, the day is done when its challenge is. Otherwise when the daily goal is reached. */
const inChallenge = () => !!board && !outdated(board) && myChallenges().some(({ me }) => latest(me).state !== 'out')
function dueToday(): Due {
  if (board?.groups.length && outdated(board)) return null // the targets come from the server
  return inChallenge() ? challengeLeft() : Math.max(0, settings.goal - repsToday())
}

const updateReminders = () => planReminders(vault && settings.remind ? settings.remindAt : null, vault ? dueToday() : null)

/** A set was saved that may have finished the day. Stays true until today's targets are known. */
let mayBeDone = false
function celebrate() {
  const due = dueToday()
  if (!mayBeDone || due === null) return
  mayBeDone = false
  if (due === 0 && settings.cheer) void notifyDone(inChallenge())
}

const needsAttention = () =>
  !!board && !outdated(board) && myChallenges().some(({ g, me }) => latest(me).state === 'out' || latest(me).debt > 0 && latest(me).state === 'open' || (g.leader === owner && waiting(g).length > 0))

function draw(className: string, html: string, back: (() => void) | null, tab?: Tab) {
  const same = app.className === className
  app.className = className
  app.innerHTML = html + (tab ? tabs(tab, needsAttention()) : '')
  goBack = back
  if (!same) scrollTo(0, 0)
  on('[data-tab]', (el) => ({ home, groups: groups.list, history, settings: settingsScreen })[el.dataset.tab as Tab]())
}

/** Shows new data, unless the person is on another screen or about to confirm something. */
function redraw() {
  // Also not while choosing a reminder time, which would be lost.
  if (!vault || app.querySelector('[data-armed], .ask :focus, .ask :disabled')) return
  if (app.classList.contains('home')) home()
  else if (app.classList.contains('history')) history()
  else groups.update()
}

async function refreshGroups() {
  const uid = owner
  try {
    const b = await fetchBoard(supabase, uid)
    if (owner !== uid) return
    board = b
    boardProblem = ''
  } catch (e) {
    if (owner !== uid) return
    boardProblem = (e as Error).message
  }
  celebrate()
  updateReminders()
  redraw()
}

const groups = groupScreens({
  app, draw, home: () => home(),
  uid: () => owner,
  board: liveBoard,
  problem: () => boardProblem,
  refresh: refreshGroups,
})

const BLOCKED = 'Notifications are blocked. Allow them for Pushup Tracker in your phone settings, then try again.'

// ---------- Today ----------

function home() {
  if (!vault || !currentAccount()) {
    vault = null
    return auth.show('signin', linkError)
  }
  const { sessions } = vault
  const now = Date.now()
  const today = repsToday()
  const days = streak(sessions, now)
  const week = lastSevenDays(sessions, now)
  const top = Math.max(settings.goal, ...week.map((d) => d.reps))
  const mine = myChallenges()
  const old = !!board && outdated(board)
  const toClear = challengeLeft()
  const goalLeft = settings.goal - today
  const owing = old ? 0 : Math.max(0, ...mine.map(({ me }) => (latest(me).state === 'open' ? latest(me).debt : 0)))

  const line = toClear ? `${toClear} to go in today's challenge`
    : goalLeft > 0 ? `${goalLeft} to go to your goal of ${settings.goal}` : `Goal of ${settings.goal} reached`
  // The bar measures whatever the line above it is about.
  const full = toClear ? today + toClear : settings.goal

  draw('tab home', `
    <header class="mat">
      <div class="bar"><h1>Today</h1><span class="tag">${days > 0 ? `${days}-day streak` : 'No streak yet'}</span></div>
      <p class="total">${today}</p>
      <div class="tape" role="progressbar" aria-label="Today" aria-valuemin="0" aria-valuemax="${full}" aria-valuenow="${Math.min(today, full)}"><i style="width:${Math.min(100, (today / full) * 100)}%"></i></div>
      <p class="sub">${line}</p>
      ${owing ? `<p class="warn">${plural(owing, 'push-up')} owed from before. Finish by midnight, or you're out until the leader lets you back in.</p>` : ''}
    </header>
    ${pending?.notes ? `<section class="update"><h2>Update ready</h2><p>${esc(pending.notes)}</p><button class="secondary" id="update">Restart now</button></section>` : ''}
    ${oldApk ? `<section class="update"><h2>Install the new version</h2>
      <p>It adds ${canNotify() ? '' : 'daily reminders and '}vibration when you tap, and has to be installed by hand. Download it, open the file and tap Update. Don't uninstall the app first. Your push-ups stay on this phone.</p>
      <a class="secondary" href="${APK_URL}">Download the new version</a></section>` : ''}
    ${settings.asked || !canNotify() ? '' : `<section class="ask"><h2>When should we remind you?</h2>
      <p>If today's push-ups aren't done by then, you get a reminder. You also hear when you finish them.</p>
      <label class="field">Remind me at<input id="when" type="time" required value="${settings.remindAt}" /></label>
      <p class="error" role="alert"></p>
      <button class="secondary" id="remind">Turn on notifications</button><button class="quiet" id="no-remind">No thanks</button></section>`}
    <section>
      <h2>Challenges</h2>
      ${mine.length ? `${old ? '<p class="soft">Connect to the internet to see today.</p>' : ''}<ul class="cards">${mine.map(({ g, me }) => `
        <li><button class="card" data-group="${g.id}"><span class="what"><b>${esc(g.name)}</b>
          <span class="mine ${old ? '' : latest(me).state} ${!old && latest(me).debt ? 'owes' : ''}">${old ? 'Waiting for today' : standing(me)}</span>
          ${g.leader === owner && waiting(g).some((m) => m !== me) ? '<span class="mine out">Someone is waiting for you</span>' : ''}</span>${stairs(me.days, 7)}</button></li>`).join('')}</ul>`
      : '<div class="empty"><p>Do one more push-up every day, with friends keeping count.</p><button class="secondary" id="challenge">Start a challenge</button></div>'}
    </section>
    <section>
      <h2>Last 7 days: ${plural(week.reduce((sum, d) => sum + d.reps, 0), 'push-up')}</h2>
      <ol class="week">${week.map((d, i) => `
        <li class="${d.reps >= settings.goal ? 'hit' : ''}">
          <b>${d.reps || ''}</b><i style="height:${(d.reps / top) * 84}px"></i>
          <span>${i === 6 ? 'Today' : d.date.toLocaleDateString(undefined, { weekday: 'short' })}</span>
        </li>`).join('')}</ol>
    </section>
    <div class="dock"><button class="primary" id="start">Start push-ups</button></div>`, null, 'home')

  on('#update', () => void applyUpdate())
  on('#start', workout)
  on('#challenge', groups.list)
  on('#no-remind', () => {
    settings = { ...settings, asked: true }
    void saveSettings(settings)
    home()
  })
  on('#remind', async (el) => {
    const when = $<HTMLInputElement>('#when')
    if (!when.reportValidity()) return
    const button = el as HTMLButtonElement
    button.disabled = true
    const ok = await askToNotify()
    if (ok) {
      settings = { ...settings, asked: true, remind: true, cheer: true, remindAt: when.value }
      void saveSettings(settings)
      updateReminders()
      if (button.isConnected) home()
    } else {
      button.disabled = false
      if (button.isConnected) $('.ask .error').textContent = BLOCKED
    }
  })
  on('[data-group]', (el) => groups.group(el.dataset.group!))
}

// ---------- History ----------

function history() {
  const { sessions, unsent, deleted } = vault!
  const changes = unsent.length + deleted.length
  const best = Math.max(0, ...sessions.map((s) => s.reps))
  const total = sessions.reduce((sum, s) => sum + s.reps, 0)
  const perDay = repsByDay(sessions)
  const recent = [...sessions].reverse().slice(0, 60)
  const byDay = new Map<string, typeof recent>()
  for (const s of recent) byDay.set(dayKey(s.at), [...(byDay.get(dayKey(s.at)) ?? []), s])

  draw('tab history', `<header class="mat"><div class="bar"><h1>History</h1></div>
    <dl class="stats"><div><dt>Push-ups</dt><dd>${total}</dd></div><div><dt>Best set</dt><dd>${best}</dd></div><div><dt>Day streak</dt><dd>${streak(sessions, Date.now())}</dd></div></dl></header>
    ${changes > 0 ? `<p class="notice">${plural(changes, 'change')} waiting to back up</p>` : ''}
    ${sessions.length === 0 ? '<p class="notice">Your sets show up here. Prop the phone against a wall, get into position, and it counts for you.</p>' : ''}
    ${[...byDay].map(([day, sets]) => `<section><h2><span>${day === dayKey(Date.now()) ? 'Today' : new Date(sets[0].at).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'short' })}</span><span>${perDay.get(day)}</span></h2>
      <ul class="sets">${sets.map((s) => `<li><b>${s.reps}</b><span>${new Date(s.at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}<small>${clock(s.seconds)}</small></span>
        <button class="quiet" data-del="${s.id}" aria-label="Delete set of ${s.reps}">Delete</button></li>`).join('')}</ul></section>`).join('')}`, home, 'history')

  on('[data-del]', (el) => {
    // First tap arms the button, second tap deletes.
    if (el.dataset.armed) {
      removeSet(vault!, el.dataset.del!)
      history()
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
  'get-in-frame': 'Get your whole body in view, from the side',
  'get-in-position': 'Get into push-up position',
  'show-body': 'Show your whole body from the side, head to feet',
  knees: 'Knees off the floor, legs straight',
  hold: 'Straighten your arms to begin',
  lower: 'Chest down',
  'push-up': 'Push up',
  hips: 'Keep your hips in line',
}

/** What to say on the finish screen about the ones that didn't count. */
const MISSED: Record<Fault, string> = {
  shallow: 'not low enough',
  lockout: 'arms not straight at the top',
  knees: 'knees bent or on the floor',
  hips: 'body not straight',
  still: 'only the arms moved',
  unseen: 'legs not in view',
}

/** Shown and said when a push-up doesn't count. */
const FAULTS: Record<Fault, [string, string]> = {
  shallow: ['Not counted, bring your chest down', 'Lower'],
  lockout: ['Not counted, straighten your arms', 'Arms straight'],
  knees: ['Not counted, knees off the floor', 'Knees up'],
  hips: ['Not counted, keep your body straight', 'Body straight'],
  still: ['Not counted, move your whole body', 'Whole body'],
  unseen: ["Not counted, your legs weren't in view", 'Show your legs'],
}

function workout() {
  app.className = 'live'
  app.innerHTML = `
    <div class="view ${settings.camera === 'user' ? 'mirror' : ''}"><video playsinline muted loop></video><canvas></canvas></div>
    <div class="gauge" aria-hidden="true"><i></i><u></u></div>
    <p class="count" aria-live="polite">0</p>
    <p class="cue">Starting camera</p>
    <div class="controls"><span class="time">0:00</span><span class="togo"></span><button class="primary" id="finish">Finish</button></div>`

  const counter = new PushupCounter(settings.depth)
  const count = $('.count')
  const cue = $('.cue')
  const marker = $('.gauge i')
  const time = $('.time')
  const toClear = challengeLeft() // push-ups that finish today's group target, or 0
  const togo = $('.togo')
  const due = dueToday()
  let cheered = false
  if (toClear) togo.textContent = `${toClear} to go`
  const missed: Partial<Record<Fault, number>> = {}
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
        if (toClear) togo.textContent = e.count < toClear ? `${toClear - e.count} to go` : 'Challenge done'
        if (due && e.count >= due && !cheered) {
          cheered = true
          if (settings.cheer) void notifyDone(inChallenge())
        }
        speak(e.count === toClear ? `${e.count}. Challenge done` : String(e.count))
      } else {
        missed[e.why] = (missed[e.why] ?? 0) + 1
        const [text, said] = FAULTS[e.why]
        show(text)
        flashUntil = t + 1500
        speak(said)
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
    if (startedAt || TESTING) summary(reps, startedAt ? duration() : 0, cheered, missed, counter.report)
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
    if (reps > 0) return summary(reps, duration(), cheered, missed, counter.report)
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

/** `cheered`: the notification about finishing today was already sent during the set. */
function summary(counted: number, seconds: number, cheered: boolean, missed: Partial<Record<Fault, number>>, report: string) {
  let reps = counted
  const best = Math.max(0, ...vault!.sessions.map((s) => s.reps))
  app.className = 'sheet'
  app.innerHTML = `
    <h1>Set finished</h1>
    <div class="adjust"><button id="less" aria-label="One fewer">&minus;</button><output class="total">${reps}</output><button id="more" aria-label="One more" disabled>+</button></div>
    <p class="facts"></p>
    <p class="verdict"></p>
    ${Object.keys(missed).length ? `<div class="missed"><h2>Not counted</h2><ul>${(Object.entries(missed) as [Fault, number][]).map(([why, n]) => `<li><b>${n}</b> ${MISSED[why]}</li>`).join('')}</ul></div>` : ''}
    ${TESTING ? `<pre class="report">${esc(report)}</pre>` : ''}
    <p>Counted too many? Take some off before saving.</p>
    <div class="actions"><button class="primary" id="save">Save set</button></div>`
  const toClear = challengeLeft()
  const draw = () => {
    if (toClear) $('.verdict').textContent = reps >= toClear ? "Clears today's challenge" : `${toClear - reps} more to clear today's challenge`
    $('output').textContent = String(reps)
    const pace = reps > 0 ? `, ${(seconds / reps).toFixed(1)} s per rep` : ''
    $('.facts').textContent = `${clock(seconds)}${pace}${best > 0 && reps > best ? `. New best, up from ${best}` : ''}`
    $('#save').textContent = reps > 0 ? 'Save set' : 'Done' // with nothing to save, it only closes
    $<HTMLButtonElement>('#more').disabled = reps >= counted // only undoes "one fewer"
  }
  draw()
  speak(`Done. ${plural(reps, 'push-up')}`)
  const save = () => {
    if (reps > 0) {
      const wasDone = dueToday() === 0
      addSet(vault!, { id: crypto.randomUUID(), at: Date.now(), reps, seconds })
      mayBeDone = !cheered && !wasDone
      celebrate()
      updateReminders() // right away, as the app may be closed before the sync ends
    }
    void backUp() // first, because home() lets go of the sets if the sign-in has expired
    home()
  }
  goBack = save // never lose a set to the back button
  on('#less', () => { reps = Math.max(0, reps - 1); draw() })
  on('#more', () => { reps = Math.min(counted, reps + 1); draw() })
  on('#save', save)
}

// ---------- Settings ----------

function settingsScreen() {
  const choice = (key: keyof Settings, legend: string, help: string, options: [string, string][]) => `
    <fieldset><legend>${legend}</legend><div class="seg">${options.map(([v, label]) => `
      <label><input type="radio" name="${key}" value="${v}" ${String(settings[key]) === v ? 'checked' : ''}/><span>${label}</span></label>`).join('')}</div>
      <small>${help}</small></fieldset>`

  const html = `<header class="mat"><h1 class="lead">Settings</h1></header>
    <section>
    <label class="field">Daily goal<input id="goal" type="number" inputmode="numeric" min="1" max="2000" value="${settings.goal}" /></label>
    ${choice('depth', 'How low counts', 'Standard: shoulders down to about elbow height. Strict: chest close to the floor.', [['100', 'Standard'], ['90', 'Strict']])}
    </section><section>
    ${choice('camera', 'Camera', 'The front camera lets you see your count while you train.', [['user', 'Front'], ['environment', 'Back']])}
    ${choice('voice', 'Voice count', 'Says each rep out loud.', [['true', 'On'], ['false', 'Off']])}
    </section><section ${canNotify() ? '' : 'hidden'}>
    ${choice('remind', 'Daily reminder', "Only if today's push-ups aren't done yet. It can come a few minutes late.", [['true', 'On'], ['false', 'Off']])}
    <label class="field" id="at" ${settings.remind ? '' : 'hidden'}>Remind me at<input id="when" type="time" required value="${settings.remindAt}" /></label>
    ${choice('cheer', 'When you finish', "Notifies you as soon as today's push-ups are done.", [['true', 'On'], ['false', 'Off']])}
    <p class="error" id="blocked" role="alert"></p>
    </section><section>
    ${choice('theme', 'Appearance', 'Auto matches your phone.', [['auto', 'Auto'], ['light', 'Light'], ['dark', 'Dark']])}
    </section><section>
    <form id="naming"><label>Your name<input id="name" maxlength="30" autocomplete="name" required value="${esc(board?.name ?? '')}" /></label>
      <button class="secondary" hidden>Save name</button><small class="soft" role="status">Shown in all your groups.</small></form>
    </section><section>
    <div class="account"><span><b>Feedback</b><small>Report a problem or suggest something</small></span><button class="quiet" id="feedback" aria-label="Send feedback">Write</button></div>
    <div class="account"><span><b>Account</b><small id="email"></small></span><button class="quiet" id="signout">Sign out</button></div>
    <div class="account"><span><b>Delete account</b><small>Removes your sets, name and groups for good</small></span><button class="quiet danger" id="leave" aria-label="Delete account">Delete</button></div>
    ${oldApk ? `<div class="account"><span><b>New version</b><small>Has to be installed by hand</small></span><a class="quiet" href="${APK_URL}">Download</a></div>` : ''}
    ${build ? '<div class="account"><span><b>Version</b><small id="version"></small></span><button class="quiet" id="check">Check for updates</button></div>' : ''}
    </section>
    <footer>Developed with ❤️ by Rohit</footer>`
  draw('tab settings', html, home, 'settings')
  $('#email').textContent = currentAccount()?.email ?? ''
  on('#feedback', feedback)
  on('#leave', deleteAccount)

  const save = async () => {
    const before = settings
    const picked = (n: string) => $<HTMLInputElement>(`input[name=${n}]:checked`).value
    const goal = Math.round(Number($<HTMLInputElement>('#goal').value))
    settings = {
      ...settings,
      goal: goal >= 1 ? Math.min(2000, goal) : settings.goal,
      depth: Number(picked('depth')) as Settings['depth'],
      camera: picked('camera') as Settings['camera'],
      voice: picked('voice') === 'true',
      theme: picked('theme') as Settings['theme'],
      remind: picked('remind') === 'true',
      remindAt: $<HTMLInputElement>('#when').value || settings.remindAt,
      cheer: picked('cheer') === 'true',
    }
    setTheme(settings.theme)
    const turnedOn = (['remind', 'cheer'] as const).filter((k) => settings[k] && !before[k])
    if (turnedOn.length) {
      settings.asked = true
      const ok = await askToNotify()
      if (!ok) for (const k of turnedOn) settings[k] = false
      if (app.classList.contains('settings')) {
        $('#blocked').textContent = ok ? '' : BLOCKED
        if (!ok) for (const k of turnedOn) $<HTMLInputElement>(`input[name=${k}][value=false]`).checked = true
      }
    }
    if (app.classList.contains('settings')) $('#at').hidden = !settings.remind
    void saveSettings(settings)
    updateReminders()
  }
  app.querySelectorAll('input:not(#name)').forEach((el) => el.addEventListener('change', save))

  // Unlike the rest of this screen, the name is kept in the account, so saving it needs internet.
  const nameForm = $<HTMLFormElement>('#naming')
  const nameBox = $<HTMLInputElement>('#name')
  const nameButton = $<HTMLButtonElement>('#naming button')
  const nameNote = $('#naming small')
  nameForm.addEventListener('input', () => (nameButton.hidden = nameBox.value.trim() === (board?.name ?? '')))
  nameForm.addEventListener('submit', async (e) => {
    e.preventDefault()
    const name = nameBox.value.trim()
    nameButton.disabled = true
    try {
      await call(supabase, 'set_name', { new_name: name })
      if (board) board = { ...board, name }
      nameButton.hidden = true
      nameNote.textContent = 'Saved. Shown in all your groups.'
      void refreshGroups()
    } catch (err) {
      nameNote.textContent = (err as Error).message
    }
    nameButton.disabled = false
  })
  if (build) {
    const label = $('#version')
    const button = $<HTMLButtonElement>('#check')
    App.getInfo().then(({ version }) => (label.textContent = version), () => {}) // the installed APK's version
    const offerRestart = () => {
      button.textContent = 'Restart to update'
      button.onclick = () => void applyUpdate()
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

// ---------- Feedback ----------

function feedback() {
  const email = currentAccount()?.email
  draw('sheet', `<div class="bar"><button class="icon" id="back" aria-label="Back to settings">${ICONS.back}</button><h1>Send feedback</h1></div>
    <form><label>What went wrong, or what would make the app better?<textarea name="message" rows="6" maxlength="2000" required></textarea></label>
      <p class="soft">${email ? `If we reply, it will be to ${esc(email)}.` : ''}</p>
      <p class="error" role="alert"></p>
      <button class="primary">Send feedback</button></form>`, settingsScreen)
  on('#back', settingsScreen)
  const form = $<HTMLFormElement>('form')
  form.addEventListener('submit', async (e) => {
    e.preventDefault()
    const button = $<HTMLButtonElement>('.primary')
    button.disabled = true
    $('.error').textContent = ''
    try {
      await call(supabase, 'send_feedback', { message: $<HTMLTextAreaElement>('textarea').value, reply_to: null })
      if (form.isConnected) form.innerHTML = '<p role="status">Thank you. Your feedback was sent.</p>'
    } catch (err) {
      if (!form.isConnected) return
      button.disabled = false
      $('.error').textContent = (err as Error).message
    }
  })
}

// ---------- Deleting the account ----------

function deleteAccount() {
  const uid = owner
  draw('sheet', `<div class="bar"><button class="icon" id="back" aria-label="Back to settings">${ICONS.back}</button><h1>Delete account</h1></div>
    <p>This deletes ${esc(currentAccount()?.email ?? 'your account')} and everything stored with it: your sets, name, group memberships and feedback.</p>
    <p>If you lead a group, the longest-standing member takes over. This cannot be undone.</p>
    <p class="error" role="alert"></p>
    <button class="secondary danger" id="delete">Delete my account for good</button>
    <button class="primary" id="keep">Keep my account</button>`, settingsScreen)
  on('#back', settingsScreen)
  on('#keep', settingsScreen)
  on('#delete', async (el) => {
    const buttons = app.querySelectorAll('button')
    buttons.forEach((b) => (b.disabled = true))
    el.textContent = 'Deleting'
    goBack = () => {} // wait for the answer
    try {
      await call(supabase, 'delete_account')
    } catch (err) {
      buttons.forEach((b) => (b.disabled = false))
      el.textContent = 'Delete my account for good'
      goBack = settingsScreen
      $('.error').textContent = (err as Error).message
      return
    }
    vault = null // stops a sync that is still running
    await backingUp
    await forget(uid)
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
    if (vault === v) void refreshGroups()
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
    board = id ? await loadBoard(id) : null
    boardProblem = ''
    mayBeDone = false
    updateReminders()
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
  if (pending?.notes && pending !== had) redraw()
}

/**
 * Switches to a downloaded update while the app is out of sight. Only from the main tabs:
 * elsewhere there may be an unsaved set, or a sign-in that is open in the browser.
 */
async function updateInBackground() {
  const idle = () => pending && document.hidden && app.classList.contains('tab')
  if (!idle()) return
  await backingUp
  if (idle()) await applyUpdate()
}

// ---------- Boot ----------

// A short buzz for every tap. A tap on a choice's label also clicks its input, so only the input counts.
// Does nothing on APKs from before version 1.3, which may not vibrate.
document.addEventListener('click', (e) => {
  if ((e.target as Element).closest('button, a, input[type=radio]')) navigator.vibrate?.(15)
}, true)

App.addListener('backButton', () => (goBack ? goBack() : App.exitApp())).catch(() => {})
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return void updateInBackground()
  void backUp()
  void updateQuietly()
})
addEventListener('online', () => void backUp())
// Keep up with the others while someone is looking at a group.
setInterval(() => {
  if (vault && !document.hidden && (app.classList.contains('groups') || app.classList.contains('group'))) void refreshGroups()
}, 30_000)

// Before anything else, so a fix arrives even if the rest of the app is broken.
app.className = 'opening'
app.innerHTML = '<h1>Pushup Tracker</h1><p role="status">Checking for updates</p>'
await updateFirst((release, skip) => {
  app.innerHTML = `<h1>Updating</h1>${release.notes ? `<p>${esc(release.notes)}</p>` : ''}
    <p role="status">Downloading the new version. The app restarts by itself.</p><i class="busy" aria-hidden="true"></i>
    <button class="quiet" id="skip">Not now</button>`
  on('#skip', skip)
})

settings = await loadSettings()
oldApk = await needsNewApk()
setTheme(settings.theme)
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
