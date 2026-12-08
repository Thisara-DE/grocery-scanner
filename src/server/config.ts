// Reads the server settings from environment variables and checks them, so a typo stops the
// server at start-up with a message that names the variable, not later with a strange failure.

import { z } from 'zod';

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

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const nodeEnv = valueOf(env, 'NODE_ENV') ?? 'development';
  // Without Google sign-in the only way in is the development login, which must never be public.
  if (nodeEnv === 'production') {
    throw new ConfigError('Google sign-in is not implemented; refusing to start in production');
  }

  const port = valueOf(env, 'PORT');
  const devUserEmail = valueOf(env, 'DEV_USER_EMAIL');
  const timeZone = valueOf(env, 'HOUSEHOLD_TIMEZONE');
  if (devUserEmail !== undefined && !emailSchema.safeParse(devUserEmail).success) {
    throw new ConfigError(`DEV_USER_EMAIL "${devUserEmail}" is not a valid email`);
  }

  return {
    port: port === undefined ? 3000 : parsePort(port),
    host: valueOf(env, 'HOST') ?? '127.0.0.1',
    dataFile: valueOf(env, 'PANTRY_DATA_FILE') ?? 'data/pantry.json',
    allowlist: parseAllowlist(valueOf(env, 'HOUSEHOLD_ALLOWLIST')),
    devUserEmail: devUserEmail ?? null,
    timeZone:
      timeZone === undefined
        ? Intl.DateTimeFormat().resolvedOptions().timeZone
        : parseTimeZone(timeZone),
    nodeEnv,
  };
}
