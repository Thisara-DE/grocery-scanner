// The sign-in cookie. After Google confirms who somebody is, the server keeps their email in an
// encrypted, tamper-proof cookie (@fastify/secure-session), so there is nothing to store on the
// server. The browser cannot read or change it; a cookie made with another key is ignored.

import fastifySecureSession from '@fastify/secure-session';
import type { FastifyInstance } from 'fastify';
import type { Authenticator } from './auth';
import type { SignInTransaction } from './identity';

declare module '@fastify/secure-session' {
  /** Everything the cookie may hold. */
  interface SessionData {
    /** Set only once Google confirmed the email and it is on the household list. */
    email: string;
    /**
     * When the sign-in happened, in whole seconds since 1970. The library restarts its own clock
     * whenever the session is written, so the 30-day limit is checked against this instead.
     */
    signedInAt: number;
    /** Set while the browser is away at Google; removed the moment it returns. */
    transaction: SignInTransaction;
  }
}

export const SESSION_DAYS = 30;
const SESSION_SECONDS = SESSION_DAYS * 24 * 60 * 60;

function isHttps(publicUrl: string): boolean {
  return publicUrl.startsWith('https://');
}

/**
 * Over https the name starts with `__Host-`, which makes a browser refuse the cookie unless it
 * is Secure, has Path=/ and names no Domain: no other site or subdomain can plant one.
 * Over plain http (this computer) browsers refuse that prefix, so the name has none.
 */
export function sessionCookieName(publicUrl: string): string {
  return isHttps(publicUrl) ? '__Host-pantry' : 'pantry';
}

/**
 * Adds `request.session`. Awaited before the access guard is added: the plugin decodes the cookie
 * in its own onRequest hook, and the guard must run after it or nobody would ever be signed in.
 */
export async function registerSession(
  app: FastifyInstance,
  options: { key: Buffer; publicUrl: string },
): Promise<void> {
  await app.register(fastifySecureSession, {
    key: options.key,
    cookieName: sessionCookieName(options.publicUrl),
    // `expiry` is checked by the server on every request, against the time the session was written.
    // `maxAge` only asks the browser to drop the cookie. The server must not rely on the browser.
    expiry: SESSION_SECONDS,
    cookie: {
      path: '/',
      httpOnly: true, // page scripts cannot read it
      // Lax still sends the cookie when Google sends the browser back here, which a Strict cookie
      // would not; the Origin check covers cross-site POSTs.
      sameSite: 'lax',
      secure: isHttps(options.publicUrl),
      maxAge: SESSION_SECONDS,
    },
  });
}

/**
 * Who is signed in, from the cookie. A missing, damaged or expired cookie counts as nobody.
 * Expired is judged by `signedInAt`, not by the library's `expiry`: that one restarts whenever
 * the cookie is rewritten (a visit to /auth/google does it), which would let a signed-in
 * browser stay signed in for ever. A cookie without a valid `signedInAt` counts as nobody.
 */
export const sessionAuthenticator: Authenticator = (request) => {
  const email = request.session.get('email');
  const signedInAt = request.session.get('signedInAt');
  const signedInRecently =
    typeof signedInAt === 'number' &&
    Number.isFinite(signedInAt) &&
    Date.now() / 1000 - signedInAt < SESSION_SECONDS;
  return Promise.resolve(typeof email === 'string' && signedInRecently ? email : null);
};
