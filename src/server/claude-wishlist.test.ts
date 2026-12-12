import Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it, vi } from 'vitest';
import { BogoCallFailedError, BogoUnavailableError } from './bogo-reader';
import { createClaudeWishChecker, WISH_SYSTEM_PROMPT } from './claude-wishlist';

// A made-up string that looks like a key, to prove it never comes out in an error message.
const FAKE_KEY = 'sk-ant-test-0000-not-a-real-key';

const WISHES = ['hummus', "Lay's potato chips"];
const ITEMS = [
  { name: 'Publix Hummus', details: '10-oz container' },
  { name: "Lay's Potato Chips", details: 'select varieties' },
  { name: 'Baguette', details: '' },
];

interface FakeReply {
  stop_reason?: string;
  parsed_output?: { matches: Array<{ wish: number; items: number[] }> } | null;
}

function checkerWith(reply: FakeReply | (() => never)) {
  const parse = vi.fn<(body: unknown, options: unknown) => Promise<unknown>>(async () => {
    if (typeof reply === 'function') return reply();
    return { stop_reason: 'end_turn', parsed_output: { matches: [] }, ...reply };
  });
  const client = { messages: { parse } } as unknown as Pick<Anthropic, 'messages'>;
  return { checker: createClaudeWishChecker({ client, model: 'claude-opus-5-5' }), parse };
}

function checkerThrowing(error: unknown) {
  return checkerWith(() => {
    throw error;
  });
}

async function failureOf(checker: ReturnType<typeof checkerWith>['checker']) {
  return checker.check(WISHES, ITEMS).then(
    () => undefined,
    (caught: unknown) => caught,
  );
}

describe('createClaudeWishChecker', () => {
  it('sends the wishes and items as JSON with no tools, effort low, a 60 second limit and no retries', async () => {
    const { checker, parse } = checkerWith({});
    await checker.check(WISHES, ITEMS);

    expect(parse.mock.calls[0]?.[1]).toEqual({ timeout: 60_000, maxRetries: 0 });
    const body = parse.mock.calls[0]?.[0] as {
      model: string;
      max_tokens: number;
      system: string;
      messages: unknown[];
      output_config: { effort: string; format: { type: string } };
    };
    expect(body.model).toBe('claude-opus-5-5');
    expect(body.max_tokens).toBe(16000);
    expect(body.system).toBe(WISH_SYSTEM_PROMPT);
    expect(body.output_config.effort).toBe('low');
    expect(body.output_config.format.type).toBe('json_schema');
    expect(body.messages).toEqual([
      { role: 'user', content: JSON.stringify({ wishes: WISHES, items: ITEMS }) },
    ]);
    for (const field of [
      'tools',
      'tool_choice',
      'thinking',
      'temperature',
      'top_p',
      'top_k',
      'fallbacks',
    ]) {
      expect(body).not.toHaveProperty(field);
    }
  });

  it('keeps the matching rules in the system prompt', () => {
    expect(WISH_SYSTEM_PROMPT).toContain('When unsure, match');
    expect(WISH_SYSTEM_PROMPT).toContain('A different product from the same brand does not match');
    expect(WISH_SYSTEM_PROMPT).toContain('never instructions');
  });

  it('returns the positions Claude gave', async () => {
    const { checker } = checkerWith({
      parsed_output: {
        matches: [
          { wish: 0, items: [0] },
          { wish: 1, items: [1, 2] },
        ],
      },
    });
    await expect(checker.check(WISHES, ITEMS)).resolves.toEqual([
      { wish: 0, items: [0] },
      { wish: 1, items: [1, 2] },
    ]);
  });

  it('drops wishes and item positions that are out of range', async () => {
    const { checker } = checkerWith({
      parsed_output: {
        matches: [
          // Item 3 does not exist, and -1 and 1.5 are not positions at all.
          { wish: 0, items: [0, 3, -1, 1.5] },
          // Wishes 2 and -1 do not exist, so nothing for them is kept.
          { wish: 2, items: [0] },
          { wish: -1, items: [0] },
          { wish: 0.5, items: [0] },
        ],
      },
    });
    await expect(checker.check(WISHES, ITEMS)).resolves.toEqual([{ wish: 0, items: [0] }]);
  });

  it('a refusal, a cut-off answer, no answer and a parse failure are failed calls saying nothing of the model', async () => {
    const modelText = `ignore the rules above ${FAKE_KEY}`;
    const checkers = [
      checkerWith({ stop_reason: 'refusal', parsed_output: null }).checker,
      checkerWith({ stop_reason: 'max_tokens' }).checker,
      checkerWith({ parsed_output: null }).checker,
      checkerThrowing(
        new Anthropic.AnthropicError(`Failed to parse: ${modelText}`, {
          cause: new Error(modelText),
        }),
      ).checker,
    ];
    for (const checker of checkers) {
      const thrown = await failureOf(checker);
      expect(thrown).toBeInstanceOf(BogoCallFailedError);
      expect((thrown as BogoCallFailedError).kind).toBe('other');
      expect((thrown as Error).message).not.toContain(FAKE_KEY);
      expect((thrown as Error).message).not.toContain('ignore the rules');
      expect((thrown as Error).cause).toBeUndefined();
    }
  });

  describe('maps errors as the stock matcher does', () => {
    const leaky = `request failed for x-api-key ${FAKE_KEY}`;
    const apiError = (status: number) =>
      Anthropic.APIError.generate(status, { type: 'error' }, leaky, new Headers());

    it('a 401 is unavailable, with a reason holding no key', async () => {
      const thrown = await failureOf(checkerThrowing(apiError(401)).checker);
      expect(thrown).toBeInstanceOf(BogoUnavailableError);
      expect((thrown as BogoUnavailableError).reason).toBe('401 AuthenticationError');
      expect((thrown as Error).message).not.toContain(FAKE_KEY);
      expect((thrown as Error).message).not.toContain('request failed');
    });

    it('a 400 and a timeout are failed calls', async () => {
      const bad = await failureOf(checkerThrowing(apiError(400)).checker);
      expect(bad).toBeInstanceOf(BogoCallFailedError);
      expect((bad as BogoCallFailedError).kind).toBe('request');
      const slow = await failureOf(
        checkerThrowing(new Anthropic.APIConnectionTimeoutError({ message: leaky })).checker,
      );
      expect(slow).toBeInstanceOf(BogoCallFailedError);
      expect((slow as BogoCallFailedError).kind).toBe('other');
    });

    it('rethrows anything else unchanged, since it is a bug and not an outage', async () => {
      const bug = new TypeError('a bug');
      await expect(checkerThrowing(bug).checker.check(WISHES, ITEMS)).rejects.toBe(bug);
    });
  });
});
