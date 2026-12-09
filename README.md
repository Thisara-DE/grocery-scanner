# Pantry

A small web app for the household pantry. Scan a barcode (or type it), enter the quantity and the
dates printed on the label, and the app keeps count of what is in the pantry. It runs on this
computer, with no cloud account, and can be installed like an app from the browser.

Project notes, decisions and plans live in the Obsidian vault, not in this folder.

## What you need

- Node.js 22.12 or newer (check with `node --version`).
- A browser: Chrome or Edge, to install the app.

## Install

Run these once, in PowerShell, in this folder:

```powershell
npm install
npx playwright install chromium   # only needed to run the end-to-end tests
```

## Settings

The server reads its settings from environment variables, and `npm start` and `npm run dev` fill
them in from a file named `.env` in this folder. Set it up once:

```powershell
Copy-Item .env.example .env
notepad .env    # put your own email after HOUSEHOLD_ALLOWLIST and DEV_USER_EMAIL, then save
```

`.env` is for this computer only and is not part of git (`.env.example` is the copy that is).
There is no need to type settings in every PowerShell window. A setting you do set in the window
wins over the file, and a missing `.env` is fine (the server then needs the two settings below in
the window). The two you need:

- `HOUSEHOLD_ALLOWLIST`: who may use the pantry, comma separated.
- `DEV_USER_EMAIL`: who the server treats you as (the development login).

In production (`NODE_ENV=production`) the server refuses to start unless the Google sign-in settings below are all set, and it refuses `DEV_USER_EMAIL`.
Optional settings, with their defaults (restart the server after editing `.env`; it reads the file when it starts):

| Variable                     | Default            | Meaning                                                                                                                                                      |
| ---------------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `PORT`                       | `3000`             | The port the server listens on.                                                                                                                              |
| `HOST`                       | `127.0.0.1`        | Which network address it listens on. See "Running it" below.                                                                                                 |
| `PANTRY_DATA_FILE`           | `data/pantry.json` | Where the pantry is saved.                                                                                                                                   |
| `WEB_ROOT`                   | `dist/web`         | The built app. If the folder is missing the server runs API-only.                                                                                            |
| `HOUSEHOLD_TIMEZONE`         | this computer's    | Decides what "today" is, e.g. `America/Chicago`. Required in production.                                                                                     |
| `PRODUCT_LOOKUP`             | `on`               | `off` stops the server asking Open Food Facts about scanned barcodes.                                                                                        |
| `PANTRY_DEMO`                | unset              | `true` shows the "Demo data" banner. Set by `npm run demo`, not by you.                                                                                      |
| `ALLOW_DEV_LOGIN_ON_NETWORK` | unset              | `true` lets `HOST` be reachable from other devices. See "Running it".                                                                                        |
| `PUBLIC_URL`                 | unset              | The app's address, e.g. `https://pantry.example`, with nothing after the host. `http://` only for localhost. Required in production and with Google sign-in. |
| `GOOGLE_CLIENT_ID`           | unset              | Google sign-in. Set with `GOOGLE_CLIENT_SECRET`. Required in production.                                                                                     |
| `GOOGLE_CLIENT_SECRET`       | unset              | Google sign-in. Keep it secret. Required in production.                                                                                                      |
| `SESSION_KEY`                | unset              | 64 hexadecimal characters (32 random bytes) that protect the sign-in cookie. Keep it secret. Required in production and with Google sign-in.                 |

## Running it

**This computer only, for now.** Google sign-in does not exist yet, so the only way in is the
development login (`DEV_USER_EMAIL`), which treats every request as the household. Anyone who can
reach the server could read and change the pantry. So:

- `HOST` defaults to `127.0.0.1`, which only this computer can reach. Leave it that way.
- The server refuses to start if `DEV_USER_EMAIL` is set and `HOST` is anything but `127.0.0.1`,
  `::1` or `localhost`. Setting `ALLOW_DEV_LOGIN_ON_NETWORK=true` overrides that; the server then
  prints a warning every time it starts. Only do this on a network you trust, and set `HOST` to the
  computer's own address (for example `192.168.1.20`): with a development login the server also
  rejects any request whose address in the browser is not `localhost`, `127.0.0.1`, `[::1]` or `HOST`.
- Phones need HTTPS. Browsers only allow parts of the app (installing it, the camera later) on a
  secure page, and plain `http://` to another computer does not count as one. Reaching the pantry
  from a phone has to wait for sign-in and a proper HTTPS address.

## Use it

**Every day.** Build the app once (and again after any change), then start the server:

```powershell
npm run build
npm start
```

Open <http://127.0.0.1:3000>. To install it, click the install icon in the address bar (Chrome or
Edge), or use the browser menu and choose "Install Pantry".

**Developing.** `npm run dev` starts the server and the Vite dev server together. Open
<http://localhost:5173>; Vite sends every `/api` request to the server on `PORT`.

**Trying it with demo data.** `npm run demo` builds the app, writes a small made-up pantry to
`data/demo.json`, and starts the server on it. A banner on every page says "Demo data". Your
household pantry is never touched: the demo uses its own file, and the seed script refuses to write
to any file not named `demo.json`. Run it again to start over with fresh demo data.

## Tests

```powershell
npm test            # unit and API tests (fast)
npm run lint        # code style
npm run typecheck   # TypeScript
npm run e2e         # end-to-end tests in a real browser (builds the app first)
```

`npm run e2e` runs the same tests in a desktop browser and in a phone-sized one. It starts its own
servers on ports 4173 and 4174 with a temporary empty pantry, so it never touches your data.

## Where your data is

Everything is saved in one file: `data/pantry.json`, inside this folder (so inside Dropbox). The
`data` folder is not part of git. The file is a journal of every change, and the pantry is
rebuilt from it on start-up.

**Backup:** stop the server, then copy `data/pantry.json` somewhere safe. Copying while the server is
running can catch the file mid-save, so stop it first. To restore, stop the server and put the
copy back in place of the file.

If the file is damaged, the server refuses to start and leaves the file as it is.

**Run one server, on one computer, at a time.** The data file syncs through Dropbox; a second copy
writing it at the same time would be refused. The server remembers how the file looked when it last
read or saved it. If something else has changed it since (another computer's copy arriving through
Dropbox, a restored backup, a second server), the next save is refused with "The pantry file was
changed outside this app. Restart the app to load the latest version." Nothing is overwritten:
stop the server, start it again, and it loads the file as it is now.

## Not built yet

These are planned for later and are not in this version:

- the Google workbook and Sheets storage (including formula-injection-safe cell writes)
- Google sign-in
- Railway deployment
- scanning with a phone camera
- offline drafts
- a command to correct a date
- reminders
- recipes
- ChatGPT access
- backup and restore inside the app
- the D5100 hardware trial
