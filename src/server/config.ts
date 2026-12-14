// Reads the server settings from environment variables and checks them, so a typo stops the
// server at start-up with a message that names the variable, not later with a strange failure.

import path from 'node:path';
import { z } from 'zod';
import { isLoopbackHost } from './auth';
import { bogoFilePath } from './bogo-store';
import { wishlistFilePath } from './wishlist-store';

export interface Config {
  port: number;
  host: string;
  dataFile: string;
  /** Emails allowed to use the pantry, as written (they are compared lower-case later). */
  allowlist: string[];
  /** Development only: the email every request is treated as coming from. null means nobody. */
  devUserEmail: string | null;
  timeZone: string;
  nodeEnv: string;
  /** Folder holding the built web app. The server serves it only if the folder exists. */
  webRoot: string;
  /** True when the data file is demo data: the app shows a banner saying so. */
  demo: boolean;
  /** 'off' never asks Open Food Facts about a scan (used by the end-to-end tests). */
  productLookup: 'on' | 'off';
  /** The key for Claude, or null when none is set. It must never be logged or put in a message. */
  anthropicApiKey: string | null;
  /** The Claude model that sorts products into types. */
  productSortModel: string;
  /** What PRODUCT_SORTING says, before the key and demo mode are taken into account. */
  productSortingSwitch: 'on' | 'off';
  /** True only when PRODUCT_SORTING is not "off", a key is set and demo mode is off. */
  productSorting: boolean;
  /** What BOGO_READING says, before the key, the reader and demo mode are taken into account. */
  bogoReadingSwitch: 'on' | 'off';
  /** 'canned' is a fixed test reader that never calls Claude (development login only). */
  bogoReader: 'claude' | 'canned';
  /** True only when BOGO_READING is not "off", demo mode is off, and there is a key or the canned reader. */
  bogoReading: boolean;
  /** The Claude model that reads weekly ad pages and matches items to the pantry. */
  bogoModel: string;
  /** The saved ad, in its own file beside the pantry file. */
  bogoFile: string;
  /** The household wishlist, in its own file beside the pantry file. */
  wishlistFile: string;
  /**
   * True when the development login is open to the network on purpose: DEV_USER_EMAIL is set,
   * HOST is not this computer, and ALLOW_DEV_LOGIN_ON_NETWORK=true. main.ts warns loudly.
   */
  devLoginOnNetwork: boolean;
  /** How people sign in. 'none' means every inventory request is refused. */
  signIn: 'google' | 'development' | 'none';
  /** The app's public origin, e.g. "https://pantry.up.railway.app" (no trailing slash), or null. */
  publicUrl: string | null;
  google: { clientId: string; clientSecret: string } | null;
  /** 32 bytes for the sign-in cookie, or null. */
  sessionKey: Buffer | null;
  /**
   * On Railway, where the volume should be mounted (the data file is inside it). main.ts checks
   * that something is really mounted there before opening the pantry. null elsewhere.
   */
  volumeMountPath: string | null;
}

/** A setting is missing or wrong. The message is written for the person starting the server. */
export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

const emailSchema = z.email();

/** An empty value (`PORT=` in a .env file) counts as not set. */
function valueOf(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const value = env[name]?.trim();
  return value === '' ? undefined : value;
}

function parsePort(text: string): number {
  const port = Number(text);
  if (!/^\d+$/.test(text) || port < 1 || port > 65535) {
    throw new ConfigError(`PORT must be a whole number from 1 to 65535, but it is "${text}"`);
  }
  return port;
}

function parseAllowlist(text: string | undefined): string[] {
  const emails = (text ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '');
  if (emails.length === 0) {
    throw new ConfigError('HOUSEHOLD_ALLOWLIST must list at least one email, separated by commas');
  }
  for (const email of emails) {
    if (!emailSchema.safeParse(email).success) {
      throw new ConfigError(`HOUSEHOLD_ALLOWLIST has "${email}", which is not a valid email`);
    }
  }
  return emails;
}

function parseTimeZone(text: string): string {
  try {
    // Intl throws a RangeError for a time zone it does not know.
    new Intl.DateTimeFormat('en-CA', { timeZone: text });
  } catch {
    throw new ConfigError(`HOUSEHOLD_TIMEZONE "${text}" is not a time zone, e.g. America/Chicago`);
  }
  return text;
}

/** Only the exact word "true" turns demo mode on, so a typo cannot quietly switch it off or on. */
function parseDemo(text: string | undefined): boolean {
  if (text === undefined) return false;
  if (text !== 'true') {
    throw new ConfigError(`PANTRY_DEMO must be "true" or left unset, but it is "${text}"`);
  }
  return true;
}

/** Only the exact word "true" opts in, like PANTRY_DEMO. */
function parseAllowDevLoginOnNetwork(text: string | undefined): boolean {
  if (text === undefined) return false;
  if (text !== 'true') {
    throw new ConfigError(
      `ALLOW_DEV_LOGIN_ON_NETWORK must be "true" or left unset, but it is "${text}"`,
    );
  }
  return true;
}

function parseProductLookup(text: string | undefined): 'on' | 'off' {
  if (text === undefined || text === 'on') return 'on';
  if (text === 'off') return 'off';
  throw new ConfigError(`PRODUCT_LOOKUP must be "on" or "off", but it is "${text}"`);
}

/** Like PRODUCT_LOOKUP. The message names only this variable and its value, never the API key. */
function parseProductSorting(text: string | undefined): 'on' | 'off' {
  if (text === undefined || text === 'on') return 'on';
  if (text === 'off') return 'off';
  throw new ConfigError(`PRODUCT_SORTING must be "on" or "off", but it is "${text}"`);
}

/** Like PRODUCT_SORTING. The message names only this variable and its value, never the API key. */
function parseBogoReading(text: string | undefined): 'on' | 'off' {
  if (text === undefined || text === 'on') return 'on';
  if (text === 'off') return 'off';
  throw new ConfigError(`BOGO_READING must be "on" or "off", but it is "${text}"`);
}

/**
 * The canned reader returns fixed items and never calls Claude, so it exists for the end-to-end
 * tests. It is refused anywhere but the development login, so a public server cannot run it.
 */
function parseBogoReader(
  text: string | undefined,
  devLogin: boolean,
  production: boolean,
): 'claude' | 'canned' {
  if (text === undefined || text === 'claude') return 'claude';
  if (text !== 'canned') {
    throw new ConfigError(`BOGO_READER must be "claude" or "canned", but it is "${text}"`);
  }
  if (!devLogin || production) {
    throw new ConfigError(
      'BOGO_READER=canned is only for the development login (DEV_USER_EMAIL set, not in production)',
    );
  }
  return 'canned';
}

/** The address the app is reached at, reduced to its origin so later code can compare it exactly. */
function parsePublicUrl(text: string): string {
  const notAnOrigin = new ConfigError(
    'PUBLIC_URL must be an address like https://pantry.example with nothing after the host',
  );
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw notAnOrigin;
  }
  // A bare host such as "https://pantry.example" parses with the path "/", which is fine.
  if (url.origin === 'null' || url.pathname !== '/' || url.search !== '' || url.hash !== '') {
    throw notAnOrigin;
  }
  // Plain http would send the sign-in cookie in the clear, so only this computer may use it.
  const isLocal = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLocal)) {
    throw new ConfigError(
      'PUBLIC_URL must start with https:// (http:// is allowed only for localhost)',
    );
  }
  return url.origin;
}

/** 64 hex characters are 32 random bytes. The message never shows the value: it is a secret. */
function parseSessionKey(text: string): Buffer {
  if (!/^[0-9a-f]{64}$/i.test(text)) {
    throw new ConfigError('SESSION_KEY must be 64 hexadecimal characters (32 random bytes)');
  }
  return Buffer.from(text, 'hex');
}

/**
 * On Railway the disk is wiped at every deploy except a mounted volume, so a data file anywhere
 * else would silently lose the pantry. posix paths keep this check the same on any computer.
 */
function checkDataFileIsOnVolume(dataFile: string, mountPath: string | undefined): void {
  if (mountPath === undefined) {
    throw new ConfigError(
      'No volume is attached to this Railway service, so the pantry would be lost at the next deploy. ' +
        'Attach a volume and put PANTRY_DATA_FILE inside it',
    );
  }
  const relative = path.posix.relative(mountPath, path.posix.normalize(dataFile));
  const inside =
    path.posix.isAbsolute(dataFile) &&
    relative !== '' &&
    relative !== '..' &&
    !relative.startsWith('../');
  if (!inside) {
    throw new ConfigError(
      `PANTRY_DATA_FILE "${dataFile}" is outside the volume at "${mountPath}", so the pantry would be lost at the next deploy`,
    );
  }
}

/**
 * Variables Railway sets in every service it runs. Any one of them counts, so a single renamed or
 * missing variable cannot quietly switch the volume checks off. The CLI's own RAILWAY_TOKEN and
 * RAILWAY_API_TOKEN are left out: a developer's shell may hold them on any computer.
 */
const RAILWAY_RUNTIME_VARIABLES = [
  'RAILWAY_ENVIRONMENT_ID',
  'RAILWAY_ENVIRONMENT_NAME',
  'RAILWAY_PROJECT_ID',
  'RAILWAY_SERVICE_ID',
  'RAILWAY_DEPLOYMENT_ID',
  'RAILWAY_REPLICA_ID',
  'RAILWAY_VOLUME_MOUNT_PATH',
  'RAILWAY_VOLUME_NAME',
] as const;

function isOnRailway(env: NodeJS.ProcessEnv): boolean {
  return RAILWAY_RUNTIME_VARIABLES.some((name) => valueOf(env, name) !== undefined);
}

/**
 * The one start-up line about product sorting. When it is off, the reason is the first of: demo
 * data, PRODUCT_SORTING=off, no key. It names the model and never the key.
 */
export function sortingStartLine(
  config: Pick<Config, 'productSorting' | 'productSortModel' | 'productSortingSwitch' | 'demo'>,
): string {
  if (config.productSorting) return `Product sorting is on, using ${config.productSortModel}.`;
  // Sorting is off, so one of the three conditions failed; name the first in this order.
  const reason = config.demo
    ? 'this is the demo'
    : config.productSortingSwitch === 'off'
      ? 'PRODUCT_SORTING is off'
      : 'ANTHROPIC_API_KEY is not set';
  return `Product sorting is off: ${reason}.`;
}

/**
 * The one start-up line about reading BOGO ads. When it is off, the reason is the first of: demo
 * data, BOGO_READING=off, no key. It names the model and never the key.
 */
export function bogoStartLine(
  config: Pick<Config, 'bogoReading' | 'bogoReader' | 'bogoModel' | 'bogoReadingSwitch' | 'demo'>,
): string {
  if (config.bogoReading) {
    return config.bogoReader === 'canned'
      ? 'Reading BOGO ads is on, with the canned test reader.'
      : `Reading BOGO ads is on, using ${config.bogoModel}.`;
  }
  // Reading is off, so one of the conditions failed; name the first in this order.
  const reason = config.demo
    ? 'this is the demo'
    : config.bogoReadingSwitch === 'off'
      ? 'BOGO_READING is off'
      : 'ANTHROPIC_API_KEY is not set';
  return `Reading BOGO ads is off: ${reason}.`;
}

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const nodeEnv = valueOf(env, 'NODE_ENV') ?? 'development';
  // Compared without regard to case, so "Production" cannot slip past.
  const production = nodeEnv.toLowerCase() === 'production';

  const port = valueOf(env, 'PORT');
  const devUserEmail = valueOf(env, 'DEV_USER_EMAIL');
  const timeZone = valueOf(env, 'HOUSEHOLD_TIMEZONE');
  const publicUrl = valueOf(env, 'PUBLIC_URL');
  const googleClientId = valueOf(env, 'GOOGLE_CLIENT_ID');
  const googleClientSecret = valueOf(env, 'GOOGLE_CLIENT_SECRET');
  const sessionKey = valueOf(env, 'SESSION_KEY');

  if (production) {
    // The development login treats every request as the household, so it must never be public.
    if (devUserEmail !== undefined) {
      throw new ConfigError(
        'DEV_USER_EMAIL must not be set in production: the development login would let anyone in',
      );
    }
    // Checked in this order, so the first one missing is the one named.
    const required = {
      PUBLIC_URL: publicUrl,
      GOOGLE_CLIENT_ID: googleClientId,
      GOOGLE_CLIENT_SECRET: googleClientSecret,
      SESSION_KEY: sessionKey,
      HOUSEHOLD_TIMEZONE: timeZone,
    };
    for (const [name, value] of Object.entries(required)) {
      if (value === undefined) throw new ConfigError(`${name} is required in production`);
    }
  }

  if ((googleClientId !== undefined) !== (googleClientSecret !== undefined)) {
    throw new ConfigError('GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be set together');
  }
  const useGoogle = googleClientId !== undefined && googleClientSecret !== undefined;
  if (useGoogle) {
    if (devUserEmail !== undefined) {
      throw new ConfigError('Set either the Google sign-in values or DEV_USER_EMAIL, not both');
    }
    if (publicUrl === undefined)
      throw new ConfigError('PUBLIC_URL is required with Google sign-in');
    if (sessionKey === undefined)
      throw new ConfigError('SESSION_KEY is required with Google sign-in');
  }
  const parsedPublicUrl = publicUrl === undefined ? null : parsePublicUrl(publicUrl);
  const parsedSessionKey = sessionKey === undefined ? null : parseSessionKey(sessionKey);

  const dataFile = valueOf(env, 'PANTRY_DATA_FILE') ?? 'data/pantry.json';
  let volumeMountPath: string | null = null;
  if (isOnRailway(env)) {
    const mountPath = valueOf(env, 'RAILWAY_VOLUME_MOUNT_PATH');
    checkDataFileIsOnVolume(dataFile, mountPath);
    // checkDataFileIsOnVolume throws when it is missing, so it is set here.
    volumeMountPath = mountPath ?? null;
  }

  if (devUserEmail !== undefined && !emailSchema.safeParse(devUserEmail).success) {
    throw new ConfigError(`DEV_USER_EMAIL "${devUserEmail}" is not a valid email`);
  }

  const host = valueOf(env, 'HOST') ?? '127.0.0.1';
  const allowOnNetwork = parseAllowDevLoginOnNetwork(valueOf(env, 'ALLOW_DEV_LOGIN_ON_NETWORK'));
  // The development login treats every request as the household, so anyone who can reach the
  // server could read and change the pantry. Keep it on this computer unless told otherwise.
  const devLoginOnNetwork = devUserEmail !== undefined && !isLoopbackHost(host);
  if (devLoginOnNetwork && !allowOnNetwork) {
    throw new ConfigError(
      `DEV_USER_EMAIL is set but HOST is "${host}", which other devices can reach. The development ` +
        'login gives everyone who connects full access to the pantry. Use HOST=127.0.0.1, or set ' +
        'ALLOW_DEV_LOGIN_ON_NETWORK=true if you accept that',
    );
  }

  const demo = parseDemo(valueOf(env, 'PANTRY_DEMO'));
  const anthropicApiKey = valueOf(env, 'ANTHROPIC_API_KEY') ?? null;
  // Sorting needs a key, and demo data is never sent to Claude.
  const productSortingSwitch = parseProductSorting(valueOf(env, 'PRODUCT_SORTING'));
  const productSorting = productSortingSwitch === 'on' && anthropicApiKey !== null && !demo;
  // Reading an ad needs a key (or the canned test reader, which needs none); demo data never
  // leaves the machine.
  const bogoReadingSwitch = parseBogoReading(valueOf(env, 'BOGO_READING'));
  const bogoReader = parseBogoReader(
    valueOf(env, 'BOGO_READER'),
    devUserEmail !== undefined,
    production,
  );
  const bogoReading =
    bogoReadingSwitch === 'on' && !demo && (anthropicApiKey !== null || bogoReader === 'canned');

  return {
    port: port === undefined ? 3000 : parsePort(port),
    host,
    dataFile,
    allowlist: parseAllowlist(valueOf(env, 'HOUSEHOLD_ALLOWLIST')),
    devUserEmail: devUserEmail ?? null,
    timeZone:
      timeZone === undefined
        ? Intl.DateTimeFormat().resolvedOptions().timeZone
        : parseTimeZone(timeZone),
    nodeEnv,
    webRoot: valueOf(env, 'WEB_ROOT') ?? 'dist/web',
    demo,
    productLookup: parseProductLookup(valueOf(env, 'PRODUCT_LOOKUP')),
    anthropicApiKey,
    productSortModel: valueOf(env, 'PRODUCT_SORT_MODEL') ?? 'claude-opus-5-5',
    productSortingSwitch,
    productSorting,
    bogoReadingSwitch,
    bogoReader,
    bogoReading,
    bogoModel: valueOf(env, 'BOGO_MODEL') ?? 'claude-opus-5-5',
    bogoFile: bogoFilePath(dataFile),
    wishlistFile: wishlistFilePath(dataFile),
    devLoginOnNetwork,
    signIn: useGoogle ? 'google' : devUserEmail !== undefined ? 'development' : 'none',
    publicUrl: parsedPublicUrl,
    google: useGoogle ? { clientId: googleClientId, clientSecret: googleClientSecret } : null,
    sessionKey: parsedSessionKey,
    volumeMountPath,
  };
}
