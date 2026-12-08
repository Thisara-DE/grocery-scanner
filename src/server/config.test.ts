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
      webRoot: 'dist/web',
      demo: false,
      productLookup: 'on',
      devLoginOnNetwork: false,
    });
  });

  it('reads every variable', () => {
    const config = loadConfig({
      PORT: '8080',
      HOST: '0.0.0.0',
      PANTRY_DATA_FILE: 'somewhere/else.json',
      HOUSEHOLD_ALLOWLIST: 'one@example.com',
      DEV_USER_EMAIL: 'me@example.com',
      ALLOW_DEV_LOGIN_ON_NETWORK: 'true',
      HOUSEHOLD_TIMEZONE: 'America/Chicago',
      NODE_ENV: 'test',
      WEB_ROOT: 'somewhere/web',
      PANTRY_DEMO: 'true',
      PRODUCT_LOOKUP: 'off',
    });

    expect(config).toEqual({
      port: 8080,
      host: '0.0.0.0',
      dataFile: 'somewhere/else.json',
      allowlist: ['one@example.com'],
      devUserEmail: 'me@example.com',
      timeZone: 'America/Chicago',
      nodeEnv: 'test',
      webRoot: 'somewhere/web',
      demo: true,
      productLookup: 'off',
      devLoginOnNetwork: true,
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

describe('loadConfig PANTRY_DEMO, WEB_ROOT and PRODUCT_LOOKUP', () => {
  it('reads PANTRY_DEMO=true as demo mode and leaves it off when unset or empty', () => {
    expect(loadConfig({ ...valid, PANTRY_DEMO: 'true' }).demo).toBe(true);
    expect(loadConfig(valid).demo).toBe(false);
    expect(loadConfig({ ...valid, PANTRY_DEMO: '' }).demo).toBe(false);
  });

  it.each(['TRUE', 'yes', '1', 'false'])('rejects PANTRY_DEMO=%s, which is not "true"', (value) => {
    expect(() => loadConfig({ ...valid, PANTRY_DEMO: value })).toThrow(/PANTRY_DEMO/);
  });

  it.each(['on', 'off'])('accepts PRODUCT_LOOKUP=%s', (value) => {
    expect(loadConfig({ ...valid, PRODUCT_LOOKUP: value }).productLookup).toBe(value);
  });

  it('rejects any other PRODUCT_LOOKUP', () => {
    expect(() => loadConfig({ ...valid, PRODUCT_LOOKUP: 'maybe' })).toThrow(/PRODUCT_LOOKUP/);
  });

  it('treats an empty WEB_ROOT as not set', () => {
    expect(loadConfig({ ...valid, WEB_ROOT: ' ' }).webRoot).toBe('dist/web');
  });
});

describe('loadConfig development login and HOST', () => {
  const dev = { ...valid, DEV_USER_EMAIL: 'me@example.com' };

  it.each(['127.0.0.1', '::1', '[::1]', 'localhost', ' LocalHost '])(
    'accepts the development login on the loopback address %s',
    (host) => {
      const config = loadConfig({ ...dev, HOST: host });

      expect(config.devLoginOnNetwork).toBe(false);
    },
  );

  it.each(['0.0.0.0', '::', '192.168.1.20', 'pantry.example.com'])(
    'refuses the development login on HOST=%s and names both variables',
    (host) => {
      expect(() => loadConfig({ ...dev, HOST: host })).toThrow(
        /DEV_USER_EMAIL.*HOST.*ALLOW_DEV_LOGIN_ON_NETWORK|HOST.*DEV_USER_EMAIL.*ALLOW_DEV_LOGIN_ON_NETWORK/,
      );
    },
  );

  it('lets a non-loopback HOST through when there is no development login', () => {
    const config = loadConfig({ ...valid, HOST: '0.0.0.0' });

    expect(config.host).toBe('0.0.0.0');
    expect(config.devLoginOnNetwork).toBe(false);
  });

  it('accepts the development login on the network with ALLOW_DEV_LOGIN_ON_NETWORK=true', () => {
    const config = loadConfig({ ...dev, HOST: '0.0.0.0', ALLOW_DEV_LOGIN_ON_NETWORK: 'true' });

    expect(config.host).toBe('0.0.0.0');
    expect(config.devLoginOnNetwork).toBe(true);
  });

  it('does not call a loopback HOST "on the network", even with the opt-in', () => {
    const config = loadConfig({ ...dev, ALLOW_DEV_LOGIN_ON_NETWORK: 'true' });

    expect(config.devLoginOnNetwork).toBe(false);
  });

  it.each(['TRUE', 'yes', '1', 'false'])(
    'rejects ALLOW_DEV_LOGIN_ON_NETWORK=%s, which is not "true"',
    (value) => {
      expect(() => loadConfig({ ...dev, ALLOW_DEV_LOGIN_ON_NETWORK: value })).toThrow(
        /ALLOW_DEV_LOGIN_ON_NETWORK/,
      );
    },
  );
});

describe('loadConfig in production', () => {
  it.each(['Production', 'PRODUCTION', ' production '])(
    'refuses NODE_ENV=%j however it is written',
    (value) => {
      expect(() => loadConfig({ ...valid, NODE_ENV: value })).toThrow(
        'Google sign-in is not implemented; refusing to start in production',
      );
    },
  );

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
