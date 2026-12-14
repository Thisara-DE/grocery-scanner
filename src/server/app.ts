// The HTTP API. It checks who is asking, checks the request body, hands the work to the
// PantryService, and turns every failure into the same JSON shape: { error: { code, message } }.
//
// Routes:
//   GET  /api/health      no sign-in needed
//   GET  /api/session     who is signed in, and whether they can sign out
//   GET  /api/pantry      the pantry snapshot
//   POST /api/operations  one command (add, use, recount, undo, ...)
//   POST /api/lookup      what the pantry knows about a scanned code
//   /api/bogo/...         the Publix BOGO tab: the saved ad, reading an upload, To buy marks
//                         (see bogo-routes.ts)
//   /api/wishlist/...     the household wishlist on that tab: the list, adding, removing and
//                         dismissing the notice (see wishlist-routes.ts)
// With Google sign-in on, auth-routes.ts adds /auth/google, /auth/google/callback and /auth/signout.
//
// With a `webRoot` it also serves the built web app from the same address, so the browser needs
// no CORS setup: the files, and index.html for every page address (the app draws the page).

import path from 'node:path';
import fastifyStatic from '@fastify/static';
import Fastify, {
  type FastifyInstance,
  type FastifyRequest,
  type FastifyServerOptions,
} from 'fastify';
import {
  hasZodFastifySchemaValidationErrors,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from '@fastify/type-provider-zod';
import { z } from 'zod';
import { RuleError } from '../domain/apply';
import { MAX_SCAN_LENGTH } from '../domain/barcode';
import { CommandSchema } from '../domain/commands';
import { ApiError } from './api-error';
import { registerAuthRoutes } from './auth-routes';
import type { BogoReadings } from './bogo-readings';
import { registerBogoRoutes } from './bogo-routes';
import type { BogoService } from './bogo-service';
import { JournalChangedError } from './file-store';
import { hostnameOf, normalizeEmail, normalizeHost, type Authenticator } from './auth';
import type { IdentityProvider } from './identity';
import type { ProductLookup } from './lookup';
import { OperationConflictError, type PantryService } from './service';
import { registerSession, sessionAuthenticator } from './session';
import type { WishlistService } from './wishlist-service';
import { registerWishlistRoutes } from './wishlist-routes';

/** Who signs in: exactly one of these. Giving both, or neither, does not compile. */
type SignInDependencies =
  | {
      /** The development login (or nobody at all). */
      authenticator: Authenticator;
      google?: never;
    }
  | {
      authenticator?: never;
      /** Google sign-in: the people come back from Google with a session cookie. */
      google: {
        provider: IdentityProvider;
        /** The 32-byte key that encrypts the cookie. */
        sessionKey: Buffer;
        /** The address the app is reached at (an origin, no trailing slash). */
        publicUrl: string;
      };
    };

export type AppDependencies = {
  service: PantryService;
  lookup: ProductLookup;
  /** The weekly BOGO ad. `readings` is null when uploading an ad is off. */
  bogo: { service: BogoService; readings: BogoReadings | null };
  /** The household wishlist. `checking` is 'on' when each new ad is checked against it. */
  wishlist: { service: WishlistService; checking: 'on' | 'off' };
  /** Emails allowed to use the pantry. Compared lower-case and trimmed. */
  allowlist: string[];
  /** Folder with the built web app (`dist/web`). Left out, the server is API-only. */
  webRoot?: string;
  /** True when the pantry is demo data. Shown to the web app by `GET /api/health`. */
  demo?: boolean;
  /** The commit this server was built from, reported by `GET /api/health`. Left out: unknown. */
  release?: string;
  /**
   * Hostnames a request may be addressed to ("localhost", "127.0.0.1", "::1", ...). Any other
   * Host header is refused with 403 before a route runs. Left out, the Host header is not checked.
   * Used with the development login, so a web page on another site cannot reach the server
   * through the browser (DNS rebinding).
   */
  allowedHosts?: string[];
  /** Fastify logger settings. Off by default, so tests stay quiet. */
  logger?: FastifyServerOptions['logger'];
} & SignInDependencies;

declare module 'fastify' {
  interface FastifyContextConfig {
    /** True for a route that needs no sign-in. Left out, the route is guarded. */
    public?: boolean;
  }
}

// Every JSON body. The BOGO page upload (bogo-routes.ts) has a larger limit of its own.
const BODY_LIMIT_BYTES = 64 * 1024;

/** Methods that only read, so they are not checked for a foreign Origin. */
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

// The scan is kept exactly as received (no trimming), but it must hold something other than
// spaces. The limit is the same one the commands use.
const LookupBodySchema = z.strictObject({
  raw: z
    .string({ error: 'Scan must be text' })
    .max(MAX_SCAN_LENGTH, `Scan must be ${MAX_SCAN_LENGTH} characters or fewer`)
    .refine((text) => text.trim().length > 0, 'Scan is required'),
});

const NOT_FOUND_MESSAGE = 'There is nothing at this address';

function errorBody(code: string, message: string) {
  return { error: { code, message } };
}

/** "quantity: Quantity must be a whole number from 1 to 999", from the first Zod problem. */
function describeFirstProblem(
  problems: readonly { instancePath: string; message?: string }[],
): string {
  const first = problems[0];
  const field = (first?.instancePath ?? '').split('/').filter(Boolean).join('.');
  const message = first?.message ?? 'The request is not valid';
  return field === '' ? message : `${field}: ${message}`;
}

export async function buildApp(deps: AppDependencies): Promise<FastifyInstance> {
  const app = Fastify({ bodyLimit: BODY_LIMIT_BYTES, logger: deps.logger ?? false });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  const allowed = new Set(deps.allowlist.map(normalizeEmail));
  const isHousehold = (email: string) => allowed.has(normalizeEmail(email));

  // Google sign-in reads who is asking from the cookie; the development login brings its own.
  const authenticator = deps.google === undefined ? deps.authenticator : sessionAuthenticator;

  /** Lets a household member through and returns their email; throws 401 or 403 for anybody else. */
  async function requireHousehold(request: FastifyRequest): Promise<string> {
    const email = await authenticator(request);
    if (email === null || email.trim() === '') {
      throw new ApiError(401, 'not_signed_in', 'Sign in to use the pantry');
    }
    if (!isHousehold(email)) {
      throw new ApiError(403, 'not_in_household', 'This account is not part of the household');
    }
    return email;
  }

  // Registered before the sign-in check, so it also covers public routes and unknown paths.
  if (deps.allowedHosts !== undefined) {
    const allowedHosts = new Set(deps.allowedHosts.map(normalizeHost));
    app.addHook('onRequest', async (request) => {
      const hostname = hostnameOf(request.headers.host);
      if (hostname === null || !allowedHosts.has(hostname)) {
        throw new ApiError(
          403,
          'host_not_allowed',
          'This address is not allowed to use the pantry',
        );
      }
    });
  }

  // The cookie is decoded by the session plugin's own onRequest hook, so the plugin is registered
  // (and awaited) before the guard below is added: hooks run in the order they were added.
  if (deps.google !== undefined) {
    const { sessionKey, publicUrl } = deps.google;
    await registerSession(app, { key: sessionKey, publicUrl });

    // A browser sends the cookie along with a form posted from any site. The cookie is SameSite=Lax,
    // which already holds those back, and this is the second lock: a change that names a different
    // Origin than this app is refused. A request with no Origin header (curl, a same-site GET) is
    // not made by a page on another site, so it passes.
    app.addHook('onRequest', async (request) => {
      const origin = request.headers.origin;
      if (SAFE_METHODS.has(request.method) || origin === undefined || origin === publicUrl) return;
      throw new ApiError(403, 'origin_not_allowed', 'This request came from another site');
    });
  }

  // Everything is guarded unless its route says `config: { public: true }`. The decision uses
  // the route Fastify matched, never the URL text: the router decodes the path and strips a
  // scheme and host, so `/%61pi/pantry` and `http://x/api/pantry` reach the same route as
  // `/api/pantry`. Unmatched requests are guarded too, so a stranger cannot tell which paths exist.
  app.addHook('onRequest', async (request) => {
    if (request.routeOptions.config?.public === true) return;
    await requireHousehold(request);
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof ApiError) {
      return reply.code(error.statusCode).send(errorBody(error.code, error.message));
    }
    if (hasZodFastifySchemaValidationErrors(error)) {
      return reply
        .code(400)
        .send(errorBody('invalid_request', describeFirstProblem(error.validation)));
    }
    if (error instanceof RuleError) {
      return reply.code(422).send(errorBody(error.code, error.message));
    }
    if (error instanceof OperationConflictError) {
      return reply
        .code(409)
        .send(
          errorBody(
            'operation_id_reused',
            'This operation id was already used for a different change',
          ),
        );
    }

    // Errors Fastify raises itself while reading the request (bad JSON, body too big, ...).
    const fastifyCode = (error as { code?: unknown }).code;
    const statusCode = (error as { statusCode?: unknown }).statusCode;
    if (fastifyCode === 'FST_ERR_CTP_BODY_TOO_LARGE') {
      return reply.code(413).send(errorBody('request_too_large', 'The request is too large'));
    }
    if (typeof statusCode === 'number' && statusCode >= 400 && statusCode < 500) {
      const message =
        fastifyCode === 'FST_ERR_CTP_INVALID_JSON_BODY' ||
        fastifyCode === 'FST_ERR_CTP_EMPTY_JSON_BODY'
          ? 'The request body must be valid JSON'
          : 'The request could not be read';
      return reply.code(400).send(errorBody('invalid_request', message));
    }

    // Anything else is our bug. The details go to the log, never to the client.
    request.log.error(error);
    return reply.code(500).send(errorBody('internal_error', 'Something went wrong on the server'));
  });

  app.setNotFoundHandler((_request, reply) => {
    return reply.code(404).send(errorBody('not_found', NOT_FOUND_MESSAGE));
  });

  const api = app.withTypeProvider<ZodTypeProvider>();

  // Fastify also adds a HEAD route for it, with the same config.
  api.get('/api/health', { config: { public: true } }, () => ({
    status: 'ok',
    demo: deps.demo ?? false,
    googleSignIn: deps.google !== undefined,
    release: deps.release ?? null,
  }));

  api.get('/api/session', async (request) => ({
    email: await requireHousehold(request),
    // Under the development login there is no session to end.
    canSignOut: deps.google !== undefined,
  }));

  api.get('/api/pantry', () => deps.service.snapshot());

  api.post('/api/operations', { schema: { body: CommandSchema } }, async (request) => {
    try {
      return await deps.service.execute(request.body);
    } catch (error) {
      // Rule and conflict errors are answers to the caller; the error handler sends them.
      if (error instanceof RuleError || error instanceof OperationConflictError) throw error;
      // Everything else came from saving: the one thing execute does that can fail.
      request.log.error(error);
      if (error instanceof JournalChangedError) {
        // Its own code: waiting will not clear it, only a restart that loads the file again.
        throw new ApiError(
          409,
          'journal_changed',
          'The pantry file was changed outside this app. Nothing was changed; restart the app',
        );
      }
      throw new ApiError(
        503,
        'store_unavailable',
        'The pantry could not be saved. Nothing was changed; try again in a moment',
      );
    }
  });

  api.post('/api/lookup', { schema: { body: LookupBodySchema } }, (request) =>
    deps.lookup.lookup(request.body.raw, deps.service.snapshot().products),
  );

  registerBogoRoutes(app, deps.bogo);
  registerWishlistRoutes(app, deps.wishlist);

  if (deps.google !== undefined) {
    registerAuthRoutes(app, {
      provider: deps.google.provider,
      publicUrl: deps.google.publicUrl,
      isHousehold,
    });
  }

  if (deps.webRoot !== undefined) serveWebApp(app, path.resolve(deps.webRoot), requireHousehold);

  return app;
}

/** True for a file in the web root's `assets` folder, where Vite puts its hashed files. */
function isHashedAsset(webRoot: string, filePath: string): boolean {
  const [firstFolder] = path.relative(webRoot, filePath).split(path.sep);
  return firstFolder === 'assets';
}

// Serves the built web app. Its routes are public (the app shell must load before anybody signs
// in); every /api route stays guarded, and an unknown /api address still gets the guard first.
function serveWebApp(
  app: FastifyInstance,
  webRoot: string,
  requireHousehold: (request: FastifyRequest) => Promise<unknown>,
): void {
  // A separate scope, so the "public" mark below applies only to the web app's own routes.
  void app.register(async (web) => {
    // @fastify/static cannot be given route config, so mark each of its routes public here.
    web.addHook('onRoute', (route) => {
      route.config = { ...route.config, public: true };
    });

    // One exact route per built file, found when the server starts (wildcard: false).
    await web.register(fastifyStatic, {
      root: webRoot,
      wildcard: false,
      cacheControl: false,
      // Vite puts a hash in every /assets file name, so a name never changes its content and
      // may be kept for a year. Everything else (index.html, sw.js, the manifest) is re-checked
      // every time, so an update reaches the household on its next visit.
      setHeaders: (reply, filePath) => {
        reply.header(
          'cache-control',
          isHashedAsset(webRoot, filePath) ? 'public, max-age=31536000, immutable' : 'no-cache',
        );
      },
    });

    // Every other GET: a page address the React app draws itself, so it gets index.html.
    // The path is the one the router matched and decoded, so `/%61pi/x` counts as /api/x.
    web.get('/*', { config: { public: true } }, async (request, reply) => {
      const wildcard = (request.params as { '*'?: string })['*'] ?? '';
      const [firstFolder] = wildcard.split('/').filter((segment) => segment !== '');

      if (firstFolder === 'api') {
        // Same answer as without a web app: 401 for strangers, 404 for the household.
        await requireHousehold(request);
        throw new ApiError(404, 'not_found', NOT_FOUND_MESSAGE);
      }
      // A built file that is not there (an old hash) must fail, not come back as a page.
      if (firstFolder === 'assets') throw new ApiError(404, 'not_found', NOT_FOUND_MESSAGE);

      return reply
        .header('cache-control', 'no-cache')
        .type('text/html; charset=utf-8')
        .sendFile('index.html', webRoot);
    });
  });
}
