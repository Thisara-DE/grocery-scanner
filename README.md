# Pantry

**A household pantry that knows what's in the cupboard, so you don't buy a fourth jar of cumin.**

Scan a barcode (or type it, we don't judge), say how many and when it's best before, and Pantry
keeps count. Use one, undo it, recount the shelf. It runs in the browser on your phone or your
computer and installs like an app.

## What it does

- **Scan and go.** The phone camera, a USB barcode scanner or the keyboard all work. Known
  products are recognised at once; new ones get a head start from
  [Open Food Facts](https://world.openfoodfacts.org).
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

## Use up

When a package is finished, press **Use up** at the top of the pantry (or open `/use`), point the
phone's camera at its barcode, and one package comes off the pantry. A card says what was taken and
how many are left, with **Undo**, **Threw it away instead** (counts it as thrown away, not used) and
**+1 more**. A barcode the pantry does not hold changes nothing, and the card offers to add it. The
camera is also on **Add groceries**, next to the typed field, which still works with a USB scanner
or when the camera is refused.

Chrome on Android reads barcodes with its own built-in reader. Safari and Firefox have none, so the
app falls back to the `barcode-detector` library (the same reader built on ZXing, served by the app
itself, never from a CDN). To try the library on a phone that has both, add `?reader=library` to
the address: `/use?reader=library` or `/add?reader=library`.

No camera picture is stored or sent anywhere; only the text of the code is. The camera needs https
(the live app, or `localhost`) and switches itself off after a minute with nothing to read. The
end-to-end test uses a fake camera and a fake reader, never a real one.

## Product sorting

The Current stock tab groups products by type ("Soups", "Frozen meals"). You can set a product's
type yourself, and a background sorter on the server fills in the rest: it asks Claude, one product
at a time, which type fits, and saves the answer. It never replaces a type you chose, and saving,
scanning and counting never wait for it. Without sorting, products simply show "Not sorted".

Three settings control it:

- `ANTHROPIC_API_KEY`: your key for the Claude API. Set it in Railway (or your own `.env`), and
  never commit it. Sorting stays off while it is not set.
- `PRODUCT_SORT_MODEL`: the Claude model that sorts. Defaults to `claude-opus-5-5`;
  `claude-haiku-5-5` is the cheaper option.
- `PRODUCT_SORTING`: `on` or `off`, default `on`. `off` stops sorting even when a key is set.

`npm run sort-check` is a manual check that sorts about twenty sample products with each model and
prints the answers, so you can judge them. It calls the real Claude API (and so costs money),
which is why no automated test does. It needs `ant auth login` or your own key in `.env`.

## Publix BOGO tab

The Publix BOGO tab lists this week's buy-one-get-one-free deals from the Publix weekly ad. Upload
the ad as a PDF, or as photos of its pages in order; Claude reads each page, and you check the
store and the sale dates before saving. The tab then shows the deals by section (Deli, Bakery,
...), what the pantry already holds of each ("Have 2", or similar products), and a To buy list
where you mark deals and tick them off in the shop. Uploading a new ad replaces the old one and its
To buy list, and asks first while something on it is not bought yet. Saving, scanning and counting
never wait for the tab. An ad that fails to read, or that you cancel, leaves the saved ad as it was.

Three settings control it:

- `BOGO_READING`: `on` or `off`, default `on`. `off` turns uploading off. It is also off without
  `ANTHROPIC_API_KEY`, and in demo mode; the saved ad still shows.
- `BOGO_MODEL`: the Claude model that reads the pages. Defaults to `claude-opus-5-5`.
- `BOGO_READER`: `claude` or `canned`, default `claude`. `canned` answers with made-up items and
  never calls Claude. It is for the automated tests only, and the server refuses it unless the
  development login (`DEV_USER_EMAIL`) is set.

A page costs about 5,100 input tokens and up to 2,000 output tokens, so a 21-page ad costs about
$1 on `claude-opus-5-5`.

The tab also holds a household wishlist: items you are waiting to see on BOGO. Add a few words
("coffee", "Garden hummus"); each weekly ad is checked against the list, and the tab shows which
wishes are on BOGO this week and which are still waiting. The list lives in its own file,
`pantry.wishlist.json`, next to the pantry file (on the volume on Railway), so a damaged one cannot
stop the pantry or the ad. Checking follows `BOGO_READING`: with it off, or without a key, the wishlist
still works but each wish says "Not checked". It calls Claude when a new ad is saved and after wishes
are added, with the same `BOGO_MODEL`.

`npm run bogo-check -- <folder> [model]` is a manual check that reads every `.jpg` in a folder as
one ad page each and prints the items it found, with the seconds and tokens a page took, so you can
compare them with the page by eye. Like `sort-check`, it calls the real Claude API and costs money,
which is why no automated test does.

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

Shopping lists from recipes, date reminders and a spreadsheet view are on the list. The cumin
situation is being monitored.
