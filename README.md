# Meme Encyclopedia

Every meme, explained. Part of the [retrac.space](https://retrac.space) collection. 📙

Search any meme to get a page on it: a summary, how it was created, how it spread, what it means, notable examples and where it is now, with a cover picture in the results and a picture at the top of the article.

## How it works

- **Search** looks through every page's name, alternate names, tags and summary. Searching an alternate name ("Man Looking at Other Woman") opens the page it belongs to ("Distracted Boyfriend") and says "Also known as" on the result.
- **A meme with no page yet** is written up on the spot by Gemini (Google AI Studio) in `server/writer.js`. The site doesn't label these pages: a new search shows "Digging through the archives…", then the page appears and fills in as it's written.
  - **Fragments first.** If the search only partly matches existing pages ("rick" vs. Rickrolling), a quick check decides whether it's a meme on its own. If not, the reader sees "“rick” isn't a meme on its own. Maybe you meant one of these?" (or "That's not a known meme." when nothing matches), without any research.
  - **Research** (tool calls). A Google-grounded web search, a search of existing pages and a picture search all start at once, before Gemini does anything, so newer memes past the model's cutoff are covered. Gemini can `web_search` again, `find_existing_memes`, `search_images` (Imgflip, Wikipedia, Wikimedia Commons) and `check_image_url`, then finishes with one of:
    - `start_article`: the name, other names, tags, details and pictures. Before it goes ahead, the server checks the title and every other name for similar pages (including pages whose name is inside the search, so "67 kids" finds "67"). If there are any, Gemini must use one of them or explicitly confirm it is a separate meme.
    - `use_existing_meme`: the search is another name for a page that already exists. It's saved as an alternate name.
    - `decline_meme`: shows "Sorry, that content is too inappropriate for us to display." The search is remembered, with the reason. Google's own safety filters can decline a search too.
    - **Owner override:** the owner (`retrac`) also sees why a search was declined, and an "Override and look it up anyway" button. That runs the lookup again with `decline_meme` removed and Google's adjustable safety filters off. Google's fixed blocks (prohibited content, blocklist, personal info) still apply. Like the rest of the gate, this is checked on the page only: `/api/lookup` accepts `override` from anyone.
    - `report_unknown`: not a meme. Retried after 3 days.
  - **Writing** (streamed). The page's details go to the reader straight away, so its card (name, tags) shows in the results and can be opened. The text streams in section by section (`server/sections.js` splits it), with shimmering placeholders for sections that haven't started. The finished page is checked, saved, and swapped in.
  - **Picture check.** Gemini chooses pictures without seeing them, so while the text streams, `server/imagecheck.js` downloads the chosen cover and top picture and shows each one to Gemini, which rejects anything with people who aren't fully clothed, weapons, blood or violence, drugs, hate symbols, or anything sexual or shocking. Until then the page shows "Loading image". If only one picture passes it's used for both; if none do, the page uses its letter tile. Anything that can't be checked (too big, not JPEG/PNG/WebP, unreachable) is left out. Pictures the owner picks in the editor aren't checked.
- **All memes.** "See all" across from "Recently added" opens `/all`: every page A to Z, loading 24 more at a time as you scroll (`GET /api/memes?all&offset=N`).
- **Editing (owner only).** Pages have an "Edit this page" button at the bottom for `retrac`. The editor (`public/js/editor.js`) changes the top and cover pictures (paste a link or pick from a picture search), the "At a glance" details (type, first seen, origin, creator), the title, section headings and text, with a toolbar for Heading 1, Heading 2, bold, italic, underline, strikethrough, lists, quotes and **Redact**. Redacting deletes the selected words for good; readers see a red shield and "This content has been removed by an administrator" in their place, and the text carries on. Edited text is saved as a small set of blocks and styles (`server/content.js`), never HTML, through `PUT /api/memes/:slug` (`server/edit.js`), which checks everything again and only checks pictures whose link changed. Like the rest of the gate, the owner check is on the page only: the API accepts edits from anyone.
- **Pages are stored in Cloudflare D1**, so new pages never need a redeploy. Tables are created automatically on first use (`server/db.js`); `migrations/0001_init.sql` has the same schema.
- **Coming soon:** only the retrac.space account `retrac` gets in (`OWNER_USERNAME` in `public/js/app.js`). The page reads the username from the same accounts session check that shows the welcome pill, like Simple Soundboard; everyone else sees a "Coming soon" page. This is a page-level gate only: the `/api` routes themselves are open.
- Signed-in visitors get the retrac.space welcome pill: "Hey, hey, …!", "How's it going, …?" or "Let's look up some memes, …!".

## Layout

```
public/       the static site (Pages build output directory)
functions/    Pages Functions: /api/search, /api/lookup, /api/memes, /api/memes/:slug
server/       code the functions share (D1, image search, the Gemini writer)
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
   | `GEMINI_MODEL` | Optional. Defaults to `gemini-4-hydrogen` |

4. **Let accounts trust the site.** In `retrac.space-accounts`, add the site's origin (e.g. `https://memes.retrac.space`) to `websiteOrigins` in `src/server/worker.ts`, the same way Toptext was added, so the page can ask who is signed in. Without this, everyone sees "Coming soon".
5. Add the custom domain to the Pages project and redeploy so the bindings take effect.

## Running locally

```sh
cp .dev.vars.example .dev.vars   # fill in the keys
bun run dev                      # wrangler pages dev with a local D1
bun test
```

Sign-in only works on a retrac.space origin accounts trusts, so locally you'll see "Coming soon" unless you're on such an origin.
