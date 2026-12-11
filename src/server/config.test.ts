import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig, sortingStartLine } from './config';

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
      anthropicApiKey: null,
      productSortModel: 'claude-opus-5-5',
      productSortingSwitch: 'on',
      productSorting: false,
      devLoginOnNetwork: false,
      signIn: 'none',
      publicUrl: null,
      google: null,
      sessionKey: null,
      volumeMountPath: null,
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
      ANTHROPIC_API_KEY: ' sk-test-key ',
      PRODUCT_SORT_MODEL: 'some-model',
      PRODUCT_SORTING: 'on',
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
      anthropicApiKey: 'sk-test-key',
      productSortModel: 'some-model',
      // Demo mode is on in this example, so sorting is off even with a key.
      productSortingSwitch: 'on',
      productSorting: false,
      devLoginOnNetwork: true,
      signIn: 'development',
      publicUrl: null,
      google: null,
      sessionKey: null,
      volumeMountPath: null,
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

describe('loadConfig product sorting', () => {
  const withKey = { ...valid, ANTHROPIC_API_KEY: 'sk-ant-SECRET-key' };

  it('no key means sorting is off', () => {
    expect(loadConfig(valid).productSorting).toBe(false);
    expect(loadConfig(valid).anthropicApiKey).toBeNull();
    // A blank key (`ANTHROPIC_API_KEY=` in a .env file) counts as not set.
    expect(loadConfig({ ...valid, ANTHROPIC_API_KEY: '  ' }).productSorting).toBe(false);
    expect(loadConfig({ ...valid, ANTHROPIC_API_KEY: '' }).anthropicApiKey).toBeNull();
  });

  it('a key means sorting is on with claude-opus-5-5', () => {
    const config = loadConfig(withKey);

    expect(config.productSorting).toBe(true);
    expect(config.anthropicApiKey).toBe('sk-ant-SECRET-key');
    expect(config.productSortModel).toBe('claude-opus-5-5');
  });

  it('PRODUCT_SORT_MODEL overrides the model', () => {
    expect(loadConfig({ ...withKey, PRODUCT_SORT_MODEL: 'claude-other' }).productSortModel).toBe(
      'claude-other',
    );
    expect(loadConfig({ ...withKey, PRODUCT_SORT_MODEL: ' ' }).productSortModel).toBe(
      'claude-opus-5-5',
    );
  });

  it('PRODUCT_SORTING=off wins over a key', () => {
    expect(loadConfig({ ...withKey, PRODUCT_SORTING: 'off' }).productSorting).toBe(false);
    expect(loadConfig({ ...withKey, PRODUCT_SORTING: 'on' }).productSorting).toBe(true);
  });

  it('demo mode turns sorting off', () => {
    expect(loadConfig({ ...withKey, PANTRY_DEMO: 'true' }).productSorting).toBe(false);
  });

  it('PRODUCT_SORTING=maybe is a ConfigError that does not echo the key', () => {
    const attempt = () => loadConfig({ ...withKey, PRODUCT_SORTING: 'maybe' });

    expect(attempt).toThrow(ConfigError);
    expect(attempt).toThrow('PRODUCT_SORTING must be "on" or "off", but it is "maybe"');
    expect(attempt).not.toThrow(/SECRET/);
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

const production = {
  NODE_ENV: 'production',
  HOUSEHOLD_ALLOWLIST: 'one@example.com',
  PUBLIC_URL: 'https://pantry.example',
  GOOGLE_CLIENT_ID: 'id',
  GOOGLE_CLIENT_SECRET: 'secret',
  SESSION_KEY: 'ab'.repeat(32),
  HOUSEHOLD_TIMEZONE: 'America/New_York',
};

const devLoginRefusal =
  'DEV_USER_EMAIL must not be set in production: the development login would let anyone in';

describe('loadConfig in production', () => {
  it('starts in production with every required value', () => {
    const config = loadConfig(production);

    expect(config.signIn).toBe('google');
    expect(config.publicUrl).toBe('https://pantry.example');
    expect(config.google).toEqual({ clientId: 'id', clientSecret: 'secret' });
    expect(config.sessionKey).toEqual(Buffer.from('ab'.repeat(32), 'hex'));
  });

  it.each(['Production', 'PRODUCTION', ' production '])(
    'treats NODE_ENV=%j as production however it is written',
    (value) => {
      const env = { ...production, NODE_ENV: value, DEV_USER_EMAIL: 'me@example.com' };

      expect(() => loadConfig(env)).toThrow(devLoginRefusal);
    },
  );

  it('refuses the development login', () => {
    expect(() => loadConfig({ ...production, DEV_USER_EMAIL: 'me@example.com' })).toThrow(
      devLoginRefusal,
    );
  });

  it.each([
    'PUBLIC_URL',
    'GOOGLE_CLIENT_ID',
    'GOOGLE_CLIENT_SECRET',
    'SESSION_KEY',
    'HOUSEHOLD_TIMEZONE',
  ])('requires %s', (name) => {
    expect(() => loadConfig({ ...production, [name]: undefined })).toThrow(
      `${name} is required in production`,
    );
    expect(() => loadConfig({ ...production, [name]: ' ' })).toThrow(
      `${name} is required in production`,
    );
  });

  it('names the first missing value, in the order of the list', () => {
    expect(() =>
      loadConfig({ NODE_ENV: 'production', HOUSEHOLD_ALLOWLIST: 'one@example.com' }),
    ).toThrow('PUBLIC_URL is required in production');
  });

  it('never echoes the session key', () => {
    const attempt = () => loadConfig({ ...production, SESSION_KEY: 'not-a-key-SECRET' });

    expect(attempt).toThrow('SESSION_KEY must be 64 hexadecimal characters (32 random bytes)');
    expect(attempt).not.toThrow(/SECRET/);
  });
});

describe('loadConfig Google sign-in', () => {
  const google = {
    ...valid,
    PUBLIC_URL: 'https://pantry.example',
    GOOGLE_CLIENT_ID: 'id',
    GOOGLE_CLIENT_SECRET: 'secret',
    SESSION_KEY: 'ab'.repeat(32),
  };

  it('uses Google sign-in outside production too', () => {
    const config = loadConfig(google);

    expect(config.signIn).toBe('google');
    expect(config.nodeEnv).toBe('development');
    expect(config.google).toEqual({ clientId: 'id', clientSecret: 'secret' });
  });

  it.each([
    ['GOOGLE_CLIENT_SECRET', 'GOOGLE_CLIENT_ID'],
    ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'],
  ])('refuses Google values with %s missing', (missing) => {
    expect(() => loadConfig({ ...google, [missing]: undefined })).toThrow(
      'GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be set together',
    );
  });

  it('refuses Google values together with DEV_USER_EMAIL', () => {
    expect(() => loadConfig({ ...google, DEV_USER_EMAIL: 'me@example.com' })).toThrow(
      'Set either the Google sign-in values or DEV_USER_EMAIL, not both',
    );
  });

  it.each(['PUBLIC_URL', 'SESSION_KEY'])('requires %s with Google sign-in', (name) => {
    expect(() => loadConfig({ ...google, [name]: undefined })).toThrow(
      `${name} is required with Google sign-in`,
    );
  });
});

describe('loadConfig PUBLIC_URL', () => {
  it('stores only the origin of PUBLIC_URL', () => {
    expect(loadConfig({ ...production, PUBLIC_URL: 'https://pantry.example/' }).publicUrl).toBe(
      'https://pantry.example',
    );
  });

  it.each([
    'not a url',
    'https://pantry.example/app',
    'https://pantry.example?x=1',
    'https://pantry.example/#top',
  ])('refuses PUBLIC_URL %s', (value) => {
    expect(() => loadConfig({ ...production, PUBLIC_URL: value })).toThrow(
      'PUBLIC_URL must be an address like https://pantry.example with nothing after the host',
    );
  });

  it.each(['http://localhost:3000', 'http://127.0.0.1:3000'])('allows http for %s', (value) => {
    expect(loadConfig({ ...production, PUBLIC_URL: value }).publicUrl).toBe(value);
  });

  it.each(['http://pantry.example', 'ftp://pantry.example'])('refuses %s', (value) => {
    expect(() => loadConfig({ ...production, PUBLIC_URL: value })).toThrow(
      'PUBLIC_URL must start with https:// (http:// is allowed only for localhost)',
    );
  });
});

describe('loadConfig SESSION_KEY', () => {
  it.each(['ab'.repeat(31), 'ab'.repeat(33), 'zz'.repeat(32)])('refuses %s', (value) => {
    expect(() => loadConfig({ ...production, SESSION_KEY: value })).toThrow(
      'SESSION_KEY must be 64 hexadecimal characters (32 random bytes)',
    );
  });

  it('accepts a session key with upper-case hex and a trailing newline', () => {
    const config = loadConfig({ ...production, SESSION_KEY: 'AB'.repeat(32) + '\n' });

    expect(config.sessionKey).toEqual(Buffer.from('ab'.repeat(32), 'hex'));
  });
});

describe('loadConfig Railway volume', () => {
  const railway = {
    ...production,
    RAILWAY_ENVIRONMENT_ID: 'env',
    RAILWAY_VOLUME_MOUNT_PATH: '/data',
  };

  it('accepts a data file inside the volume', () => {
    const config = loadConfig({ ...railway, PANTRY_DATA_FILE: '/data/pantry.json' });

    expect(config.dataFile).toBe('/data/pantry.json');
    // main.ts then checks that something is really mounted there (volume.ts).
    expect(config.volumeMountPath).toBe('/data');
  });

  it('refuses a Railway service with no volume', () => {
    const env = {
      ...railway,
      RAILWAY_VOLUME_MOUNT_PATH: undefined,
      PANTRY_DATA_FILE: '/data/p.json',
    };

    expect(() => loadConfig(env)).toThrow(
      'No volume is attached to this Railway service, so the pantry would be lost at the next deploy. Attach a volume and put PANTRY_DATA_FILE inside it',
    );
  });

  it.each(['/data/../etc/x.json', '/database/pantry.json', 'data/pantry.json', '/data'])(
    'refuses the data file %s, which is not inside the volume',
    (file) => {
      expect(() => loadConfig({ ...railway, PANTRY_DATA_FILE: file })).toThrow(
        `PANTRY_DATA_FILE "${file}" is outside the volume at "/data", so the pantry would be lost at the next deploy`,
      );
    },
  );

  it('checks nothing off Railway, even with a Railway CLI token in the shell', () => {
    const config = loadConfig({
      ...production,
      RAILWAY_TOKEN: 'cli-token',
      RAILWAY_API_TOKEN: 'cli-token',
      PANTRY_DATA_FILE: '/elsewhere/pantry.json',
    });

    expect(config.dataFile).toBe('/elsewhere/pantry.json');
    expect(config.volumeMountPath).toBeNull();
  });

  it('still checks when RAILWAY_ENVIRONMENT_ID is missing but the volume variable is set', () => {
    const env = {
      ...production,
      RAILWAY_VOLUME_MOUNT_PATH: '/data',
      PANTRY_DATA_FILE: '/elsewhere/pantry.json',
    };

    expect(() => loadConfig(env)).toThrow('is outside the volume at "/data"');
  });

  it.each(['RAILWAY_SERVICE_ID', 'RAILWAY_PROJECT_ID', 'RAILWAY_DEPLOYMENT_ID'])(
    'still refuses a service with no volume when only %s says it is on Railway',
    (name) => {
      const env = { ...production, [name]: 'id', PANTRY_DATA_FILE: '/data/p.json' };

      expect(() => loadConfig(env)).toThrow('No volume is attached to this Railway service');
    },
  );
});

describe('sortingStartLine', () => {
  const KEY = 'sk-ant-test-0000-not-a-real-key';
  const lineFor = (env: Record<string, string>) =>
    sortingStartLine(loadConfig({ ...valid, ...env }));

  it('says sorting is on and names the model', () => {
    expect(lineFor({ ANTHROPIC_API_KEY: KEY })).toBe(
      'Product sorting is on, using claude-opus-5-5.',
    );
    expect(lineFor({ ANTHROPIC_API_KEY: KEY, PRODUCT_SORT_MODEL: 'claude-haiku-5-5' })).toBe(
      'Product sorting is on, using claude-haiku-5-5.',
    );
  });

  it('names the demo first when it is the reason', () => {
    expect(lineFor({ PANTRY_DEMO: 'true', PRODUCT_SORTING: 'off' })).toBe(
      'Product sorting is off: this is the demo.',
    );
    expect(lineFor({ PANTRY_DEMO: 'true' })).toBe('Product sorting is off: this is the demo.');
  });

  it('names PRODUCT_SORTING when it is off and this is not the demo', () => {
    expect(lineFor({ PRODUCT_SORTING: 'off' })).toBe(
      'Product sorting is off: PRODUCT_SORTING is off.',
    );
  });

  it('names the missing key last', () => {
    expect(lineFor({})).toBe('Product sorting is off: ANTHROPIC_API_KEY is not set.');
  });

  it('never contains the key', () => {
    expect(lineFor({ ANTHROPIC_API_KEY: KEY })).not.toContain(KEY);
    expect(lineFor({ ANTHROPIC_API_KEY: KEY, PRODUCT_SORTING: 'off' })).not.toContain(KEY);
  });
});
