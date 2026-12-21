# Ripples

Ripples is a web dashboard to track the citations of your papers and find ways to increase their impact. Any researcher can use it: all it needs is an ORCID.

## How it is organised

1. **Start** with your ORCID.
2. **Choose your research lines.** The first time, Ripples groups your works by field and asks which lines you still work on. Lines with no recent work start switched off.
3. Then use the five sections in the top bar:
   - **Overview:** key figures, what's new since your last visit, next steps, citations per year and your current research.
   - **Papers:** every work, grouped by research line, with a *Following* switch on each paper and on each line, plus filters, sorting and search.
   - **Opportunities:** the AI radar, quick wins from your citation data, and ready-made web searches.
   - **Citations:** the latest citing works, who cites you most and where.
   - **Settings:** AI provider and keys, OpenAlex key.

## What it does

- **Profile:** finds the author in OpenAlex from their ORCID and downloads all their works.
- **Research topics, inferred automatically:** separates *current research* (roughly the last 3 years, with recent papers weighted more) from the *career* view (all years).
- **Citations:** total, h-index and i10-index, citations per year, and for each paper its citations this year, its percentile within its field and its trend over the last 8 years.
- **What's new:** new citations since your last visit, computed from snapshots stored in the browser.
- **Who cites you:** the most recent citing works (showing which of your papers they cite and flagging self-citations), the authors who cite you most and the journals where you are cited most.
- **Ways to boost your impact:**
  - rising papers, good candidates for conferences and awards;
  - papers in the top 10% of their field;
  - papers with no open-access version, with the right repository for their field;
  - recent papers that are still under the radar and need promotion;
  - researchers who cite you often, as potential collaborators.
- **AI opportunity radar** (optional, uses your own Anthropic or OpenRouter API key): an AI model searches the web for upcoming conferences, awards and journal special issues that fit your recent papers. It checks deadlines on official pages, skips predatory venues and suggests a concrete next step for each one. Results are saved in the browser with the date, the number of searches and the cost.
- **Follow only what matters:** switch off a single paper, or a whole research line you no longer work on, in Papers. Unfollowed works stay in the totals but are left out of what's new, the research profile, the opportunities and the radar.
- **Ready-made searches** on WikiCFP and Google for conferences, calls for papers, special issues and awards, for each keyword of your current research.

## How it works

It is a static website (`index.html`, `style.css`, `app.js` and `radar.js`) with no server and no build step. Data comes from the [OpenAlex](https://openalex.org) API, which the browser queries directly.

- **OpenAlex API key:** without a key it works with a small daily limit. A free key from openalex.org/settings/api raises the limit a lot. It goes in Settings and is only stored in that browser.
- **AI provider for the radar:** choose it in Settings. Keys are stored only in that browser and sent only to the chosen provider, directly from the browser.
  - **Anthropic:** Claude Opus 5.5 with Anthropic's web search and fetch, billed to the key's Anthropic account. The page shows an estimate at list prices after each run. If the model declines a request, Anthropic's server-side fallback retries it on another model.
  - **OpenRouter:** any model with tool support (default `anthropic/claude-opus-5.5`), with OpenRouter's `openrouter:web_search` and `openrouter:web_fetch` server tools, paid with OpenRouter credits. The page shows the cost OpenRouter reports.
- **Vendored SDK:** `vendor/anthropic-sdk-1.18.0.mjs` is the official `@anthropic-ai/sdk` 1.18.0 bundled into one browser module, so the page loads no third-party CDN. To rebuild it: `npm i @anthropic-ai/sdk@1.18.0 esbuild`, then bundle `export { default } from "@anthropic-ai/sdk"` with `esbuild --bundle --format=esm --platform=browser --minify`.
- **Google Scholar:** it has no API and blocks automated access, so the app works from the ORCID instead.
- **Link to share a profile:** `?id=0000-0000-0000-0000`. Use `?new` to start with another researcher.
- **Stored in the browser:** follow choices, keys, radar results and visit snapshots are kept in `localStorage`, per browser.

## Run it locally

```bash
python3 -m http.server 8000
```

Then open http://localhost:8000/?id=YOUR-ORCID

## Publish it for free

GitHub Pages: push this folder to a repository and enable Pages under Settings → Pages, using the `main` branch and the root folder.

## Next steps

1. **Email alerts:** a weekly job (for example with GitHub Actions) that saves snapshots to a file and sends a summary.
2. **More sources:** Semantic Scholar (the context of each citation), ORCID (works missing from OpenAlex), Altmetric and Mendeley (attention outside academia).
3. **Outreach assistant:** drafts of conference abstracts, press releases and social media threads.
