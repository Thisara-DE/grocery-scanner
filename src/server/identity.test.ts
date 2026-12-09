import { AuthorizationResponseError } from 'openid-client';
import { describe, expect, it } from 'vitest';
import {
  createGoogleIdentityProvider,
  SignInError,
  type IdentityProvider,
  type SignInTransaction,
} from './identity';

const ISSUER = 'https://accounts.google.com';
const AUTHORIZATION_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const CLIENT_ID = 'client-123.apps.googleusercontent.com';
const CLIENT_SECRET = 'GOCSPX-this-secret-must-never-leak';
const REDIRECT_URI = 'https://pantry.example.com/auth/google/callback';

/** Encodes one part of a JWT. */
function base64url(value: object | string): string {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return Buffer.from(text).toString('base64url');
}

/**
 * An ID token as Google's token endpoint hands it over. The signature is made up: the library
 * trusts a token that arrives straight from the token endpoint over TLS and does not check it.
 */
function idToken(claims: Record<string, unknown>): string {
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    iss: ISSUER,
    aud: CLIENT_ID,
    sub: '1234567890',
    iat: now,
    exp: now + 3600,
    email: 'household@example.com',
    email_verified: true,
    ...claims,
  };
  return `${base64url({ alg: 'RS256', typ: 'JWT' })}.${base64url(payload)}.${base64url('signature')}`;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/** A stand-in for Google: answers discovery and the token endpoint, and never touches the network. */
function fakeGoogle() {
  const state = {
    discoveryWorks: true,
    discoveryRequests: 0,
    /** The form fields of every request the app sent to the token endpoint. */
    tokenRequests: [] as URLSearchParams[],
    /** What the token endpoint answers; set it per test. */
    tokenResponse: () => jsonResponse({ error: 'invalid_grant' }, 400),
  };

  const fetchFake: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url === `${ISSUER}/.well-known/openid-configuration`) {
      state.discoveryRequests += 1;
      if (!state.discoveryWorks) throw new TypeError('network down');
      return jsonResponse({
        issuer: ISSUER,
        authorization_endpoint: AUTHORIZATION_ENDPOINT,
        token_endpoint: TOKEN_ENDPOINT,
        jwks_uri: 'https://www.googleapis.com/oauth2/v3/certs',
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
        code_challenge_methods_supported: ['plain', 'S256'],
      });
    }
    if (url === TOKEN_ENDPOINT) {
      state.tokenRequests.push(new URLSearchParams(String(init?.body)));
      return state.tokenResponse();
    }
    throw new Error(`The test did not expect a request to ${url}`);
  };

  /** Makes the token endpoint answer with an ID token carrying these claims. */
  function answerWithToken(claims: Record<string, unknown>) {
    state.tokenResponse = () =>
      jsonResponse({
        access_token: 'access-token',
        token_type: 'Bearer',
        id_token: idToken(claims),
      });
  }

  return { state, fetch: fetchFake, answerWithToken };
}

function setup() {
  const google = fakeGoogle();
  const provider = createGoogleIdentityProvider({
    clientId: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
    redirectUri: REDIRECT_URI,
    fetch: google.fetch,
  });
  return { google, provider };
}

/** What Google sends the browser back with, as the callback URL the app receives. */
function callbackUrl(params: Record<string, string>): URL {
  const url = new URL(REDIRECT_URI);
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
  return url;
}

/** Starts a sign-in so the test has a real transaction to finish. */
async function started(provider: IdentityProvider) {
  const { transaction } = await provider.start();
  return transaction;
}

describe('start', () => {
  it('sends the browser to Google with the right request', async () => {
    const { provider } = setup();

    const { url, transaction } = await provider.start();

    const parsed = new URL(url);
    expect(`${parsed.origin}${parsed.pathname}`).toBe(AUTHORIZATION_ENDPOINT);
    const params = parsed.searchParams;
    expect(params.get('client_id')).toBe(CLIENT_ID);
    expect(params.get('redirect_uri')).toBe(REDIRECT_URI);
    expect(params.get('response_type')).toBe('code');
    expect(params.get('scope')).toBe('openid email');
    expect(params.get('prompt')).toBe('select_account');
    expect(params.get('code_challenge_method')).toBe('S256');
    expect(params.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(params.get('state')).toBe(transaction.state);
    expect(params.get('nonce')).toBe(transaction.nonce);
  });

  it('never puts the code verifier or the client secret in the URL', async () => {
    const { provider } = setup();

    const { url, transaction } = await provider.start();

    expect(url).not.toContain(transaction.codeVerifier);
    expect(url).not.toContain(CLIENT_SECRET);
  });

  it('makes fresh values every time', async () => {
    const { provider } = setup();

    const first = (await provider.start()).transaction;
    const second = (await provider.start()).transaction;

    expect(second.state).not.toBe(first.state);
    expect(second.nonce).not.toBe(first.nonce);
    expect(second.codeVerifier).not.toBe(first.codeVerifier);
  });

  it('asks Google for its settings only once', async () => {
    const { google, provider } = setup();

    await provider.start();
    await provider.start();

    expect(google.state.discoveryRequests).toBe(1);
  });
});

describe('finish', () => {
  async function finishWith(
    claims: Record<string, unknown>,
    callback: (transaction: SignInTransaction) => Record<string, string> = (transaction) => ({
      code: 'auth-code',
      state: transaction.state,
    }),
  ) {
    const { google, provider } = setup();
    const transaction = await started(provider);
    google.answerWithToken({ nonce: transaction.nonce, ...claims });
    const result = provider.finish(callbackUrl(callback(transaction)), transaction);
    return { google, transaction, result };
  }

  it('returns the verified email', async () => {
    const { google, transaction, result } = await finishWith({});

    await expect(result).resolves.toEqual({
      email: 'household@example.com',
      emailVerified: true,
    });
    const tokenRequest = google.state.tokenRequests[0];
    expect(tokenRequest?.get('grant_type')).toBe('authorization_code');
    expect(tokenRequest?.get('code')).toBe('auth-code');
    expect(tokenRequest?.get('code_verifier')).toBe(transaction.codeVerifier);
    expect(tokenRequest?.get('redirect_uri')).toBe(REDIRECT_URI);
  });

  it('sends the redirect URI that was registered, wherever the callback was received', async () => {
    const { google, provider } = setup();
    const transaction = await started(provider);
    google.answerWithToken({ nonce: transaction.nonce });
    // Behind a proxy the app may see an internal address instead of the public one.
    const received = new URL('http://localhost:8080/auth/google/callback');
    received.searchParams.set('code', 'auth-code');
    received.searchParams.set('state', transaction.state);

    await provider.finish(received, transaction);

    expect(google.state.tokenRequests[0]?.get('redirect_uri')).toBe(REDIRECT_URI);
  });

  it('reports an unverified email as unverified', async () => {
    const { result } = await finishWith({ email_verified: false });

    await expect(result).resolves.toEqual({
      email: 'household@example.com',
      emailVerified: false,
    });
  });

  it('does not treat a non-boolean email_verified as verified', async () => {
    const { result } = await finishWith({ email_verified: 'true' });

    await expect(result).resolves.toMatchObject({ emailVerified: false });
  });

  it('throws SignInError when the state in the callback differs', async () => {
    const { result } = await finishWith({}, () => ({ code: 'auth-code', state: 'someone-elses' }));

    await expect(result).rejects.toBeInstanceOf(SignInError);
  });

  it('throws SignInError when the callback has no state', async () => {
    const { result } = await finishWith({}, () => ({ code: 'auth-code' }));

    await expect(result).rejects.toBeInstanceOf(SignInError);
  });

  it('throws SignInError when Google reports an error', async () => {
    // Real Google sends the state back with an error, so the error itself is what gets reported.
    const { result } = await finishWith({}, (transaction) => ({
      error: 'access_denied',
      state: transaction.state,
    }));

    const error = await result.catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(SignInError);
    expect((error as SignInError).message).toContain('access_denied');
  });

  it('throws SignInError when the ID token has a different nonce', async () => {
    const { result } = await finishWith({ nonce: 'a-different-nonce' });

    await expect(result).rejects.toBeInstanceOf(SignInError);
  });

  it('throws SignInError when the ID token has no nonce', async () => {
    const { result } = await finishWith({ nonce: undefined });

    await expect(result).rejects.toBeInstanceOf(SignInError);
  });

  it('throws SignInError when the ID token is for a different client', async () => {
    const { result } = await finishWith({ aud: 'another-client.apps.googleusercontent.com' });

    await expect(result).rejects.toBeInstanceOf(SignInError);
  });

  it('throws SignInError when the ID token is expired', async () => {
    const hourAgo = Math.floor(Date.now() / 1000) - 3600;
    const { result } = await finishWith({ iat: hourAgo - 3600, exp: hourAgo });

    await expect(result).rejects.toBeInstanceOf(SignInError);
  });

  it('throws SignInError when the ID token has no email', async () => {
    const { result } = await finishWith({ email: undefined });

    await expect(result).rejects.toBeInstanceOf(SignInError);
  });

  it('throws SignInError when the token endpoint refuses the code', async () => {
    const { google, provider } = setup();
    const transaction = await started(provider);
    google.state.tokenResponse = () => jsonResponse({ error: 'invalid_grant' }, 400);

    await expect(
      provider.finish(callbackUrl({ code: 'used-code', state: transaction.state }), transaction),
    ).rejects.toBeInstanceOf(SignInError);
  });

  it('throws SignInError when the token response has no ID token', async () => {
    const { google, provider } = setup();
    const transaction = await started(provider);
    google.state.tokenResponse = () =>
      jsonResponse({ access_token: 'access-token', token_type: 'Bearer' });

    await expect(
      provider.finish(callbackUrl({ code: 'auth-code', state: transaction.state }), transaction),
    ).rejects.toBeInstanceOf(SignInError);
  });

  it('keeps the original error as the cause', async () => {
    const { result } = await finishWith({}, (transaction) => ({
      error: 'access_denied',
      state: transaction.state,
    }));

    const error = await result.catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(SignInError);
    expect((error as SignInError).cause).toBeInstanceOf(AuthorizationResponseError);
  });
});

describe('a failed discovery', () => {
  it('is tried again on the next call', async () => {
    const { google, provider } = setup();
    google.state.discoveryWorks = false;
    await expect(provider.start()).rejects.toBeInstanceOf(SignInError);

    google.state.discoveryWorks = true;

    await expect(provider.start()).resolves.toMatchObject({
      transaction: { state: expect.any(String) as string },
    });
    expect(google.state.discoveryRequests).toBe(2);
  });
});

describe('SignInError', () => {
  it('never carries the client secret', async () => {
    const { google, provider } = setup();
    const messages: string[] = [];
    const collect = (error: unknown) => {
      // The message and every cause in the chain, as they would end up in a log.
      for (let current = error; current instanceof Error; current = current.cause) {
        messages.push(current.message, String(current.stack));
      }
    };

    google.state.discoveryWorks = false;
    await provider.start().catch(collect);
    google.state.discoveryWorks = true;

    const transaction = await started(provider);
    google.state.tokenResponse = () => jsonResponse({ error: 'invalid_grant' }, 400);
    await provider
      .finish(callbackUrl({ code: 'used-code', state: transaction.state }), transaction)
      .catch(collect);
    // The error code from the callback URL ends up in the message, so this leg must really run.
    await provider
      .finish(callbackUrl({ error: 'access_denied', state: transaction.state }), transaction)
      .catch(collect);

    expect(messages.some((message) => message.includes('access_denied'))).toBe(true);
    expect(messages.length).toBeGreaterThan(0);
    for (const message of messages) expect(message).not.toContain(CLIENT_SECRET);
  });
});
