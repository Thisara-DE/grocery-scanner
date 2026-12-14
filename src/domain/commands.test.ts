import { describe, expect, it } from 'vitest';
import { CommandSchema, DateInputSchema, NewProductSchema, type Command } from './commands';

const OPERATION_ID = '3f2b8a52-6d1c-4f0e-9a57-0c1d2e3f4a5b';

// A command that is valid as it stands. Each rejection test changes one thing about it.
function validAdd(): Record<string, unknown> {
  return {
    action: 'add',
    operationId: OPERATION_ID,
    mode: 'purchase',
    product: { newProduct: { name: 'Chickpeas' } },
    quantity: 2,
    location: 'Pantry',
    dates: [],
    scans: [],
  };
}

function validDate(): Record<string, unknown> {
  return {
    dateKind: 'best_before',
    precision: 'day',
    normalizedDate: '2027-06-30',
    sourceType: 'manual_label',
  };
}

/** The plain-English messages of every problem found, so a test can check what a user would read. */
function messagesFor(input: unknown): string[] {
  const result = CommandSchema.safeParse(input);
  return result.success ? [] : result.error.issues.map((issue) => issue.message);
}

describe('add command', () => {
  it('accepts a valid add with only the required fields', () => {
    expect(CommandSchema.safeParse(validAdd()).success).toBe(true);
  });

  it('accepts a fully filled add and keeps every value', () => {
    const input = {
      ...validAdd(),
      mode: 'initial_count',
      product: { productId: 'p-123' },
      manufacturerLot: 'L2301',
      serial: 'SN-9',
      quantity: 1,
      purchaseDate: '2027-01-15',
      retailer: 'Corner Shop',
      dates: [
        { ...validDate(), rawLabelText: 'BB 30 JUN 27', rawEncodedValue: '270630' },
        { ...validDate(), dateKind: 'use_by', precision: 'month', normalizedDate: '2027-07' },
      ],
      scans: ['012345678905', '\x1d10ABC'],
    };
    expect(CommandSchema.parse(input)).toEqual(input);
  });

  it('accepts an existing product given by id', () => {
    expect(
      CommandSchema.safeParse({ ...validAdd(), product: { productId: 'p-123' } }).success,
    ).toBe(true);
  });

  it('is typed so that the action decides the fields', () => {
    const command: Command = CommandSchema.parse(validAdd());
    if (command.action === 'add') {
      expect(command.quantity).toBe(2);
    } else {
      expect.unreachable('expected an add command');
    }
  });

  describe('quantity', () => {
    it.each([0, 1.5, -1, 1000, '2', null])('rejects %j', (quantity) => {
      expect(messagesFor({ ...validAdd(), quantity })).toContain(
        'Quantity must be a whole number from 1 to 999',
      );
    });

    it.each([1, 999])('accepts %j', (quantity) => {
      expect(CommandSchema.safeParse({ ...validAdd(), quantity }).success).toBe(true);
    });

    it('says it is required when missing', () => {
      const { quantity, ...withoutQuantity } = validAdd();
      expect(quantity).toBeDefined();
      expect(messagesFor(withoutQuantity)).toContain(
        'Quantity must be a whole number from 1 to 999',
      );
    });
  });

  describe('location', () => {
    it.each(['', '   '])('rejects %j', (location) => {
      expect(messagesFor({ ...validAdd(), location })).toContain('Location is required');
    });

    it('rejects 61 characters and accepts 60', () => {
      expect(messagesFor({ ...validAdd(), location: 'x'.repeat(61) })).toContain(
        'Location must be 60 characters or fewer',
      );
      expect(CommandSchema.safeParse({ ...validAdd(), location: 'x'.repeat(60) }).success).toBe(
        true,
      );
    });

    it('trims before checking and before keeping the value', () => {
      const parsed = CommandSchema.parse({ ...validAdd(), location: `  ${'x'.repeat(60)}  ` });
      expect(parsed).toMatchObject({ location: 'x'.repeat(60) });
    });
  });

  describe('product', () => {
    it('rejects a product with neither key', () => {
      expect(CommandSchema.safeParse({ ...validAdd(), product: {} }).success).toBe(false);
    });

    it('rejects a product with both keys', () => {
      const product = { productId: 'p-123', newProduct: { name: 'Chickpeas' } };
      expect(CommandSchema.safeParse({ ...validAdd(), product }).success).toBe(false);
    });

    it('rejects a missing product with a plain message', () => {
      const { product, ...withoutProduct } = validAdd();
      expect(product).toBeDefined();
      expect(messagesFor(withoutProduct)).toContain(
        'Choose an existing product or enter a new one, not both',
      );
    });

    it('rejects a 121-character name', () => {
      const product = { newProduct: { name: 'x'.repeat(121) } };
      expect(CommandSchema.safeParse({ ...validAdd(), product }).success).toBe(false);
    });

    it('rejects an empty product id and a 81-character one', () => {
      for (const productId of ['', ' ', 'x'.repeat(81)]) {
        expect(CommandSchema.safeParse({ ...validAdd(), product: { productId } }).success).toBe(
          false,
        );
      }
    });
  });

  describe('optional text fields', () => {
    it.each([
      ['manufacturerLot', 40],
      ['serial', 40],
      ['retailer', 60],
    ])('%s accepts %i characters and rejects one more', (field, limit) => {
      // Quantity 1, because a serial number is only allowed with a quantity of 1.
      const fits = { ...validAdd(), quantity: 1, [field]: 'x'.repeat(limit) };
      const tooLong = { ...validAdd(), quantity: 1, [field]: 'x'.repeat(limit + 1) };
      expect(CommandSchema.safeParse(fits).success).toBe(true);
      expect(CommandSchema.safeParse(tooLong).success).toBe(false);
    });
  });

  describe('serial', () => {
    it('is rejected when the quantity is more than 1', () => {
      expect(messagesFor({ ...validAdd(), serial: 'SN-9', quantity: 2 })).toContain(
        'An item with a serial number must have a quantity of 1',
      );
    });

    it('is accepted when the quantity is 1', () => {
      expect(CommandSchema.safeParse({ ...validAdd(), serial: 'SN-9', quantity: 1 }).success).toBe(
        true,
      );
    });

    it('does not count a blank serial', () => {
      expect(CommandSchema.safeParse({ ...validAdd(), serial: '  ', quantity: 5 }).success).toBe(
        true,
      );
    });
  });

  describe('purchaseDate', () => {
    it('accepts a real day', () => {
      expect(CommandSchema.safeParse({ ...validAdd(), purchaseDate: '2028-02-29' }).success).toBe(
        true,
      );
    });

    it.each([
      '2027-02-30',
      '2027-13-01',
      '2027-06',
      '2027',
      '30/06/2027',
      '1989-12-31',
      '2101-01-01',
    ])('rejects %j', (purchaseDate) => {
      expect(CommandSchema.safeParse({ ...validAdd(), purchaseDate }).success).toBe(false);
    });
  });

  describe('operationId', () => {
    it.each(['not-a-uuid', '', 123])('rejects %j', (operationId) => {
      expect(messagesFor({ ...validAdd(), operationId })).toContain(
        'Operation id must be a valid UUID',
      );
    });
  });

  describe('strictness', () => {
    it('rejects an unknown key on the command', () => {
      expect(CommandSchema.safeParse({ ...validAdd(), colour: 'red' }).success).toBe(false);
    });

    it('rejects an unknown key inside newProduct', () => {
      const product = { newProduct: { name: 'Chickpeas', colour: 'red' } };
      expect(CommandSchema.safeParse({ ...validAdd(), product }).success).toBe(false);
    });

    it('rejects an unknown key inside a date', () => {
      const dates = [{ ...validDate(), colour: 'red' }];
      expect(CommandSchema.safeParse({ ...validAdd(), dates }).success).toBe(false);
    });

    it('rejects an unknown action', () => {
      expect(messagesFor({ ...validAdd(), action: 'explode' })).toContain('Unknown action');
    });
  });

  describe('scans', () => {
    it('rejects a 4,097-character scan and accepts 4,096', () => {
      expect(CommandSchema.safeParse({ ...validAdd(), scans: ['1'.repeat(4097)] }).success).toBe(
        false,
      );
      expect(CommandSchema.safeParse({ ...validAdd(), scans: ['1'.repeat(4096)] }).success).toBe(
        true,
      );
    });

    it('rejects an empty or blank scan', () => {
      expect(CommandSchema.safeParse({ ...validAdd(), scans: [''] }).success).toBe(false);
      expect(CommandSchema.safeParse({ ...validAdd(), scans: [' \r\n'] }).success).toBe(false);
    });

    it('stores a scan exactly as received, without trimming it', () => {
      const parsed = CommandSchema.parse({ ...validAdd(), scans: ['012345678905\r'] });
      expect(parsed).toMatchObject({ scans: ['012345678905\r'] });
    });

    it('allows 4 scans and rejects 5', () => {
      expect(CommandSchema.safeParse({ ...validAdd(), scans: ['1', '2', '3', '4'] }).success).toBe(
        true,
      );
      expect(
        CommandSchema.safeParse({ ...validAdd(), scans: ['1', '2', '3', '4', '5'] }).success,
      ).toBe(false);
    });
  });

  describe('dates', () => {
    it('allows 6 dates and rejects 7', () => {
      expect(
        CommandSchema.safeParse({ ...validAdd(), dates: Array(6).fill(validDate()) }).success,
      ).toBe(true);
      expect(
        CommandSchema.safeParse({ ...validAdd(), dates: Array(7).fill(validDate()) }).success,
      ).toBe(false);
    });

    it('reports a bad date on the date it belongs to', () => {
      const dates = [validDate(), { ...validDate(), normalizedDate: '2027-02-30' }];
      const result = CommandSchema.safeParse({ ...validAdd(), dates });
      expect(result.success).toBe(false);
      expect(result.error?.issues[0]?.path).toEqual(['dates', 1, 'normalizedDate']);
    });
  });
});

describe('DateInputSchema', () => {
  it('accepts each precision with a matching date', () => {
    for (const [precision, normalizedDate] of [
      ['day', '2027-06-30'],
      ['month', '2027-06'],
      ['year', '2027'],
    ]) {
      expect(DateInputSchema.safeParse({ ...validDate(), precision, normalizedDate }).success).toBe(
        true,
      );
    }
  });

  it('rejects a month-shaped date when the precision is day', () => {
    const result = DateInputSchema.safeParse({ ...validDate(), normalizedDate: '2027-06' });
    expect(result.error?.issues[0]?.message).toBe('For a day date, write it like 2027-06-30');
  });

  it('rejects a day-shaped date when the precision is month or year', () => {
    for (const precision of ['month', 'year']) {
      const result = DateInputSchema.safeParse({ ...validDate(), precision });
      expect(result.success).toBe(false);
    }
  });

  it('rejects dates that are not on the calendar', () => {
    const cases = [
      ['day', '2027-02-30'],
      ['day', '2027-04-31'],
      ['day', '2027-02-29'],
      ['day', '2100-02-29'], // 2100 is not a leap year
      ['day', '2027-00-10'],
      ['day', '2027-06-00'],
      ['month', '2027-13'],
      ['month', '2027-00'],
    ];
    for (const [precision, normalizedDate] of cases) {
      const result = DateInputSchema.safeParse({ ...validDate(), precision, normalizedDate });
      expect(result.success, `${precision} ${normalizedDate}`).toBe(false);
    }
  });

  it('accepts real leap days', () => {
    expect(
      DateInputSchema.safeParse({ ...validDate(), normalizedDate: '2028-02-29' }).success,
    ).toBe(true);
    expect(
      DateInputSchema.safeParse({ ...validDate(), normalizedDate: '2000-02-29' }).success,
    ).toBe(true);
  });

  it('accepts the years 1990 and 2100 and rejects the years around them', () => {
    const withYear = (precision: string, normalizedDate: string) =>
      DateInputSchema.safeParse({ ...validDate(), precision, normalizedDate }).success;
    expect(withYear('year', '1990')).toBe(true);
    expect(withYear('year', '2100')).toBe(true);
    expect(withYear('year', '1989')).toBe(false);
    expect(withYear('year', '2101')).toBe(false);
    expect(withYear('month', '1989-12')).toBe(false);
    expect(withYear('month', '2101-01')).toBe(false);
    expect(withYear('day', '1990-01-01')).toBe(true);
    expect(withYear('day', '2100-12-31')).toBe(true);
    expect(withYear('day', '1989-12-31')).toBe(false);
    expect(withYear('day', '2101-01-01')).toBe(false);
  });

  it('rejects text that is not a date at all', () => {
    for (const normalizedDate of ['', 'tomorrow', '2027-6-30', '20270630', '2027-06-30T00:00']) {
      expect(DateInputSchema.safeParse({ ...validDate(), normalizedDate }).success).toBe(false);
    }
  });

  it('accepts every date kind and rejects an unknown one', () => {
    for (const dateKind of [
      'manufactured',
      'packed',
      'best_before',
      'sell_by',
      'use_by',
      'expiry',
      'use_by_or_expiry',
      'other',
    ]) {
      expect(DateInputSchema.safeParse({ ...validDate(), dateKind }).success).toBe(true);
    }
    expect(DateInputSchema.safeParse({ ...validDate(), dateKind: 'safe_until' }).success).toBe(
      false,
    );
  });

  it('limits the raw text fields', () => {
    expect(
      DateInputSchema.safeParse({ ...validDate(), rawLabelText: 'x'.repeat(100) }).success,
    ).toBe(true);
    expect(
      DateInputSchema.safeParse({ ...validDate(), rawLabelText: 'x'.repeat(101) }).success,
    ).toBe(false);
    expect(
      DateInputSchema.safeParse({ ...validDate(), rawEncodedValue: 'x'.repeat(20) }).success,
    ).toBe(true);
    expect(
      DateInputSchema.safeParse({ ...validDate(), rawEncodedValue: 'x'.repeat(21) }).success,
    ).toBe(false);
  });

  it('only accepts barcode and manual_label as the source', () => {
    expect(DateInputSchema.safeParse({ ...validDate(), sourceType: 'barcode' }).success).toBe(true);
    expect(DateInputSchema.safeParse({ ...validDate(), sourceType: 'guess' }).success).toBe(false);
  });

  it('trims the date before checking it', () => {
    expect(DateInputSchema.parse({ ...validDate(), normalizedDate: ' 2027-06-30 ' })).toMatchObject(
      {
        normalizedDate: '2027-06-30',
      },
    );
  });
});

describe('NewProductSchema', () => {
  it('accepts a name alone', () => {
    expect(NewProductSchema.safeParse({ name: 'Chickpeas' }).success).toBe(true);
  });

  it('accepts every optional field', () => {
    const input = {
      name: 'Chickpeas',
      brand: 'Acme',
      variant: 'Salted',
      category: 'Tinned',
      foodForm: 'drained',
      netQuantity: 400,
      netUnit: 'g',
      drainedQuantity: 240,
      drainedUnit: 'g',
      unitsPerPack: 6,
      barcode: '012345678905',
      sourceType: 'product_database',
      sourceRef: 'https://example.com/product/1',
    };
    expect(NewProductSchema.parse(input)).toEqual(input);
  });

  it('needs a name', () => {
    expect(NewProductSchema.safeParse({}).error?.issues[0]?.message).toBe('Name is required');
    expect(NewProductSchema.safeParse({ name: '  ' }).error?.issues[0]?.message).toBe(
      'Name is required',
    );
  });

  it('rejects a 121-character name and accepts 120', () => {
    expect(NewProductSchema.safeParse({ name: 'x'.repeat(121) }).error?.issues[0]?.message).toBe(
      'Name must be 120 characters or fewer',
    );
    expect(NewProductSchema.safeParse({ name: 'x'.repeat(120) }).success).toBe(true);
  });

  it.each([
    ['brand', 80],
    ['variant', 80],
    ['category', 60],
    ['foodForm', 40],
    ['sourceRef', 200],
    ['barcode', 4096],
  ])('%s accepts %i characters and rejects one more', (field, limit) => {
    expect(NewProductSchema.safeParse({ name: 'A', [field]: 'x'.repeat(limit) }).success).toBe(
      true,
    );
    expect(NewProductSchema.safeParse({ name: 'A', [field]: 'x'.repeat(limit + 1) }).success).toBe(
      false,
    );
  });

  it.each(['netQuantity', 'drainedQuantity'])('%s must be a positive number', (field) => {
    expect(NewProductSchema.safeParse({ name: 'A', [field]: 0.5 }).success).toBe(true);
    for (const value of [0, -1, Infinity, NaN, '5']) {
      expect(NewProductSchema.safeParse({ name: 'A', [field]: value }).success).toBe(false);
    }
  });

  it.each(['netUnit', 'drainedUnit'])('%s accepts only the known units', (field) => {
    for (const unit of ['g', 'kg', 'oz', 'lb', 'ml', 'l', 'fl_oz', 'count']) {
      expect(NewProductSchema.safeParse({ name: 'A', [field]: unit }).success).toBe(true);
    }
    expect(NewProductSchema.safeParse({ name: 'A', [field]: 'stone' }).success).toBe(false);
  });

  it('unitsPerPack is a whole number from 1 to 999', () => {
    for (const value of [1, 999]) {
      expect(NewProductSchema.safeParse({ name: 'A', unitsPerPack: value }).success).toBe(true);
    }
    for (const value of [0, 1.5, 1000]) {
      expect(NewProductSchema.safeParse({ name: 'A', unitsPerPack: value }).success).toBe(false);
    }
  });

  it('only accepts manual_label and product_database as the source', () => {
    expect(NewProductSchema.safeParse({ name: 'A', sourceType: 'manual_label' }).success).toBe(
      true,
    );
    expect(NewProductSchema.safeParse({ name: 'A', sourceType: 'barcode' }).success).toBe(false);
  });

  it('keeps a barcode exactly as received', () => {
    expect(NewProductSchema.parse({ name: 'A', barcode: '012345678905\r' })).toMatchObject({
      barcode: '012345678905\r',
    });
  });
});

describe('use command', () => {
  const validUse = {
    action: 'use',
    operationId: OPERATION_ID,
    stockId: 's-1',
    quantity: 1,
    reason: 'used',
  };

  it('accepts each reason', () => {
    for (const reason of ['used', 'discarded', 'donated']) {
      expect(CommandSchema.safeParse({ ...validUse, reason }).success).toBe(true);
    }
  });

  it('rejects an unknown reason', () => {
    expect(CommandSchema.safeParse({ ...validUse, reason: 'lost' }).success).toBe(false);
  });

  it.each([0, 1.5, 1000])('rejects quantity %j', (quantity) => {
    expect(messagesFor({ ...validUse, quantity })).toContain(
      'Quantity must be a whole number from 1 to 999',
    );
  });

  it('needs a stock id of 1 to 80 characters', () => {
    expect(CommandSchema.safeParse({ ...validUse, stockId: '' }).success).toBe(false);
    expect(CommandSchema.safeParse({ ...validUse, stockId: 'x'.repeat(80) }).success).toBe(true);
    expect(CommandSchema.safeParse({ ...validUse, stockId: 'x'.repeat(81) }).success).toBe(false);
  });

  it('rejects an unknown key', () => {
    expect(CommandSchema.safeParse({ ...validUse, note: 'hi' }).success).toBe(false);
  });
});

describe('use command: scan', () => {
  const validUse = {
    action: 'use',
    operationId: OPERATION_ID,
    stockId: 's-1',
    quantity: 1,
    reason: 'used',
  };

  it('is optional, and a scan keeps its text exactly as received', () => {
    expect(CommandSchema.safeParse(validUse).success).toBe(true);
    const scan = { raw: '012345678905\r', profile: 'camera_builtin' };
    expect(CommandSchema.parse({ ...validUse, scan })).toMatchObject({ scan });
  });

  it.each(['camera_builtin', 'camera_library', 'keyboard'])('accepts the profile %s', (profile) => {
    expect(CommandSchema.safeParse({ ...validUse, scan: { raw: '1', profile } }).success).toBe(
      true,
    );
  });

  it('refuses an unknown profile', () => {
    expect(
      CommandSchema.safeParse({ ...validUse, scan: { raw: '1', profile: 'telepathy' } }).success,
    ).toBe(false);
  });

  it('refuses a scan of only spaces, one that is too long, and an extra key', () => {
    const profile = 'keyboard';
    expect(CommandSchema.safeParse({ ...validUse, scan: { raw: '   ', profile } }).success).toBe(
      false,
    );
    expect(
      CommandSchema.safeParse({ ...validUse, scan: { raw: '1'.repeat(4097), profile } }).success,
    ).toBe(false);
    expect(
      CommandSchema.safeParse({ ...validUse, scan: { raw: '1', profile, extra: 1 } }).success,
    ).toBe(false);
  });
});

describe('add command: scanProfile', () => {
  it('is optional and must be a known profile', () => {
    expect(CommandSchema.safeParse(validAdd()).success).toBe(true);
    expect(CommandSchema.safeParse({ ...validAdd(), scanProfile: 'keyboard' }).success).toBe(true);
    expect(CommandSchema.safeParse({ ...validAdd(), scanProfile: 'telepathy' }).success).toBe(
      false,
    );
  });
});

describe('note_scan command', () => {
  const validNote = {
    action: 'note_scan',
    operationId: OPERATION_ID,
    raw: '012345678905',
    profile: 'camera_builtin',
  };

  it('accepts a scan and keeps it exactly as received', () => {
    expect(CommandSchema.parse({ ...validNote, raw: ' 0123\x1d45 ' })).toMatchObject({
      raw: ' 0123\x1d45 ',
    });
  });

  it('refuses a scan of only spaces, an unknown profile, a missing profile and an extra key', () => {
    expect(CommandSchema.safeParse({ ...validNote, raw: '  ' }).success).toBe(false);
    expect(CommandSchema.safeParse({ ...validNote, profile: 'telepathy' }).success).toBe(false);
    expect(CommandSchema.safeParse({ ...validNote, profile: undefined }).success).toBe(false);
    expect(CommandSchema.safeParse({ ...validNote, stockId: 's-1' }).success).toBe(false);
  });
});

describe('recount command', () => {
  const validRecount = {
    action: 'recount',
    operationId: OPERATION_ID,
    stockId: 's-1',
    countedQuantity: 0,
  };

  it('accepts 0 to 999', () => {
    for (const countedQuantity of [0, 5, 999]) {
      expect(CommandSchema.safeParse({ ...validRecount, countedQuantity }).success).toBe(true);
    }
  });

  it.each([-1, 1.5, 1000, '3'])('rejects %j', (countedQuantity) => {
    expect(messagesFor({ ...validRecount, countedQuantity })).toContain(
      'Counted quantity must be a whole number from 0 to 999',
    );
  });
});

describe('undo command', () => {
  const validUndo = { action: 'undo', operationId: OPERATION_ID, targetOperationId: OPERATION_ID };

  it('accepts a UUID target', () => {
    expect(CommandSchema.safeParse(validUndo).success).toBe(true);
  });

  it.each(['', 'op-1', 'x'.repeat(81)])('rejects the target %j', (targetOperationId) => {
    expect(messagesFor({ ...validUndo, targetOperationId })).toContain(
      'Target operation id must be a valid UUID',
    );
  });
});

describe('attach_scan command', () => {
  const validAttach = {
    action: 'attach_scan',
    operationId: OPERATION_ID,
    stockId: 's-1',
    raw: '012345678905',
  };

  it('accepts a scan and keeps it exactly as received', () => {
    expect(CommandSchema.parse({ ...validAttach, raw: ' 0123\x1d45 ' })).toMatchObject({
      raw: ' 0123\x1d45 ',
    });
  });

  it('rejects an empty scan and a 4,097-character one', () => {
    expect(CommandSchema.safeParse({ ...validAttach, raw: '' }).success).toBe(false);
    expect(CommandSchema.safeParse({ ...validAttach, raw: '1'.repeat(4097) }).success).toBe(false);
    expect(CommandSchema.safeParse({ ...validAttach, raw: '1'.repeat(4096) }).success).toBe(true);
  });
});

describe('ingredients text', () => {
  it('ingredientsText over 4000 characters is refused', () => {
    const parse = (text: string) =>
      NewProductSchema.safeParse({ name: 'A', ingredientsText: text });

    expect(parse('x'.repeat(4000)).success).toBe(true);
    expect(parse('x'.repeat(4001)).success).toBe(false);
  });
});

describe('set_category command', () => {
  const validSet = {
    action: 'set_category',
    operationId: OPERATION_ID,
    productId: 'p-1',
    category: ' Canned beans ',
    source: 'derived_estimate',
  };

  it('accepts a type from Claude or from a person, and trims the type', () => {
    expect(CommandSchema.parse(validSet)).toMatchObject({ category: 'Canned beans' });
    expect(CommandSchema.safeParse({ ...validSet, source: 'household_action' }).success).toBe(true);
  });

  it('refuses an empty type, one over 60 characters and an unknown source', () => {
    expect(CommandSchema.safeParse({ ...validSet, category: '  ' }).success).toBe(false);
    expect(CommandSchema.safeParse({ ...validSet, category: 'x'.repeat(61) }).success).toBe(false);
    expect(messagesFor({ ...validSet, source: 'guess' })).toContain('Choose who set the type');
  });
});

describe('clear_category command', () => {
  const validClear = { action: 'clear_category', operationId: OPERATION_ID };

  it('accepts one product, or every type Claude set', () => {
    expect(CommandSchema.safeParse({ ...validClear, target: { productId: 'p-1' } }).success).toBe(
      true,
    );
    expect(
      CommandSchema.safeParse({ ...validClear, target: { allSortedByClaude: true } }).success,
    ).toBe(true);
  });

  it('clear_category refuses both targets at once', () => {
    const target = { productId: 'p-1', allSortedByClaude: true };

    expect(messagesFor({ ...validClear, target })).toContain(
      'Choose one product or every type Claude set',
    );
  });

  it('refuses no target and allSortedByClaude: false', () => {
    expect(CommandSchema.safeParse({ ...validClear, target: {} }).success).toBe(false);
    expect(CommandSchema.safeParse(validClear).success).toBe(false);
    expect(
      CommandSchema.safeParse({ ...validClear, target: { allSortedByClaude: false } }).success,
    ).toBe(false);
  });
});

describe('update_product command', () => {
  const validUpdate = {
    action: 'update_product',
    operationId: OPERATION_ID,
    productId: 'p-1',
    changes: { brand: 'Acme' },
  };

  it('accepts one changed field', () => {
    expect(CommandSchema.safeParse(validUpdate).success).toBe(true);
  });

  it('accepts several changed fields', () => {
    const changes = { name: 'Chickpeas', netQuantity: 400, netUnit: 'g' };
    expect(CommandSchema.safeParse({ ...validUpdate, changes }).success).toBe(true);
  });

  it('update_product refuses ingredientsText', () => {
    expect(
      CommandSchema.safeParse({ ...validUpdate, changes: { ingredientsText: 'Chickpeas' } })
        .success,
    ).toBe(false);
  });

  it('rejects empty changes', () => {
    expect(messagesFor({ ...validUpdate, changes: {} })).toContain(
      'Change at least one product detail',
    );
  });

  it('rejects changes that only hold undefined values', () => {
    expect(CommandSchema.safeParse({ ...validUpdate, changes: { brand: undefined } }).success).toBe(
      false,
    );
  });

  it('rejects a change to the barcode', () => {
    expect(CommandSchema.safeParse({ ...validUpdate, changes: { barcode: '123' } }).success).toBe(
      false,
    );
  });

  it('still checks the changed fields', () => {
    expect(CommandSchema.safeParse({ ...validUpdate, changes: { name: '' } }).success).toBe(false);
    expect(
      CommandSchema.safeParse({ ...validUpdate, changes: { name: 'x'.repeat(121) } }).success,
    ).toBe(false);
  });

  it('rejects unknown keys in changes', () => {
    expect(CommandSchema.safeParse({ ...validUpdate, changes: { colour: 'red' } }).success).toBe(
      false,
    );
  });

  it('needs a product id', () => {
    expect(CommandSchema.safeParse({ ...validUpdate, productId: '' }).success).toBe(false);
  });
});
