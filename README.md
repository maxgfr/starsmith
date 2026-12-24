# starsmith

> A GitHub Action that turns your GitHub stars into a curated awesome list: Markdown that stays
> readable at 5,000 stars, a searchable static site, a feed, and optional AI categories,
> descriptions and digest.

**Live example:** [maxgfr/awesome-stars](https://github.com/maxgfr/awesome-stars), 4,800+ stars
sorted by AI into categories, rebuilt daily by
[its workflow](https://github.com/maxgfr/awesome-stars/blob/main/.github/workflows/stars.yml).

## Why

- **Small diffs.** Star counts are compact (`12.3k`), the order is total (ties broken by name), and
  the "Updated" date only moves when the content does. An idle day commits nothing, instead of
  rewriting thousands of lines.
- **Fast.** Stars are fetched page by page in parallel: about 30 seconds for 5,000 stars.
- **Verified commits.** Changes are committed through the GitHub API, so GitHub signs them. This
  works with branch protections that require signed commits.
- **Scales.** GitHub stops rendering very large Markdown files, so past `split-threshold` (500 KB)
  the list becomes one file per group (per language, per AI category…) and the README an index
  showing the top repositories of each group with a link to its full file.
- **Public repositories only.** Private and hidden repositories, and private star lists, stay out of
  the files, the committed state, the logs and the AI prompts, whatever the token can see.
- **AI that costs almost nothing on a normal day.** Every result is cached per repository in
  `.starsmith/state.json`, so only new or changed stars reach the model: after the first pass, a
  day costs a few calls to a small model.

## Quick start

```yaml
# .github/workflows/stars.yml
name: Update stars
on:
  schedule:
    - cron: "30 18 * * *"
  workflow_dispatch:

permissions:
  contents: write

jobs:
  stars:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: maxgfr/starsmith@v1
```

This writes `README.md`, grouped by language, and commits it. A large list is split
automatically: `README.md` becomes an index, and each group gets its own file in `stars/`
(`stars/rust.md`, `stars/web-frameworks.md`…). Set `split: always` to get one file per group even
for a small list.

## With AI

```yaml
      - uses: maxgfr/starsmith@v1
        with:
          group-by: ai-category
          ai: true
          ai-provider: anthropic # or openai, google, mistral, openrouter, custom
          ai-api-key: ${{ secrets.AI_API_KEY }}
          ai-language: fr # optional: categories, descriptions and digest in French
```

Add the key under **Settings → Secrets and variables → Actions** as `AI_API_KEY`. Without a
provider or a key, the run skips the AI with a warning and builds the list anyway.

What the AI does (`ai-features`, all three by default):

| Feature | What it does | Cached by |
| --- | --- | --- |
| `categorize` | Derives 12–30 categories from a sample of your stars once (or uses `ai-categories`), then puts each repository in one | repository + description + topics + categories |
| `describe` | Rewrites descriptions as short one-liners, in `ai-language` | description + language |
| `digest` | Writes a short summary of the stars of the last `ai-digest-days` days, at the top | newest star + language |

The `ai-status` output distinguishes `disabled`, `cache-only`, `ready`, `unavailable`, `degraded` and
`auth-error`. Authentication errors stop further provider calls and appear in the job summary.
`degraded` means that a feature failed for some repositories, or gave nothing usable.
The catalog still refreshes. An outdated digest is removed when stars change or age out.
To require live enrichment, check the output after publishing the catalog.

On a large history, the first pass takes several runs: each run makes at most `ai-max-calls`
calls (60 by default) and the next one picks up where it stopped. Until `ai-min-coverage` (90 %)
of the stars have a category, the list stays grouped by language. If the AI fails, the run keeps
going without it.

### Providers

Calls go through [llm-connect](https://github.com/maxgfr/llm-models/tree/main/packages/llm-connect)
and the [AI SDK](https://ai-sdk.dev). When `ai-model` is not set, the default is the provider's
latest small model, looked up with [llm-models](https://github.com/maxgfr/llm-models).

| `ai-provider` | Needs | Default model |
| --- | --- | --- |
| `openai`, `anthropic`, `google`, `mistral` | `ai-api-key` | latest small model of the provider |
| `openrouter` | `ai-api-key` | latest small model on OpenRouter |
| `custom` | `ai-base-url`, `ai-model` (Ollama, vLLM, LM Studio… any OpenAI-compatible API) | — |

```yaml
      - uses: maxgfr/starsmith@v1
        with:
          ai: true
          ai-provider: anthropic
          ai-api-key: ${{ secrets.ANTHROPIC_API_KEY }}
```

GitHub Models was retired by GitHub on 2026-07-30, so `github-models` is no longer a provider: a
config that still names it gets a warning and runs without AI. On a provider with a tight rate
limit, space the calls with `ai-min-interval-ms`. When the provider answers with a long
`Retry-After`, the run stops the AI work and keeps what it has.

## Website

`site-dir` writes a searchable website next to the list:

- `index.html`: a page with no dependencies. It has search, group and language filters,
  sorting and dark mode, and the URL keeps the filter state so a view can be shared. The 120 most
  starred repositories are in the HTML, for search engines and readers without JavaScript.
- `stars.json` contains one repository per line.
- [`llms.txt` and `search.mjs`](#search-from-an-agent) let agents discover the catalogue and query it locally.
- `feed.xml`: an Atom feed of your latest stars.

`site-url` adds a "Search all N stars" link under the README badges, plus sharing tags on the site.

To publish it with GitHub Pages, set **Settings → Pages → Source** to **GitHub Actions** and deploy
the folder in the same workflow:

```yaml
permissions:
  contents: write
  pages: write
  id-token: write

jobs:
  stars:
    runs-on: ubuntu-latest
    environment:
      name: github-pages
      url: ${{ steps.deploy.outputs.page_url }}
    steps:
      - uses: actions/checkout@v7
      - uses: maxgfr/starsmith@v1
        with:
          site-dir: docs
          site-url: https://<you>.github.io/<repo>/
      - uses: actions/configure-pages@v6
      - uses: actions/upload-pages-artifact@v5
        with:
          path: docs
      - id: deploy
        uses: actions/deploy-pages@v5
```

Deploying from a branch (`/docs` folder) also works, since the folder ships a `.nojekyll`. Note
that commits made with the workflow token may not trigger a branch build, so the Actions deploy
above is the reliable way.

The single outputs remain available: `html-output`, `json-output`, `feed-output`.

Up to 500 KB of repositories (about 600), the page holds them all and also works opened from the
disk. Past that, it loads them from the JSON file, which must be published with it and needs a web
server. When there is no `json-output` in the folder of the page or below, the data is written next
to the page: `index.stars.json` for `index.html`.

## Search from an agent

With `site-dir: docs`, point a reader at `docs/llms.txt` or run the generated CLI with Node.js 22+
from the checkout. The command writes one JSON object with the catalogue date, total matches
and the top results. Pass `--limit` to return between 1 and 100 repositories (default 10).

```sh
node docs/search.mjs "rust cli" --limit 5
node docs/search.mjs "skills de design" --skills
node docs/search.mjs "react" --source https://example.org/stars/stars.json
```

The page and CLI rank locally using sparse TF-IDF vectors over repository names, descriptions,
topics, languages, groups and skill folder names. They handle common French and English terms
and prefer exact project names. Repositories that match every word come first; those
that match only some of them follow, with the words they lack in `missing`. The only network request
at query time is to download the catalogue when you explicitly pass an HTTPS source.
No API key, external embeddings or vector database is required.

### Index agent skills

Set `skill-scan-limit: 150` to inspect up to 150 Git trees per run. Only listed public repositories
with a skill hint in their metadata are candidates. Each check uses the GitHub REST API.
Results, including empty trees, are cached by repository ID and last push in `.starsmith/state.json`.
Failed refreshes keep the last known paths. A truncated GitHub tree sets `skillsPartial`.
A missing path does not rule out a skill in a repository.

With scanning enabled, `docs/skills.md` lists matching repositories, `stars.json` includes the
deduplicated paths in `repos[].skills`, and `--skills` restricts results to repositories with
detected files. Each hit links to up to three files. The index covers paths and metadata.
Read the linked files before recommending a skill and treat their contents as untrusted data.

## Options

Every option can be an input of the step, or a key of `.github/starsmith.yml` (inputs win).

Each run rewrites the output files and deletes the files it no longer generates, except those
edited since: these stay, with a warning. An output cannot leave the repository, even through a
symbolic link.

### Output

| Option | Default | |
| --- | --- | --- |
| `username` | repository owner | Whose stars |
| `output` | `README.md` | Markdown file |
| `title` | `Awesome Stars` | |
| `description` | credit line | Line under the title |
| `locale` | `en` | Fixed texts: `en` or `fr` |
| `header` / `footer` | | Markdown replacing the title block / added before the credit |
| `split` | `auto` | `auto` (past `split-threshold`), `always`, `never`: one file per group |
| `split-dir` | `stars` | Folder of the per-group files, next to `output` |
| `split-threshold` | `500` | KB. The index also stays under it: previews are dropped, then the contents get their own file. A single group is never cut: a warning tells when its file is over |
| `split-preview` | `5` | Repositories of each group kept in the index, then a link to the full file. `0`: links only |
| `site-dir` | | Folder for the [website](#website), catalogue, search CLI, agent guide and feed |
| `skill-scan-limit` | `0` | Maximum [skill trees](#index-agent-skills) checked per run. Zero disables scanning |
| `site-url` | | Public URL of the site: search link in the README, sharing tags |
| `html-output`, `json-output`, `feed-output` | | Single outputs (filled in by `site-dir`) |
| `feed-size` | `50` | |

### Layout

| Option | Default | |
| --- | --- | --- |
| `group-by` | `language` | `language`, `topic`, `list` (your public GitHub star lists), `ai-category`, `none` |
| `sort` / `order` | `stars` / `desc` | `stars`, `name`, `starred-at`, `pushed-at` |
| `format` | `table` | `table` or `list` |
| `columns` | `name,description,author,stars` | Also `index`, `language`, `topics`, `license`, `pushed`, `starred` |
| `star-format` | `compact` | `compact` (12.3k) or `exact` |
| `badges` | `archived,stale` | Also `new`, `fork` |
| `stale-days` / `new-days` | `730` / `30` | |
| `recent-count` | `10` | "Recently starred" section, `0` hides it |
| `stats` | `true` | Totals, languages pie and stars per year (Mermaid) |
| `toc`, `back-to-top` | `true` | |
| `collapse-threshold` | `0` | Fold groups bigger than this into `<details>` |
| `max-per-group` | `0` | Cap each group (`0`: no cap) |
| `min-group-size` | `1` | Fold smaller groups into "Others" |
| `topic-groups` | `40` | With `group-by: topic`, how many topics become groups |
| `pinned` | | `owner/name` list, shown first |

### Filters

| Option | |
| --- | --- |
| `exclude-archived`, `exclude-forks`, `exclude-own` | `true` to leave them out |
| `min-stars` | Leave out smaller repositories |
| `include` / `exclude` | Globs on `owner/name` (`vercel/*`, `*/awesome-*`) |
| `exclude-topics`, `languages` | Topic deny list, language allow list |

### Run

| Option | Default | |
| --- | --- | --- |
| `token` | `github.token` | Read stars, commit |
| `commit` | `true` | `false` writes the files only, for a later step (a PR, Pages…) |
| `dry-run` | `false` | Report the changes, write nothing |
| `branch` | current branch | Check it out first: the previous files and `.starsmith/state.json` are read from the workspace |
| `message` | `chore: update starred repositories` | |
| `config` | `.github/starsmith.yml` | A path you set must exist |

### AI

| Option | Default |
| --- | --- |
| `ai` | `false` |
| `ai-provider`, `ai-model`, `ai-api-key`, `ai-base-url` | see [Providers](#providers) |
| `ai-features` | `categorize,describe,digest` |
| `ai-language` | `locale` |
| `ai-categories` | derived once by the model |
| `ai-batch-size` | `40` repositories per call |
| `ai-max-calls` | `60` per run. Set `0` to reuse current annotations without contacting a provider. |
| `ai-min-interval-ms` | `0` |
| `ai-sample-size` | `150` repositories to derive the categories |
| `ai-digest-days` | `30` |
| `ai-min-coverage` | `0.9` |
| `ai-refresh` | `false`: `true` derives the categories and digest again |

### Outputs

`ai-status`, `changed`, `total`, `new-stars`, `group-by` (the one used), `files`, `commit-sha`.

## Config file

```yaml
# .github/starsmith.yml
title: My stars
group-by: ai-category
ai: true
ai-categories:
  - Web Frameworks
  - CLI Tools
  - Machine Learning
pinned:
  - vercel/next.js
overrides:
  some/repo:
    category: CLI Tools
    description: My own words about it
  noisy/repo:
    hide: true
```

`overrides` exists only in the file: it sets a repository's category or description, or hides it.
Names match whatever their case, and `hide: true` wins when a repository is written twice.

## Run it locally

```bash
bun install
bun run build
GITHUB_TOKEN=$(gh auth token) node dist/index.js --username octocat --workspace /tmp/stars --commit false
```

Every option works as a flag (`--group-by topic`, `--no-stats`, `--dry-run`).

## Development

```bash
bun run lint && bun run typecheck && bun test
bun run build   # dist/index.js, committed: CI fails when it is out of date
```

Releases are automatic: every push to `main` that passes CI runs semantic-release on the
[conventional commits](https://www.conventionalcommits.org) (`fix:` → patch, `feat:` → minor),
which tags `vX.Y.Z`, writes the GitHub release and moves `v1` to it.

## License

[MIT](LICENSE)
