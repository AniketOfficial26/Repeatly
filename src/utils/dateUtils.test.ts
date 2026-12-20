import { describe, expect, it } from 'vitest';
import type { RecurringRule } from '../types/todo';
import { doesRuleOccurOnDate } from './dateUtils';

function makeRule(overrides: Partial<RecurringRule> = {}): RecurringRule {
  return {
    id: 'rec-1',
    title: 'Test Rule',
    tabId: 'home',
    frequency: 'daily',
    startDate: '2026-01-15',
    active: true,
    reminderEnabled: false,
    completedDates: [],
    dismissedDates: [],
    createdAt: '2026-01-15T00:00:00.000Z',
    ...overrides,
  };
}

describe('doesRuleOccurOnDate', () => {
  it('returns false when rule is inactive or date is before startDate', () => {
    expect(doesRuleOccurOnDate(makeRule({ active: false }), '2026-01-15')).toBe(false);
    expect(doesRuleOccurOnDate(makeRule({ startDate: '2026-01-15' }), '2026-01-14')).toBe(false);
  });

  it('handles daily frequency on and after startDate', () => {
    const rule = makeRule({ frequency: 'daily', startDate: '2026-01-15' });
    expect(doesRuleOccurOnDate(rule, '2026-01-15')).toBe(true);
    expect(doesRuleOccurOnDate(rule, '2026-01-16')).toBe(true);
    expect(doesRuleOccurOnDate(rule, '2026-03-01')).toBe(true);
  });

  it('handles weekly frequency with explicit daysOfWeek and startDate fallback', () => {
    // 2026-01-15 is Thursday (day 4)
    const explicit = makeRule({
      frequency: 'weekly',
      startDate: '2026-01-15',
      daysOfWeek: [0, 3], // Sun, Wed
    });
    expect(doesRuleOccurOnDate(explicit, '2026-01-15')).toBe(false); // Thu
    expect(doesRuleOccurOnDate(explicit, '2026-01-18')).toBe(true); // Sun
    expect(doesRuleOccurOnDate(explicit, '2026-01-21')).toBe(true); // Wed

    const fallback = makeRule({
      frequency: 'weekly',
      startDate: '2026-01-15', // Thu
      daysOfWeek: [],
    });
    expect(doesRuleOccurOnDate(fallback, '2026-01-15')).toBe(true); // Thu
    expect(doesRuleOccurOnDate(fallback, '2026-01-22')).toBe(true); // Thu
    expect(doesRuleOccurOnDate(fallback, '2026-01-16')).toBe(false); // Fri
  });

  it('handles monthly frequency including 29th-31st month-length differences', () => {
    const rule31 = makeRule({
      frequency: 'monthly',
      startDate: '2026-01-31',
      dayOfMonth: 31,
    });
    expect(doesRuleOccurOnDate(rule31, '2026-01-31')).toBe(true);
    expect(doesRuleOccurOnDate(rule31, '2026-02-28')).toBe(false);
    expect(doesRuleOccurOnDate(rule31, '2026-03-31')).toBe(true);
    expect(doesRuleOccurOnDate(rule31, '2026-04-30')).toBe(false);

    const rule29 = makeRule({
      frequency: 'monthly',
      startDate: '2026-01-29',
      dayOfMonth: 29,
    });
    expect(doesRuleOccurOnDate(rule29, '2026-02-28')).toBe(false);
    expect(doesRuleOccurOnDate(rule29, '2028-02-29')).toBe(true); // Leap year
  });

  it('handles interval frequency accurately across dates', () => {
    const rule = makeRule({
      frequency: 'interval',
      startDate: '2026-03-01',
      intervalDays: 3,
    });
    expect(doesRuleOccurOnDate(rule, '2026-03-01')).toBe(true);
    expect(doesRuleOccurOnDate(rule, '2026-03-02')).toBe(false);
    expect(doesRuleOccurOnDate(rule, '2026-03-04')).toBe(true);
    expect(doesRuleOccurOnDate(rule, '2026-03-07')).toBe(true);
    expect(doesRuleOccurOnDate(rule, '2026-03-10')).toBe(true);
  });
});

