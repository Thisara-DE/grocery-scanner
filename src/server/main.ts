// Starts the server: reads the settings, opens the pantry file, and listens for requests.
// Kept thin on purpose; the parts that matter are tested where they live.

import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import Anthropic from '@anthropic-ai/sdk';
import { buildApp } from './app';
import { devAllowedHostnames, devAuthenticator, signedOutAuthenticator } from './auth';
import { cannedPageReader, cannedStockMatcher, cannedWishChecker } from './bogo-canned';
import { BogoMatcher } from './bogo-matcher';
import { BogoReadings } from './bogo-readings';
import { BogoService } from './bogo-service';
import { BogoFileStore } from './bogo-store';
import { createClaudePageReader, createClaudeStockMatcher } from './claude-bogo';
import { createClaudeWishChecker } from './claude-wishlist';
import { createClaudeClassifier } from './claude-classifier';
import { bogoStartLine, ConfigError, loadConfig, sortingStartLine, type Config } from './config';
import { FileStore } from './file-store';
import { createGoogleIdentityProvider } from './identity';
import { logRequest } from './logging';
import { createProductLookup } from './lookup';
import { catalogUserAgent, createOpenFoodFactsClient } from './open-food-facts';
import { ProductSorter } from './product-sorter';
import { parseRelease } from './release';
import { PantryService } from './service';
import { StoreCorruptError } from './store';
import { checkVolumeIsMounted } from './volume';
import { WishlistChecker } from './wishlist-checker';
import { WishlistService } from './wishlist-service';
import { WishlistFileStore } from './wishlist-store';

/** Prints what went wrong in plain words and stops, with a non-zero code so scripts notice. */
function stopWith(message: string): never {
  console.error(message);
  process.exit(1);
}

/** The version in package.json, so the catalog sees which release is asking. */
function appVersion(): string {
  const packageJson = JSON.parse(
    readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
  ) as { version: string };
  return packageJson.version;
}

/** The commit the deploy job wrote into RELEASE next to package.json, or null (local runs). */
function appRelease(): string | null {
  const file = new URL('../../RELEASE', import.meta.url);
  return parseRelease(existsSync(file) ? readFileSync(file, 'utf8') : null);
}

/**
 * Who signs in. With Google configured, people come back from Google with a session cookie (loadConfig
 * has already made sure the address and key exist). Otherwise the development login, or nobody.
 */
function signInSettings(config: Config) {
  if (config.signIn === 'google' && config.google && config.publicUrl && config.sessionKey) {
    return {
      google: {
        provider: createGoogleIdentityProvider({
          clientId: config.google.clientId,
          clientSecret: config.google.clientSecret,
          redirectUri: `${config.publicUrl}/auth/google/callback`,
        }),
        sessionKey: config.sessionKey,
        publicUrl: config.publicUrl,
      },
    };
  }
  return {
    // With no DEV_USER_EMAIL nobody is signed in, so every inventory request is refused.
    authenticator:
      config.devUserEmail === null ? signedOutAuthenticator : devAuthenticator(config.devUserEmail),
    // The development login is only for this computer: refuse any other Host header.
    ...(config.devUserEmail === null ? {} : { allowedHosts: devAllowedHostnames(config.host) }),
  };
}

async function main(): Promise<void> {
  const config = loadConfig(process.env);
  const release = appRelease();
  if (config.volumeMountPath !== null) {
    // The variable says a volume exists; the mount table says whether it is really there (F9).
    checkVolumeIsMounted(config.volumeMountPath, () => readFileSync('/proc/self/mounts', 'utf8'));
    console.log(
      `Pantry file ${config.dataFile} is on the volume mounted at ${config.volumeMountPath}.`,
    );
  } else {
    // Said out loud, so a volume check that was skipped can never look like one that passed (F6).
    console.log(
      `Not running on Railway, so no volume checks were made. Pantry file: ${config.dataFile}.`,
    );
  }

  const service = new PantryService(
    new FileStore(config.dataFile),
    () => new Date(),
    config.timeZone,
  );
  await service.init();

  // Sorting is a helper that runs in the background: the app works the same with it off, with no
  // key, or with Claude unreachable. The line says which, and never shows the key.
  console.log(sortingStartLine(config));
  if (config.productSorting) {
    const sorter = new ProductSorter({
      service,
      classifier: createClaudeClassifier({
        // The classifier also sets the time limit and no retries on each call; these are the same
        // limits for any call that is made some other way.
        client: new Anthropic({ apiKey: config.anthropicApiKey, timeout: 30_000, maxRetries: 0 }),
        model: config.productSortModel,
      }),
      now: Date.now,
      newOperationId: randomUUID,
      log: console.log,
    });
    service.setSortingStatus(() => sorter.status());
    sorter.start();
  }

  // The BOGO ad has its own file, so a damaged one cannot stop the pantry: the app starts with no ad.
  const bogoService = new BogoService(
    new BogoFileStore(config.bogoFile, console.log),
    () => new Date(),
    console.log,
  );
  await bogoService.init();

  // Reading an ad is off with no key, with BOGO_READING=off and in the demo; the rest of the tab
  // (the saved ad and its To buy list) works either way. The line says which, never the key.
  console.log(bogoStartLine(config));
  const bogoReadings = config.bogoReading
    ? new BogoReadings({
        reader:
          config.bogoReader === 'canned'
            ? cannedPageReader()
            : createClaudePageReader({
                // Its own client: the page calls set their own time limit, and no retries.
                client: new Anthropic({
                  apiKey: config.anthropicApiKey,
                  timeout: 90_000,
                  maxRetries: 0,
                }),
                model: config.bogoModel,
              }),
        bogo: bogoService,
        pantry: service,
        now: Date.now,
        newId: randomUUID,
      })
    : null;

  // Matching the ad to the pantry is a helper too: with no key or no Claude the tab says "Stock not
  // checked" and nothing else changes. It starts only when reading ads is on.
  if (config.bogoReading) {
    new BogoMatcher({
      bogo: bogoService,
      pantry: service,
      matcher:
        config.bogoReader === 'canned'
          ? cannedStockMatcher()
          : createClaudeStockMatcher({
              // Its own client: the match call sets its own time limit, and no retries.
              client: new Anthropic({
                apiKey: config.anthropicApiKey,
                timeout: 60_000,
                maxRetries: 0,
              }),
              model: config.bogoModel,
            }),
      now: Date.now,
      log: console.log,
    }).start();
  }

  // The wishlist has its own file too. init never rejects: a file that cannot be read leaves the
  // wishlist unavailable (the tab says so and the file is untouched), it does not stop the app. It
  // must finish before the server listens and before the checker starts, because until then the
  // service refuses every change.
  const wishlistService = new WishlistService(
    new WishlistFileStore(config.wishlistFile, console.log),
    () => new Date(),
    () => `wsh_${randomUUID().replaceAll('-', '')}`,
    console.log,
  );
  await wishlistService.init();

  // Checking the ad against the wishlist is a helper like the stock matcher, and starts under the same
  // condition, with the same client settings and model.
  if (config.bogoReading) {
    new WishlistChecker({
      wishlist: wishlistService,
      bogo: bogoService,
      pantry: service,
      checker:
        config.bogoReader === 'canned'
          ? cannedWishChecker()
          : createClaudeWishChecker({
              // Its own client: the check call sets its own time limit, and no retries.
              client: new Anthropic({
                apiKey: config.anthropicApiKey,
                timeout: 60_000,
                maxRetries: 0,
              }),
              model: config.bogoModel,
            }),
      now: Date.now,
      log: console.log,
    }).start();
  }

  // The built web app is optional: during `npm run dev` Vite serves it, so the server is API-only.
  const serveWeb = existsSync(config.webRoot);
  if (!serveWeb) {
    console.log(`No web app found at ${config.webRoot}: serving the API only (run npm run build).`);
  }

  const app = await buildApp({
    service,
    // PRODUCT_LOOKUP=off keeps scans away from the internet (the end-to-end tests use it). The
    // household's own products are still recognised; only the public catalog is skipped.
    lookup: createProductLookup(
      config.productLookup === 'off'
        ? null
        : createOpenFoodFactsClient({
            fetch: globalThis.fetch,
            now: Date.now,
            userAgent: catalogUserAgent(appVersion(), config.publicUrl),
          }),
    ),
    bogo: { service: bogoService, readings: bogoReadings },
    wishlist: { service: wishlistService, checking: config.bogoReading ? 'on' : 'off' },
    allowlist: config.allowlist,
    ...signInSettings(config),
    demo: config.demo,
    ...(release === null ? {} : { release }),
    ...(serveWeb ? { webRoot: config.webRoot } : {}),
    // The default request log would record the Google callback's one-time ?code=, so log without queries.
    logger: { serializers: { req: logRequest } },
  });

  if (config.devLoginOnNetwork) {
    console.warn(
      `WARNING: the development login is open to the network on ${config.host}. Anyone who can ` +
        'reach this computer can read and change the pantry. Stop the server unless you trust the network.',
    );
  }

  // Fastify logs "Server listening at <url>" itself once the port is open.
  await app.listen({ host: config.host, port: config.port });
}

try {
  await main();
} catch (error) {
  if (error instanceof ConfigError) {
    stopWith(`Cannot start: ${error.message}`);
  }
  if (error instanceof StoreCorruptError) {
    // A permissions error reaches here wrapped as "corrupt", so the real reason is the cause.
    const reason = error.cause instanceof Error ? ` (${error.cause.message})` : '';
    stopWith(`Cannot start: the pantry file could not be read. ${error.message}${reason}`);
  }
  throw error;
}
