import { expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { RestFn } from "../src/github/client.js";
import { run } from "../src/run.js";
import type { Repo } from "../src/types.js";
import { config, noGraphql, REPOS, repo, tempDir } from "./helpers.js";

function build(workspace: string, repos: Repo[], rest?: RestFn, options: Record<string, unknown> = {}) {
  return run({
    workspace,
    gql: noGraphql,
    rest,
    today: "2026-12-19",
    fetchData: async () => ({ repos, lists: [] }),
    config: config({ "site-dir": "docs", "site-url": "https://example.org/stars", ...options }),
  });
}

function search(ws: string, ...args: string[]) {
  return JSON.parse(execFileSync("node", [join(ws, "docs/search.mjs"), ...args], { encoding: "utf8" }));
}

test("generated CLI follows json-output, ranks exact names and preserves programming language punctuation", async () => {
  const ws = tempDir();
  await build(ws, REPOS, undefined, { "json-output": "docs/data/my stars.json" });
  const guide = readFileSync(join(ws, "docs/llms.txt"), "utf8");
  expect(guide).toContain("https://example.org/stars/data/my%20stars.json");
  expect(guide).not.toContain("skills.md");
  expect(search(ws, "react", "--limit", "1").results[0].name).toBe("facebook/react");
  expect(search(ws, "C++").results[0].name).toBe("someone/cpp-lib");
  expect(search(ws, "C#").total).toBe(1);
  expect(search(ws, "runtim").results[0].name).toBe("denoland/deno");
  expect(search(ws, "unfindable").results).toEqual([]);
  expect(search(ws, "react", "--skills").results).toEqual([]);
  expect(() => search(ws, "react", "--limit", "0")).toThrow();
});

test("skill trees enrich French queries, encode URLs, deduplicate copies and refresh only on changes", async () => {
  const ws = tempDir();
  const skill = repo({ nameWithOwner: "a/skills", description: null });
  const repos = [
    skill,
    repo({ nameWithOwner: "b/private-skills", private: true }),
    repo({ nameWithOwner: "c/design-skills" }),
    ...REPOS,
  ];
  const options = { "skill-scan-limit": 3, exclude: "c/*" };
  const calls: string[] = [];
  let fail = false;
  const rest: RestFn = async <T>(path: string) => {
    calls.push(path);
    if (fail) throw Error("offline");
    const tree = [
      "skills/web design/SKILL.md",
      ".claude/skills/web design/SKILL.md",
      "tests/SKILL.md",
      "skills/other/SKILL.md",
      "SKILL.md",
    ].map((path, i) => ({
      type: "blob",
      path,
      mode: i === 4 ? "120000" : "100644",
      sha: String(i === 1 ? 0 : i),
    }));
    return { data: { truncated: true, tree } as T, link: null };
  };
  await build(ws, repos, rest, options);
  const hits = search(ws, "regarde les skills de design des repos que j'ai liké sur GitHub", "--skills");
  expect(hits.total).toBe(1);
  expect(hits.results[0].skills).toEqual([
    "https://github.com/a/skills/blob/HEAD/skills/web%20design/SKILL.md",
  ]);
  expect(hits.results[0].skillsPartial).toBe(true);
  expect(search(ws, "compétences de conception").results[0].name).toBe("a/skills");
  expect(readFileSync(join(ws, "docs/skills.md"), "utf8")).toContain("(2+)\n");
  expect((await build(ws, repos, rest, options)).changed).toBe(false);
  expect(calls).toEqual(["/repos/a/skills/git/trees/HEAD?recursive=1"]);
  skill.pushedAt = "2026-12-02";
  fail = true;
  await build(ws, repos, rest, options);
  expect(calls).toHaveLength(2);
  expect(search(ws, "design", "--skills").total).toBe(1);
  expect(search(ws, "design", "--skills").results[0].skillsStale).toBe(true);
  fail = false;
  await build(ws, repos, rest, options);
  expect(calls).toHaveLength(3);
  expect(search(ws, "design", "--skills").results[0].skillsStale).toBeUndefined();
  const disabled = await build(ws, repos, rest);
  expect(disabled.changes).toContainEqual({ path: "docs/skills.md", contents: null });
  expect(search(ws, "design", "--skills").total).toBe(0);
});

test("the scan respects the per-run budget and caches negative results without AI", async () => {
  const ws = tempDir();
  const repos = ["a", "b", "c"].map((name) => repo({ nameWithOwner: `${name}/skills` }));
  const calls = new Set<string>();
  const rest: RestFn = async <T>(path: string) => {
    calls.add(path);
    return { data: { truncated: false, tree: [] } as T, link: null };
  };
  for (const expected of [2, 3, 3]) {
    await build(ws, repos, rest, { "skill-scan-limit": 2 });
    expect(calls.size).toBe(expected);
  }
});

test("embedded data preserves literal dollar replacements and cannot close the page script", async () => {
  const ws = tempDir();
  const description = "</script> $& $` $'";
  await build(ws, [repo({ nameWithOwner: "a/test", description })]);
  const html = readFileSync(join(ws, "docs/index.html"), "utf8");
  const data = html.match(/id="data">([\s\S]*?)<\/script>/)?.[1];
  expect(JSON.parse(data ?? "").repos[0].description).toBe(description);
});

test("recent sorts matches before limiting results", async () => {
  const ws = tempDir();
  await build(ws, [
    repo({ nameWithOwner: "a/design", starredAt: "2025-01-01T10:00:00Z" }),
    repo({ nameWithOwner: "b/design-kit", starredAt: "2026-12-01T00:00:00Z" }),
  ]);
  const result = search(ws, "design", "--recent", "--limit", "1");
  expect(result.results[0].name).toBe("b/design-kit");
  expect(result.results[0].starredAt).toBe("2026-12-01T00:00:00Z");
});

test("repositories that match only some of the words follow those that match them all", async () => {
  const ws = tempDir();
  const starredAt = "2026-12-01T00:00:00Z";
  await build(ws, [
    repo({ nameWithOwner: "a/rust-cli-kit", description: null, stars: 1, starredAt: "2025-01-01T00:00:00Z" }),
    repo({ nameWithOwner: "b/rust", description: null, stars: 90000, starredAt }),
    repo({ nameWithOwner: "c/unrelated", description: null, starredAt }),
  ]);
  for (const recent of [[], ["--recent"]]) {
    const found = search(ws, "rust kit", ...recent);
    expect(found.results.map((r: { name: string }) => r.name)).toEqual(["a/rust-cli-kit", "b/rust"]);
    expect([found.total, found.partial]).toEqual([2, 1]);
    expect(found.results[0].missing).toBeUndefined();
    expect(found.results[1].missing).toEqual(["kit"]);
  }
  expect(search(ws, "unfindable words").total).toBe(0);
});

test("a word found inside another one of the name follows the repositories that have the word", async () => {
  const ws = tempDir();
  await build(ws, [
    repo({ nameWithOwner: "digitalsamba/video", description: "Videos made by agents", stars: 90000 }),
    repo({ nameWithOwner: "a/history", description: "Reads the history of a git repository", stars: 1 }),
    repo({ nameWithOwner: "b/gitui", description: "A terminal interface", stars: 1 }),
  ]);
  const names = search(ws, "git").results.map((r: { name: string }) => r.name);
  expect(names).toEqual(["b/gitui", "a/history", "digitalsamba/video"]);
});

test("an elided French article is not a word, while the languages C and D still are", async () => {
  const ws = tempDir();
  await build(ws, [
    repo({ nameWithOwner: "w/kit", description: "Design system and interface kit" }),
    repo({ nameWithOwner: "x/etat", description: "Le système de l’État, d'après la charte", language: null }),
    repo({ nameWithOwner: "y/dmd", description: "The reference compiler", language: "D" }),
    repo({ nameWithOwner: "z/tcc", description: "C's smallest compiler", language: "Assembly" }),
  ]);
  const names = (query: string) => search(ws, query).results.map((r: { name: string }) => r.name);
  for (const query of ["design d'interface", "design d’interface", "Qu'est-ce qu'une interface design"]) {
    const [first] = search(ws, query).results;
    expect(first.name).toBe("w/kit");
    expect(first.matched).toEqual(expect.arrayContaining(["design", "interface"]));
  }
  expect(search(ws, "design d'interface")).toMatchObject({ total: 1, partial: 0 });
  expect(search(ws, "l'état")).toMatchObject({ total: 1, partial: 0 });
  expect(names("D")).toEqual(["y/dmd"]);
  expect(names("D compiler")[0]).toBe("y/dmd");
  expect(names("C")).toEqual(["z/tcc"]);
});

/** The CLI on a catalogue of its own: its exit code and what it writes. */
function cli(ws: string, ...args: string[]) {
  const { status, stdout, stderr } = spawnSync("node", [join(ws, "docs/search.mjs"), ...args], {
    encoding: "utf8",
  });
  return { status, stdout, stderr };
}

test("an incomplete catalogue is an error, not a search without result", async () => {
  const ws = tempDir();
  await build(ws, REPOS);
  const source = join(ws, "other.json");
  for (const catalogue of [{ total: 8, repos: [] }, { total: 8 }, {}]) {
    writeFileSync(source, JSON.stringify(catalogue));
    const { status, stdout, stderr } = cli(ws, "react", "--source", source);
    expect([status, stdout]).toEqual([1, ""]);
    expect(stderr).toStartWith("Incomplete catalogue");
  }
  writeFileSync(source, JSON.stringify({ total: 0, repos: [] }));
  expect(cli(ws, "react", "--source", source).status).toBe(0);
});

test("an empty --source is refused rather than replaced by the catalogue of the site", async () => {
  const ws = tempDir();
  await build(ws, REPOS);
  for (const source of ["", " "]) {
    const { status, stdout, stderr } = cli(ws, "react", "--source", source);
    expect([status, stdout]).toEqual([1, ""]);
    expect(stderr).toStartWith("--source is empty");
  }
});
