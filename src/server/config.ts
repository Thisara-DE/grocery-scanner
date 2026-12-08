// Reads the server settings from environment variables and checks them, so a typo stops the
// server at start-up with a message that names the variable, not later with a strange failure.

import { z } from 'zod';
import { isLoopbackHost } from './auth';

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
  /**
   * True when the development login is open to the network on purpose: DEV_USER_EMAIL is set,
   * HOST is not this computer, and ALLOW_DEV_LOGIN_ON_NETWORK=true. main.ts warns loudly.
   */
  devLoginOnNetwork: boolean;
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

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const nodeEnv = valueOf(env, 'NODE_ENV') ?? 'development';
  // Without Google sign-in the only way in is the development login, which must never be public.
  // Compared without regard to case, so "Production" cannot slip past.
  if (nodeEnv.toLowerCase() === 'production') {
    throw new ConfigError('Google sign-in is not implemented; refusing to start in production');
  }

  const port = valueOf(env, 'PORT');
  const devUserEmail = valueOf(env, 'DEV_USER_EMAIL');
  const timeZone = valueOf(env, 'HOUSEHOLD_TIMEZONE');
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

  return {
    port: port === undefined ? 3000 : parsePort(port),
    host,
    dataFile: valueOf(env, 'PANTRY_DATA_FILE') ?? 'data/pantry.json',
    allowlist: parseAllowlist(valueOf(env, 'HOUSEHOLD_ALLOWLIST')),
    devUserEmail: devUserEmail ?? null,
    timeZone:
      timeZone === undefined
        ? Intl.DateTimeFormat().resolvedOptions().timeZone
        : parseTimeZone(timeZone),
    nodeEnv,
    webRoot: valueOf(env, 'WEB_ROOT') ?? 'dist/web',
    demo: parseDemo(valueOf(env, 'PANTRY_DEMO')),
    productLookup: parseProductLookup(valueOf(env, 'PRODUCT_LOOKUP')),
    devLoginOnNetwork,
  };
}
