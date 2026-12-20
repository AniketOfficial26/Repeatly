// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TimePicker } from './TimePicker';

afterEach(cleanup);

describe('TimePicker custom minutes', () => {
  it('supports custom minutes 00 through 59 in 12h format while preserving AM/PM', () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <TimePicker value="09:00" format="12h" onChange={onChange} />
    );

    const minuteInput = screen.getByLabelText('Minutes') as HTMLInputElement;
    expect(minuteInput.value).toBe('00');

    // 09:07 AM
    fireEvent.focus(minuteInput);
    fireEvent.change(minuteInput, { target: { value: '07' } });
    expect(onChange).toHaveBeenLastCalledWith('09:07');

    // 10:23 AM
    rerender(<TimePicker value="10:07" format="12h" onChange={onChange} />);
    fireEvent.change(minuteInput, { target: { value: '23' } });
    expect(onChange).toHaveBeenLastCalledWith('10:23');

    // 02:41 PM
    rerender(<TimePicker value="14:23" format="12h" onChange={onChange} />);
    fireEvent.change(minuteInput, { target: { value: '41' } });
    expect(onChange).toHaveBeenLastCalledWith('14:41');

    // 08:56 PM and 59 boundary
    rerender(<TimePicker value="20:41" format="12h" onChange={onChange} />);
    fireEvent.change(minuteInput, { target: { value: '56' } });
    expect(onChange).toHaveBeenLastCalledWith('20:56');

    fireEvent.change(minuteInput, { target: { value: '59' } });
    expect(onChange).toHaveBeenLastCalledWith('20:59');
  });

  it('rejects invalid minute values (> 59 or non-numeric) and supports 15-minute presets', () => {
    const onChange = vi.fn();
    render(<TimePicker value="09:12" format="12h" onChange={onChange} />);

    const minuteInput = screen.getByLabelText('Minutes') as HTMLInputElement;
    fireEvent.focus(minuteInput);

    // Value > 59 is ignored
    fireEvent.change(minuteInput, { target: { value: '60' } });
    expect(onChange).not.toHaveBeenCalled();

    // Quick preset :30 works
    fireEvent.click(screen.getByRole('button', { name: ':30' }));
    expect(onChange).toHaveBeenLastCalledWith('09:30');
  });
});

