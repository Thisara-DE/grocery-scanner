import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { RuleError, applyCommand, replay, type RuleCode } from './apply';
import type { Command } from './commands';
import { emptyState, type OperationRecord, type PantryState } from './records';
import {
  CHICKPEAS_BARCODE,
  NOW,
  addCommand,
  attachScanCommand,
  bestBefore,
  clearCategoryCommand,
  deepFreeze,
  mov,
  noteScanCommand,
  prd,
  recountCommand,
  run,
  setCategoryCommand,
  stk,
  undoCommand,
  updateProductCommand,
  consumeCommand,
  uuid,
} from './test-helpers';

/** Runs `action`, expecting a RuleError, and returns its code. */
function ruleCodeOf(action: () => unknown): RuleCode {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(RuleError);
    return (error as RuleError).code;
  }
  throw new Error('Expected a RuleError, but nothing was thrown');
}

/** Asserts that applying `command` fails with `code` and leaves `state` exactly as it was. */
function expectRuleError(state: PantryState, command: Command, code: RuleCode): void {
  const before = structuredClone(state);
  expect(ruleCodeOf(() => applyCommand(state, command, NOW))).toBe(code);
  expect(state).toEqual(before);
}

describe('add: products', () => {
  it('creates a product from the new-product details', () => {
    const state = run(
      addCommand(1, {
        product: {
          newProduct: {
            name: 'Cannellini beans',
            brand: 'Acme',
            variant: 'Low salt',
            category: 'Beans',
            foodForm: 'canned',
            netQuantity: 400,
            netUnit: 'g',
            drainedQuantity: 240,
            drainedUnit: 'g',
            unitsPerPack: 1,
            barcode: CHICKPEAS_BARCODE,
            sourceType: 'product_database',
            sourceRef: 'db-1',
          },
        },
      }),
    );

    expect(state.products).toEqual([
      {
        product_id: prd(1),
        gtin14: '00036000291452',
        original_barcode: CHICKPEAS_BARCODE,
        barcode_scope: 'global',
        name: 'Cannellini beans',
        brand: 'Acme',
        variant: 'Low salt',
        category: 'Beans',
        category_source: 'household_action',
        ingredient_key: '',
        food_form: 'canned',
        net_quantity: 400,
        net_unit: 'g',
        drained_quantity: 240,
        drained_unit: 'g',
        units_per_pack: 1,
        ingredients_text: '',
        allergens: '',
        nutrition_json: '',
        storage_instructions: '',
        source_type: 'product_database',
        source_ref: 'db-1',
        verified_at: NOW,
      },
    ]);
  });

  it('leaves unknown details empty and defaults the source to a manual label', () => {
    const state = run(addCommand(1, { product: { newProduct: { name: 'Rice' } } }));

    expect(state.products[0]).toMatchObject({
      gtin14: '',
      original_barcode: '',
      barcode_scope: '',
      brand: '',
      net_quantity: null,
      net_unit: '',
      units_per_pack: null,
      source_type: 'manual_label',
      source_ref: '',
    });
  });

  it('keeps the barcode exactly as given, and records an unrecognised code with its scope', () => {
    const state = run(
      addCommand(1, { product: { newProduct: { name: 'Mystery', barcode: 'ABC-123\n' } } }),
    );

    expect(state.products[0]).toMatchObject({
      original_barcode: 'ABC-123\n',
      gtin14: '',
      barcode_scope: 'unknown',
    });
  });

  it('reuses the product when the barcode has the same GTIN-14, and does not change it', () => {
    const state = run(
      addCommand(1),
      // The same product as an EAN-13 with a leading zero, and different typed details.
      addCommand(2, {
        product: { newProduct: { name: 'Other name', barcode: '0036000291452' } },
        location: 'Cellar',
      }),
    );

    expect(state.products).toHaveLength(1);
    expect(state.products[0]?.name).toBe('Chickpeas');
    expect(state.stock.map((row) => row.product_id)).toEqual([prd(1), prd(1)]);
  });

  it('never reuses a product for a store-specific code, even when the digits match', () => {
    const restricted = '2000000000008';
    const state = run(
      addCommand(1, { product: { newProduct: { name: 'Deli ham', barcode: restricted } } }),
      addCommand(2, { product: { newProduct: { name: 'Deli ham', barcode: restricted } } }),
    );

    expect(state.products.map((product) => product.barcode_scope)).toEqual([
      'restricted',
      'restricted',
    ]);
    expect(state.products).toHaveLength(2);
  });

  it('never reuses a product for an unknown code or for no barcode', () => {
    const state = run(
      addCommand(1, { product: { newProduct: { name: 'A', barcode: 'ABC' } } }),
      addCommand(2, { product: { newProduct: { name: 'A', barcode: 'ABC' } } }),
      addCommand(3, { product: { newProduct: { name: 'A' } } }),
      addCommand(4, { product: { newProduct: { name: 'A' } } }),
    );

    expect(state.products).toHaveLength(4);
  });

  it('adds stock to an existing product chosen by id', () => {
    const state = run(
      addCommand(1),
      addCommand(2, { product: { productId: prd(1) }, location: 'Cellar' }),
    );

    expect(state.products).toHaveLength(1);
    expect(state.stock[1]).toMatchObject({ product_id: prd(1), location: 'Cellar' });
  });

  it('rejects an unknown product id', () => {
    expectRuleError(
      emptyState(),
      addCommand(1, { product: { productId: 'prd_missing' } }),
      'unknown_product',
    );
  });
});

describe('add: stock, dates, scans and movements', () => {
  it('writes the stock row, its dates, a movement and the operation', () => {
    const command = addCommand(1, {
      location: 'Pantry',
      manufacturerLot: 'A1',
      purchaseDate: '2026-12-01',
      retailer: 'Corner shop',
      dates: [
        {
          ...bestBefore('2027-06', 'month'),
          rawLabelText: 'BB 06/27',
        },
        {
          dateKind: 'use_by_or_expiry',
          precision: 'day',
          normalizedDate: '2027-06-30',
          rawEncodedValue: '270630',
          sourceType: 'barcode',
        },
      ],
    });
    const state = run(command);

    expect(state.stock).toEqual([
      {
        stock_id: stk(1),
        product_id: prd(1),
        manufacturer_lot: 'A1',
        serial: '',
        location: 'Pantry',
        purchase_date: '2026-12-01',
        retailer: 'Corner shop',
        purchase_price: null,
        currency: '',
        package_count: 2,
        condition: 'not_recorded',
        stock_state: 'in_stock',
        last_counted_at: '',
        created_at: NOW,
      },
    ]);
    expect(state.dates).toEqual([
      {
        date_id: `dat_${uuid(1)}_1`,
        stock_id: stk(1),
        date_kind: 'best_before',
        raw_label_text: 'BB 06/27',
        raw_encoded_value: '',
        normalized_date: '2027-06',
        precision: 'month',
        source_type: 'manual_label',
        source_ref: '',
        verification_state: 'household_confirmed',
        recorded_at: NOW,
      },
      {
        date_id: `dat_${uuid(1)}_2`,
        stock_id: stk(1),
        date_kind: 'use_by_or_expiry',
        raw_label_text: '',
        raw_encoded_value: '270630',
        normalized_date: '2027-06-30',
        precision: 'day',
        source_type: 'barcode',
        source_ref: '',
        verification_state: 'household_confirmed',
        recorded_at: NOW,
      },
    ]);
    expect(state.movements).toEqual([
      {
        movement_id: mov(1),
        operation_id: uuid(1),
        stock_id: stk(1),
        action: 'add_purchase',
        quantity_delta: 2,
        occurred_at: NOW,
        reason: '',
        reverses_movement_id: '',
      },
    ]);
    expect(state.operations).toEqual([
      {
        operation_id: uuid(1),
        action: 'add',
        occurred_at: NOW,
        payload_json: JSON.stringify(command),
      },
    ]);
    expect(state.attributes).toEqual([]);
  });

  it('records an initial count with its own action and sets last_counted_at', () => {
    const state = run(addCommand(1, { mode: 'initial_count' }));

    expect(state.movements[0]?.action).toBe('add_initial_count');
    expect(state.stock[0]?.last_counted_at).toBe(NOW);
  });

  it('does not set last_counted_at for a purchase', () => {
    expect(run(addCommand(1)).stock[0]?.last_counted_at).toBe('');
  });

  it('stores each scan literally with its parsed result', () => {
    const gs1 = '0100036000291452\x1d17270630';
    const state = run(addCommand(1, { scans: [CHICKPEAS_BARCODE + '\r\n', gs1, 'not a code'] }));

    expect(state.scans).toHaveLength(3);
    expect(state.scans[0]).toEqual({
      scan_id: `scn_${uuid(1)}_1`,
      operation_id: uuid(1),
      stock_id: stk(1),
      captured_at: NOW,
      raw_received_text: CHICKPEAS_BARCODE + '\r\n',
      detected_syntax: 'upc_a',
      parsed_ai_json: JSON.stringify({ elements: [], lot: null, serial: null, dates: [] }),
      parse_status: 'parsed',
      device_profile: '',
    });
    expect(state.scans[1]).toMatchObject({
      scan_id: `scn_${uuid(1)}_2`,
      raw_received_text: gs1,
      detected_syntax: 'gs1_element_string',
      parse_status: 'parsed',
    });
    const parsed = JSON.parse(state.scans[1]?.parsed_ai_json ?? '{}') as {
      elements: { ai: string }[];
      dates: { normalized_date: string }[];
    };
    expect(parsed.elements.map((element) => element.ai)).toEqual(['01', '17']);
    expect(parsed.dates[0]?.normalized_date).toBe('2027-06-30');
    expect(state.scans[2]).toMatchObject({
      scan_id: `scn_${uuid(1)}_3`,
      raw_received_text: 'not a code',
      detected_syntax: 'unknown',
      parse_status: 'unparsed',
    });
  });

  it('places a scan date in its century using the operation time, not the machine clock', () => {
    // Two-digit years are placed relative to a reference year, so the same text can mean 1990 or
    // 2090. The answer must follow occurredAt, so that replaying the journal never changes it.
    const scan = '0100036000291452\x1d17900630';
    const early = applyCommand(
      emptyState(),
      addCommand(1, { scans: [scan] }),
      '2026-12-08T09:00:00Z',
    );
    const late = applyCommand(
      emptyState(),
      addCommand(1, { scans: [scan] }),
      '2060-01-01T00:00:00Z',
    );

    const dateOf = (state: PantryState) =>
      (
        JSON.parse(state.scans[0]?.parsed_ai_json ?? '{}') as {
          dates: { normalized_date: string }[];
        }
      ).dates[0]?.normalized_date;
    expect(dateOf(early)).toBe('1990-06-30');
    expect(dateOf(late)).toBe('2090-06-30');
  });
});

describe('add: joining stock', () => {
  const june = [bestBefore('2027-06', 'month')];
  const march = [bestBefore('2028-03', 'month')];

  it('keeps different dates in separate stock rows (the spec example)', () => {
    const state = run(
      addCommand(1, { quantity: 2, dates: june }),
      addCommand(2, { quantity: 3, dates: march }),
    );

    expect(state.products).toHaveLength(1);
    expect(state.stock.map((row) => row.package_count)).toEqual([2, 3]);
  });

  it('joins an identical add to the first row without duplicating its dates', () => {
    const state = run(
      addCommand(1, { quantity: 2, dates: june }),
      addCommand(2, { quantity: 3, dates: march }),
      addCommand(3, { quantity: 2, dates: june, scans: [CHICKPEAS_BARCODE] }),
    );

    expect(state.stock).toHaveLength(2);
    expect(state.stock[0]?.package_count).toBe(4);
    expect(state.dates).toHaveLength(2);
    expect(state.movements[2]).toMatchObject({ stock_id: stk(1), quantity_delta: 2 });
    // The scan is still kept, on the stock the add joined.
    expect(state.scans).toHaveLength(1);
    expect(state.scans[0]).toMatchObject({ stock_id: stk(1), operation_id: uuid(3) });
  });

  it('joins no matter the order the dates were entered in', () => {
    const second = bestBefore('2027-09-15', 'day');
    const state = run(
      addCommand(1, { dates: [...june, second] }),
      addCommand(2, { dates: [second, ...june] }),
    );

    expect(state.stock).toHaveLength(1);
    expect(state.stock[0]?.package_count).toBe(4);
  });

  it('keeps the same dates in separate rows when the lots differ', () => {
    const state = run(
      addCommand(1, { dates: june, manufacturerLot: 'A1' }),
      addCommand(2, { dates: june, manufacturerLot: 'B2' }),
    );

    expect(state.stock).toHaveLength(2);
  });

  it('keeps lot "" and lot "A1" apart', () => {
    const state = run(addCommand(1, { manufacturerLot: 'A1' }), addCommand(2));

    expect(state.stock).toHaveLength(2);
  });

  it('keeps rows apart when location, purchase date or retailer differ', () => {
    const state = run(
      addCommand(1),
      addCommand(2, { location: 'Cellar' }),
      addCommand(3, { purchaseDate: '2026-12-01' }),
      addCommand(4, { retailer: 'Corner shop' }),
    );

    expect(state.stock).toHaveLength(4);
  });

  it('keeps a different kind or precision of date apart', () => {
    const state = run(
      addCommand(1, { dates: [bestBefore('2027-06-30', 'day')] }),
      addCommand(2, { dates: [bestBefore('2027-06', 'month')] }),
      addCommand(3, {
        dates: [{ ...bestBefore('2027-06-30', 'day'), dateKind: 'use_by' }],
      }),
    );

    expect(state.stock).toHaveLength(3);
  });

  it('joins a different product only to its own stock', () => {
    const state = run(
      addCommand(1),
      addCommand(2, { product: { newProduct: { name: 'Lentils', barcode: '4006381333931' } } }),
    );

    expect(state.stock).toHaveLength(2);
  });

  it('never joins an item with a serial number', () => {
    const state = run(
      addCommand(1, { quantity: 1, serial: 'S1' }),
      addCommand(2, { quantity: 1, serial: 'S1' }),
      // Nor does a plain add join a serial row.
      addCommand(3, { quantity: 1 }),
    );

    expect(state.stock).toHaveLength(3);
    expect(state.stock[0]?.serial).toBe('S1');
  });

  it('refills a depleted row it joins and marks it in stock again', () => {
    const state = run(addCommand(1), consumeCommand(2, stk(1), 2), addCommand(3, { quantity: 4 }));

    expect(state.stock).toHaveLength(1);
    expect(state.stock[0]).toMatchObject({ package_count: 4, stock_state: 'in_stock' });
  });

  it('sets last_counted_at when an initial count joins a row', () => {
    const state = applyCommand(
      run(addCommand(1)),
      addCommand(2, { mode: 'initial_count' }),
      '2026-12-09T10:00:00.000Z',
    );

    expect(state.stock[0]?.last_counted_at).toBe('2026-12-09T10:00:00.000Z');
  });
});

describe('use', () => {
  it('takes stock down and maps each reason to its movement action', () => {
    const base = run(addCommand(1, { quantity: 9 }));
    const actions = [
      ['used', 'use'],
      ['discarded', 'discard'],
      ['donated', 'donate'],
    ] as const;

    for (const [reason, action] of actions) {
      const state = applyCommand(base, consumeCommand(2, stk(1), 3, reason), NOW);
      expect(state.stock[0]?.package_count).toBe(6);
      expect(state.movements[1]).toEqual({
        movement_id: mov(2),
        operation_id: uuid(2),
        stock_id: stk(1),
        action,
        quantity_delta: -3,
        occurred_at: NOW,
        reason,
        reverses_movement_id: '',
      });
    }
  });

  it('marks the stock depleted at zero', () => {
    const state = run(addCommand(1), consumeCommand(2, stk(1), 2));

    expect(state.stock[0]).toMatchObject({ package_count: 0, stock_state: 'depleted' });
  });

  it('rejects using more than is there and leaves the state unchanged', () => {
    expectRuleError(run(addCommand(1)), consumeCommand(2, stk(1), 3), 'insufficient_stock');
  });

  it('rejects an unknown stock row', () => {
    expectRuleError(run(addCommand(1)), consumeCommand(2, 'stk_missing', 1), 'unknown_stock');
  });
});

describe('use with a scan', () => {
  const scan = { raw: CHICKPEAS_BARCODE, profile: 'camera_builtin' };

  it('writes the movement and one scan row', () => {
    const state = run(addCommand(1), consumeCommand(2, stk(1), 1, 'used', { scan }));

    expect(state.stock[0]?.package_count).toBe(1);
    expect(state.movements).toHaveLength(2);
    expect(state.scans).toEqual([
      {
        scan_id: `scn_${uuid(2)}_1`,
        operation_id: uuid(2),
        stock_id: stk(1),
        captured_at: NOW,
        raw_received_text: CHICKPEAS_BARCODE,
        detected_syntax: expect.any(String) as string,
        parsed_ai_json: expect.any(String) as string,
        parse_status: expect.any(String) as string,
        device_profile: 'camera_builtin',
      },
    ]);
  });

  it('keeps the scan text exactly as sent', () => {
    const raw = `${CHICKPEAS_BARCODE}\r`;
    const state = run(
      addCommand(1),
      consumeCommand(2, stk(1), 1, 'used', { scan: { raw, profile: 'keyboard' } }),
    );

    expect(state.scans[0]?.raw_received_text).toBe(raw);
    expect(state.scans[0]?.device_profile).toBe('keyboard');
  });

  it('writes no scan row without a scan', () => {
    const state = run(addCommand(1), consumeCommand(2, stk(1), 1));

    expect(state.scans).toEqual([]);
  });

  it('writes no scan row when the use is refused', () => {
    expectRuleError(
      run(addCommand(1)),
      consumeCommand(2, stk(1), 3, 'used', { scan }),
      'insufficient_stock',
    );
  });

  it('puts the package back when undone and keeps the scan row', () => {
    const state = run(
      addCommand(1),
      consumeCommand(2, stk(1), 1, 'used', { scan }),
      undoCommand(3, 2),
    );

    expect(state.stock[0]?.package_count).toBe(2);
    expect(state.scans).toHaveLength(1);
    expect(state.scans[0]?.operation_id).toBe(uuid(2));
  });
});

describe('add with scanProfile', () => {
  it('labels every scan row with the profile', () => {
    const state = run(
      addCommand(1, {
        scans: [CHICKPEAS_BARCODE, '0100036000291452'],
        scanProfile: 'camera_library',
      }),
    );

    expect(state.scans.map((row) => row.device_profile)).toEqual([
      'camera_library',
      'camera_library',
    ]);
  });

  it('leaves device_profile empty without it', () => {
    const state = run(addCommand(1, { scans: [CHICKPEAS_BARCODE] }));

    expect(state.scans[0]?.device_profile).toBe('');
  });
});

describe('note_scan', () => {
  it('writes one scan row with no stock and no movement, and changes no stock', () => {
    const before = run(addCommand(1));
    const state = applyCommand(before, noteScanCommand(2, '028000033170', 'camera_library'), NOW);

    expect(state.scans).toEqual([
      {
        scan_id: `scn_${uuid(2)}_1`,
        operation_id: uuid(2),
        stock_id: '',
        captured_at: NOW,
        raw_received_text: '028000033170',
        detected_syntax: expect.any(String) as string,
        parsed_ai_json: expect.any(String) as string,
        parse_status: expect.any(String) as string,
        device_profile: 'camera_library',
      },
    ]);
    expect(state.movements).toEqual(before.movements);
    expect(state.stock).toEqual(before.stock);
    expect(state.products).toEqual(before.products);
    expect(state.operations.map((operation) => operation.action)).toEqual(['add', 'note_scan']);
  });

  it('cannot be undone', () => {
    expectRuleError(
      run(addCommand(1), noteScanCommand(2, '028000033170')),
      undoCommand(3, 2),
      'not_undoable',
    );
  });

  it('replays from the journal', () => {
    const state = run(noteScanCommand(1, '028000033170'));

    expect(replay(state.operations)).toEqual(state);
  });
});

describe('recount', () => {
  it('writes the difference as a movement and sets last_counted_at', () => {
    const state = applyCommand(
      run(addCommand(1, { quantity: 5 })),
      recountCommand(2, stk(1), 3),
      '2026-12-09T10:00:00.000Z',
    );

    expect(state.stock[0]).toMatchObject({
      package_count: 3,
      last_counted_at: '2026-12-09T10:00:00.000Z',
    });
    expect(state.movements[1]).toEqual({
      movement_id: mov(2),
      operation_id: uuid(2),
      stock_id: stk(1),
      action: 'recount',
      quantity_delta: -2,
      occurred_at: '2026-12-09T10:00:00.000Z',
      reason: 'recount',
      reverses_movement_id: '',
    });
  });

  it('can count more than before', () => {
    const state = run(addCommand(1, { quantity: 2 }), recountCommand(2, stk(1), 7));

    expect(state.stock[0]?.package_count).toBe(7);
    expect(state.movements[1]?.quantity_delta).toBe(5);
  });

  it('still writes a zero movement when the count is unchanged', () => {
    const state = run(addCommand(1, { quantity: 2 }), recountCommand(2, stk(1), 2));

    expect(state.movements[1]?.quantity_delta).toBe(0);
    expect(state.stock[0]?.last_counted_at).toBe(NOW);
  });

  it('counting zero depletes the stock, and a later count brings it back', () => {
    const empty = run(addCommand(1), recountCommand(2, stk(1), 0));
    expect(empty.stock[0]).toMatchObject({ package_count: 0, stock_state: 'depleted' });

    const refilled = applyCommand(empty, recountCommand(3, stk(1), 1), NOW);
    expect(refilled.stock[0]).toMatchObject({ package_count: 1, stock_state: 'in_stock' });
  });

  it('rejects an unknown stock row', () => {
    expectRuleError(emptyState(), recountCommand(1, 'stk_missing', 1), 'unknown_stock');
  });
});

describe('undo', () => {
  it('restores the count after a use, with one reversing movement', () => {
    const state = run(addCommand(1), consumeCommand(2, stk(1), 2), undoCommand(3, 2));

    expect(state.stock[0]).toMatchObject({ package_count: 2, stock_state: 'in_stock' });
    expect(state.movements[2]).toEqual({
      movement_id: mov(3),
      operation_id: uuid(3),
      stock_id: stk(1),
      action: 'undo',
      quantity_delta: 2,
      occurred_at: NOW,
      reason: 'undo',
      reverses_movement_id: mov(2),
    });
    expect(state.movements).toHaveLength(3);
  });

  it('can undo an add that has not been used, which depletes the row', () => {
    const state = run(addCommand(1, { quantity: 4 }), undoCommand(2, 1));

    expect(state.stock[0]).toMatchObject({ package_count: 0, stock_state: 'depleted' });
    expect(state.movements[1]?.quantity_delta).toBe(-4);
  });

  it('can undo a recount in either direction', () => {
    const state = run(
      addCommand(1, { quantity: 5 }),
      recountCommand(2, stk(1), 3),
      undoCommand(3, 2),
    );

    expect(state.stock[0]?.package_count).toBe(5);
  });

  describe('last_counted_at', () => {
    const T1 = '2026-12-01T09:00:00.000Z';
    const T2 = '2026-12-02T09:00:00.000Z';
    const T3 = '2026-12-03T09:00:00.000Z';
    const T4 = '2026-12-04T09:00:00.000Z';

    /** Applies each command at its own time, so the timestamps can be told apart. */
    function runAt(...steps: [Command, string][]): PantryState {
      return steps.reduce((state, [command, at]) => applyCommand(state, command, at), emptyState());
    }

    it('goes back to the initial count when the recount after it is undone', () => {
      const state = runAt(
        [addCommand(1, { quantity: 5, mode: 'initial_count' }), T1],
        [recountCommand(2, stk(1), 3), T2],
        [undoCommand(3, 2), T3],
      );

      expect(state.stock[0]?.last_counted_at).toBe(T1);
    });

    it('is empty again when the only count is undone', () => {
      const state = runAt(
        [addCommand(1, { quantity: 5 }), T1],
        [recountCommand(2, stk(1), 3), T2],
        [undoCommand(3, 2), T3],
      );

      expect(state.stock[0]?.last_counted_at).toBe('');
    });

    it('keeps a later count when an earlier one is undone', () => {
      const state = runAt(
        [addCommand(1, { quantity: 5 }), T1],
        [recountCommand(2, stk(1), 4), T2],
        [recountCommand(3, stk(1), 3), T3],
        [undoCommand(4, 2), T4],
      );

      expect(state.stock[0]?.last_counted_at).toBe(T3);
    });

    it('is untouched when a use is undone', () => {
      const state = runAt(
        [addCommand(1, { quantity: 5 }), T1],
        [recountCommand(2, stk(1), 4), T2],
        [consumeCommand(3, stk(1), 1), T3],
        [undoCommand(4, 3), T4],
      );

      expect(state.stock[0]?.last_counted_at).toBe(T2);
    });

    it('ignores a count that was itself undone earlier', () => {
      const state = runAt(
        [addCommand(1, { quantity: 5, mode: 'initial_count' }), T1],
        [recountCommand(2, stk(1), 4), T2],
        [undoCommand(3, 2), T3],
        [recountCommand(4, stk(1), 2), T3],
        [undoCommand(5, 4), T4],
      );

      expect(state.stock[0]?.last_counted_at).toBe(T1);
    });
  });

  it('undoes only the stock that the target changed', () => {
    const state = run(
      addCommand(1, { quantity: 2 }),
      addCommand(2, { quantity: 3, location: 'Cellar' }),
      undoCommand(3, 2),
    );

    expect(state.stock.map((row) => row.package_count)).toEqual([2, 0]);
  });

  it('rejects a second undo of the same operation', () => {
    const state = run(addCommand(1), consumeCommand(2, stk(1), 1), undoCommand(3, 2));

    expectRuleError(state, undoCommand(4, 2), 'already_undone');
  });

  it('rejects undoing an add when a can of it has since been used', () => {
    const state = run(addCommand(1, { quantity: 2 }), consumeCommand(2, stk(1), 1));

    expectRuleError(state, undoCommand(3, 1), 'undo_would_go_negative');
  });

  it('rejects undoing an undo', () => {
    const state = run(addCommand(1), consumeCommand(2, stk(1), 1), undoCommand(3, 2));

    expectRuleError(state, undoCommand(4, 3), 'not_undoable');
  });

  it('rejects undoing a scan attachment or a product update', () => {
    const state = run(
      addCommand(1),
      attachScanCommand(2, stk(1), CHICKPEAS_BARCODE),
      updateProductCommand(3, prd(1), { brand: 'Acme' }),
    );

    expectRuleError(state, undoCommand(4, 2), 'not_undoable');
    expectRuleError(state, undoCommand(4, 3), 'not_undoable');
  });

  it('rejects an operation that does not exist', () => {
    expectRuleError(run(addCommand(1)), undoCommand(2, 99), 'unknown_operation');
  });
});

describe('attach_scan', () => {
  it('records the scan on the stock and writes no movement', () => {
    const state = run(addCommand(1), attachScanCommand(2, stk(1), '0100036000291452'));

    expect(state.scans).toEqual([
      {
        scan_id: `scn_${uuid(2)}_1`,
        operation_id: uuid(2),
        stock_id: stk(1),
        captured_at: NOW,
        raw_received_text: '0100036000291452',
        detected_syntax: 'gs1_element_string',
        parsed_ai_json: expect.any(String) as string,
        parse_status: 'parsed',
        device_profile: '',
      },
    ]);
    expect(state.movements).toHaveLength(1);
    expect(state.operations.map((operation) => operation.action)).toEqual(['add', 'attach_scan']);
  });

  it('rejects an unknown stock row', () => {
    expectRuleError(
      emptyState(),
      attachScanCommand(1, 'stk_missing', CHICKPEAS_BARCODE),
      'unknown_stock',
    );
  });
});

describe('update_product', () => {
  it('overwrites only the given fields and re-verifies the product', () => {
    const before = run(addCommand(1));
    const state = applyCommand(
      before,
      updateProductCommand(2, prd(1), {
        brand: 'Acme',
        foodForm: 'canned',
        netQuantity: 400,
        netUnit: 'g',
        sourceType: 'product_database',
        sourceRef: 'db-9',
      }),
      '2026-12-09T10:00:00.000Z',
    );

    expect(state.products[0]).toEqual({
      ...before.products[0],
      brand: 'Acme',
      food_form: 'canned',
      net_quantity: 400,
      net_unit: 'g',
      source_type: 'product_database',
      source_ref: 'db-9',
      verified_at: '2026-12-09T10:00:00.000Z',
    });
    expect(state.operations.map((operation) => operation.action)).toEqual([
      'add',
      'update_product',
    ]);
    expect(state.movements).toHaveLength(1);
  });

  it('never changes the barcode fields', () => {
    const before = run(addCommand(1));
    const after = applyCommand(before, updateProductCommand(2, prd(1), { name: 'Chana' }), NOW);

    expect(after.products[0]).toMatchObject({
      name: 'Chana',
      original_barcode: CHICKPEAS_BARCODE,
      gtin14: '00036000291452',
      barcode_scope: 'global',
    });
  });

  it('update_product that changes the category marks it household_action', () => {
    const claudeSorted = run(
      addCommand(1),
      setCategoryCommand(2, prd(1), 'Canned beans', 'derived_estimate'),
    );

    const state = applyCommand(
      claudeSorted,
      updateProductCommand(3, prd(1), { category: 'Pulses' }),
      NOW,
    );

    expect(state.products[0]).toMatchObject({
      category: 'Pulses',
      category_source: 'household_action',
    });
  });

  it('update_product that leaves the category out keeps its source', () => {
    const claudeSorted = run(
      addCommand(1),
      setCategoryCommand(2, prd(1), 'Canned beans', 'derived_estimate'),
    );

    const state = applyCommand(
      claudeSorted,
      updateProductCommand(3, prd(1), { name: 'Chana' }),
      NOW,
    );

    expect(state.products[0]).toMatchObject({
      category: 'Canned beans',
      category_source: 'derived_estimate',
    });
  });

  it('rejects an unknown product', () => {
    expectRuleError(
      emptyState(),
      updateProductCommand(1, 'prd_missing', { name: 'X' }),
      'unknown_product',
    );
  });
});

describe('add: product type and ingredients', () => {
  it('a new product starts with no type and no category source', () => {
    const state = run(addCommand(1));

    expect(state.products[0]).toMatchObject({ category: '', category_source: '' });
  });

  it('a new product given a type records it as a household action', () => {
    const state = run(
      addCommand(1, { product: { newProduct: { name: 'Rice', category: 'Grains' } } }),
    );

    expect(state.products[0]).toMatchObject({
      category: 'Grains',
      category_source: 'household_action',
    });
  });

  it('an add saves the ingredients text it was given', () => {
    const state = run(
      addCommand(1, {
        product: { newProduct: { name: 'Chickpeas', ingredientsText: 'Chickpeas, water, salt' } },
      }),
    );

    expect(state.products[0]?.ingredients_text).toBe('Chickpeas, water, salt');
  });
});

describe('set_category', () => {
  const fresh = () => run(addCommand(1));

  it("Claude's set_category fills the type and marks it derived_estimate", () => {
    const state = applyCommand(
      fresh(),
      setCategoryCommand(2, prd(1), 'Canned beans', 'derived_estimate'),
      NOW,
    );

    expect(state.products[0]).toMatchObject({
      category: 'Canned beans',
      category_source: 'derived_estimate',
    });
    expect(state.operations.map((operation) => operation.action)).toEqual(['add', 'set_category']);
  });

  it("a person's set_category marks it household_action and replaces Claude's type", () => {
    const sorted = run(
      addCommand(1),
      setCategoryCommand(2, prd(1), 'Canned beans', 'derived_estimate'),
    );

    const state = applyCommand(
      sorted,
      setCategoryCommand(3, prd(1), 'Tinned pulses', 'household_action'),
      NOW,
    );

    expect(state.products[0]).toMatchObject({
      category: 'Tinned pulses',
      category_source: 'household_action',
    });
  });

  it("Claude's set_category on a person's type throws category_set_by_person and leaves the state untouched", () => {
    const chosen = deepFreeze(
      run(addCommand(1), setCategoryCommand(2, prd(1), 'Pulses', 'household_action')),
    );

    expectRuleError(
      chosen,
      setCategoryCommand(3, prd(1), 'Canned beans', 'derived_estimate'),
      'category_set_by_person',
    );
    expect(chosen.operations).toHaveLength(2);
  });

  it('set_category for an unknown product throws unknown_product', () => {
    expectRuleError(
      emptyState(),
      setCategoryCommand(1, 'prd_missing', 'Pulses', 'household_action'),
      'unknown_product',
    );
  });

  it('set_category and clear_category leave verified_at alone', () => {
    const before = run(addCommand(1));
    const later = '2026-12-09T10:00:00.000Z';

    const set = applyCommand(
      before,
      setCategoryCommand(2, prd(1), 'Pulses', 'derived_estimate'),
      later,
    );
    const cleared = applyCommand(set, clearCategoryCommand(3, { productId: prd(1) }), later);

    expect(set.products[0]?.verified_at).toBe(NOW);
    expect(cleared.products[0]?.verified_at).toBe(NOW);
  });
});

describe('clear_category', () => {
  // Two products Claude sorted, and one a person sorted.
  const sorted = () =>
    run(
      addCommand(1),
      addCommand(2, { product: { newProduct: { name: 'Rice' } } }),
      addCommand(3, { product: { newProduct: { name: 'Pasta' } } }),
      setCategoryCommand(4, prd(1), 'Canned beans', 'derived_estimate'),
      setCategoryCommand(5, prd(2), 'Grains', 'derived_estimate'),
      setCategoryCommand(6, prd(3), 'Noodles', 'household_action'),
    );

  it('clear_category for one product empties type and source, whoever set it', () => {
    const byClaude = applyCommand(sorted(), clearCategoryCommand(7, { productId: prd(1) }), NOW);
    const byPerson = applyCommand(sorted(), clearCategoryCommand(7, { productId: prd(3) }), NOW);

    expect(byClaude.products[0]).toMatchObject({ category: '', category_source: '' });
    expect(byPerson.products[2]).toMatchObject({ category: '', category_source: '' });
    // The other products are not touched.
    expect(byClaude.products[1]).toMatchObject({ category: 'Grains' });
  });

  it('clear_category for an unknown product throws unknown_product', () => {
    expectRuleError(
      sorted(),
      clearCategoryCommand(7, { productId: 'prd_missing' }),
      'unknown_product',
    );
  });

  it("clear_category for allSortedByClaude empties Claude's types and leaves a person's", () => {
    const state = applyCommand(sorted(), clearCategoryCommand(7, { allSortedByClaude: true }), NOW);

    expect(state.products.map((product) => [product.category, product.category_source])).toEqual([
      ['', ''],
      ['', ''],
      ['Noodles', 'household_action'],
    ]);
  });

  it('allSortedByClaude with no Claude type anywhere records the operation and changes no product', () => {
    const before = run(addCommand(1));
    const state = applyCommand(before, clearCategoryCommand(2, { allSortedByClaude: true }), NOW);

    expect(state.products).toEqual(before.products);
    expect(state.operations.map((operation) => operation.action)).toEqual([
      'add',
      'clear_category',
    ]);
  });
});

describe('category commands and undo', () => {
  it('a set_category or clear_category cannot be undone', () => {
    const state = run(
      addCommand(1),
      setCategoryCommand(2, prd(1), 'Pulses', 'household_action'),
      clearCategoryCommand(3, { productId: prd(1) }),
    );

    expectRuleError(state, undoCommand(4, 2), 'not_undoable');
    expectRuleError(state, undoCommand(4, 3), 'not_undoable');
  });
});

describe('purity', () => {
  it('does not change a frozen state or command, for every kind of command', () => {
    const start = deepFreeze(
      run(addCommand(1, { dates: [bestBefore('2027-06', 'month')] }), consumeCommand(2, stk(1), 1)),
    );
    const commands: Command[] = [
      addCommand(10, { dates: [bestBefore('2027-06', 'month')], scans: [CHICKPEAS_BARCODE] }),
      addCommand(11, { quantity: 3, dates: [bestBefore('2030-01', 'month')] }),
      consumeCommand(12, stk(1), 1),
      recountCommand(13, stk(1), 9),
      undoCommand(14, 2),
      attachScanCommand(15, stk(1), 'abc'),
      updateProductCommand(16, prd(1), { name: 'Renamed' }),
      setCategoryCommand(17, prd(1), 'Canned beans', 'derived_estimate'),
      clearCategoryCommand(18, { allSortedByClaude: true }),
    ];

    for (const command of commands) {
      deepFreeze(command);
      expect(() => applyCommand(start, command, NOW)).not.toThrow();
    }
  });

  it('returns a new state and leaves the old one as it was', () => {
    const before = run(addCommand(1));
    const snapshot = structuredClone(before);
    const after = applyCommand(before, consumeCommand(2, stk(1), 1), NOW);

    expect(after).not.toBe(before);
    expect(before).toEqual(snapshot);
  });
});

describe('replay', () => {
  const commands = [
    addCommand(1, {
      quantity: 2,
      dates: [bestBefore('2027-06', 'month')],
      scans: [CHICKPEAS_BARCODE],
    }),
    addCommand(2, { quantity: 3, dates: [bestBefore('2028-03', 'month')], mode: 'initial_count' }),
    addCommand(3, { quantity: 2, dates: [bestBefore('2027-06', 'month')] }),
    consumeCommand(4, stk(1), 1, 'donated'),
    recountCommand(5, stk(2), 2),
    undoCommand(6, 4),
    attachScanCommand(7, stk(2), '0100036000291452\x1d17270630'),
    updateProductCommand(8, prd(1), { brand: 'Acme' }),
  ];

  it('rebuilds exactly the state that was built step by step', () => {
    // Each step runs at its own time, because replay must use each row's occurred_at.
    let state = emptyState();
    commands.forEach((command, index) => {
      state = applyCommand(state, command, `2026-12-0${index + 1}T08:00:00.000Z`);
    });

    expect(replay(state.operations)).toEqual(state);
  });

  // A journal written before product types existed (main at d794988): its commands have no
  // ingredientsText, no set_category or clear_category, and no category_source. The file is the
  // output of that older code, so it is the shape a live journal on disk really has.
  it('replays a journal written before product types, leaving every product unsorted', () => {
    const journal = JSON.parse(
      readFileSync(new URL('./fixtures/pre-branch-journal.json', import.meta.url), 'utf8'),
    ) as OperationRecord[];
    expect(journal.map((operation) => operation.action)).toEqual(['add', 'use', 'recount']);
    for (const operation of journal) {
      expect(operation.payload_json).not.toContain('ingredientsText');
      expect(operation.payload_json).not.toContain('category');
    }

    const state = replay(journal);

    expect(state.products).toHaveLength(1);
    expect(state.products[0]).toMatchObject({
      name: 'Chickpeas',
      brand: 'Acme',
      category: '',
      category_source: '',
      ingredients_text: '',
    });
    // The use and the recount still do their work: 3 bought, 1 used, then 1 counted on the shelf.
    expect(state.stock).toHaveLength(1);
    expect(state.stock[0]).toMatchObject({
      package_count: 1,
      last_counted_at: '2026-11-20T09:15:00.000Z',
    });
    expect(state.movements.map((movement) => movement.action)).toEqual([
      'add_purchase',
      'use',
      'recount',
    ]);
    expect(state.operations).toEqual(journal);
  });

  it('returns an empty state for an empty journal', () => {
    expect(replay([])).toEqual(emptyState());
  });

  it('throws on a row whose payload is not valid JSON', () => {
    const operations = [
      { operation_id: uuid(1), action: 'add', occurred_at: NOW, payload_json: '{not json' },
    ];

    expect(() => replay(operations)).toThrow();
  });

  it('throws on a row whose payload is not a valid command', () => {
    const operations = [
      {
        operation_id: uuid(1),
        action: 'use',
        occurred_at: NOW,
        payload_json: JSON.stringify({ action: 'use', operationId: uuid(1) }),
      },
    ];

    expect(() => replay(operations)).toThrow();
  });

  it('throws when a row breaks a rule, instead of skipping it', () => {
    const state = run(addCommand(1), consumeCommand(2, stk(1), 1));
    // Drop the add: the use now refers to a stock row that never existed.
    const corrupt = state.operations.slice(1);

    expect(ruleCodeOf(() => replay(corrupt))).toBe('unknown_stock');
  });
});
