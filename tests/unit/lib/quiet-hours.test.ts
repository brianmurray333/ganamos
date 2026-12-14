import { describe, it, expect } from 'vitest'
import { hourLabel, isValidQuietHours, quietHoursFromRow, QUIET_DEFAULT } from '@/lib/quiet-hours'

describe('quiet hours helpers', () => {
  it('defaults to 8pm-8am when the family has not set them', () => {
    expect(QUIET_DEFAULT).toEqual({ startHour: 20, endHour: 8 })
    expect(quietHoursFromRow(null)).toEqual({ startHour: 20, endHour: 8 })
    expect(quietHoursFromRow({ quiet_start_hour: null, quiet_end_hour: 6 })).toEqual({ startHour: 20, endHour: 8 })
  })
  it('reads a saved range', () => {
    expect(quietHoursFromRow({ quiet_start_hour: 21, quiet_end_hour: 7 })).toEqual({ startHour: 21, endHour: 7 })
  })
  it('accepts whole hours 0-23 only', () => {
    expect(isValidQuietHours(0, 23)).toBe(true)
    expect(isValidQuietHours(24, 8)).toBe(false)
    expect(isValidQuietHours(-1, 8)).toBe(false)
    expect(isValidQuietHours(8.5, 9)).toBe(false)
  })
  it('labels hours as 12-hour times', () => {
    expect(hourLabel(0)).toBe('12 AM')
    expect(hourLabel(8)).toBe('8 AM')
    expect(hourLabel(12)).toBe('12 PM')
    expect(hourLabel(20)).toBe('8 PM')
  })
})
