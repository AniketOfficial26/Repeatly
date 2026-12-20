import { describe, expect, it } from 'vitest';
import {
  validateId,
  validatePreferences,
  validateRecurringRule,
  validateTab,
  validateTask,
} from './apiValidation';

function makeValidTask(overrides: Record<string, unknown> = {}) {
  return {
    id: 'task-1',
    title: 'Pay rent',
    date: '2026-12-20',
    tabId: 'home',
    completed: false,
    order: 0,
    reminderEnabled: false,
    createdAt: '2026-12-20T08:00:00.000Z',
    ...overrides,
  };
}

function makeValidRule(overrides: Record<string, unknown> = {}) {
  return {
    id: 'rec-1',
    title: 'Take vitamins',
    tabId: 'personal',
    frequency: 'daily',
    startDate: '2026-12-20',
    active: true,
    reminderEnabled: true,
    completedDates: [],
    dismissedDates: [],
    createdAt: '2026-12-20T08:00:00.000Z',
    ...overrides,
  };
}

describe('validateId', () => {
  it('accepts non-empty strings up to 128 chars', () => {
    expect(validateId('a')).toBe(true);
    expect(validateId('x'.repeat(128))).toBe(true);
  });

  it('rejects empty, over-limit, and non-string values', () => {
    expect(validateId('')).toBe(false);
    expect(validateId('x'.repeat(129))).toBe(false);
    expect(validateId(123)).toBe(false);
    expect(validateId(null)).toBe(false);
  });
});

describe('validateTab', () => {
  it('accepts valid tabs at order boundaries', () => {
    expect(
      validateTab({ id: 'tab-1', name: 'Work', icon: 'briefcase', order: -100000 })
    ).toBe(true);
    expect(
      validateTab({ id: 'tab-2', name: 'x'.repeat(100), icon: 'i'.repeat(40), order: 100000 })
    ).toBe(true);
  });

  it('rejects invalid names, icons, orders, and non-objects', () => {
    expect(validateTab(null)).toBe(false);
    expect(validateTab([])).toBe(false);
    expect(validateTab({ id: 't1', name: '', icon: 'home', order: 0 })).toBe(false);
    expect(validateTab({ id: 't1', name: 'x'.repeat(101), icon: 'home', order: 0 })).toBe(false);
    expect(validateTab({ id: 't1', name: 'Home', icon: 'x'.repeat(41), order: 0 })).toBe(false);
    expect(validateTab({ id: 't1', name: 'Home', icon: 'home', order: 1.5 })).toBe(false);
    expect(validateTab({ id: 't1', name: 'Home', icon: 'home', order: 100001 })).toBe(false);
    expect(validateTab({ id: 't1', name: 'Home', icon: 'home', order: -100001 })).toBe(false);
  });
});

describe('validateTask', () => {
  it('accepts valid tasks with optional fields and nullables', () => {
    expect(validateTask(makeValidTask())).toBe(true);
    expect(
      validateTask(
        makeValidTask({
          notes: 'Include utilities',
          time: '09:30',
          reminderEnabled: true,
          reminderChannels: { sound: true, vibration: false },
          completedAt: '2026-12-20T09:35:00.000Z',
          snoozedUntil: null,
          deletedAt: null,
        })
      )
    ).toBe(true);
  });

  it('rejects invalid titles, notes, dates, times, and channel overrides', () => {
    expect(validateTask(makeValidTask({ title: '   ' }))).toBe(false);
    expect(validateTask(makeValidTask({ title: 'x'.repeat(201) }))).toBe(false);
    expect(validateTask(makeValidTask({ notes: 'x'.repeat(5001) }))).toBe(false);
    expect(validateTask(makeValidTask({ date: '2026-02-30' }))).toBe(false);
    expect(validateTask(makeValidTask({ date: '2026-13-01' }))).toBe(false);
    expect(validateTask(makeValidTask({ time: '24:00' }))).toBe(false);
    expect(validateTask(makeValidTask({ time: '9:00' }))).toBe(false);
    expect(validateTask(makeValidTask({ reminderChannels: { unknown: true } }))).toBe(false);
    expect(validateTask(makeValidTask({ reminderChannels: { sound: 'yes' } }))).toBe(false);
    expect(validateTask(makeValidTask({ snoozedUntil: 'not-a-date' }))).toBe(false);
    expect(validateTask(makeValidTask({ createdAt: 'x'.repeat(41) }))).toBe(false);
  });
});

describe('validateRecurringRule', () => {
  it('accepts valid rules across frequencies', () => {
    expect(validateRecurringRule(makeValidRule())).toBe(true);
    expect(
      validateRecurringRule(
        makeValidRule({
          frequency: 'weekly',
          daysOfWeek: [0, 3, 6],
        })
      )
    ).toBe(true);
    expect(
      validateRecurringRule(
        makeValidRule({
          frequency: 'monthly',
          dayOfMonth: 31,
        })
      )
    ).toBe(true);
    expect(
      validateRecurringRule(
        makeValidRule({
          frequency: 'interval',
          intervalDays: 365,
        })
      )
    ).toBe(true);
  });

  it('rejects invalid frequency, bounds, and date arrays', () => {
    expect(validateRecurringRule(makeValidRule({ frequency: 'yearly' }))).toBe(false);
    expect(validateRecurringRule(makeValidRule({ daysOfWeek: [7] }))).toBe(false);
    expect(validateRecurringRule(makeValidRule({ daysOfWeek: [0, 1, 2, 3, 4, 5, 6, 0] }))).toBe(false);
    expect(validateRecurringRule(makeValidRule({ dayOfMonth: 0 }))).toBe(false);
    expect(validateRecurringRule(makeValidRule({ dayOfMonth: 32 }))).toBe(false);
    expect(validateRecurringRule(makeValidRule({ intervalDays: 0 }))).toBe(false);
    expect(validateRecurringRule(makeValidRule({ intervalDays: 366 }))).toBe(false);
    expect(
      validateRecurringRule(
        makeValidRule({ completedDates: Array.from({ length: 367 }, () => '2026-12-20') })
      )
    ).toBe(false);
    expect(
      validateRecurringRule(makeValidRule({ dismissedDates: ['2026-02-29'] }))
    ).toBe(false);
  });
});

describe('validatePreferences', () => {
  const validTheme = {
    mode: 'system',
    surfaceStyle: 'espresso',
    fontScale: 'standard',
    accentId: 'lime',
    timeFormat: '12h',
    ambientGlow: true,
    userName: 'Alex',
  };

  const validReminder = {
    channels: {
      sound: true,
      vibration: true,
      persistentAlert: true,
      browserNotification: false,
    },
    tone: 'chime',
    volume: 0.8,
    snoozeMinutes: 5,
  };

  it('accepts valid theme and reminder preferences or undefined', () => {
    expect(validatePreferences(undefined, undefined)).toBe(true);
    expect(validatePreferences(validTheme, undefined)).toBe(true);
    expect(validatePreferences(undefined, validReminder)).toBe(true);
    expect(validatePreferences(validTheme, validReminder)).toBe(true);
  });

  it('rejects out-of-range volume, snoozeMinutes, and invalid enums', () => {
    expect(validatePreferences({ ...validTheme, mode: 'auto' }, validReminder)).toBe(false);
    expect(validatePreferences({ ...validTheme, userName: 'x'.repeat(101) }, validReminder)).toBe(false);
    expect(validatePreferences(validTheme, { ...validReminder, volume: 1.1 })).toBe(false);
    expect(validatePreferences(validTheme, { ...validReminder, volume: -0.1 })).toBe(false);
    expect(validatePreferences(validTheme, { ...validReminder, snoozeMinutes: 0 })).toBe(false);
    expect(validatePreferences(validTheme, { ...validReminder, snoozeMinutes: 1441 })).toBe(false);
    expect(validatePreferences(validTheme, { ...validReminder, snoozeMinutes: 5.5 })).toBe(false);
  });
});

