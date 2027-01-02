import { Capacitor } from '@capacitor/core'
import { LocalNotifications, type LocalNotificationSchema } from '@capacitor/local-notifications'
import { dayKey } from './store'
import { plural } from './ui'

const DONE_ID = 1
const FIRST_ID = 100
/** Reminders are set this many days ahead, and topped up whenever the app is used. */
const DAYS = 14
const IDS = Array.from({ length: DAYS }, (_, i) => ({ id: FIRST_ID + i }))

/** False on APKs from before version 1.2, which can't show notifications. */
export const canNotify = () => Capacitor.isPluginAvailable('LocalNotifications')

/** Push-ups still due today. 0 is done, null is not known yet. */
export type Due = number | null

/**
 * The reminders to set: one a day at `time` ("18:30"), leaving out today if it is done or the time has passed.
 * Each day is separate, because a repeating alarm can't skip a day that is already done.
 */
export function reminders(time: string, due: Due, now = Date.now()): LocalNotificationSchema[] {
  const [hour, minute] = time.split(':').map(Number)
  return IDS.flatMap(({ id }, i) => {
    const at = new Date(now)
    at.setDate(at.getDate() + i)
    at.setHours(hour, minute, 0, 0)
    if (at.getTime() <= now || (i === 0 && due === 0)) return []
    const today = i === 0 && due ? `${plural(due, 'push-up')} to go today.` : "Today's push-ups are still to do."
    // Not exact: otherwise Android sends the person to a system settings page first.
    return [{ id, title: 'Time for push-ups', body: today, isExactNotification: false, schedule: { at, allowWhileIdle: true } }]
  })
}

let queue = Promise.resolve()
let planned = ''

/** Replaces the reminders on the phone. With no time, removes them. */
export function planReminders(time: string | null, due: Due) {
  if (!canNotify()) return
  const plan = `${dayKey(Date.now())} ${time} ${due}`
  if (plan === planned) return
  planned = plan
  queue = queue.then(async () => {
    await LocalNotifications.cancel({ notifications: IDS }) // also clears one that is showing
    const notifications = time ? reminders(time, due) : []
    if (notifications.length && (await allowed())) await LocalNotifications.schedule({ notifications })
  }).catch((e) => {
    planned = '' // try again next time
    console.warn('Could not set reminders', e)
  })
}

const allowed = async () => (await LocalNotifications.checkPermissions()).display === 'granted'

/** Asks the phone to allow notifications. False if the person said no, now or before. */
export async function askToNotify(): Promise<boolean> {
  try {
    const ok = (await LocalNotifications.requestPermissions()).display === 'granted'
    if (ok) planned = '' // reminders could not be set before
    return ok
  } catch (e) {
    console.warn('Notifications are not available', e)
    return false
  }
}

export async function notifyDone(challenge: boolean) {
  try {
    if (!(await allowed())) return
    await LocalNotifications.schedule({
      notifications: [{
        id: DONE_ID,
        title: challenge ? "Today's challenge is done" : 'Daily goal reached',
        body: "You've finished your push-ups for today. See you tomorrow.",
        isExactNotification: false,
      }],
    })
  } catch (e) {
    console.warn('Could not notify', e)
  }
}
