# Meme Encyclopedia

Every meme, explained. Part of the [retrac.space](https://retrac.space) collection. 📙

Search any meme to get a page on it: a summary, how it was created, how it spread, what it means, notable examples and where it is now, with a cover picture in the results and a picture at the top of the article.

## How it works

- **Search** looks through every page's name, alternate names, tags and summary. Searching an alternate name ("Man Looking at Other Woman") opens the page it belongs to ("Distracted Boyfriend") and says "Also known as" on the result.
- **A meme with no page yet** is written up on the spot by Gemini (Google AI Studio) in `server/writer.js`. The site doesn't label these pages; a new search just takes a little longer while it shows "Digging through the archives…". Gemini works through tools:
  - `find_existing_memes` / `use_existing_meme`: if the search is another name for a meme that already has a page, the search is saved as an alternate name and that page is used.
  - `search_images` (Imgflip templates, Wikipedia lead images, Wikimedia Commons) and `check_image_url` (verifies a direct link is a working picture) for the cover and top pictures.
  - `decline_meme`: the page shows "Sorry, that content is too inappropriate for us to display." and the search is remembered so it isn't looked into again.
  - `report_unknown`: not a meme it knows. Shows "We couldn't find a meme called …". Retried after 3 days.
  - `publish_article`: the page, in fixed sections. The server checks it and sends problems back for Gemini to fix.
- **Pages are stored in Cloudflare D1**, so new pages never need a redeploy. Tables are created automatically on first use (`server/db.js`); `migrations/0001_init.sql` has the same schema.
- **Coming soon:** only the retrac.space account `retrac` gets in (`OWNER_USERNAME` in `public/js/app.js` and `server/auth.js`). Everyone else sees a "Coming soon" page, and every `/api` route refuses them too (`functions/api/_middleware.js`), so nobody can run up the Gemini bill by calling the API directly.
- Signed-in visitors get the retrac.space welcome pill: "Hey, hey, …!", "How's it going, …?" or "Let's look up some memes, …!".

## Layout

```
public/       the static site (Pages build output directory)
functions/    Pages Functions: /api/search, /api/lookup, /api/memes, /api/memes/:slug
server/       code the functions share (auth, D1, image search, the Gemini writer)
migrations/   the D1 schema, for applying by hand
tests/        bun test (uses bun:sqlite in place of D1)
```

## Setting up Cloudflare Pages

1. **Create the project** from this repo. Framework preset: None. Build command: *(empty)*. Build output directory: `public`.
2. **Create a D1 database** named `meme-encyclopedia`, then in the Pages project under Settings → Bindings add a **D1 database** binding with variable name **`DB`** pointing at it (for Production and Preview).
3. **Add these variables** under Settings → Variables and Secrets (as secrets):

   | Name | What |
   |------|------|
   | `GEMINI_API_KEY` | Your Google AI Studio API key |
   | `ACCOUNTS_API_KEY` | The same internal key `retrac.space-api` uses to check sign-ins with accounts.retrac.space |
   | `GEMINI_MODEL` | Optional. Defaults to `gemini-3.8-flash` |

4. **Let accounts trust the site.** In `retrac.space-accounts`, add the site's origin (e.g. `https://memes.retrac.space`) to `websiteOrigins` in `src/server/worker.ts` and to the deployed `GAME_AUTH_ORIGINS` setting, the same way Toptext was added. Without this, sign-in checks fail and everyone sees "Coming soon".
5. Add the custom domain to the Pages project and redeploy so the bindings take effect.

## Running locally

```sh
cp .dev.vars.example .dev.vars   # fill in the keys
bun run dev                      # wrangler pages dev with a local D1
bun test
```

Sign-in only works on a retrac.space origin accounts trusts, so locally you'll see "Coming soon" unless you're on such an origin.
