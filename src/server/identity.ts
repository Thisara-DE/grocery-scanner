// Who a browser really is, as Google says so. This file is the only one that talks to Google (through
// the openid-client library); the rest of the app sees the IdentityProvider interface, so tests and
// development can use a fake one.

import * as client from 'openid-client';

/** What must be remembered between sending the browser to Google and its return. */
export interface SignInTransaction {
  state: string;
  nonce: string;
  codeVerifier: string;
}

export interface VerifiedIdentity {
  email: string;
  emailVerified: boolean;
}

/** Sign-in could not be completed or trusted. The message is safe to log. */
export class SignInError extends Error {}

export interface IdentityProvider {
  start(): Promise<{ url: string; transaction: SignInTransaction }>;
  /** @throws SignInError */
  finish(callbackUrl: URL, transaction: SignInTransaction): Promise<VerifiedIdentity>;
}

const GOOGLE_ISSUER = new URL('https://accounts.google.com');

/**
 * A short, log-safe reason for a library error: the error code the library or Google reported
 * ("access_denied", "invalid_grant"), never the error's own text, which may quote what was sent.
 */
function reasonOf(error: unknown): string {
  if (
    error instanceof client.ResponseBodyError ||
    error instanceof client.AuthorizationResponseError
  ) {
    return error.error;
  }
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : 'unexpected error';
}

/** Wraps anything that went wrong with Google, keeping the original as the cause. */
function signInError(what: string, cause: unknown): SignInError {
  return new SignInError(`${what} (${reasonOf(cause)})`, { cause });
}

export function createGoogleIdentityProvider(options: {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  fetch?: typeof fetch; // tests pass a fake; left out, the real one
}): IdentityProvider {
  const { clientId, clientSecret, redirectUri } = options;
  const fetchFromGoogle = options.fetch ?? fetch;

  // Google's addresses and settings are looked up on first use, not at start-up, so the app boots
  // without Google being reachable. A failed lookup is forgotten so the next sign-in tries again.
  let configuration: Promise<client.Configuration> | undefined;

  function getConfiguration(): Promise<client.Configuration> {
    configuration ??= client
      .discovery(GOOGLE_ISSUER, clientId, undefined, client.ClientSecretPost(clientSecret), {
        // The library's options are a valid fetch init; TypeScript only disagrees about the body's type.
        [client.customFetch]: (url, init) => fetchFromGoogle(url, init as RequestInit),
      })
      .catch((cause: unknown) => {
        configuration = undefined;
        throw signInError('Could not load the Google sign-in settings', cause);
      });
    return configuration;
  }

  return {
    async start() {
      const config = await getConfiguration();
      try {
        const transaction: SignInTransaction = {
          state: client.randomState(),
          nonce: client.randomNonce(),
          codeVerifier: client.randomPKCECodeVerifier(),
        };
        const url = client.buildAuthorizationUrl(config, {
          redirect_uri: redirectUri,
          scope: 'openid email',
          // Always show the account chooser: a household shares one computer and several Google accounts.
          prompt: 'select_account',
          // PKCE ties the code to this browser; state and nonce are sent too, because state guards
          // the callback against forgery and nonce ties the ID token to this sign-in.
          code_challenge: await client.calculatePKCECodeChallenge(transaction.codeVerifier),
          code_challenge_method: 'S256',
          state: transaction.state,
          nonce: transaction.nonce,
        });
        return { url: url.href, transaction };
      } catch (cause) {
        throw signInError('Could not start the Google sign-in', cause);
      }
    },

    async finish(callbackUrl, transaction) {
      const config = await getConfiguration();
      try {
        // The library sends the URL it is given (minus the query) as the token request's redirect_uri,
        // and Google insists it equals the one used at the start. Behind a proxy the app may see a
        // different host than the public one, so rebuild the URL from the configured redirect URI.
        const received = new URL(redirectUri);
        received.search = callbackUrl.search;

        const tokens = await client.authorizationCodeGrant(config, received, {
          expectedState: transaction.state,
          expectedNonce: transaction.nonce,
          pkceCodeVerifier: transaction.codeVerifier,
        });

        // The library has checked the issuer, audience, expiry and nonce of the ID token. It does not
        // check the signature: the token came straight from Google's token endpoint over TLS.
        const claims = tokens.claims();
        if (typeof claims?.email !== 'string' || claims.email === '') {
          throw new Error('The ID token has no email');
        }
        return { email: claims.email, emailVerified: claims.email_verified === true };
      } catch (cause) {
        throw signInError('Google sign-in could not be completed', cause);
      }
    },
  };
}
