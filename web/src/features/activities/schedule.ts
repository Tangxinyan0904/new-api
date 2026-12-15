/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as
published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.

For commercial licensing, please contact support@quantumnous.com
*/
export interface ActivityWindow {
  starts_at: number
  ends_at: number
}

export interface ScheduledActivity extends ActivityWindow {
  enabled: boolean
}

export const daySeconds = 86400

// Activity dates are Beijing wall time even if the browser is in another zone.
export function activityDateTime(seconds: number) {
  if (!seconds) return ''
  return new Date((seconds + 8 * 3600) * 1000).toISOString().slice(0, 19)
}

export function activityWindowValid(value: ActivityWindow) {
  return !value.ends_at || value.ends_at > value.starts_at
}

export function activityStatus(activity: ScheduledActivity, now: number) {
  if (activity.ends_at && now >= activity.ends_at) return 'ended'
  if (!activity.enabled) return 'paused'
  if (now < activity.starts_at) return 'upcoming'
  return 'active'
}
