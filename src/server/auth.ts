// Who is making a request. Google sign-in does not exist yet, so the only authenticators are a
// development one (everyone is the same person) and one that never recognises anybody.

import type { FastifyRequest } from 'fastify';

/** Returns the signed-in email, or null when nobody is signed in. */
export type Authenticator = (request: FastifyRequest) => Promise<string | null>;

/** For local development only: every request is from this email. */
export function devAuthenticator(email: string): Authenticator {
  return () => Promise.resolve(email);
}

/** Nobody is ever signed in, so every inventory request is refused with 401. */
export const signedOutAuthenticator: Authenticator = () => Promise.resolve(null);

/** The form emails are compared in: a person's casing or stray spaces must not lock them out. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}
