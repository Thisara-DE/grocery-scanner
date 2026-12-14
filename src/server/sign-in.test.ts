// Google sign-in end to end through the real app: the routes, the encrypted cookie and the
// access guard. Google itself is replaced by a fake IdentityProvider.

import type { FastifyInstance, FastifyRequest, LightMyRequestResponse } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { addCommand, NOW } from '../domain/test-helpers';
import { buildApp, type AppDependencies } from './app';
import { signedOutAuthenticator } from './auth';
import { BogoService } from './bogo-service';
import { MemoryBogoStore } from './bogo-store';
import { SignInError, type IdentityProvider, type VerifiedIdentity } from './identity';
import { notAttemptedLookup } from './lookup';
import { PantryService } from './service';
import { SESSION_DAYS, sessionAuthenticator } from './session';
import { MemoryStore } from './store';
import { WishlistService } from './wishlist-service';
import { MemoryWishlistStore } from './wishlist-store';

const HOUSEHOLD = 'household@example.com';
const KEY = Buffer.alloc(32, 7);
const PUBLIC_URL = 'http://localhost:3000';
const CALLBACK = '/auth/google/callback?code=c&state=s1';
const DAY_MS = 24 * 60 * 60 * 1000;

const apps: FastifyInstance[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

function fakeProvider() {
  const start = vi.fn<IdentityProvider['start']>(() =>
    Promise.resolve({
      url: 'https://accounts.example/auth?state=s1',
      transaction: { state: 's1', nonce: 'n1', codeVerifier: 'v1' },
    }),
  );
  const finish = vi.fn<IdentityProvider['finish']>(() =>
    Promise.resolve({ email: HOUSEHOLD, emailVerified: true }),
  );
  return { start, finish };
}

async function startGoogleApp(
  options: {
    publicUrl?: string;
    allowlist?: string[];
    key?: Buffer;
    provider?: ReturnType<typeof fakeProvider>;
    logger?: Parameters<typeof buildApp>[0]['logger'];
  } = {},
) {
  const provider = options.provider ?? fakeProvider();
  const service = new PantryService(new MemoryStore(), () => new Date(NOW), 'UTC');
  await service.init();
  const bogo = new BogoService(new MemoryBogoStore(), () => new Date(NOW));
  await bogo.init();
  const wishlist = new WishlistService(
    new MemoryWishlistStore(),
    () => new Date(NOW),
    () => 'wsh_1',
  );
  await wishlist.init();
  const app = await buildApp({
    service,
    lookup: notAttemptedLookup(),
    bogo: { service: bogo, readings: null },
    wishlist: { service: wishlist, checking: 'off' },
    allowlist: options.allowlist ?? [HOUSEHOLD],
    google: {
      provider,
      sessionKey: options.key ?? KEY,
      publicUrl: options.publicUrl ?? PUBLIC_URL,
    },
    logger: options.logger,
  });
  apps.push(app);
  return { app, provider, finish: provider.finish, start: provider.start };
}

/** A browser's cookies, in miniature: keeps what the server sets and sends it back next time. */
class Browser {
  private readonly cookies = new Map<string, string>();

  constructor(private readonly app: FastifyInstance) {}

  /** The Cookie header this browser would send, for another browser or app to reuse. */
  get cookieHeader(): string {
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
  }

  async get(url: string, headers: Record<string, string> = {}) {
    return this.send('GET', url, undefined, headers);
  }

  async post(url: string, payload?: object, headers: Record<string, string> = {}) {
    return this.send('POST', url, payload, headers);
  }

  private async send(
    method: 'GET' | 'POST',
    url: string,
    payload: object | undefined,
    headers: Record<string, string>,
  ) {
    const response = await this.app.inject({
      method,
      url,
      payload,
      headers: { ...(this.cookies.size > 0 ? { cookie: this.cookieHeader } : {}), ...headers },
    });
    this.remember(response);
    return response;
  }

  private remember(response: LightMyRequestResponse) {
    const setCookie = response.headers['set-cookie'];
    for (const header of [setCookie ?? []].flat()) {
      // Kept exactly as sent (still percent-encoded), as a real browser does.
      const [pair = '', ...attributes] = header.split(';');
      const [name = '', value = ''] = pair.split('=');
      // An empty or expired cookie is the server asking the browser to forget it.
      const expired = attributes.some((attribute) => /^\s*max-age=0$/i.test(attribute));
      if (value === '' || expired) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }
}

/** Walks through a whole sign-in and returns the browser that now holds the cookie. */
async function signIn(app: FastifyInstance): Promise<Browser> {
  const browser = new Browser(app);
  await browser.get('/auth/google');
  await browser.get(CALLBACK);
  return browser;
}

/** A browser silently drops a __Host- cookie unless it has Path=/ and names no Domain. */
function expectHostCookieAttributes(setCookie: string) {
  expect(setCookie).toContain('Path=/');
  expect(setCookie).not.toMatch(/domain=/i);
}

describe('GET /auth/google', () => {
  it('redirects to the provider and sets the cookie', async () => {
    const { app } = await startGoogleApp();

    const response = await app.inject({ method: 'GET', url: '/auth/google' });

    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe('https://accounts.example/auth?state=s1');
    const setCookie = String(response.headers['set-cookie']);
    expect(setCookie).toMatch(/^pantry=/);
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Lax');
    expect(setCookie).toContain('Path=/');
    expect(setCookie).not.toContain('Secure');
  });

  it('uses the __Host- name, Secure and 30 days on https', async () => {
    const { app } = await startGoogleApp({ publicUrl: 'https://pantry.example' });

    const response = await app.inject({ method: 'GET', url: '/auth/google' });

    const setCookie = String(response.headers['set-cookie']);
    expect(setCookie).toMatch(/^__Host-pantry=/);
    expect(setCookie).toContain('Secure');
    expect(setCookie).toContain('Max-Age=2592000');
    expectHostCookieAttributes(setCookie);
  });

  it('sends the browser back to the sign-in page, and logs why, when Google cannot be reached', async () => {
    const lines: string[] = [];
    const provider = fakeProvider();
    provider.start.mockRejectedValue(
      new SignInError('Could not load the Google settings (ETIMEDOUT)'),
    );
    const { app } = await startGoogleApp({
      provider,
      logger: { level: 'warn', stream: { write: (line: string) => lines.push(line) } },
    });

    const response = await app.inject({ method: 'GET', url: '/auth/google' });

    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe('/signin?error=signin_failed');
    expect(lines.join('')).toContain('ETIMEDOUT');
  });

  it('does not start a sign-in for a HEAD request', async () => {
    const { app, start } = await startGoogleApp();

    await app.inject({ method: 'HEAD', url: '/auth/google' });

    expect(start).not.toHaveBeenCalled();
  });
});

describe('GET /auth/google/callback', () => {
  it('signs a household member in', async () => {
    const { app, finish } = await startGoogleApp();
    const browser = new Browser(app);
    await browser.get('/auth/google');

    const callback = await browser.get(CALLBACK);

    expect(callback.statusCode).toBe(302);
    expect(callback.headers.location).toBe('/');
    expect(finish).toHaveBeenCalledTimes(1);
    const [url, transaction] = finish.mock.calls[0]!;
    expect(url.href).toBe('http://localhost:3000/auth/google/callback?code=c&state=s1');
    expect(transaction).toEqual({ state: 's1', nonce: 'n1', codeVerifier: 'v1' });
    // The guard reads the cookie the session plugin decoded, so this also proves their order.
    expect((await browser.get('/api/pantry')).statusCode).toBe(200);
    expect((await browser.get('/api/session')).json()).toEqual({
      email: HOUSEHOLD,
      canSignOut: true,
    });
  });

  it('builds the callback address from PUBLIC_URL, not the Host header', async () => {
    const { app, finish } = await startGoogleApp();
    const browser = new Browser(app);
    await browser.get('/auth/google');

    await browser.get(CALLBACK, { host: 'evil.example' });

    expect(finish.mock.calls[0]![0].href).toBe(
      'http://localhost:3000/auth/google/callback?code=c&state=s1',
    );
  });

  it('fails cleanly when no sign-in is in progress', async () => {
    const { app, finish } = await startGoogleApp();

    const response = await app.inject({ method: 'GET', url: CALLBACK });

    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe('/signin?error=signin_failed');
    expect(finish).not.toHaveBeenCalled();
  });

  it('does not start a sign-in for a HEAD request', async () => {
    const { app, finish } = await startGoogleApp();
    const browser = new Browser(app);
    await browser.get('/auth/google');

    await app.inject({ method: 'HEAD', url: CALLBACK, headers: { cookie: browser.cookieHeader } });

    expect(finish).not.toHaveBeenCalled();
  });

  it('sends a signed-in browser to the pantry when the callback is opened twice, and keeps it signed in', async () => {
    // Back after signing in opens the callback again; so does a link to it on another site.
    const { app, finish } = await startGoogleApp();
    const browser = new Browser(app);
    await browser.get('/auth/google');
    await browser.get(CALLBACK);

    const second = await browser.get(CALLBACK);

    expect(second.statusCode).toBe(302);
    expect(second.headers.location).toBe('/');
    expect(finish).toHaveBeenCalledTimes(1);
    expect((await browser.get('/api/pantry')).statusCode).toBe(200);
  });

  it('does not send an email removed from the list to the pantry when the callback is opened again', async () => {
    const { app } = await startGoogleApp();
    const browser = await signIn(app);
    const { app: laterApp } = await startGoogleApp({ allowlist: ['someone-else@example.com'] });

    const response = await laterApp.inject({
      method: 'GET',
      url: CALLBACK,
      headers: { cookie: browser.cookieHeader },
    });

    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe('/signin?error=signin_failed');
  });

  it('refuses a sign-in Google would not confirm, without leaking the reason', async () => {
    const provider = fakeProvider();
    provider.finish.mockRejectedValue(new SignInError('bad nonce SECRET'));
    const { app } = await startGoogleApp({ provider });
    const browser = new Browser(app);
    await browser.get('/auth/google');

    const response = await browser.get(CALLBACK);

    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe('/signin?error=signin_failed');
    expect(response.body).not.toContain('SECRET');
    expect(String(response.headers.location)).not.toContain('SECRET');
    expect((await browser.get('/api/pantry')).statusCode).toBe(401);
  });

  it('logs the reason a sign-in failed, but never the error cause, which may hold Google tokens', async () => {
    const lines: string[] = [];
    const provider = fakeProvider();
    provider.finish.mockRejectedValue(
      new SignInError('Google refused the code (invalid_grant)', {
        cause: new Error('{"access_token":"ya29.TOKEN-VALUE","id_token":"eyJ.TOKEN-VALUE"}'),
      }),
    );
    const { app } = await startGoogleApp({
      provider,
      logger: { level: 'warn', stream: { write: (line: string) => lines.push(line) } },
    });
    const browser = new Browser(app);
    await browser.get('/auth/google');

    await browser.get(CALLBACK);

    const log = lines.join('');
    expect(log).toContain('invalid_grant');
    expect(log).not.toContain('TOKEN-VALUE');
  });

  it('refuses an email Google has not verified', async () => {
    const provider = fakeProvider();
    provider.finish.mockResolvedValue({ email: HOUSEHOLD, emailVerified: false });
    const { app } = await startGoogleApp({ provider });
    const browser = new Browser(app);
    await browser.get('/auth/google');

    const response = await browser.get(CALLBACK);

    expect(response.headers.location).toBe('/signin?error=signin_failed');
    expect((await browser.get('/api/pantry')).statusCode).toBe(401);
  });

  it('gives an account outside the household no session', async () => {
    const provider = fakeProvider();
    provider.finish.mockResolvedValue({ email: 'stranger@example.com', emailVerified: true });
    const { app } = await startGoogleApp({ provider });
    const browser = new Browser(app);
    await browser.get('/auth/google');

    const response = await browser.get(CALLBACK);

    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe('/signin?error=not_in_household');
    expect((await browser.get('/api/pantry')).statusCode).toBe(401);
  });

  it('admits an email that differs only by case and spaces', async () => {
    const provider = fakeProvider();
    const identity: VerifiedIdentity = { email: ' Household@Example.COM ', emailVerified: true };
    provider.finish.mockResolvedValue(identity);
    const { app } = await startGoogleApp({ provider });
    const browser = new Browser(app);
    await browser.get('/auth/google');

    const response = await browser.get(CALLBACK);

    expect(response.headers.location).toBe('/');
    expect((await browser.get('/api/pantry')).statusCode).toBe(200);
  });
});

describe('the session cookie', () => {
  it.each(['not-a-real-cookie', 'AAAA%3BBBBB', '%3B', ''])(
    'treats a damaged cookie (%j) as signed out',
    async (value) => {
      const { app } = await startGoogleApp();

      const response = await app.inject({
        method: 'GET',
        url: '/api/pantry',
        headers: { cookie: `pantry=${value}` },
      });

      expect(response.statusCode).toBe(401);
    },
  );

  it('treats a cookie made with another key as signed out', async () => {
    const { app } = await startGoogleApp();
    const browser = await signIn(app);
    const { app: otherApp } = await startGoogleApp({ key: Buffer.alloc(32, 9) });

    const response = await otherApp.inject({
      method: 'GET',
      url: '/api/pantry',
      headers: { cookie: browser.cookieHeader },
    });

    expect(response.statusCode).toBe(401);
  });

  it('ends the session after 30 days', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-06-01T12:00:00Z'));
    const { app } = await startGoogleApp();
    const browser = await signIn(app);

    vi.setSystemTime(Date.now() + 29 * DAY_MS);
    expect((await browser.get('/api/pantry')).statusCode).toBe(200);

    vi.setSystemTime(Date.now() + 2 * DAY_MS);
    expect((await browser.get('/api/pantry')).statusCode).toBe(401);
  });

  it('does not let a visit to /auth/google extend the 30 days', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-06-01T12:00:00Z'));
    const { app } = await startGoogleApp();
    const browser = await signIn(app);

    // Starting a sign-in rewrites the cookie. It must not restart the clock on the old sign-in.
    vi.setSystemTime(Date.now() + 29 * DAY_MS);
    await browser.get('/auth/google');
    expect((await browser.get('/api/pantry')).statusCode).toBe(200);

    vi.setSystemTime(Date.now() + 2 * DAY_MS);
    expect((await browser.get('/api/pantry')).statusCode).toBe(401);
  });

  it('locks out an email removed from the list', async () => {
    const { app } = await startGoogleApp();
    const browser = await signIn(app);
    const { app: laterApp } = await startGoogleApp({ allowlist: ['someone-else@example.com'] });

    const response = await laterApp.inject({
      method: 'GET',
      url: '/api/pantry',
      headers: { cookie: browser.cookieHeader },
    });

    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe('not_in_household');
  });
});

describe('sessionAuthenticator', () => {
  const LIFETIME_SECONDS = SESSION_DAYS * 24 * 60 * 60;
  const nowSeconds = () => Math.floor(Date.now() / 1000);

  /** A request whose cookie holds exactly these values. */
  function requestWith(values: Record<string, unknown>) {
    return { session: { get: (key: string) => values[key] } } as unknown as FastifyRequest;
  }

  it('knows the email while the sign-in is recent', async () => {
    const request = requestWith({ email: HOUSEHOLD, signedInAt: nowSeconds() - 60 });

    expect(await sessionAuthenticator(request)).toBe(HOUSEHOLD);
  });

  it.each([
    ['no sign-in time', () => undefined],
    ['a sign-in time that is not a number', () => 'yesterday'],
    ['a sign-in time that is not finite', () => Number.NaN],
    ['a sign-in time older than 30 days', () => nowSeconds() - LIFETIME_SECONDS - 60],
  ])('treats an email with %s as signed out', async (_name, signedInAt) => {
    const request = requestWith({ email: HOUSEHOLD, signedInAt: signedInAt() });

    expect(await sessionAuthenticator(request)).toBeNull();
  });
});

describe('POST /auth/signout', () => {
  it('clears the session', async () => {
    const { app } = await startGoogleApp();
    const browser = await signIn(app);

    const response = await browser.post('/auth/signout');

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'signed_out' });
    expect((await browser.get('/api/pantry')).statusCode).toBe(401);
  });

  it('clears a __Host- cookie in a way the browser accepts', async () => {
    const { app } = await startGoogleApp({ publicUrl: 'https://pantry.example' });

    const response = await app.inject({ method: 'POST', url: '/auth/signout' });

    const setCookie = String(response.headers['set-cookie']);
    expect(setCookie).toMatch(/^__Host-pantry=/);
    expect(setCookie).toContain('Secure');
    expectHostCookieAttributes(setCookie);
  });

  it('answers 200 when nobody was signed in', async () => {
    const { app } = await startGoogleApp();

    const response = await app.inject({ method: 'POST', url: '/auth/signout' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'signed_out' });
  });
});

describe('the Origin check', () => {
  it('refuses a change sent from another site, and leaves the pantry as it was', async () => {
    const { app } = await startGoogleApp();
    const browser = await signIn(app);
    const before = (await browser.get('/api/pantry')).body;

    const response = await browser.post('/api/operations', addCommand(1), {
      origin: 'https://evil.example',
    });

    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe('origin_not_allowed');
    expect((await browser.get('/api/pantry')).body).toBe(before);
  });

  it('allows a change from the app itself, and one with no Origin header', async () => {
    const { app } = await startGoogleApp();
    const browser = await signIn(app);

    const fromApp = await browser.post('/api/operations', addCommand(1), { origin: PUBLIC_URL });
    const noOrigin = await browser.post('/api/operations', addCommand(2));

    expect(fromApp.statusCode).toBe(200);
    expect(noOrigin.statusCode).toBe(200);
  });

  it('allows a read from another origin', async () => {
    const { app } = await startGoogleApp();
    const browser = await signIn(app);

    const response = await browser.get('/api/pantry', { origin: 'https://evil.example' });

    expect(response.statusCode).toBe(200);
  });

  it('also covers signing out', async () => {
    const { app } = await startGoogleApp();
    const browser = await signIn(app);

    const response = await browser.post('/auth/signout', undefined, {
      origin: 'https://evil.example',
    });

    expect(response.statusCode).toBe(403);
    expect((await browser.get('/api/pantry')).statusCode).toBe(200);
  });
});

describe('GET /api/session', () => {
  it('needs a sign-in', async () => {
    const { app } = await startGoogleApp();

    const response = await app.inject({ method: 'GET', url: '/api/session' });

    expect(response.statusCode).toBe(401);
  });
});

describe('GET /api/health', () => {
  it('says Google sign-in is on', async () => {
    const { app } = await startGoogleApp();

    const response = await app.inject({ method: 'GET', url: '/api/health' });

    expect(response.json()).toEqual({
      status: 'ok',
      demo: false,
      googleSignIn: true,
      release: null,
    });
  });
});

describe('AppDependencies', () => {
  it('takes exactly one way to sign in: both, or neither, does not compile', () => {
    const base = {
      service: null as unknown as PantryService,
      lookup: notAttemptedLookup(),
      bogo: { service: null as unknown as BogoService, readings: null },
      wishlist: { service: null as unknown as WishlistService, checking: 'off' as const },
      allowlist: [HOUSEHOLD],
    };
    const google = { provider: fakeProvider(), sessionKey: KEY, publicUrl: PUBLIC_URL };

    const development: AppDependencies = { ...base, authenticator: signedOutAuthenticator };
    const withGoogle: AppDependencies = { ...base, google };
    // @ts-expect-error both ways to sign in
    const both: AppDependencies = { ...base, authenticator: signedOutAuthenticator, google };
    // @ts-expect-error neither way to sign in
    const neither: AppDependencies = { ...base };

    // Types are the point of this test; the values only keep the compiler from calling them unused.
    expect([development, withGoogle, both, neither]).toHaveLength(4);
  });
});
