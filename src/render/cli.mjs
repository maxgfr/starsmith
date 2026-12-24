import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";

async function main() {
  const { values, positionals } = parseArgs({
    options: {
      limit: { type: "string", default: "10" },
      source: { type: "string" },
      recent: { type: "boolean" },
      skills: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
    allowPositionals: true,
  });
  const query = positionals.join(" ").trim();
  const usage =
    'node search.mjs "design skills" [--skills] [--recent] [--limit 10] [--source path-or-https-url]';
  if (values.help) return console.log(usage);
  const limit = Number(values.limit);
  if (!query || !Number.isInteger(limit) || limit < 1 || limit > 100) throw Error(usage);
  // An unset variable, most often: the wrong catalogue must not answer in its place.
  if (values.source?.trim() === "") throw Error("--source is empty: give a path or an https URL");
  const source = values.source ?? new URL(__CATALOG__, import.meta.url);
  let data;
  if (typeof source === "string" && source.startsWith("https://")) {
    const response = await fetch(source, { signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw Error(`Catalogue HTTP ${response.status}`);
    data = await response.json();
  } else {
    data = JSON.parse(await readFile(source, "utf8"));
  }
  const found = Array.isArray(data.repos) ? data.repos.length : 0;
  if (!Array.isArray(data.repos) || (data.total ?? found) !== found)
    throw Error(`Incomplete catalogue: ${found} of ${data.total ?? "?"} repositories`);
  const hits = createSearch(data.repos)(query, values.skills);
  if (values.recent)
    hits.sort(
      (a, b) =>
        Number(a.missing.length > 0) - Number(b.missing.length > 0) ||
        b.repo.starredAt.localeCompare(a.repo.starredAt),
    );
  const results = hits.slice(0, limit).map(({ repo, matched, missing, skills }) => ({
    name: repo.name,
    url: repo.url,
    description: repo.description,
    language: repo.language,
    stars: repo.stars,
    archived: repo.archived,
    starredAt: repo.starredAt,
    pushedAt: repo.pushedAt,
    ...(repo.skillsStale && { skillsStale: true }),
    matched,
    ...(missing.length && { missing }),
    skills,
    ...(repo.skillsPartial && { skillsPartial: true }),
  }));
  const partial = hits.filter((hit) => hit.missing.length).length;
  console.log(
    JSON.stringify(
      { user: data.user, updated: data.updated, query, total: hits.length, partial, results },
      null,
      2,
    ),
  );
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
