// `npm run demo`: writes the demo pantry, then starts the server on it.
//
// The settings are set here, in this process, instead of on the command line (`VAR=x command`
// does not work in Windows PowerShell). They replace whatever the environment held, so the demo
// can never run on the household file.

import { DEMO_DATA_FILE, seedDemo } from './seed-demo';

const DEMO_EMAIL = 'demo@example.com';

await seedDemo(DEMO_DATA_FILE);

process.env.PANTRY_DATA_FILE = DEMO_DATA_FILE;
process.env.PANTRY_DEMO = 'true';
process.env.DEV_USER_EMAIL = DEMO_EMAIL;
process.env.HOUSEHOLD_ALLOWLIST = DEMO_EMAIL;

// Importing the server file starts it (it reads the settings above when it runs).
await import('../src/server/main');
