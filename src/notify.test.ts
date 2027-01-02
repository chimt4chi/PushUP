import { beforeEach, expect, test, vi } from 'vitest'

const plugin = vi.hoisted(() => ({
  cancel: vi.fn(async () => {}), schedule: vi.fn(async (_: { notifications: { id: number }[] }) => {}),
  checkPermissions: vi.fn(async () => ({ display: 'granted' })), requestPermissions: vi.fn(async () => ({ display: 'granted' })),
}))
const available = vi.hoisted(() => vi.fn(() => true))
vi.mock('@capacitor/core', () => ({ Capacitor: { isPluginAvailable: available } }))
vi.mock('@capacitor/local-notifications', () => ({ LocalNotifications: plugin }))

import { notifyDone, planReminders, reminders } from './notify'

const noon = new Date(2027, 0, 2, 12).getTime()
const settle = () => new Promise((ok) => setTimeout(ok, 0))
beforeEach(() => void vi.clearAllMocks())

test('reminds today and on the following days at the chosen time', () => {
  const r = reminders('18:30', 12, noon)
  expect(r).toHaveLength(14)
  expect(r[0].schedule!.at).toEqual(new Date(2027, 0, 2, 18, 30))
  expect(r[0].body).toBe('12 push-ups to go today.')
  expect(r[1].schedule!.at).toEqual(new Date(2027, 0, 3, 18, 30))
  expect(r[1].body).not.toContain('12')
  expect(r.every((n) => n.isExactNotification === false)).toBe(true)
})

test('skips today once it is done or the time has passed', () => {
  const tomorrow = new Date(2027, 0, 3, 18, 30)
  expect(reminders('18:30', 0, noon)[0].schedule!.at).toEqual(tomorrow)
  expect(reminders('12:00', 5, noon)[0].schedule!.at).toEqual(new Date(2027, 0, 3, 12))
})

test('still reminds when what is due is not known', () => {
  const [first] = reminders('18:30', null, noon)
  expect(first.schedule!.at).toEqual(new Date(2027, 0, 2, 18, 30))
  expect(first.body).toBe("Today's push-ups are still to do.")
})

test('replaces old reminders only when something changed, and removes them when turned off', async () => {
  planReminders('18:30', 5)
  planReminders('18:30', 5)
  await settle()
  expect(plugin.cancel).toHaveBeenCalledTimes(1)
  expect(plugin.schedule).toHaveBeenCalledTimes(1)
  planReminders(null, 5)
  await settle()
  expect(plugin.cancel).toHaveBeenCalledTimes(2)
  expect(plugin.schedule).toHaveBeenCalledTimes(1)
})

test('leaves reminders alone on an APK without notifications', async () => {
  available.mockReturnValueOnce(false)
  planReminders('07:00', 5)
  await settle()
  expect(plugin.cancel).not.toHaveBeenCalled()
})

test('stays quiet without permission', async () => {
  plugin.checkPermissions.mockResolvedValueOnce({ display: 'denied' })
  await notifyDone(true)
  expect(plugin.schedule).not.toHaveBeenCalled()
  await notifyDone(true)
  expect(plugin.schedule).toHaveBeenCalledTimes(1)
})
