# Pantry

A small web app for the household pantry. Scan a barcode (or type it), enter the quantity and the
dates printed on the label, and the app keeps count of what is in the pantry. It runs on this
computer or on Railway, and can be installed like an app from the browser.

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

The server has two ways to sign people in. Which one is used depends on the settings, not on a flag.

**Development login, on this computer.** With `DEV_USER_EMAIL` set (and no Google settings), every
request is treated as that one person. It is meant for `npm start`, `npm run dev` and the tests, and
it gives no protection beyond the computer itself: anyone who can reach the server could read and
change the pantry. So:

- `HOST` defaults to `127.0.0.1`, which only this computer can reach. Leave it that way.
- The server refuses to start if `DEV_USER_EMAIL` is set and `HOST` is anything but `127.0.0.1`,
  `::1` or `localhost`. Setting `ALLOW_DEV_LOGIN_ON_NETWORK=true` overrides that; the server then
  prints a warning every time it starts. Only do this on a network you trust, and set `HOST` to the
  computer's own address (for example `192.168.1.20`): with a development login the server also
  rejects any request whose address in the browser is not `localhost`, `127.0.0.1`, `[::1]` or `HOST`.
- Phones need HTTPS. Browsers only allow parts of the app (installing it, the camera later) on a
  secure page, and plain `http://` to another computer does not count as one. For a phone, use the
  Railway address below.

**Google sign-in, for the real thing.** With `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`,
`PUBLIC_URL` and `SESSION_KEY` set, people sign in with their Google account and only the emails in
`HOUSEHOLD_ALLOWLIST` get in. The server keeps the verified email in an encrypted cookie. The
development login is off in this mode, and the server refuses to start if both are set. This is what
runs in Docker and on Railway (`NODE_ENV=production`), which refuse to start without all of it.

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

## Run it in Docker

This runs the same image Railway runs, on this computer, with real Google sign-in. Do it before the
first deploy, and again after a change to the Dockerfile. It needs Docker Desktop.

1. In the Google Cloud console, make the localhost OAuth client described under "Deploying to
   Railway" below (redirect address `http://localhost:3000/auth/google/callback` only).
2. Copy the settings file and fill in the blanks:

   ```powershell
   Copy-Item .env.docker.example .env.docker
   notepad .env.docker
   ```

   Put in the localhost client's id and secret, your own email after `HOUSEHOLD_ALLOWLIST`, and a
   throwaway `SESSION_KEY`. Make the key with:

   ```powershell
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```

   `.env.docker` is not part of git, but this folder syncs through Dropbox, so use only the
   localhost client and a key made for this check. Never put the Railway client or the Railway key
   in it.

3. Build and start it, then open <http://localhost:3000>:

   ```powershell
   docker compose up --build -d
   docker compose logs -f pantry     # Ctrl+C stops watching, not the app
   docker compose down               # stops it; the pantry stays in the volume
   ```

The pantry is saved in a Docker volume named `pantry-data` (shown by Docker as
`<folder>_pantry-data`), mounted at `/data` in the container. It is not the `data` folder in
Dropbox, so the Docker pantry and the `npm start` pantry are two different pantries. The port is
published on `127.0.0.1` only, so only this computer can reach it. `docker compose down -v` also
deletes the volume, and the pantry in it.

Google sign-in does not work under `npm run dev`: there the browser is on Vite's address
(port 5173), which passes only `/api` on to the server, and Google sends people back to
`PUBLIC_URL`. Use the development login in that mode.

## Deploying to Railway

Railway builds the Dockerfile, runs it with the settings below, keeps the pantry on a volume, and
gives the app an `https://` address. Do the steps in this order: the Google client needs the
address, so the address comes first, and nothing is deployed until the volume is attached.

The commands are for PowerShell, in this folder. Type secrets only in your own terminal or the
dashboard, never into a chat or a file in this folder.

### 1. Railway project, service and address

```powershell
npm install -g @railway/cli
railway login
railway init --name grocery-scanner
railway add --service pantry
railway link --service pantry
railway variable set PORT=3000 --service pantry --skip-deploys
railway domain --service pantry --port 3000
```

`railway init` creates the project (it asks which workspace if you have several) and links this
folder to it. `railway add` makes an empty service named `pantry`, and `railway link` makes it the
default one. `railway domain` prints the address, like `https://<your-app>.up.railway.app`. Write
it down: it is `PUBLIC_URL` and part of the Google redirect address. Nothing is deployed yet.

### 2. Two Google OAuth clients

In the [Google Cloud console](https://console.cloud.google.com/), under APIs & Services, make two
credentials of type OAuth client ID, application type "Web application":

| Client  | Authorized redirect URI                                  | Used by                     |
| ------- | -------------------------------------------------------- | --------------------------- |
| Railway | `https://<your-app>.up.railway.app/auth/google/callback` | the deployed app            |
| Docker  | `http://localhost:3000/auth/google/callback`             | `docker compose` on this PC |

Put the address from step 1 in place of `<your-app>.up.railway.app`. Use two clients so the secret on
this computer is never the one that guards the real app. The redirect address must match exactly,
including `https` and the path.

Set up the consent screen once (Google Auth Platform, Branding and Audience):

- User type: **External**.
- Publishing status: leave it in **Testing**. Publishing needs a home page, a privacy policy and a
  domain you can prove you own, which a `railway.app` address is not.
- Test users (under Audience): add every household Google account, the same ones as in
  `HOUSEHOLD_ALLOWLIST`. Only test users can get past Google's page, and the app checks its own list
  as well. A new household member goes in both places. Google shows "Google hasn't verified this
  app" at sign-in; each person clicks Continue.
- Scopes: only the basic ones the app asks for, `openid` and `email`. Add no others. With only these,
  Google's 7-day limit on Testing apps does not apply, so the app's 30-day sign-in holds.
- Branding: upload no logo (a logo needs Google's review).

### 3. Railway variables

`PORT` is already set. The image sets `NODE_ENV`, `HOST`, `PANTRY_DATA_FILE` and `WEB_ROOT`. Do not
set `DEV_USER_EMAIL`: the server refuses to start with it in production. Set the rest on the service;
`--skip-deploys` keeps each change from starting a deploy:

| Variable               | Value                                                             |
| ---------------------- | ----------------------------------------------------------------- |
| `PUBLIC_URL`           | The address from step 1, e.g. `https://<your-app>.up.railway.app` |
| `HOUSEHOLD_TIMEZONE`   | e.g. `America/New_York`                                           |
| `HOUSEHOLD_ALLOWLIST`  | The household's Google emails, comma separated                    |
| `GOOGLE_CLIENT_ID`     | The Railway client's id                                           |
| `GOOGLE_CLIENT_SECRET` | The Railway client's secret                                       |
| `SESSION_KEY`          | 64 hexadecimal characters (32 random bytes), made below           |

```powershell
railway variable set PUBLIC_URL=https://<your-app>.up.railway.app --service pantry --skip-deploys
railway variable set HOUSEHOLD_TIMEZONE=America/New_York --service pantry --skip-deploys
railway variable set "HOUSEHOLD_ALLOWLIST=first@example.com,second@example.com" --service pantry --skip-deploys
railway variable set GOOGLE_CLIENT_ID=<the Railway client id> --service pantry --skip-deploys
```

The two secrets go in without being shown on screen or kept in your shell history. Make the session
key and send it straight to Railway, never printing it:

```powershell
node -e "process.stdout.write(require('crypto').randomBytes(32).toString('hex'))" | railway variable set SESSION_KEY --stdin --service pantry --skip-deploys
```

For the client secret, copy it from Google (it is shown when you create the client), then send the
clipboard to Railway:

```powershell
Get-Clipboard | railway variable set GOOGLE_CLIENT_SECRET --stdin --service pantry --skip-deploys
```

Now copy something else, so the secret does not stay on the clipboard, and if Windows clipboard
history is on, delete the secret's entry from it (Win+V).

(You can also type either secret into the Railway dashboard, under the service's Variables. If you
do, do not click Deploy until the volume in step 4 is attached.) The trailing newline that PowerShell
adds to piped text is ignored by the server. The Docker check's throwaway key, in contrast, is made
by printing it, as shown under "Run it in Docker": it only ever lives in the git-ignored
`.env.docker`.

### 4. The volume

Railway wipes a container's disk at every deploy, so the pantry must live on a volume:

```powershell
railway volume add --mount-path /data --service pantry
```

The server checks this at start-up: on Railway it refuses to run unless a volume is attached and
`PANTRY_DATA_FILE` (`/data/pantry.json`) is inside it. A service with a volume is briefly offline at
each deploy, and cannot have more than one replica.

### 5. Check in Docker, then deploy

Run the check under "Run it in Docker" above first (it uses the Docker client from step 2). Then:

```powershell
railway up --service pantry
```

`railway.json` tells Railway to build the Dockerfile and to wait for `/api/health` to answer before it
sends traffic. If the app refuses to start, the deploy log shows the message naming the setting to
fix: correct that variable (with `--skip-deploys` if more changes follow) and run `railway up` again.

### Afterwards

- **Change who is in the household:** set `HOUSEHOLD_ALLOWLIST` again and redeploy (`railway up`). The
  list is checked on every request, so a removed person loses access at once, even with a valid
  sign-in cookie.
- **Sign everyone out:** set a new `SESSION_KEY` the same way as in step 3 (piped, not printed) and
  redeploy. Every existing sign-in cookie (they last 30 days) stops working and people sign in again.
- **Download the pantry by hand.** There is no backup inside the app yet. The Railway command line
  can copy the journal off the volume (paths are relative to the volume, so it is probably
  `/pantry.json`; check first):

  ```powershell
  railway volume files list /
  railway volume files download /pantry.json ./pantry-backup.json
  ```

  Keep the copy somewhere private: it holds the household's pantry history.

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

With `npm start`, everything is saved in one file: `data/pantry.json`, inside this folder (so inside
Dropbox). The `data` folder is not part of git. The file is a journal of every change, and the
pantry is rebuilt from it on start-up. In Docker and on Railway the file lives on a volume instead
(see "Run it in Docker" and "Deploying to Railway").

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
- scanning with a phone camera
- offline drafts
- a command to correct a date
- reminders
- recipes
- ChatGPT access
- backup and restore inside the app
- the D5100 hardware trial
