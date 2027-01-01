import { call, codeText, due, latest, left, outdated, waiting, type Board, type Group, type Member } from './groups'
import { supabase } from './auth'
import { esc, ICONS, plural, stairs } from './ui'

interface Host {
  app: HTMLElement
  uid: () => string
  /** Groups with this phone's own push-ups counted in. Null until the first load. */
  board: () => Board | null
  /** Why the last load failed, or ''. */
  problem: () => string
  refresh: () => Promise<void>
  /** Draws a screen. `tab` adds the tab bar. */
  draw: (className: string, html: string, back: () => void, tab?: 'groups') => void
  home: () => void
}

const weekday = (day: string) => new Date(`${day}T12:00`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })

/** Where someone stands today, in a few words. */
export function standing(m: Member): string {
  const d = latest(m)
  if (d.state === 'out') return `Out, owes ${d.debt}`
  if (d.state === 'done') return `Done, ${d.done} of ${due(d)}`
  return `${d.done} of ${due(d)}${d.debt ? `, owes ${d.debt}` : ''}`
}

export function groupScreens(h: Host) {
  const { app } = h
  let open: string | null = null // the group on screen
  const unfolded = new Set<string>() // members whose details are open
  const $ = <T extends HTMLElement = HTMLElement>(s: string) => app.querySelector<T>(s)!
  const on = (s: string, fn: (el: HTMLButtonElement) => void) =>
    app.querySelectorAll<HTMLButtonElement>(s).forEach((el) => el.addEventListener('click', () => fn(el)))

  // ---------- All groups ----------

  function list() {
    open = null
    const board = h.board()
    const groups = board?.groups ?? []
    const buttons = '<div class="pair"><button class="primary" id="create">Create a group</button><button class="secondary" id="join">Join with a code</button></div>'
    const old = !!board && outdated(board)
    const mine = groups.map((g) => latest(g.members.find((m) => m.id === h.uid())!))
    const toGo = Math.max(0, ...mine.filter((d) => d.state === 'open').map(left))
    const top = !groups.length ? '' : old ? '<p class="lead">Your groups</p><p>Connect to the internet to see today.</p>'
      : toGo ? `<p class="lead">${toGo} to go</p><p>${groups.length > 1 ? 'The same push-ups count in every group.' : 'Finish before midnight.'}</p>`
      : mine.some((d) => d.state === 'out') ? '<p class="lead">You are out</p><p>Open the group to see who can let you back in.</p>'
      : '<p class="lead">Done for today</p><p>See you tomorrow for one more.</p>'
    h.draw('tab groups', `<header class="mat"><div class="bar"><h1>Groups</h1></div>${top || `<p class="lead">Do one more every day, together</p>${stairs([], 10)}`}</header>
      ${h.problem() ? `<p class="notice">${esc(h.problem())}</p>` : ''}
      ${groups.length ? `<ul class="crews">${groups.map((g) => card(g, old)).join('')}</ul>${buttons.replace('primary', 'secondary')}` : board || h.problem() ? `
        <section class="pitch">
          <p>Day 1 is easy. Each day adds one push-up. Miss a day and you owe it tomorrow. Miss again and only the group leader can let you back in.</p>
          ${buttons}</section>` : '<p class="notice">Loading your groups</p>'}`, h.home, 'groups')
    on('#create', () => form('create'))
    on('#join', () => form('join'))
    on('[data-group]', (el) => group(el.dataset.group!))
  }

  function card(g: Group, old: boolean) {
    const me = g.members.find((m) => m.id === h.uid())!
    const out = g.leader === h.uid() ? waiting(g).filter((m) => m !== me) : []
    const others = g.members.filter((m) => m !== me).sort((a, b) => b.run - a.run || b.total - a.total)
    const shown = [me, ...others].slice(0, 4)
    const more = g.members.length - shown.length
    return `<li><button class="crew" data-group="${g.id}">
      <span class="row"><b>${esc(g.name)}</b><span class="tag">${old ? 'Waiting for today' : `Day ${latest(me).target - g.start + 1}`}</span></span>
      ${stairs(me.days)}
      ${old ? '' : shown.map((m) => mate(m, m === me)).join('')}
      ${more > 0 && !old ? `<span class="soft">and ${more} more</span>` : ''}
      ${g.members.length === 1 ? '<span class="soft">Only you so far. Open the group to invite someone.</span>' : ''}
      ${out.length && !old ? `<span class="mine out">${out.length === 1 ? `${esc(out[0].name)} is` : `${out.length} people are`} waiting for you</span>` : ''}
      </button></li>`
  }

  /** One person's day: name, how far along, and where they stand. */
  function mate(m: Member, me: boolean) {
    const d = latest(m)
    return `<span class="mate"><span class="row"><span>${me ? 'You' : esc(m.name)}</span><span class="mine ${d.state} ${d.debt ? 'owes' : ''}">${standing(m)}</span></span>
      <span class="track ${d.state}"><i style="width:${Math.min(100, (d.done / due(d)) * 100)}%"></i></span></span>`
  }

  // ---------- One group ----------

  function group(id: string) {
    const board = h.board()
    const g = board?.groups.find((x) => x.id === id)
    if (!g) return list()
    if (open !== id) unfolded.clear()
    open = id
    const uid = h.uid()
    const me = g.members.find((m) => m.id === uid)!
    const d = latest(me)
    const leads = g.leader === uid
    const old = outdated(board!)
    const leader = g.members.find((m) => m.id === g.leader)
    // Out last, then the longest current run, then the most push-ups.
    const ranked = [...g.members].sort((a, b) =>
      Number(latest(a).state === 'out') - Number(latest(b).state === 'out') || b.run - a.run || b.total - a.total)

    const headline =
      d.state === 'out' ? ['You are out', leads ? 'You lead this group, so you can let yourself back in below.' : `You missed two days in a row. Ask ${esc(leader?.name ?? 'the leader')} to let you back in.`]
      : d.state === 'done' ? ['Done for today', `Tomorrow: ${d.target + 1}.`]
      : d.debt ? [`${left(d)} to go`, `Today's ${d.target}, plus ${d.debt} you owe. Finish by midnight or you are out.`]
      : [`${left(d)} to go`, `Today's target is ${d.target}. Anything left at midnight is added to tomorrow.`]

    h.draw('group', `<header class="mat"><div class="bar"><button class="icon" id="back" aria-label="Back to groups">${ICONS.back}</button><h1>${esc(g.name)}</h1></div>
        ${old ? '<p class="lead">Connect to the internet to see today.</p>' : `<p class="day">Day ${d.target - g.start + 1}</p><p class="lead">${headline[0]}</p><p>${headline[1]}</p>`}
        ${stairs(me.days)}</header>
      ${h.problem() ? `<p class="notice">${esc(h.problem())}</p>` : ''}
      <p class="error" role="alert"></p>
      ${leads && !old ? waiting(g).map((m) => `<section class="decide"><h2>${m === me ? 'You are' : `${esc(m.name)} is`} out</h2>
        <p>Missed two days in a row and ${m === me ? 'owe' : 'owes'} ${plural(latest(m).debt, 'push-up')}. Today's target is ${latest(m).target}.</p>
        <div class="pair"><button class="primary" data-back="${m.id}">Let back in, clear the debt</button>
        <button class="secondary" data-back="${m.id}" data-keep="1">Let back in, still owes ${latest(m).debt}</button></div></section>`).join('') : ''}
      <section><h2>${plural(g.members.length, 'member')}${old ? ', as last seen' : ''}</h2><ul class="members">${ranked.map((m) => row(g, m, leads)).join('')}</ul></section>
      <section class="invite"><h2>Invite someone</h2><p>They tap Groups, then Join with a code.</p>
        <div><output>${codeText(g.code)}</output><button class="secondary" id="copy">Copy invite</button></div></section>
      <section class="plain"><button class="quiet danger" id="leave">Leave group</button></section>`, list)

    on('#back', list)
    app.querySelectorAll<HTMLDetailsElement>('details').forEach((el) => el.addEventListener('toggle', () => {
      if (el.open) unfolded.add(el.dataset.member!)
      else unfolded.delete(el.dataset.member!)
    }))
    on('[data-back]', (el) => void act(el, 'let_back_in', { gid: id, member: el.dataset.back, keep_debt: !!el.dataset.keep }))
    on('[data-remove]', (el) => confirm(el, () => act(el, 'remove_member', { gid: id, member: el.dataset.remove })))
    on('#leave', (el) => confirm(el, () => act(el, 'leave_group', { gid: id })))
    on('#copy', async (el) => {
      const text = `Join "${g.name}" on Pushup Tracker. Open Groups, tap Join with a code, and enter ${codeText(g.code)}`
      el.textContent = await navigator.clipboard.writeText(text).then(() => 'Copied', () => 'Press and hold the code')
      setTimeout(() => (el.textContent = 'Copy invite'), 2500)
    })
  }

  function row(g: Group, m: Member, leads: boolean) {
    const d = latest(m)
    const tags = [m.id === h.uid() && 'you', m.id === g.leader && 'leader'].filter(Boolean).join(', ')
    return `<li><details data-member="${m.id}" ${unfolded.has(m.id) ? 'open' : ''}><summary>
        <span class="what"><b>${esc(m.name)}${tags ? ` <small>${tags}</small>` : ''}</b><span class="mine ${d.state} ${d.debt ? 'owes' : ''}">${standing(m)}</span></span>
        ${stairs(m.days, 7)}</summary>
      <dl><div><dt>Days in a row</dt><dd>${m.run}</dd></div><div><dt>Missed</dt><dd>${m.missed}</dd></div><div><dt>Push-ups</dt><dd>${m.total}</dd></div></dl>
      <table><thead><tr><th>Day</th><th>Target</th><th>Owed</th><th>Did</th></tr></thead><tbody>${[...m.days].reverse().map((x) => `
        <tr class="${x.state}"><td>${weekday(x.day)}</td><td>${x.target}</td><td>${x.debt || ''}</td><td>${x.done}</td></tr>`).join('')}</tbody></table>
      ${leads && m.id !== h.uid() ? `<button class="quiet danger" data-remove="${m.id}">Remove from group</button>` : ''}</details></li>`
  }

  /** First tap asks, second tap does it. */
  function confirm(el: HTMLButtonElement, fn: () => unknown) {
    if (el.dataset.armed) return void fn()
    const text = el.textContent
    el.dataset.armed = '1'
    el.textContent = 'Tap again to confirm'
    setTimeout(() => {
      delete el.dataset.armed
      el.textContent = text
    }, 3000)
  }

  async function act(el: HTMLButtonElement, fn: string, args: Record<string, unknown>) {
    el.disabled = true
    delete el.dataset.armed
    try {
      await call(supabase, fn, args)
      await h.refresh()
      if (open === args.gid && app.classList.contains('group')) group(open as string)
    } catch (e) {
      el.disabled = false
      const box = app.querySelector('.error')
      if (box) box.textContent = (e as Error).message
      box?.scrollIntoView({ block: 'center' })
    }
  }

  // ---------- Create and join ----------

  function form(kind: 'create' | 'join') {
    open = null
    const create = kind === 'create'
    const name = h.board()?.name
    h.draw('sheet', `<div class="bar"><button class="icon" id="back" aria-label="Back to groups">${ICONS.back}</button><h1>${create ? 'Create a group' : 'Join a group'}</h1></div>
      <form>${create ? '<label>Group name<input name="group" maxlength="40" required autocomplete="off" /></label>'
        : '<label>Invite code<input class="code" name="code" required autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="12" /></label>'}
        ${name ? '' : '<label>Your name<input name="me" maxlength="30" required autocomplete="name" /></label>'}
        ${create ? '<label>Push-ups on day 1<input name="start" type="number" inputmode="numeric" min="1" max="500" value="10" required /></label><p class="ramp"></p>' : ''}
        <p class="soft">${name ? `You will appear as <b>${esc(name)}</b>. You can change that in Settings. ` : ''}Group members see your name and how many push-ups you do each day. They never see your email or camera.</p>
        <p class="error" role="alert"></p>
        <button class="primary">${create ? 'Create group' : 'Join group'}</button></form>`, list)
    on('#back', list)
    const f = $<HTMLFormElement>('form')
    const get = (n: string) => String(new FormData(f).get(n) ?? '').trim()
    const ramp = () => {
      const n = Math.round(Number(get('start')))
      if (create) $('.ramp').textContent = n >= 1 ? `Day 7 is ${n + 6}, day 30 is ${n + 29}.` : ''
    }
    ramp()
    f.addEventListener('input', ramp)
    f.addEventListener('submit', async (e) => {
      e.preventDefault()
      const button = $<HTMLButtonElement>('.primary')
      button.disabled = true
      $('.error').textContent = ''
      const my = { my_name: name || get('me'), my_tz: Intl.DateTimeFormat().resolvedOptions().timeZone }
      try {
        const id = create
          ? await call<string>(supabase, 'create_group', { group_name: get('group'), start_reps: Math.round(Number(get('start'))), ...my })
          : await call<string>(supabase, 'join_group', { invite_code: get('code'), ...my })
        await h.refresh()
        if (f.isConnected) group(id)
      } catch (err) {
        if (!f.isConnected) return
        button.disabled = false
        $('.error').textContent = (err as Error).message
      }
    })
  }

  /** Redraws with new data, unless someone is in the middle of something. */
  function update() {
    if (app.querySelector('[data-armed], button:disabled')) return
    if (app.classList.contains('group') && open) group(open)
    else if (app.classList.contains('groups')) list()
  }

  return { list, group, form, update }
}
