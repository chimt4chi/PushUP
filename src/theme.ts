import { Capacitor, SystemBars, SystemBarsStyle, SystemBarType } from '@capacitor/core'

/** auto follows the phone. */
export type Theme = 'auto' | 'light' | 'dark'

const phone = matchMedia('(prefers-color-scheme: dark)')
const app = document.querySelector<HTMLElement>('#app')!
let choice: Theme = 'auto'

/** Colors the page, and keeps the phone's own status and navigation icons readable on top of it. */
function paint() {
  const dark = choice === 'auto' ? phone.matches : choice === 'dark'
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  if (!Capacitor.isNativePlatform()) return
  const is = (...screens: string[]) => screens.some((s) => app.classList.contains(s))
  const icons = (bar: SystemBarType, white: boolean) =>
    void SystemBars.setStyle({ bar, style: white ? SystemBarsStyle.Dark : SystemBarsStyle.Light }).catch(() => {})
  icons(SystemBarType.StatusBar, dark || !is('sheet')) // every other screen has a blue top
  icons(SystemBarType.NavigationBar, dark || is('live', 'opening'))
}

export function setTheme(t: Theme) {
  choice = t
  paint()
}

phone.addEventListener('change', paint)
new MutationObserver(paint).observe(app, { attributeFilter: ['class'] })
paint()
