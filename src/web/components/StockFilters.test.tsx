import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { StockFilters } from './StockFilters';

function renderFilters(overrides: Partial<React.ComponentProps<typeof StockFilters>> = {}) {
  const onPlace = vi.fn();
  const onType = vi.fn();
  render(
    <StockFilters
      places={['Basement', 'Pantry']}
      types={['Canned beans', 'Soups']}
      filter={{ place: null, type: null }}
      onPlace={onPlace}
      onType={onType}
      {...overrides}
    />,
  );
  return { onPlace, onType };
}

function buttonNames(group: HTMLElement) {
  return within(group)
    .getAllByRole('button')
    .map((button) => button.textContent);
}

describe('StockFilters: buttons', () => {
  it('has All places plus one button per place, and All types plus one per type', () => {
    renderFilters();

    expect(buttonNames(screen.getByRole('group', { name: 'Place' }))).toEqual([
      'All places',
      'Basement',
      'Pantry',
    ]);
    expect(buttonNames(screen.getByRole('group', { name: 'Type' }))).toEqual([
      'All types',
      'Canned beans',
      'Soups',
    ]);
    expect(screen.queryByRole('button', { name: 'Not sorted yet' })).not.toBeInTheDocument();
  });

  it('adds Not sorted yet, last, only when a product has no type', () => {
    renderFilters({ types: ['Soups', ''] });

    expect(buttonNames(screen.getByRole('group', { name: 'Type' }))).toEqual([
      'All types',
      'Soups',
      'Not sorted yet',
    ]);
  });

  it('marks the chosen button with aria-pressed, and only that one', () => {
    renderFilters({ filter: { place: 'Pantry', type: null } });

    expect(screen.getByRole('button', { name: 'Pantry' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Basement' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    expect(screen.getByRole('button', { name: 'All places' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    expect(screen.getByRole('button', { name: 'All types' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('presses the button of a place kept with other capitals or spaces', () => {
    renderFilters({ filter: { place: ' pantry', type: null } });

    expect(screen.getByRole('button', { name: 'Pantry' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('marks Not sorted yet as pressed for the empty type', () => {
    renderFilters({ types: ['Soups', ''], filter: { place: null, type: '' } });

    expect(screen.getByRole('button', { name: 'Not sorted yet' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('button', { name: 'All types' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
  });

  it('reports the choice: a place, a type, Not sorted yet, and All back to null', async () => {
    const user = userEvent.setup();
    const { onPlace, onType } = renderFilters({ types: ['Soups', ''] });

    await user.click(screen.getByRole('button', { name: 'Basement' }));
    await user.click(screen.getByRole('button', { name: 'Soups' }));
    await user.click(screen.getByRole('button', { name: 'Not sorted yet' }));
    await user.click(screen.getByRole('button', { name: 'All places' }));
    await user.click(screen.getByRole('button', { name: 'All types' }));

    expect(onPlace.mock.calls).toEqual([['Basement'], [null]]);
    expect(onType.mock.calls).toEqual([['Soups'], [''], [null]]);
  });
});

describe('StockFilters: on a narrow screen', () => {
  function narrow() {
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({
        matches: true,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      })),
    );
  }

  it('is two labelled selects with the same choices', () => {
    narrow();
    renderFilters({ types: ['Soups', ''] });

    const place = screen.getByRole('combobox', { name: 'Place' });
    const type = screen.getByRole('combobox', { name: 'Type' });

    expect(
      within(place)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['All places', 'Basement', 'Pantry']);
    expect(
      within(type)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['All types', 'Soups', 'Not sorted yet']);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('shows the current choice and reports a new one', async () => {
    narrow();
    const user = userEvent.setup();
    const { onPlace, onType } = renderFilters({
      types: ['Soups', ''],
      filter: { place: 'Pantry', type: null },
    });

    expect(screen.getByRole('combobox', { name: 'Place' })).toHaveDisplayValue('Pantry');
    expect(screen.getByRole('combobox', { name: 'Type' })).toHaveDisplayValue('All types');

    await user.selectOptions(screen.getByRole('combobox', { name: 'Place' }), 'Basement');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Type' }), 'Not sorted yet');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Place' }), 'All places');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Type' }), 'All types');

    expect(onPlace.mock.calls).toEqual([['Basement'], [null]]);
    expect(onType.mock.calls).toEqual([[''], [null]]);
  });
});
