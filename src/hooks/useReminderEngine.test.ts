// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RecurringRule, ReminderPreferences, Task, TaskTab } from '../types/todo';
import { useReminderEngine } from './useReminderEngine';

vi.mock('../utils/soundEngine', () => ({
  alarmEngine: {
    unlockAudio: vi.fn(() => true),
    startContinuous: vi.fn(),
    stop: vi.fn(),
  },
}));

import { alarmEngine } from '../utils/soundEngine';

const DEFAULT_PREFS: ReminderPreferences = {
  channels: {
    sound: true,
    vibration: false,
    persistentAlert: true,
    browserNotification: false,
  },
  tone: 'chime',
  volume: 0.8,
  snoozeMinutes: 5,
};

const TABS: TaskTab[] = [{ id: 'home', name: 'Home', icon: 'home', order: 0 }];

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: 'task-1',
    title: 'Morning standup',
    date: '2026-12-20',
    time: '09:00',
    tabId: 'home',
    completed: false,
    order: 0,
    reminderEnabled: true,
    createdAt: '2026-12-20T00:00:00.000Z',
    ...overrides,
  };
}

function makeRecurringRule(overrides: Partial<RecurringRule> = {}): RecurringRule {
  return {
    id: 'rec-1',
    title: 'Hydrate',
    tabId: 'home',
    frequency: 'daily',
    startDate: '2026-12-20',
    time: '09:00',
    active: true,
    reminderEnabled: true,
    completedDates: [],
    dismissedDates: [],
    createdAt: '2026-12-20T00:00:00.000Z',
    ...overrides,
  };
}

describe('useReminderEngine', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 20, 9, 0, 0, 0));
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('triggers a due task alert once and does not re-fire after acknowledgment', () => {
    const onDismissTaskReminder = vi.fn();
    const task = makeTask();

    const { result, rerender } = renderHook(
      (props: { tasks: Task[]; accountUid: string | null; enabled: boolean }) =>
        useReminderEngine({
          tasks: props.tasks,
          recurringRules: [],
          tabs: TABS,
          preferences: DEFAULT_PREFS,
          accountUid: props.accountUid,
          onDismissTaskReminder,
          onCompleteTask: vi.fn(),
          onSnoozeTask: vi.fn(),
          onDismissRecurringReminder: vi.fn(),
          onCompleteRecurring: vi.fn(),
          enabled: props.enabled,
        }),
      {
        initialProps: { tasks: [task], accountUid: 'user-1', enabled: true },
      }
    );

    expect(result.current.activeAlert?.sourceId).toBe('task-1');
    expect(alarmEngine.startContinuous).toHaveBeenCalledTimes(1);

    act(() => {
      result.current.acknowledgeAlert();
    });

    expect(result.current.activeAlert).toBeNull();
    expect(onDismissTaskReminder).toHaveBeenCalledWith('task-1');
    expect(alarmEngine.stop).toHaveBeenCalled();

    // Even before parent state updates reminderDismissedAt, firedKeysRef prevents re-firing
    rerender({ tasks: [task], accountUid: 'user-1', enabled: true });
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(result.current.activeAlert).toBeNull();
  });

  it('clears active alerts and fired keys when switching accounts', () => {
    const task = makeTask();

    const { result, rerender } = renderHook(
      (props: { tasks: Task[]; accountUid: string | null }) =>
        useReminderEngine({
          tasks: props.tasks,
          recurringRules: [],
          tabs: TABS,
          preferences: DEFAULT_PREFS,
          accountUid: props.accountUid,
          onDismissTaskReminder: vi.fn(),
          onCompleteTask: vi.fn(),
          onSnoozeTask: vi.fn(),
          onDismissRecurringReminder: vi.fn(),
          onCompleteRecurring: vi.fn(),
          enabled: true,
        }),
      {
        initialProps: { tasks: [task], accountUid: 'user-1' },
      }
    );

    expect(result.current.activeAlert?.sourceId).toBe('task-1');

    // Switch to user-2 with no tasks first: activeAlert must clear and alarmEngine.stop() must run
    rerender({ tasks: [], accountUid: 'user-2' });
    expect(result.current.activeAlert).toBeNull();
    expect(alarmEngine.stop).toHaveBeenCalled();

    // If user-2 has a task with the same id/time, cleared firedKeysRef allows it to fire for user-2
    rerender({ tasks: [task], accountUid: 'user-2' });
    expect(result.current.activeAlert?.sourceId).toBe('task-1');
  });

  it('cancels pending recurring snooze timers when switching accounts', () => {
    const rule = makeRecurringRule();

    const { result, rerender } = renderHook(
      (props: { recurringRules: RecurringRule[]; accountUid: string | null }) =>
        useReminderEngine({
          tasks: [],
          recurringRules: props.recurringRules,
          tabs: TABS,
          preferences: DEFAULT_PREFS,
          accountUid: props.accountUid,
          onDismissTaskReminder: vi.fn(),
          onCompleteTask: vi.fn(),
          onSnoozeTask: vi.fn(),
          onDismissRecurringReminder: vi.fn(),
          onCompleteRecurring: vi.fn(),
          enabled: true,
        }),
      {
        initialProps: { recurringRules: [rule], accountUid: 'user-1' },
      }
    );

    expect(result.current.activeAlert?.sourceId).toBe('rec-1');

    act(() => {
      result.current.snoozeAlert(5);
    });
    expect(result.current.activeAlert).toBeNull();

    // Switch account before the 5-minute snooze timer expires
    rerender({ recurringRules: [], accountUid: 'user-2' });

    act(() => {
      vi.advanceTimersByTime(5 * 60 * 1000 + 1000);
    });

    expect(result.current.activeAlert).toBeNull();
  });

  it('tears down active alerts and pending snooze timers when disabled', () => {
    const rule = makeRecurringRule();

    const { result, rerender } = renderHook(
      (props: { enabled: boolean; recurringRules: RecurringRule[] }) =>
        useReminderEngine({
          tasks: [],
          recurringRules: props.recurringRules,
          tabs: TABS,
          preferences: DEFAULT_PREFS,
          accountUid: 'user-1',
          onDismissTaskReminder: vi.fn(),
          onCompleteTask: vi.fn(),
          onSnoozeTask: vi.fn(),
          onDismissRecurringReminder: vi.fn(),
          onCompleteRecurring: vi.fn(),
          enabled: props.enabled,
        }),
      {
        initialProps: { enabled: true, recurringRules: [rule] },
      }
    );

    expect(result.current.activeAlert?.sourceId).toBe('rec-1');

    act(() => {
      result.current.snoozeAlert(5);
    });
    expect(result.current.activeAlert).toBeNull();

    rerender({ enabled: false, recurringRules: [rule] });
    expect(alarmEngine.stop).toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(5 * 60 * 1000 + 1000);
    });

    expect(result.current.activeAlert).toBeNull();
  });
});

