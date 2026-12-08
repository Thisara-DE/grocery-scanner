import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// `npm start` and the server half of `npm run dev` must read .env when there is one, so the
// settings are typed once instead of in every PowerShell window. Node's flag does it: a missing
// file is not an error, and a setting already in the environment wins over the file (so the
// end-to-end tests, which set their own environment, are not changed by somebody's .env).
const FLAG = '--env-file-if-exists=.env';

const packageJson = JSON.parse(readFileSync('package.json', 'utf8')) as {
  scripts: Record<string, string>;
};

describe('loading .env', () => {
  it('npm start runs the server with the .env file', () => {
    expect(packageJson.scripts.start).toBe(`tsx ${FLAG} src/server/main.ts`);
  });

  it('npm run dev starts the server process with the .env file', () => {
    expect(packageJson.scripts.dev).toContain(`tsx watch ${FLAG} src/server/main.ts`);
  });

  it('never commits .env, only .env.example', () => {
    const ignored = readFileSync('.gitignore', 'utf8').split(/\r?\n/);

    expect(ignored).toContain('.env');
    expect(ignored).not.toContain('.env.example');
  });
});
