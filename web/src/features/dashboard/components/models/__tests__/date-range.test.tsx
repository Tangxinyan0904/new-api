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
import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  DASHBOARD_CHART_PREFERENCES_STORAGE_KEY,
  DEFAULT_DASHBOARD_CHART_PREFERENCES,
} from '@/features/dashboard/constants'
import { useCurrentDashboardFilters } from '@/features/dashboard/hooks/use-current-dashboard-filters'
import {
  buildDefaultDashboardFilters,
  getDashboardTimeRange,
  getSavedChartPreferences,
  saveChartPreferences,
} from '@/features/dashboard/lib'

import { ModelsChartPreferences } from '../models-chart-preferences'
import { ModelsFilter } from '../models-filter-dialog'

afterEach(() => {
  cleanup()
  localStorage.removeItem(DASHBOARD_CHART_PREFERENCES_STORAGE_KEY)
  vi.useRealTimers()
})

describe('Dashboard date ranges', () => {
  it('uses local midnight through now even late in the day and after invalid saved preferences', () => {
    vi.useFakeTimers()
    const now = new Date(2026, 11, 30, 21, 33, 12)
    vi.setSystemTime(now)
    const expected = {
      start_timestamp: new Date(2026, 11, 30).getTime() / 1000,
      end_timestamp: now.getTime() / 1000,
    }
    expect(getDashboardTimeRange(buildDefaultDashboardFilters())).toEqual(
      expected
    )
    expect(getDashboardTimeRange()).toEqual(expected)
    localStorage.setItem(
      DASHBOARD_CHART_PREFERENCES_STORAGE_KEY,
      '{"defaultTimeRangeDays":999}'
    )
    expect(getDashboardTimeRange(buildDefaultDashboardFilters())).toEqual(
      expected
    )
  })

  it('keeps a saved rolling day or multi-day range distinct from today', () => {
    vi.useFakeTimers()
    const now = new Date(2026, 11, 30, 3, 5, 6)
    vi.setSystemTime(now)
    for (const days of [1, 7, 14, 29]) {
      saveChartPreferences({
        ...DEFAULT_DASHBOARD_CHART_PREFERENCES,
        defaultTimeRangeDays: days,
      })
      expect(getDashboardTimeRange(buildDefaultDashboardFilters())).toEqual({
        start_timestamp: now.getTime() / 1000 - days * 86400,
        end_timestamp: now.getTime() / 1000,
      })
    }
  })

  it('moves Today to the next date across midnight and leaves a manual range alone', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 31, 23, 59, 59))
    const filters = { ...buildDefaultDashboardFilters(), username: 'alice' }
    const manual = {
      start_timestamp: new Date(2026, 11, 29),
      end_timestamp: new Date(2026, 11, 29, 19),
    }
    const auto = renderHook((value) => useCurrentDashboardFilters(value), {
      initialProps: filters,
    })
    const fixed = renderHook(() => useCurrentDashboardFilters(manual))
    act(() => {
      vi.advanceTimersByTime(1100)
    })
    expect(auto.result.current.start_timestamp).toEqual(new Date(2027, 0, 1))
    expect(auto.result.current.end_timestamp?.getDate()).toBe(1)
    expect(auto.result.current.username).toBe('alice')
    expect(fixed.result.current).toEqual(manual)
    vi.setSystemTime(new Date(2027, 0, 1, 13, 21))
    const reapplied = { ...buildDefaultDashboardFilters(), username: 'alice' }
    auto.rerender(reapplied)
    expect(auto.result.current.end_timestamp).toEqual(
      new Date(2027, 0, 1, 13, 21)
    )
  })

  it('shows Today in preferences and allows switching between Today and the rolling day', async () => {
    const user = userEvent.setup()
    const preferences = getSavedChartPreferences()
    const change = vi.fn()
    const reset = vi.fn()
    render(
      <>
        <ModelsChartPreferences
          preferences={preferences}
          onPreferencesChange={vi.fn()}
        />
        <ModelsFilter
          preferences={preferences}
          currentFilters={buildDefaultDashboardFilters()}
          onFilterChange={change}
          onReset={reset}
        />
      </>
    )
    await user.click(screen.getByRole('button', { name: 'Preferences' }))
    expect(
      await screen.findByRole('combobox', { name: 'Default range' })
    ).toHaveTextContent('Today')
    await user.keyboard('{Escape}')
    await user.click(screen.getByRole('button', { name: 'Filter' }))
    const dialog = within(
      await screen.findByRole('dialog', { name: 'Model Analytics Filters' })
    )
    expect(dialog.getByRole('button', { name: 'Today' })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    await user.click(dialog.getByRole('button', { name: '1 Day' }))
    expect(dialog.getByRole('button', { name: 'Today' })).toHaveAttribute(
      'aria-pressed',
      'false'
    )
    await user.click(dialog.getByRole('button', { name: 'Apply Filters' }))
    const range = getDashboardTimeRange(change.mock.calls[0][0])
    expect(range.end_timestamp - range.start_timestamp).toBe(86400)
    await user.click(screen.getByRole('button', { name: 'Filter' }))
    await user.click(screen.getByRole('button', { name: 'Reset' }))
    expect(reset).toHaveBeenCalledOnce()
  })
})
