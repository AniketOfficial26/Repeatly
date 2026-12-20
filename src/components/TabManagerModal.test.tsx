// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TabManagerModal } from './TabManagerModal';

afterEach(cleanup);

describe('TabManagerModal mobile responsiveness', () => {
  it('keeps the Create New Tab input shrinkable (min-w-0) and Add button non-shrinking', () => {
    const onAddTab = vi.fn();
    render(
      <TabManagerModal
        isOpen={true}
        tabs={[{ id: 'home', name: 'Home', icon: 'home', order: 0 }]}
        onClose={vi.fn()}
        onAddTab={onAddTab}
        onUpdateTab={vi.fn()}
        onDeleteTab={vi.fn()}
      />
    );

    const input = screen.getByPlaceholderText(/Groceries/i);
    const addButton = screen.getByRole('button', { name: /Add/i });

    expect(input.className).toContain('min-w-0');
    expect(input.className).toContain('flex-1');
    expect(addButton.className).toContain('shrink-0');

    fireEvent.change(input, { target: { value: 'Errands' } });
    fireEvent.click(addButton);
    expect(onAddTab).toHaveBeenCalledWith('Errands', 'home');
  });
});

