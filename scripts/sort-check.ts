// A hand-run check of the product sorter against the real Claude API. It is NOT a test (Vitest does
// not match it, and no test may call Claude). Run it with `npm run sort-check`.
//
// It sorts about twenty sample products with each model and prints what each one chose, so a person
// can judge the types and compare Opus with Haiku. The client takes no arguments: it uses the
// `ant auth login` sign-in or ANTHROPIC_API_KEY from the environment or .env. This script never
// reads, prints or stores a key.

import Anthropic from '@anthropic-ai/sdk';
import { canonicalCategory, categoryKey, STARTING_CATEGORIES } from '../src/domain/categories';
import { createClaudeClassifier } from '../src/server/claude-classifier';
import {
  ClassifierFailedError,
  ClassifierUnavailableError,
  type ProductForSorting,
} from '../src/server/product-sorter';

const MODELS = ['claude-opus-5-5', 'claude-haiku-5-5'] as const;

function product(name: string, brand: string, size: string, ingredients: string) {
  return { name, brand, size, ingredients } satisfies ProductForSorting;
}

const SAMPLES: ProductForSorting[] = [
  product('Sweet Corn, Whole Kernel', 'Green Giant', '15.25 oz', 'Corn, water, sugar, salt.'),
  product('Black Beans', 'Goya', '15.5 oz', 'Black beans, water, salt.'),
  product('Chunk Light Tuna in Water', 'StarKist', '5 oz', 'Tuna, water, salt.'),
  product('Condensed Tomato Soup', 'Campbell', '10.75 oz', 'Tomatoes, water, wheat flour, sugar.'),
  product('Chicken Noodle Soup', 'Progresso', '18.5 oz', 'Chicken broth, noodles, carrots.'),
  product('Spaghetti', 'Barilla', '16 oz', 'Durum wheat semolina, niacin, iron.'),
  product('Long Grain White Rice', 'Mahatma', '2 lb', 'Enriched long grain white rice.'),
  product('All-Purpose Flour', 'King Arthur', '5 lb', 'Unbleached wheat flour.'),
  product('Baking Soda', 'Arm & Hammer', '16 oz', 'Sodium bicarbonate.'),
  product('Rolled Oats', 'Quaker', '18 oz', 'Whole grain rolled oats.'),
  product('Tortilla Chips', 'Tostitos', '13 oz', 'Corn, vegetable oil, salt.'),
  product('Peanut Butter, Creamy', 'Jif', '16 oz', 'Roasted peanuts, sugar, palm oil.'),
  product('Extra Virgin Olive Oil', 'Bertolli', '17 fl oz', 'Olive oil.'),
  product('Ground Cinnamon', 'McCormick', '2.37 oz', 'Cinnamon.'),
  product('Orange Juice', 'Tropicana', '52 fl oz', 'Orange juice from concentrate.'),
  product('Ground Coffee, Medium Roast', 'Folgers', '30.5 oz', 'Coffee.'),
  product('Dish Soap, Lemon', 'Dawn', '19.4 fl oz', 'Water, surfactants, fragrance.'),
  // Store brands with no ingredients: only the name to go on.
  product('Great Value Pantry Staple', 'Great Value', '', ''),
  product('Kirkland Signature Mixed Pack', 'Kirkland Signature', '', ''),
  // Two different soups, to see whether both land on one spelling.
  product('Cream of Mushroom Soup', 'Campbell', '10.5 oz', 'Mushrooms, cream, water, flour.'),
  product('Minestrone Soup', 'Progresso', '19 oz', 'Water, tomatoes, beans, pasta, vegetables.'),
];

/** Sorts every sample with one model, feeding each new type back into the known list. */
async function sortAll(client: Anthropic, model: string): Promise<string[]> {
  const classifier = createClaudeClassifier({ client, model });
  const known = [...STARTING_CATEGORIES];
  const types: string[] = [];

  for (const sample of SAMPLES) {
    try {
      const answer = await classifier.classify(sample, known);
      // The household's own spelling wins, as the sorter does when it saves.
      const type = canonicalCategory(answer, known);
      if (!known.some((name) => categoryKey(name) === categoryKey(type))) known.push(type);
      types.push(type);
    } catch (error) {
      if (error instanceof ClassifierUnavailableError) {
        // No sample can be sorted, so stop here instead of repeating the same failure twenty times.
        console.error(`${model}: stopped. ${error.message}`);
        process.exitCode = 1;
        return types.concat(Array(SAMPLES.length - types.length).fill('(not run)'));
      }
      // Only the class name for anything else: its message could hold raw model output.
      types.push(
        error instanceof ClassifierFailedError
          ? `(failed: ${error.message})`
          : `(error: ${error instanceof Error ? error.name : 'unknown'})`,
      );
    }
  }
  return types;
}

/** Pairs of types whose keys differ only by a trailing "s": likely one type spelled two ways. */
function nearDuplicates(types: string[]): string[] {
  const keys = new Map<string, string>();
  for (const type of types) keys.set(categoryKey(type), type);
  const found: string[] = [];
  for (const [key, type] of keys) {
    const plural = keys.get(`${key}s`);
    if (plural !== undefined) found.push(`${type} / ${plural}`);
  }
  return found;
}

async function main(): Promise<void> {
  const client = new Anthropic();
  const columns = new Map<string, string[]>();
  for (const model of MODELS) columns.set(model, await sortAll(client, model));

  const rows = SAMPLES.map((sample, index) => ({
    Product: `${sample.brand} ${sample.name}`.trim(),
    Opus: columns.get('claude-opus-5-5')?.[index] ?? '',
    Haiku: columns.get('claude-haiku-5-5')?.[index] ?? '',
  }));
  console.table(rows);

  for (const [model, types] of columns) {
    const pairs = nearDuplicates(types);
    console.log(
      pairs.length === 0
        ? `${model}: no types that differ only by a trailing s.`
        : `${model}: types that differ only by a trailing s: ${pairs.join('; ')}`,
    );
  }
}

await main();
