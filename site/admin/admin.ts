import { createClient } from '@supabase/supabase-js'
import '@fontsource/barlow/latin-400.css'
import '@fontsource/barlow/latin-600.css'
import '@fontsource/barlow-condensed/latin-700.css'
import './admin.css'
import { explain } from './errors'
import type { Group } from '../../src/groups'
import { esc, plural, stairs } from '../../src/ui'

// The sign-in ends when the tab closes, as this page may be opened on someone else's computer.
// This page only asks. Supabase checks that the account is an admin on every call.
const env = import.meta.env
const db = createClient(env.VITE_SUPABASE_URL, env.VITE_SUPABASE_ANON_KEY, { auth: { flowType: 'pkce', storage: sessionStorage } })

interface Row { id: string; email: string; name: string | null; created_at: string; blocked: boolean; admin: boolean; reps: number; last_set: string | null }
interface Person extends Omit<Row, 'last_set'> {
  last_sign_in_at: string | null
  groups: { id: string; name: string; leads: boolean }[]
  sets: { id: string; at: string; reps: number; seconds: number }[]
}
interface GroupRow { id: string; name: string; code: string; created_at: string; leader: string | null; members: number }
interface Feedback { id: string; at: string; message: string; user_id: string | null; name: string | null; email: string | null }
interface Overview {
  people: number; new_week: number; active_day: number; active_week: number; reps_day: number; groups: number
  log: { at: string; who: string; action: string; details: Record<string, unknown> }[]
}

const root = document.querySelector<HTMLElement>('#admin')!
const dialog = document.querySelector('dialog')!
const $ = <T extends HTMLElement = HTMLElement>(s: string) => root.querySelector<T>(s)!
const when = (t: string | null) => (t ? new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'Never')
const day = (t: string | null) => (t ? new Date(t).toLocaleDateString(undefined, { dateStyle: 'medium' }) : 'Never')

async function call<T = void>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await db.rpc(fn, args)
  if (error) throw new Error(explain(error))
  return data as T
}

// ---------- Sign in ----------

function signIn(message = '') {
  root.className = 'gate'
  root.innerHTML = `<h1>Pushup Tracker admin</h1>
    <form><label>Email<input name="email" type="email" autocomplete="email" required /></label>
      <label>Password<input name="password" type="password" autocomplete="current-password" required /></label>
      <button class="main">Sign in</button></form>
    <button id="google">Continue with Google</button><p class="error" role="alert"></p>`
  const error = (t: string) => ($('.error').textContent = t)
  error(message)
  $('form').addEventListener('submit', async (e) => {
    e.preventDefault()
    const f = new FormData(e.target as HTMLFormElement)
    const button = $<HTMLButtonElement>('.main')
    button.disabled = true
    const r = await db.auth.signInWithPassword({ email: String(f.get('email')).trim(), password: String(f.get('password')) })
    button.disabled = false
    if (r.error) error(explain(r.error))
    else void enter()
  })
  $('#google').addEventListener('click', async () => {
    const r = await db.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: location.origin + location.pathname } })
    if (r.error) error(explain(r.error))
  })
}

async function enter() {
  try {
    if (!(await call<boolean>('is_admin'))) {
      await db.auth.signOut({ scope: 'local' })
      return signIn('This account is not an admin.')
    }
  } catch (e) {
    return signIn((e as Error).message)
  }
  root.className = ''
  root.innerHTML = `<header><b>Pushup Tracker admin</b><nav><a href="#overview">Overview</a><a href="#people">People</a><a href="#groups">Groups</a><a href="#feedback">Feedback</a></nav><button id="out">Sign out</button></header><main></main>`
  $('#out').addEventListener('click', async () => {
    await db.auth.signOut({ scope: 'local' })
    signIn()
  })
  void route()
}

// ---------- Pages ----------

let visit = 0 // a slow answer for a page already left is dropped

async function route() {
  const main = root.querySelector('main')
  if (!main) return
  const mine = ++visit
  const [page, id] = location.hash.slice(1).split('/')
  const pages: Record<string, (id: string) => Promise<[string, () => void]>> = { people: id ? person : people, groups: id ? group : groups, feedback }
  root.querySelectorAll('nav a').forEach((a) => a.toggleAttribute('aria-current', a.getAttribute('href') === `#${page || 'overview'}`))
  main.setAttribute('aria-busy', 'true')
  try {
    const [html, wire] = await (pages[page] ?? overview)(id)
    if (mine !== visit) return
    main.innerHTML = html
    wire()
  } catch (e) {
    if (mine !== visit) return
    main.innerHTML = '<p class="error" role="alert"></p><button id="again">Try again</button>'
    $('main .error').textContent = (e as Error).message
    $('#again').addEventListener('click', () => void route())
  }
  main.removeAttribute('aria-busy')
}

async function overview(): Promise<[string, () => void]> {
  const o = await call<Overview>('admin_overview')
  const stat = (n: number, label: string) => `<div><dt>${label}</dt><dd>${n.toLocaleString()}</dd></div>`
  return [`<h1>Overview</h1>
    <dl class="stats">${stat(o.people, 'people')}${stat(o.new_week, 'joined this week')}${stat(o.active_day, 'trained in 24 hours')}${stat(o.active_week, 'trained in 7 days')}${stat(o.reps_day, 'push-ups in 24 hours')}${stat(o.groups, 'groups')}</dl>
    <h2>What admins changed</h2>
    ${o.log.length ? `<table><thead><tr><th>When</th><th>Action</th><th>Details</th><th>By</th></tr></thead><tbody>${o.log.map((l) => `
      <tr><td>${when(l.at)}</td><td>${esc(l.action)}</td><td>${Object.entries(l.details).map(([k, v]) => `${esc(k)}: ${esc(k === 'done' ? when(String(v)) : v === true ? 'yes' : v === false ? 'no' : String(v))}`).join('<br>')}</td><td>${esc(l.who ?? 'Deleted account')}</td></tr>`).join('')}</tbody></table>`
      : '<p class="soft">Nothing yet. Every change made on this page is listed here.</p>'}`, () => {}]
}

/** A searchable list, 50 rows at a time. */
function listing<T>(title: string, hint: string, heads: string[], load: (search: string, page: number) => Promise<T[]>, row: (x: T) => string): Promise<[string, () => void]> {
  return load('', 0).then((first) => [`<h1>${title}</h1><input type="search" placeholder="${hint}" aria-label="${hint}" />
    <table><thead><tr>${heads.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody></tbody></table><p class="soft none" hidden>Nothing found.</p><p class="error" role="alert"></p><button id="more">Show more</button>`, () => {
    let page = 0
    let turn = 0
    const box = $<HTMLInputElement>('[type=search]')
    const fill = (rows: T[], add: boolean) => {
      const body = $('tbody')
      body.innerHTML = (add ? body.innerHTML : '') + rows.map(row).join('')
      $('#more').hidden = rows.length < 50
      $('.none').hidden = body.children.length > 0
    }
    const fetchRows = async (add: boolean) => {
      const t = ++turn
      page = add ? page + 1 : 0
      try {
        const rows = await load(box.value, page)
        if (t === turn && box.isConnected) fill(rows, add)
      } catch (e) {
        if (box.isConnected) $('main .error').textContent = (e as Error).message
      }
    }
    fill(first, false)
    let wait = 0
    box.addEventListener('input', () => {
      clearTimeout(wait)
      wait = window.setTimeout(() => void fetchRows(false), 250)
    })
    $('#more').addEventListener('click', () => void fetchRows(true))
  }])
}

const badges = (p: { blocked: boolean; admin: boolean }) => `${p.admin ? ' <i>admin</i>' : ''}${p.blocked ? ' <i class="bad">blocked</i>' : ''}`

const people = () => listing<Row>('People', 'Search by name or email', ['Name', 'Email', 'Joined', 'Last set', 'Push-ups'],
  (search, page) => call('admin_people', { search, page }),
  (p) => `<tr><td><a href="#people/${p.id}">${esc(p.name ?? 'No name yet')}</a>${badges(p)}</td><td>${esc(p.email ?? '')}</td><td>${day(p.created_at)}</td><td>${day(p.last_set)}</td><td class="n">${p.reps.toLocaleString()}</td></tr>`)

const groups = () => listing<GroupRow>('Groups', 'Search by group name or invite code', ['Name', 'Leader', 'Members', 'Created', 'Code'],
  (search, page) => call('admin_groups', { search, page }),
  (g) => `<tr><td><a href="#groups/${g.id}">${esc(g.name)}</a></td><td>${esc(g.leader ?? '')}</td><td class="n">${g.members}</td><td>${day(g.created_at)}</td><td>${g.code}</td></tr>`)

async function feedback(): Promise<[string, () => void]> {
  const [html, wire] = await listing<Feedback>('Feedback', 'Search by message, name or email', ['When', 'From', 'Message', ''],
    (search, page) => call('admin_feedback', { search, page }),
    (f) => `<tr><td>${when(f.at)}</td><td>${f.user_id ? `<a href="#people/${f.user_id}">${esc(f.name ?? 'No name yet')}</a>` : 'Website visitor'}${f.email ? `<br><a href="mailto:${encodeURIComponent(f.email)}">${esc(f.email)}</a>` : ''}</td>
      <td class="message">${esc(f.message)}</td><td class="tools"><button data-feedback="${f.id}" class="bad">Delete</button></td></tr>`)
  return [html, () => {
    wire()
    $('tbody').addEventListener('click', (e) => {
      const feedback_id = (e.target as HTMLElement).dataset.feedback
      if (feedback_id) ask({ title: 'Delete this feedback?', text: 'It cannot be undone.', button: 'Delete feedback', bad: true }, () => call('admin_delete_feedback', { feedback_id }))
    })
  }]
}

async function person(uid: string): Promise<[string, () => void]> {
  const p = await call<Person | null>('admin_person', { uid })
  if (!p) return ['<p><a href="#people">All people</a></p><h1>This person no longer exists</h1>', () => {}]
  const name = p.name ?? p.email
  return [`<p><a href="#people">All people</a></p><h1>${esc(name)}${badges(p)}</h1>
    <p class="soft">${esc(p.email ?? '')}<br>Joined ${day(p.created_at)}. Last signed in ${when(p.last_sign_in_at)}. ${plural(p.reps, 'push-up')} in all.</p>
    <div class="tools"><button id="rename">Rename</button>${p.admin ? '' : `<button id="block">${p.blocked ? 'Unblock' : 'Block'}</button><button id="delete" class="bad">Delete account</button>`}</div>
    <h2>Groups</h2>${p.groups.length ? `<ul>${p.groups.map((g) => `<li><a href="#groups/${g.id}">${esc(g.name)}</a>${g.leads ? ' <i>leader</i>' : ''}</li>`).join('')}</ul>` : '<p class="soft">Not in a group.</p>'}
    <h2>Sets${p.sets.length === 100 ? ', latest 100' : ''}</h2>${p.sets.length ? `<table><thead><tr><th>When</th><th>Push-ups</th><th>Seconds</th><th></th></tr></thead><tbody>${p.sets.map((s) => `
      <tr><td>${when(s.at)}</td><td class="n">${s.reps}</td><td class="n">${s.seconds}</td><td><button data-set="${s.id}" data-reps="${s.reps}" class="bad">Delete</button></td></tr>`).join('')}</tbody></table>` : '<p class="soft">No sets yet.</p>'}`, () => {
    $('#rename').addEventListener('click', () => ask({ title: `Rename ${name}`, text: 'The new name shows in all their groups.', button: 'Rename', field: 'Name', value: p.name ?? '', max: 30 },
      (new_name) => call('admin_rename_person', { uid, new_name })))
    root.querySelector('#block')?.addEventListener('click', () => ask(p.blocked
      ? { title: `Unblock ${name}?`, text: 'They can sign in again.', button: 'Unblock' }
      : { title: `Block ${name}?`, text: 'They are signed out within an hour and cannot sign in. Their data is kept, and you can undo this.', button: 'Block' },
      () => call('admin_block', { uid, blocked: !p.blocked })))
    root.querySelector('#delete')?.addEventListener('click', () => ask({ title: `Delete ${name}?`, text: 'This removes their account, sets and group memberships for good. It cannot be undone.', button: 'Delete account', bad: true, type: p.email },
      () => call('admin_delete_person', { uid }), '#people'))
    root.querySelectorAll<HTMLElement>('[data-set]').forEach((b) => b.addEventListener('click', () => ask({ title: `Delete this set of ${b.dataset.reps}?`, text: 'It stops counting towards their challenges, which can put them in debt or out. It cannot be undone.', button: 'Delete set', bad: true },
      () => call('admin_delete_set', { set_id: b.dataset.set }))))
  }]
}

async function group(gid: string): Promise<[string, () => void]> {
  const g = await call<Group | null>('admin_group', { gid })
  if (!g) return ['<p><a href="#groups">All groups</a></p><h1>This group no longer exists</h1>', () => {}]
  return [`<p><a href="#groups">All groups</a></p><h1>${esc(g.name)}</h1>
    <p class="soft">Invite code ${g.code.slice(0, 4)}-${g.code.slice(4)}. Starts at ${plural(g.start, 'push-up')}.</p>
    <div class="tools"><button id="rename">Rename</button><button id="delete" class="bad">Delete group</button></div>
    <h2>${plural(g.members.length, 'member')}</h2><table><thead><tr><th>Name</th><th>Today</th><th>Last 14 days</th><th>Push-ups</th><th></th></tr></thead><tbody>${g.members.map((m) => {
      const d = m.days[m.days.length - 1]
      return `<tr><td><a href="#people/${m.id}">${esc(m.name)}</a>${m.id === g.leader ? ' <i>leader</i>' : ''}</td>
        <td>${d.state === 'out' ? `<span class="bad">Out, owes ${d.debt}</span>` : `${d.done} of ${d.target + d.debt}${d.debt ? `, owes ${d.debt}` : ''}`}</td>
        <td>${stairs(m.days)}</td><td class="n">${m.total}</td><td class="tools" data-who="${m.id}" data-name="${esc(m.name)}">
        ${d.state === 'out' ? `<button data-do="clear">Let back in, clear debt</button><button data-do="keep">Let back in, still owes ${d.debt}</button>` : ''}
        ${m.id === g.leader ? '' : '<button data-do="lead">Make leader</button>'}<button data-do="remove" class="bad">Remove</button></td></tr>`
    }).join('')}</tbody></table>`, () => {
    $('#rename').addEventListener('click', () => ask({ title: 'Rename group', text: '', button: 'Rename', field: 'Group name', value: g.name, max: 40 },
      (new_name) => call('admin_rename_group', { gid, new_name })))
    $('#delete').addEventListener('click', () => ask({ title: `Delete ${g.name}?`, text: 'Everyone loses this challenge and its history. Their sets are kept. It cannot be undone.', button: 'Delete group', bad: true, type: g.name },
      () => call('admin_delete_group', { gid }), '#groups'))
    root.querySelectorAll<HTMLElement>('[data-do]').forEach((b) => b.addEventListener('click', () => {
      const { who: member, name } = (b.parentElement as HTMLElement).dataset
      const back = (keep_debt: boolean) => () => call('admin_let_back_in', { gid, member, keep_debt })
      if (b.dataset.do === 'clear') ask({ title: `Let ${name} back in?`, text: 'Their debt is cleared and they do today\'s target.', button: 'Let back in' }, back(false))
      if (b.dataset.do === 'keep') ask({ title: `Let ${name} back in, still owing?`, text: 'They must do today\'s target and the whole debt before midnight.', button: 'Let back in' }, back(true))
      if (b.dataset.do === 'lead') ask({ title: `Make ${name} the leader?`, text: 'The current leader becomes an ordinary member.', button: 'Make leader' }, () => call('admin_set_leader', { gid, member }))
      if (b.dataset.do === 'remove') ask({ title: `Remove ${name}?`, text: 'The invite code changes. If they rejoin, they start from day 1.', button: 'Remove', bad: true }, () => call('admin_remove_member', { gid, member }))
    }))
  }]
}

// ---------- Confirming a change ----------

interface Ask { title: string; text: string; button: string; bad?: boolean; field?: string; value?: string; max?: number; /** Must be typed to go ahead. */ type?: string }

function ask(a: Ask, run: (value: string) => Promise<unknown>, next?: string) {
  const label = a.type ? `Type ${esc(a.type)} to confirm` : a.field
  dialog.innerHTML = `<form><h2>${esc(a.title)}</h2>${a.text ? `<p>${esc(a.text)}</p>` : ''}
    ${label ? `<label><span>${label}</span><input autocomplete="off" required maxlength="${a.max ?? 320}" value="${esc(a.value ?? '')}" /></label>` : ''}
    <p class="error" role="alert"></p><div class="tools"><button type="button" id="cancel">Cancel</button><button class="${a.bad ? 'bad main' : 'main'}">${a.button}</button></div></form>`
  const input = dialog.querySelector('input')
  const go = dialog.querySelector<HTMLButtonElement>('.main')!
  const matches = () => !a.type || input!.value.trim() === a.type
  go.disabled = !matches()
  input?.addEventListener('input', () => (go.disabled = !matches()))
  dialog.querySelector('#cancel')!.addEventListener('click', () => dialog.close())
  dialog.querySelector('form')!.addEventListener('submit', async (e) => {
    e.preventDefault()
    go.disabled = true
    try {
      await run(input?.value.trim() ?? '')
      dialog.close()
      if (next) location.hash = next
      else void route()
    } catch (err) {
      dialog.querySelector('.error')!.textContent = (err as Error).message
      go.disabled = false
    }
  })
  dialog.showModal()
}

// ---------- Start ----------

addEventListener('hashchange', () => void route())
const back = new URLSearchParams(location.search)
const { data } = await db.auth.getSession() // also finishes a Google sign-in
if (location.search) history.replaceState(null, '', location.pathname + location.hash)
if (data.session) void enter()
else signIn(back.get('error') ? 'Sign-in did not finish. Try again.' : '')
