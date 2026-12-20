import { useEffect, useState } from 'react';
import { Clock3 } from 'lucide-react';
import { formatTimeDisplay } from '../utils/dateUtils';

interface TimePickerProps {
  value: string;
  format: '12h' | '24h';
  onChange: (value: string) => void;
}

function parseTime(value: string) {
  const [hours, minutes] = value.split(':').map(Number);
  const safeHours = Number.isInteger(hours) && hours >= 0 && hours <= 23 ? hours : 9;
  const safeMinutes = Number.isInteger(minutes) && minutes >= 0 && minutes <= 59 ? minutes : 0;
  return {
    hours: safeHours,
    minutes: safeMinutes,
  };
}

const MINUTE_PRESETS = [0, 15, 30, 45];

export function TimePicker({ value, format, onChange }: TimePickerProps) {
  const parsed = parseTime(value);
  const is12Hour = format === '12h';
  const displayHour = is12Hour ? (parsed.hours % 12 || 12) : parsed.hours;
  const period = parsed.hours >= 12 ? 'PM' : 'AM';

  const [minuteDraft, setMinuteDraft] = useState<string>(
    String(parsed.minutes).padStart(2, '0')
  );
  const [isEditingMinute, setIsEditingMinute] = useState(false);

  useEffect(() => {
    if (!isEditingMinute) {
      setMinuteDraft(String(parsed.minutes).padStart(2, '0'));
    }
  }, [parsed.minutes, isEditingMinute]);

  const setTime = (hour: number, minute: number, nextPeriod = period) => {
    const clampedMinute = Math.max(0, Math.min(59, Math.trunc(minute)));
    const nextHour = is12Hour ? (hour % 12) + (nextPeriod === 'PM' ? 12 : 0) : hour;
    onChange(`${String(nextHour).padStart(2, '0')}:${String(clampedMinute).padStart(2, '0')}`);
  };

  const handleMinuteChange = (raw: string) => {
    const digitsOnly = raw.replace(/\D/g, '').slice(0, 2);
    if (digitsOnly === '') {
      setMinuteDraft('');
      return;
    }
    const num = Number(digitsOnly);
    if (num > 59) return;
    setMinuteDraft(digitsOnly);
    setTime(displayHour, num);
  };

  const handleMinuteBlur = () => {
    setIsEditingMinute(false);
    if (minuteDraft === '') {
      setMinuteDraft(String(parsed.minutes).padStart(2, '0'));
      return;
    }
    const num = Math.max(0, Math.min(59, Number(minuteDraft)));
    setMinuteDraft(String(num).padStart(2, '0'));
    setTime(displayHour, num);
  };

  const hourOptions = Array.from({ length: is12Hour ? 12 : 24 }, (_, index) =>
    is12Hour ? index + 1 : index
  );

  return (
    <div
      className="rounded-2xl border p-3 space-y-2.5 min-w-0"
      style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-hairline)' }}
    >
      <div className="flex items-center justify-between gap-2 text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
        <span className="inline-flex items-center gap-2">
          <Clock3 className="w-4 h-4" />
          <span className="font-mono-tabular">{formatTimeDisplay(value, format)}</span>
        </span>
        <span className="text-[11px] font-normal">Minutes 00–59</span>
      </div>

      <div className="grid grid-cols-[1fr_auto_1fr_auto] gap-2 items-center min-w-0">
        <select
          aria-label="Hour"
          value={displayHour}
          onChange={(event) => setTime(Number(event.target.value), parsed.minutes)}
          className="min-h-11 min-w-0 rounded-xl border px-3 text-sm font-semibold outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
          style={{
            backgroundColor: 'var(--bg-surface-elevated)',
            borderColor: 'var(--border-hairline)',
            color: 'var(--text-primary)',
          }}
        >
          {hourOptions.map((hour) => (
            <option key={hour} value={hour}>
              {String(hour).padStart(2, '0')}
            </option>
          ))}
        </select>

        <span className="font-bold">:</span>

        <input
          type="text"
          inputMode="numeric"
          pattern="[0-9]*"
          maxLength={2}
          aria-label="Minutes"
          value={minuteDraft}
          onFocus={(e) => {
            setIsEditingMinute(true);
            e.target.select();
          }}
          onChange={(e) => handleMinuteChange(e.target.value)}
          onBlur={handleMinuteBlur}
          className="min-h-11 min-w-0 w-full rounded-xl border px-3 text-center text-sm font-mono-tabular font-semibold outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
          style={{
            backgroundColor: 'var(--bg-surface-elevated)',
            borderColor: 'var(--border-hairline)',
            color: 'var(--text-primary)',
          }}
        />

        {is12Hour && (
          <div className="flex rounded-xl border p-1 shrink-0" style={{ borderColor: 'var(--border-hairline)' }}>
            {(['AM', 'PM'] as const).map((option) => (
              <button
                key={option}
                type="button"
                onClick={() => setTime(displayHour, parsed.minutes, option)}
                className="px-2.5 py-2 rounded-lg text-xs font-bold cursor-pointer transition-colors"
                style={{
                  backgroundColor: period === option ? 'var(--accent)' : 'transparent',
                  color: period === option ? 'var(--accent-fg)' : 'var(--text-secondary)',
                }}
              >
                {option}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Quick 15-minute presets */}
      <div className="flex items-center gap-1.5 flex-wrap">
        {MINUTE_PRESETS.map((presetMin) => {
          const active = parsed.minutes === presetMin;
          return (
            <button
              key={presetMin}
              type="button"
              onClick={() => {
                setMinuteDraft(String(presetMin).padStart(2, '0'));
                setTime(displayHour, presetMin);
              }}
              className="min-h-[32px] px-2.5 rounded-lg border text-xs font-mono-tabular font-medium cursor-pointer transition-colors"
              style={{
                backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-surface-elevated)',
                borderColor: active ? 'var(--accent)' : 'var(--border-hairline)',
                color: 'var(--text-primary)',
              }}
            >
              :{String(presetMin).padStart(2, '0')}
            </button>
          );
        })}
      </div>
    </div>
  );
}
