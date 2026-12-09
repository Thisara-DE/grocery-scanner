# Pantry

**A household pantry that knows what's in the cupboard, so you don't buy a fourth jar of cumin.**

Scan a barcode (or type it, we don't judge), say how many and when it's best before, and Pantry
keeps count. Use one, undo it, recount the shelf. It runs in the browser on your phone or your
computer and installs like an app.

## What it does

- **Scan and go.** A USB barcode scanner or the keyboard both work. Known products are recognised
  at once; new ones get a head start from [Open Food Facts](https://world.openfoodfacts.org).
- **Dates that mean something.** "Best before", "use by" and friends are kept as printed, per lot,
  so the June tins and the August tins never get mixed up.
- **Every change is a journal entry.** Nothing is overwritten; the pantry is rebuilt from the
  journal, which makes undo honest and double-taps harmless.
- **Household only.** Sign in with Google; only accounts on the household list get past the door.
- **Phone friendly.** Add it to your home screen and it opens like any other app.

## Under the hood

TypeScript all the way down: a [Fastify](https://fastify.dev) server, a React app built with
[Vite](https://vite.dev), [Zod](https://zod.dev) checking everything that comes in, and
[Vitest](https://vitest.dev) plus [Playwright](https://playwright.dev) checking everything that goes
out. It ships as one Docker image and lives on [Railway](https://railway.com), with the pantry on a
persistent volume.

## Try it on your computer

You need Node.js 22.12 or newer.

```powershell
npm install
Copy-Item .env.example .env   # then put your email in it
npm run demo                  # a made-up pantry to poke at, at http://127.0.0.1:3000
```

`npm run dev` is the everyday development mode. `npm test`, `npm run lint`, `npm run typecheck`
and `npm run e2e` are the checks; every pull request runs them all.

## How changes ship

Every change goes in as a pull request, and `main` only takes pull requests whose checks pass.
After a merge the checks run once more on `main`, and only then does GitHub hand the commit to
Railway to deploy. No manual deploys, no Friday-evening surprises (well, fewer).

## Not yet

Shopping lists from recipes, date reminders, phone-camera scanning and a spreadsheet view are on
the list. The cumin situation is being monitored.
