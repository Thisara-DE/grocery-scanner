// Who is making a request. Google sign-in does not exist yet, so the only authenticators are a
// development one (everyone is the same person) and one that never recognises anybody.

import type { FastifyRequest } from 'fastify';

/** Returns the signed-in email, or null when nobody is signed in. */
export type Authenticator = (request: FastifyRequest) => Promise<string | null>;

const LOOPBACK_HOSTNAMES = ['localhost', '127.0.0.1', '::1'];

/** A host as it is written in HOST or in a URL: lower-case, no spaces, no [ ] around IPv6. */
export function normalizeHost(host: string): string {
  const trimmed = host.trim().toLowerCase();
  return trimmed.startsWith('[') && trimmed.endsWith(']') ? trimmed.slice(1, -1) : trimmed;
}

/** True when `host` (the HOST setting) only accepts connections from this computer. */
export function isLoopbackHost(host: string): boolean {
  return LOOPBACK_HOSTNAMES.includes(normalizeHost(host));
}

/**
 * The name part of a Host header ("localhost:3000" gives "localhost", "[::1]:3000" gives "::1"),
 * lower-case. Null when the header is missing or not a host with an optional port.
 */
export function hostnameOf(hostHeader: string | undefined): string | null {
  const match = /^(?:\[([0-9a-f:.]+)\]|([a-z0-9.-]+))(?::\d+)?$/i.exec(hostHeader ?? '');
  const hostname = match?.[1] ?? match?.[2];
  return hostname === undefined ? null : hostname.toLowerCase();
}

/**
 * The hostnames a request may be addressed to while the development login is on: this computer
 * and the configured HOST. Anything else (a DNS-rebinding page, a stray name) is refused.
 */
export function devAllowedHostnames(host: string): string[] {
  return [...new Set([...LOOPBACK_HOSTNAMES, normalizeHost(host)])];
}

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
