import { connect, type AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { readBarcode } from '../domain/barcode';
import type { ProductRecord } from '../domain/records';
import { addCommand, consumeCommand, NOW, stk, undoCommand, uuid } from '../domain/test-helpers';
import { buildApp } from './app';
import { devAuthenticator, type Authenticator } from './auth';
import { notAttemptedLookup, type LookupResult, type ProductLookup } from './lookup';
import { PantryService, type PantrySnapshot } from './service';
import { MemoryStore } from './store';

const ALLOWED = 'household@example.com';
const SCAN = '=HYPERLINK("http://x","y")<script>\x1d';

class FailingStore extends MemoryStore {
  override commit(): Promise<void> {
    return Promise.reject(new Error('disk full: secret-path'));
  }
}

const apps: FastifyInstance[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

interface Options {
  store?: MemoryStore;
  lookup?: ProductLookup;
  authenticator?: Authenticator;
  allowlist?: string[];
  logger?: Parameters<typeof buildApp>[0]['logger'];
}

async function startApp(options: Options = {}) {
  const service = new PantryService(options.store ?? new MemoryStore(), () => new Date(NOW), 'UTC');
  await service.init();
  const app = buildApp({
    service,
    lookup: options.lookup ?? notAttemptedLookup(),
    authenticator: options.authenticator ?? devAuthenticator(ALLOWED),
    allowlist: options.allowlist ?? [ALLOWED],
    logger: options.logger,
  });
  apps.push(app);
  return { app, service };
}

function post(app: FastifyInstance, url: string, payload: unknown) {
  return app.inject({ method: 'POST', url, payload: payload as object });
}

describe('GET /api/health', () => {
  it('answers without any sign-in', async () => {
    const { app } = await startApp({ authenticator: () => Promise.resolve(null) });

    const response = await app.inject({ method: 'GET', url: '/api/health' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok' });
  });
});

describe('access control', () => {
  const routes: { method: 'GET' | 'POST'; url: string; payload?: object }[] = [
    { method: 'GET', url: '/api/pantry' },
    { method: 'POST', url: '/api/operations', payload: addCommand(1) },
    { method: 'POST', url: '/api/lookup', payload: { raw: '036000291452' } },
  ];

  it.each(routes)('401 not_signed_in on $method $url without an identity', async (route) => {
    const { app } = await startApp({ authenticator: () => Promise.resolve(null) });

    const response = await app.inject(route);

    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({
      error: { code: 'not_signed_in', message: expect.any(String) },
    });
  });

  it.each(routes)('403 not_in_household on $method $url for a stranger', async (route) => {
    const { app } = await startApp({ authenticator: devAuthenticator('stranger@example.com') });

    const response = await app.inject(route);

    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({
      error: { code: 'not_in_household', message: expect.any(String) },
    });
  });

  it('does not run the command of a stranger', async () => {
    const { app, service } = await startApp({
      authenticator: devAuthenticator('stranger@example.com'),
    });

    await post(app, '/api/operations', addCommand(1));

    expect(service.snapshot().revision).toBe(0);
  });

  it('compares emails lower-case and trimmed on both sides', async () => {
    const { app } = await startApp({
      authenticator: devAuthenticator('  Household@Example.COM '),
      allowlist: [' HOUSEHOLD@example.com ', 'other@example.com'],
    });

    const response = await app.inject({ method: 'GET', url: '/api/pantry' });

    expect(response.statusCode).toBe(200);
  });

  it('is 401 for a blank identity', async () => {
    const { app } = await startApp({ authenticator: devAuthenticator('   ') });

    const response = await app.inject({ method: 'GET', url: '/api/pantry' });

    expect(response.statusCode).toBe(401);
  });

  it('turns a throwing authenticator into a plain 500', async () => {
    const { app } = await startApp({
      authenticator: () => Promise.reject(new Error('token store exploded')),
    });

    const response = await app.inject({ method: 'GET', url: '/api/pantry' });

    expect(response.statusCode).toBe(500);
    expect(response.json().error.code).toBe('internal_error');
    expect(response.body).not.toContain('exploded');
  });
});

describe('GET /api/pantry', () => {
  it('returns the snapshot', async () => {
    const { app } = await startApp();

    const response = await app.inject({ method: 'GET', url: '/api/pantry' });

    expect(response.statusCode).toBe(200);
    const snapshot: PantrySnapshot = response.json();
    expect(snapshot).toMatchObject({ products: [], stock: [], revision: 0, today: '2026-12-08' });
  });
});

describe('POST /api/operations', () => {
  it('applies an add and returns the result', async () => {
    const { app } = await startApp();

    const response = await post(app, '/api/operations', addCommand(1));

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body).toMatchObject({ operationId: uuid(1), replayed: false });
    expect(body.snapshot.revision).toBe(1);
    expect(body.snapshot.stock).toHaveLength(1);
  });

  it('replays the same body without changing the quantity', async () => {
    const { app } = await startApp();
    await post(app, '/api/operations', addCommand(1));

    const response = await post(app, '/api/operations', addCommand(1));

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.replayed).toBe(true);
    expect(body.snapshot.revision).toBe(1);
    expect(body.snapshot.movements).toHaveLength(1);
    expect(body.snapshot.movements[0].quantity_delta).toBe(2);
  });

  it('is 409 operation_id_reused when the id comes back with a different payload', async () => {
    const { app } = await startApp();
    await post(app, '/api/operations', addCommand(1));

    const response = await post(app, '/api/operations', addCommand(1, { quantity: 5 }));

    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({
      error: { code: 'operation_id_reused', message: expect.any(String) },
    });
  });

  it('is 400 invalid_request for a quantity of 0, naming the field', async () => {
    const { app, service } = await startApp();
    // Not run through the command helpers, which would refuse to build it.
    const body = { ...addCommand(1), quantity: 0 };

    const response = await post(app, '/api/operations', body);

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({
      error: {
        code: 'invalid_request',
        message: 'quantity: Quantity must be a whole number from 1 to 999',
      },
    });
    expect(service.snapshot().revision).toBe(0);
  });

  it('names a nested field with dots', async () => {
    const { app } = await startApp();
    const body = { ...addCommand(1), product: { newProduct: { name: '' } } };

    const response = await post(app, '/api/operations', body);

    expect(response.statusCode).toBe(400);
    expect(response.json().error.message).toMatch(/^product[./].*name.*: Name is required$/);
  });

  it('is 400 invalid_request for text that is not JSON', async () => {
    const { app } = await startApp();

    const response = await app.inject({
      method: 'POST',
      url: '/api/operations',
      headers: { 'content-type': 'application/json' },
      payload: '{"action": ',
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({
      error: { code: 'invalid_request', message: expect.any(String) },
    });
  });

  it('is 400 invalid_request for an empty body', async () => {
    const { app } = await startApp();

    const response = await app.inject({
      method: 'POST',
      url: '/api/operations',
      headers: { 'content-type': 'application/json' },
      payload: '',
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('invalid_request');
  });

  it('is 413 request_too_large over 64 KB', async () => {
    const { app } = await startApp();
    const body = addCommand(1, { scans: [] });

    const response = await post(app, '/api/operations', { ...body, padding: 'x'.repeat(65_536) });

    expect(response.statusCode).toBe(413);
    expect(response.json()).toEqual({
      error: { code: 'request_too_large', message: expect.any(String) },
    });
  });

  it('is 422 with the rule code when the pantry cannot do it', async () => {
    const { app } = await startApp();

    const response = await post(app, '/api/operations', consumeCommand(1, stk(99), 1));

    expect(response.statusCode).toBe(422);
    expect(response.json()).toEqual({
      error: { code: 'unknown_stock', message: expect.any(String) },
    });
  });

  it('is 422 for other rule failures too, such as undoing an unknown operation', async () => {
    const { app } = await startApp();

    const response = await post(app, '/api/operations', undoCommand(1, 99));

    expect(response.statusCode).toBe(422);
    expect(response.json().error.code).toBe('unknown_operation');
  });

  it('is 503 store_unavailable when saving fails, without leaking the cause', async () => {
    const lines: string[] = [];
    const { app } = await startApp({
      store: new FailingStore(),
      logger: { level: 'error', stream: { write: (line: string) => lines.push(line) } },
    });

    const response = await post(app, '/api/operations', addCommand(1));

    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({
      error: { code: 'store_unavailable', message: expect.any(String) },
    });
    expect(response.body).not.toContain('secret-path');
    // The cause is kept for whoever runs the server.
    expect(lines.join('')).toContain('secret-path');
  });

  it('returns a scan byte for byte', async () => {
    const { app } = await startApp();

    const response = await post(app, '/api/operations', addCommand(1, { scans: [SCAN] }));

    expect(response.statusCode).toBe(200);
    expect(response.json().snapshot.scans[0].raw_received_text).toBe(SCAN);
  });
});

describe('POST /api/lookup', () => {
  it('passes the household products to the lookup and returns its answer', async () => {
    const received: { raw: string; products: ProductRecord[] }[] = [];
    const answer: LookupResult = {
      reading: readBarcode(SCAN),
      status: 'not_found',
      product: null,
      suggestion: null,
    };
    const lookup: ProductLookup = {
      lookup: (raw, products) => {
        received.push({ raw, products });
        return Promise.resolve(answer);
      },
    };
    const { app, service } = await startApp({ lookup });
    await post(app, '/api/operations', addCommand(1));

    const response = await post(app, '/api/lookup', { raw: SCAN });

    expect(response.statusCode).toBe(200);
    expect(response.json().status).toBe('not_found');
    expect(received).toHaveLength(1);
    expect(received[0]?.raw).toBe(SCAN);
    expect(received[0]?.products).toHaveLength(1);
    expect(received[0]?.products).toEqual(service.snapshot().products);
  });

  it('accepts a scan of 4,096 characters', async () => {
    const { app } = await startApp();

    const response = await post(app, '/api/lookup', { raw: '1'.repeat(4096) });

    expect(response.statusCode).toBe(200);
  });

  it('is 400 invalid_request for a scan of 4,097 characters', async () => {
    const { app } = await startApp();

    const response = await post(app, '/api/lookup', { raw: '1'.repeat(4097) });

    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('invalid_request');
    expect(response.json().error.message).toMatch(/^raw: /);
  });

  it.each([{}, { raw: '' }, { raw: 12345 }, { raw: '   ' }])(
    'is 400 invalid_request for %j',
    async (body) => {
      const { app } = await startApp();

      const response = await post(app, '/api/lookup', body);

      expect(response.statusCode).toBe(400);
      expect(response.json().error.code).toBe('invalid_request');
    },
  );

  it('is a plain 500 when the lookup itself breaks', async () => {
    const lookup: ProductLookup = { lookup: () => Promise.reject(new Error('stack secret')) };
    const { app } = await startApp({ lookup });

    const response = await post(app, '/api/lookup', { raw: '036000291452' });

    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual({
      error: { code: 'internal_error', message: expect.any(String) },
    });
    expect(response.body).not.toContain('secret');
  });
});

describe('unknown routes', () => {
  it('answer /api/* with a 404 not_found body', async () => {
    const { app } = await startApp();

    const response = await app.inject({ method: 'GET', url: '/api/nope' });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({
      error: { code: 'not_found', message: expect.any(String) },
    });
  });

  it('keep a signed-out visitor from learning which /api paths exist', async () => {
    const { app } = await startApp({ authenticator: () => Promise.resolve(null) });

    const response = await app.inject({ method: 'GET', url: '/api/nope' });

    expect(response.statusCode).toBe(401);
  });
});

// The guard must look at the route Fastify matched, not at the raw URL text: the router decodes
// the path and strips a scheme and host, so a lookalike URL reaches the same route.
describe('the guard cannot be sidestepped by how the URL is written', () => {
  const signedOut = () => Promise.resolve(null);

  it('refuses a percent-encoded /api path', async () => {
    const { app } = await startApp({ authenticator: signedOut });

    const response = await app.inject({ method: 'GET', url: '/%61pi/pantry' });

    expect(response.statusCode).toBe(401);
  });

  it('refuses a command sent to a percent-encoded /api path, and does not run it', async () => {
    const { app, service } = await startApp({ authenticator: signedOut });

    const response = await post(app, '/%61pi/operations', addCommand(1));

    expect(response.statusCode).toBe(401);
    expect(service.snapshot().revision).toBe(0);
  });

  it('refuses an absolute-form request target sent over a real socket', async () => {
    const { app } = await startApp({ authenticator: signedOut });
    await app.listen({ port: 0, host: '127.0.0.1' });
    const { port } = app.server.address() as AddressInfo;

    const reply = await rawRequest(port, 'GET http://x/api/pantry HTTP/1.1\r\nHost: x\r\n');

    expect(reply).toMatch(/^HTTP\/1\.1 401 /);
    expect(reply).toContain('not_signed_in');
    expect(reply).not.toContain('"products"');
  });

  it('keeps health public, for HEAD as well as GET', async () => {
    const { app } = await startApp({ authenticator: signedOut });

    const response = await app.inject({ method: 'HEAD', url: '/api/health' });

    expect(response.statusCode).toBe(200);
  });
});

/** Sends the request lines as they are (no HTTP client tidies them) and returns the whole reply. */
function rawRequest(port: number, requestLines: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1', () =>
      socket.write(`${requestLines}Connection: close\r\n\r\n`),
    );
    let reply = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => (reply += chunk));
    socket.on('end', () => resolve(reply));
    socket.on('error', reject);
  });
}
