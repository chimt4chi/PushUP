import type { Day } from './groups'

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

const icon = (d: string) => `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
export const ICONS = {
  home: icon('<path d="M3 20h4.5v-5H12v-5h4.5V5H21"/>'),
  groups: icon('<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6M16 4.8a3.5 3.5 0 0 1 0 6.4M18 14.6c2.1.8 3.5 2.7 3.5 5.4"/>'),
  history: icon('<path d="M4 20V11M10 20V4M16 20v-7M22 20H2"/>'),
  settings: icon('<path d="M4 7h9M19 7h1M4 17h1M11 17h9"/><circle cx="16" cy="7" r="2.6"/><circle cx="8" cy="17" r="2.6"/>'),
  back: icon('<path d="M15 5l-7 7 7 7"/>'),
}
export type Tab = 'home' | 'groups' | 'history' | 'settings'

export const tabs = (now: Tab, alert: boolean) => `<nav class="tabs" aria-label="Main">${([['home', 'Today'], ['groups', 'Groups'], ['history', 'History'], ['settings', 'Settings']] as [Tab, string][]).map(([t, label]) =>
  `<button data-tab="${t}" ${t === now ? 'aria-current="page"' : ''}>${ICONS[t]}<span>${label}</span>${t === 'groups' && alert ? '<i class="dot"><span class="hide">Needs attention</span></i>' : ''}</button>`).join('')}</nav>`

/** One step per day, each a little higher. Steps still to come are drawn faintly. */
export function stairs(days: Day[], count = 14): string {
  const shown = days.slice(-count)
  const steps = Array.from({ length: count }, (_, i) => {
    const d = shown[i]
    const fill = d?.state === 'open' ? Math.min(100, (d.done / (d.target + d.debt)) * 100) : 0
    return `<i class="${d?.state ?? 'ahead'}" style="height:${24 + (76 * (i + 1)) / count}%">${fill ? `<b style="height:${fill}%"></b>` : ''}</i>`
  })
  const done = shown.filter((d) => d.state === 'done').length
  return `<div class="stairs" role="img" aria-label="${done} of the last ${plural(shown.length, 'day')} done">${steps.join('')}</div>`
}
