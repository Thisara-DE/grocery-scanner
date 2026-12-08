import { describe, expect, it } from 'vitest';
import { loadConfig } from './config';

const valid = { HOUSEHOLD_ALLOWLIST: 'one@example.com' };

describe('loadConfig defaults', () => {
  it('needs only the allowlist and fills in the rest', () => {
    const config = loadConfig(valid);

    expect(config).toEqual({
      port: 3000,
      host: '127.0.0.1',
      dataFile: 'data/pantry.json',
      allowlist: ['one@example.com'],
      devUserEmail: null,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      nodeEnv: 'development',
    });
  });

  it('reads every variable', () => {
    const config = loadConfig({
      PORT: '8080',
      HOST: '0.0.0.0',
      PANTRY_DATA_FILE: 'somewhere/else.json',
      HOUSEHOLD_ALLOWLIST: 'one@example.com',
      DEV_USER_EMAIL: 'me@example.com',
      HOUSEHOLD_TIMEZONE: 'America/Chicago',
      NODE_ENV: 'test',
    });

    expect(config).toEqual({
      port: 8080,
      host: '0.0.0.0',
      dataFile: 'somewhere/else.json',
      allowlist: ['one@example.com'],
      devUserEmail: 'me@example.com',
      timeZone: 'America/Chicago',
      nodeEnv: 'test',
    });
  });

  it('treats an empty value, as in a half-filled .env file, as not set', () => {
    const config = loadConfig({ ...valid, PORT: '', HOST: ' ', DEV_USER_EMAIL: '' });

    expect(config.port).toBe(3000);
    expect(config.host).toBe('127.0.0.1');
    expect(config.devUserEmail).toBeNull();
  });
});

describe('loadConfig HOUSEHOLD_ALLOWLIST', () => {
  it('splits on commas, trims, and drops empty entries', () => {
    const config = loadConfig({ HOUSEHOLD_ALLOWLIST: ' a@example.com ,, B@Example.com,  ' });

    expect(config.allowlist).toEqual(['a@example.com', 'B@Example.com']);
  });

  it('is required, with at least one entry', () => {
    expect(() => loadConfig({})).toThrow(/HOUSEHOLD_ALLOWLIST/);
    expect(() => loadConfig({ HOUSEHOLD_ALLOWLIST: ' , ' })).toThrow(/HOUSEHOLD_ALLOWLIST/);
  });

  it('names the entry that is not an email address', () => {
    expect(() => loadConfig({ HOUSEHOLD_ALLOWLIST: 'a@example.com,not-an-email' })).toThrow(
      /HOUSEHOLD_ALLOWLIST.*not-an-email/,
    );
  });
});

describe('loadConfig other variables', () => {
  it.each(['0', '65536', '3000.5', 'abc', '-1', '1e3'])('rejects PORT %s', (port) => {
    expect(() => loadConfig({ ...valid, PORT: port })).toThrow(/PORT/);
  });

  it.each(['1', '65535'])('accepts PORT %s', (port) => {
    expect(loadConfig({ ...valid, PORT: port }).port).toBe(Number(port));
  });

  it('rejects a time zone that Intl does not know', () => {
    expect(() => loadConfig({ ...valid, HOUSEHOLD_TIMEZONE: 'Mars/Olympus' })).toThrow(
      /HOUSEHOLD_TIMEZONE/,
    );
  });

  it('rejects a DEV_USER_EMAIL that is not an email address', () => {
    expect(() => loadConfig({ ...valid, DEV_USER_EMAIL: 'nope' })).toThrow(/DEV_USER_EMAIL/);
  });
});

describe('loadConfig in production', () => {
  it('refuses to start, because Google sign-in does not exist yet', () => {
    expect(() => loadConfig({ ...valid, NODE_ENV: 'production' })).toThrow(
      'Google sign-in is not implemented; refusing to start in production',
    );
  });

  it('refuses even when the rest of the settings are wrong', () => {
    expect(() => loadConfig({ NODE_ENV: 'production' })).toThrow(
      'Google sign-in is not implemented; refusing to start in production',
    );
  });
});
