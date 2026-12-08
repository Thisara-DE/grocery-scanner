// Starts the server: reads the settings, opens the pantry file, and listens for requests.
// Kept thin on purpose; the parts that matter are tested where they live.

import { existsSync } from 'node:fs';
import { buildApp } from './app';
import { devAllowedHostnames, devAuthenticator, signedOutAuthenticator } from './auth';
import { ConfigError, loadConfig } from './config';
import { FileStore } from './file-store';
import { createProductLookup } from './lookup';
import { createOpenFoodFactsClient } from './open-food-facts';
import { PantryService } from './service';
import { StoreCorruptError } from './store';

/** Prints what went wrong in plain words and stops, with a non-zero code so scripts notice. */
function stopWith(message: string): never {
  console.error(message);
  process.exit(1);
}

async function main(): Promise<void> {
  const config = loadConfig(process.env);

  const service = new PantryService(
    new FileStore(config.dataFile),
    () => new Date(),
    config.timeZone,
  );
  await service.init();

  // The built web app is optional: during `npm run dev` Vite serves it, so the server is API-only.
  const serveWeb = existsSync(config.webRoot);
  if (!serveWeb) {
    console.log(`No web app found at ${config.webRoot}: serving the API only (run npm run build).`);
  }

  const app = buildApp({
    service,
    // PRODUCT_LOOKUP=off keeps scans away from the internet (the end-to-end tests use it). The
    // household's own products are still recognised; only the public catalog is skipped.
    lookup: createProductLookup(
      config.productLookup === 'off'
        ? null
        : createOpenFoodFactsClient({ fetch: globalThis.fetch, now: Date.now }),
    ),
    // With no DEV_USER_EMAIL nobody is signed in, so every inventory request is refused.
    authenticator:
      config.devUserEmail === null ? signedOutAuthenticator : devAuthenticator(config.devUserEmail),
    allowlist: config.allowlist,
    // The development login is only for this computer: refuse any other Host header.
    ...(config.devUserEmail === null ? {} : { allowedHosts: devAllowedHostnames(config.host) }),
    demo: config.demo,
    ...(serveWeb ? { webRoot: config.webRoot } : {}),
    logger: true,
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
