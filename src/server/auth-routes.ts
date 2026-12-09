// The three sign-in routes, used only when Google sign-in is on:
//   GET  /auth/google           sends the browser to Google
//   GET  /auth/google/callback  where Google sends it back; decides whether it gets a session
//   POST /auth/signout          ends the session
// All three are public: they are how somebody gets in or out, so they cannot need a session.

import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { IdentityProvider } from './identity';
import { sessionAuthenticator } from './session';

const CALLBACK_PATH = '/auth/google/callback';

// What the cookie holds while the browser is at Google. It came out of our own encrypted cookie,
// but it is checked anyway: a transaction with a missing part must never reach Google's library.
const TransactionSchema = z.object({
  state: z.string(),
  nonce: z.string(),
  codeVerifier: z.string(),
});

// The sign-in page shows a message for each of these.
const SIGN_IN_FAILED = '/signin?error=signin_failed';
const NOT_IN_HOUSEHOLD = '/signin?error=not_in_household';

/** The message only. The error's cause can hold Google's token response, so it is never logged. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown error';
}

/** These answers carry or clear the cookie, so no cache may keep one for somebody else. */
function redirect(reply: FastifyReply, location: string): FastifyReply {
  return reply.header('cache-control', 'no-store').redirect(location);
}

export function registerAuthRoutes(
  app: FastifyInstance,
  options: {
    provider: IdentityProvider;
    /** The address the app is reached at, from PUBLIC_URL; never taken from the request. */
    publicUrl: string;
    isHousehold: (email: string) => boolean;
  },
): void {
  const { provider, publicUrl, isHousehold } = options;

  // No HEAD routes (Fastify would add one for each GET): a link preview or a prefetch must not
  // start a sign-in or spend the one-time code that Google put in the callback address.
  app.get(
    '/auth/google',
    { config: { public: true }, exposeHeadRoute: false },
    async (request, reply) => {
      try {
        const { url, transaction } = await provider.start();
        request.session.set('transaction', transaction);
        return redirect(reply, url);
      } catch (error) {
        request.log.warn(`Could not start the Google sign-in: ${messageOf(error)}`);
        return redirect(reply, SIGN_IN_FAILED);
      }
    },
  );

  app.get(
    CALLBACK_PATH,
    { config: { public: true }, exposeHeadRoute: false },
    async (request, reply) => {
      const { session } = request;
      const stored = TransactionSchema.safeParse(session.get('transaction'));
      // The transaction is single use: it goes now, whatever happens next.
      session.set('transaction', undefined);

      if (!stored.success) {
        // Nobody started a sign-in from this browser, or the callback was opened a second time
        // (Back after signing in, or a link to it on another site). A household member who is
        // still signed in stays so: only POST /auth/signout ends a session.
        const signedIn = await sessionAuthenticator(request);
        if (signedIn !== null && isHousehold(signedIn)) return redirect(reply, '/');
        session.delete();
        request.log.warn('Google sign-in callback without a sign-in in progress');
        return redirect(reply, SIGN_IN_FAILED);
      }

      try {
        // Built from PUBLIC_URL and the query only. The Host header is whatever the client wrote.
        const query = request.url.includes('?') ? request.url.slice(request.url.indexOf('?')) : '';
        const identity = await provider.finish(
          new URL(CALLBACK_PATH + query, publicUrl),
          stored.data,
        );

        if (!identity.emailVerified) {
          session.delete();
          request.log.warn('Google sign-in refused: the email is not verified');
          return redirect(reply, SIGN_IN_FAILED);
        }
        if (!isHousehold(identity.email)) {
          session.delete();
          return redirect(reply, NOT_IN_HOUSEHOLD);
        }

        session.set('email', identity.email);
        // The 30 days are counted from here (see sessionAuthenticator).
        session.set('signedInAt', Math.floor(Date.now() / 1000));
        return redirect(reply, '/');
      } catch (error) {
        // Anything else is "no session", even for somebody who was signed in before.
        session.delete();
        request.log.warn(`Google sign-in failed: ${messageOf(error)}`);
        return redirect(reply, SIGN_IN_FAILED);
      }
    },
  );

  app.post('/auth/signout', { config: { public: true } }, (request, reply) => {
    request.session.delete();
    return reply.header('cache-control', 'no-store').send({ status: 'signed_out' });
  });
}
