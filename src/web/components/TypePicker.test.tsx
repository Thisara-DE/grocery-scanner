import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { TypePicker } from './TypePicker';

const KNOWN = ['Canned beans', 'Soups'];

function renderPicker(overrides: Partial<React.ComponentProps<typeof TypePicker>> = {}) {
  const onSave = vi.fn();
  const onSortAgain = vi.fn();
  render(
    <TypePicker
      current="Soups"
      known={KNOWN}
      canSortAgain
      busy={false}
      onSave={onSave}
      onSortAgain={onSortAgain}
      {...overrides}
    />,
  );
  return { onSave, onSortAgain, user: userEvent.setup() };
}

const select = () => screen.getByRole('combobox', { name: 'Type' });
const saveButton = () => screen.getByRole('button', { name: 'Save type' });
const optionNames = () => screen.getAllByRole('option').map((option) => option.textContent);

describe('TypePicker: the list', () => {
  it('lists the known types, then New type, then sort again', () => {
    renderPicker();

    expect(optionNames()).toEqual([
      'Canned beans',
      'Soups',
      'New type…',
      'Let Claude sort it again',
    ]);
  });

  it('leaves out "Let Claude sort it again" when it cannot be used', () => {
    renderPicker({ canSortAgain: false });

    expect(optionNames()).toEqual(['Canned beans', 'Soups', 'New type…']);
  });

  it("shows the current type even when it is not in the known list (a person's own type)", () => {
    renderPicker({ current: 'Weekend bakes' });

    expect(optionNames()).toContain('Weekend bakes');
    expect(select()).toHaveDisplayValue('Weekend bakes');
  });

  it('starts on the current type, and on "Not sorted" when there is none', () => {
    renderPicker();
    expect(select()).toHaveDisplayValue('Soups');
  });

  it('starts on "Not sorted" with no type, and Save type waits for a choice', () => {
    renderPicker({ current: '' });

    expect(select()).toHaveDisplayValue('Not sorted');
    expect(saveButton()).toBeDisabled();
  });

  it('drops "Not sorted" from the list once the product has a type', () => {
    renderPicker();

    expect(screen.queryByRole('option', { name: 'Not sorted' })).toBeNull();
  });
});

describe('TypePicker: saving', () => {
  it('sends the chosen listed type', async () => {
    const { onSave, user } = renderPicker();

    await user.selectOptions(select(), 'Canned beans');
    await user.click(saveButton());

    expect(onSave).toHaveBeenCalledExactlyOnceWith('Canned beans');
  });

  it('sends a new type, spelled as the known one when only the capitals differ', async () => {
    const { onSave, user } = renderPicker();

    await user.selectOptions(select(), 'New type…');
    await user.type(screen.getByLabelText('New type'), '  canned   BEANS ');
    await user.click(saveButton());

    expect(onSave).toHaveBeenCalledExactlyOnceWith('Canned beans');
  });

  it('sends a really new type trimmed', async () => {
    const { onSave, user } = renderPicker();

    await user.selectOptions(select(), 'New type…');
    await user.type(screen.getByLabelText('New type'), '  Frozen meals ');
    await user.click(saveButton());

    expect(onSave).toHaveBeenCalledExactlyOnceWith('Frozen meals');
  });

  it('limits the new type to 60 characters and shows the field only for "New type"', async () => {
    const { user } = renderPicker();
    expect(screen.queryByLabelText('New type')).toBeNull();

    await user.selectOptions(select(), 'New type…');

    expect(screen.getByLabelText('New type')).toHaveAttribute('maxlength', '60');
  });

  it('sends an empty new type on to be refused, so the page can say why', async () => {
    const { onSave, user } = renderPicker();

    await user.selectOptions(select(), 'New type…');
    await user.type(screen.getByLabelText('New type'), '   ');
    await user.click(saveButton());

    expect(onSave).toHaveBeenCalledExactlyOnceWith('');
  });

  it('asks Claude to sort again when that is chosen', async () => {
    const { onSave, onSortAgain, user } = renderPicker();

    await user.selectOptions(select(), 'Let Claude sort it again');
    await user.click(saveButton());

    expect(onSortAgain).toHaveBeenCalledTimes(1);
    expect(onSave).not.toHaveBeenCalled();
  });

  it('disables Save type while busy', () => {
    renderPicker({ busy: true });

    expect(saveButton()).toBeDisabled();
  });

  it('shows the error under the New type field and links it to the field', async () => {
    const { user } = renderPicker({ error: 'Type is required' });
    await user.selectOptions(select(), 'New type…');

    expect(screen.getByText('Type is required')).toBeInTheDocument();
    expect(screen.getByLabelText('New type')).toHaveAttribute('aria-invalid', 'true');
  });

  it('does not save when Enter is pressed in the New type field', async () => {
    const { onSave, user } = renderPicker();

    await user.selectOptions(select(), 'New type…');
    await user.type(screen.getByLabelText('New type'), 'Frozen meals{Enter}');

    expect(onSave).not.toHaveBeenCalled();
  });
});
