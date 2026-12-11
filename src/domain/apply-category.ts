// The commands that set or empty a product's type ("category"): set_category and clear_category.
// Neither touches `verified_at`: that date means a person confirmed the product's details, and
// a type filled in by Claude (or cleared so Claude can try again) is not that.
//
// The type is stored as the command gives it (the schema has already trimmed it). Spelling is
// matched to the household's existing types by the callers, never here, so a replay does not
// depend on which types existed when it started.

import { RuleError } from './apply-helpers';
import type { Command } from './commands';
import type { PantryState, ProductRecord } from './records';

function mapProducts(
  state: PantryState,
  change: (product: ProductRecord) => ProductRecord,
): PantryState {
  return { ...state, products: state.products.map(change) };
}

export function applySetCategory(
  state: PantryState,
  command: Extract<Command, { action: 'set_category' }>,
): PantryState {
  const target = state.products.find((product) => product.product_id === command.productId);
  if (!target) throw new RuleError('unknown_product', `There is no product ${command.productId}`);

  // Claude may be answering after a person already chose, so a person's type always wins.
  if (command.source === 'derived_estimate' && target.category_source === 'household_action') {
    throw new RuleError(
      'category_set_by_person',
      `Product ${command.productId} already has a type chosen by a person`,
    );
  }

  return mapProducts(state, (product) =>
    product.product_id === command.productId
      ? { ...product, category: command.category, category_source: command.source }
      : product,
  );
}

export function applyClearCategory(
  state: PantryState,
  command: Extract<Command, { action: 'clear_category' }>,
): PantryState {
  const { target } = command;

  if ('productId' in target) {
    if (!state.products.some((product) => product.product_id === target.productId)) {
      throw new RuleError('unknown_product', `There is no product ${target.productId}`);
    }
    return mapProducts(state, (product) =>
      product.product_id === target.productId
        ? { ...product, category: '', category_source: '' }
        : product,
    );
  }

  // "Sort everything again" only clears what Claude chose; it is not an error when that is nothing.
  return mapProducts(state, (product) =>
    product.category_source === 'derived_estimate'
      ? { ...product, category: '', category_source: '' }
      : product,
  );
}
