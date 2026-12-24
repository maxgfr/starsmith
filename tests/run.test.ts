import { describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AiCallError } from "../src/ai/client.js";
import { STATE_PATH } from "../src/constants.js";
import { messages } from "../src/i18n/index.js";
import { log } from "../src/log.js";
import { renderStats } from "../src/render/stats.js";
import { run, safePath } from "../src/run.js";
import type { Repo } from "../src/types.js";
import { config, fakeAi, noGraphql, REPOS, repo, tempDir } from "./helpers.js";

const fetchData =
  (repos: Repo[] = REPOS) =>
  async () => ({ repos, lists: [] });

async function go(
  workspace: string,
  options: Record<string, unknown> = {},
  extra: Parameters<typeof run>[0] extends infer O ? Partial<O> : never = {},
) {
  return run({
    config: config(options),
    workspace,
    gql: noGraphql,
    today: "2026-11-12",
    fetchData: fetchData(),
    ...extra,
  });
}

describe("run", () => {
  test("excludes private stars from counts, model input and all generated files", async () => {
    const ws = tempDir();
    const hidden = repo({ nameWithOwner: "org/personal", private: true, starredAt: "2026-11-12T10:00:00Z" });
    const ai = fakeAi(() => ({}));
    const result = await go(
      ws,
      { "site-dir": "docs", ai: true },
      {
        fetchData: fetchData([hidden]),
        aiClient: ai,
      },
    );
    // Counted here: an exception of the client would only be logged.
    expect(ai.calls).toBe(0);
    expect(result.total).toBe(0);
    expect(JSON.stringify(result.changes)).not.toContain("org/personal");
    expect(readFileSync(join(ws, STATE_PATH), "utf8")).not.toContain(hidden.starredAt);
  });

  test("writes the list and its state, then a second run changes nothing", async () => {
    const ws = tempDir();
    const first = await go(ws);
    expect(first.changed).toBe(true);
    expect(first.files).toEqual(["README.md", STATE_PATH]);
    const readme = readFileSync(join(ws, "README.md"), "utf8");
    expect(readme).toContain("# Awesome Stars");
    expect(readme).toContain("Total-8-green");
    expect(readme).toContain("Updated-2026--11--12-blue");
    expect(readme).toContain(
      "| [next.js](https://github.com/vercel/next.js) | Description of next.js | vercel | 131k |",
    );
    expect(readme).toContain("- [C# (1)](#c-1)");
    expect(readme).toContain("Pipes \\| and &lt;tags&gt; \\[brackets\\]");

    const second = await go(ws, {}, { today: "2026-11-13" });
    expect(second.changed).toBe(false);
    // An idle day keeps the previous date.
    expect(readFileSync(join(ws, "README.md"), "utf8")).toBe(readme);
  });

  test("the date moves only when the content does", async () => {
    const ws = tempDir();
    await go(ws);
    const more = [...REPOS, repo({ nameWithOwner: "new/one", starredAt: "2026-11-12T08:00:00Z" })];
    const result = await go(ws, {}, { today: "2026-11-14", fetchData: fetchData(more) });
    expect(result.newStars).toBe(1);
    expect(readFileSync(join(ws, "README.md"), "utf8")).toContain("Updated-2026--11--14-blue");
  });

  test("dry run writes nothing", async () => {
    const ws = tempDir();
    const result = await go(ws, { "dry-run": true });
    expect(result.changed).toBe(true);
    expect(existsSync(join(ws, "README.md"))).toBe(false);
  });

  test("split writes one file per group and deletes the ones no longer generated", async () => {
    const ws = tempDir();
    const result = await go(ws, { split: "always", output: "STARS.md" });
    expect(result.files).toContain("stars/c-sharp.md");
    expect(result.files).toContain("stars/c-plus-plus.md");
    const index = readFileSync(join(ws, "STARS.md"), "utf8");
    expect(index).toContain("- [Rust (2)](stars/rust.md)");
    // The index keeps a preview of each group, linked to the full file.
    expect(index).toContain("## Rust");
    expect(index).toContain("**[→ All 2 repositories](stars/rust.md)**");
    expect(readFileSync(join(ws, "stars/rust.md"), "utf8")).toContain("](../STARS.md)");

    const fewer = REPOS.filter((r) => r.language !== "C#");
    const next = await go(ws, { split: "always", output: "STARS.md" }, { fetchData: fetchData(fewer) });
    expect(next.changes.find((c) => c.path === "stars/c-sharp.md")?.contents).toBeNull();
    expect(existsSync(join(ws, "stars/c-sharp.md"))).toBe(false);
  });

  test("no longer generated: deleted when untouched, kept when edited", async () => {
    const ws = tempDir();
    await go(ws, { split: "always" });
    const notes = "# My own notes\n";
    writeFileSync(join(ws, "README.md"), notes);
    writeFileSync(join(ws, "stars/rust.md"), notes);
    const warn = spyOn(log, "warn").mockImplementation(() => {});
    try {
      const result = await go(ws, { output: "STARS.md" });
      expect(result.changes.filter((c) => c.contents === null).map((c) => c.path)).toEqual([
        "stars/c-plus-plus.md",
        "stars/c-sharp.md",
        "stars/c.md",
        "stars/javascript.md",
        "stars/others.md",
      ]);
      expect(readFileSync(join(ws, "README.md"), "utf8")).toBe(notes);
      expect(readFileSync(join(ws, "stars/rust.md"), "utf8")).toBe(notes);
      expect(existsSync(join(ws, "stars/c.md"))).toBe(false);
      const messages = warn.mock.calls.map((call) => String(call[0]));
      expect(messages.filter((m) => m.includes("edited since the last run: kept"))).toHaveLength(2);
    } finally {
      warn.mockRestore();
    }
  });

  test("a file listed by an older version is kept, as nothing tells if it was edited", async () => {
    const ws = tempDir();
    await go(ws);
    const state = JSON.parse(readFileSync(join(ws, STATE_PATH), "utf8"));
    delete state.fileHashes;
    writeFileSync(join(ws, STATE_PATH), JSON.stringify(state));
    const result = await go(ws, { output: "STARS.md" });
    expect(result.changes.map((c) => c.path)).toEqual(["STARS.md", STATE_PATH]);
    expect(existsSync(join(ws, "README.md"))).toBe(true);
  });

  test("refuses an output that a link leads out of the workspace, before it writes anything", async () => {
    const links: [link: string, target: string][] = [
      ["README.md", "notes.md"],
      ["README.md", "missing.md"],
      ["docs", "."],
      [".starsmith", "."],
    ];
    for (const [link, target] of links) {
      const ws = tempDir();
      const outside = tempDir();
      writeFileSync(join(outside, "notes.md"), "mine");
      symlinkSync(join(outside, target), join(ws, link));
      for (const dry of [true, false]) {
        await expect(go(ws, { "json-output": "docs/stars.json", "dry-run": dry })).rejects.toThrow(
          "leaves the repository",
        );
      }
      expect(readFileSync(join(outside, "notes.md"), "utf8")).toBe("mine");
      expect(existsSync(join(outside, "missing.md"))).toBe(false);
      expect(existsSync(join(outside, "stars.json"))).toBe(false);
      expect(existsSync(join(outside, "state.json"))).toBe(false);
      expect(existsSync(join(ws, "stars.json"))).toBe(false);
    }
  });

  test("a link inside the workspace, and a workspace that is a link, still work", async () => {
    const ws = tempDir();
    mkdirSync(join(ws, "docs"));
    writeFileSync(join(ws, "docs/list.md"), "");
    symlinkSync("docs/list.md", join(ws, "README.md"));
    const link = join(tempDir(), "workspace");
    symlinkSync(ws, link);
    await go(link);
    expect(readFileSync(join(ws, "docs/list.md"), "utf8")).toContain("# Awesome Stars");

    const missing = join(tempDir(), "new", "folder");
    await go(missing);
    expect(existsSync(join(missing, "README.md"))).toBe(true);
  });

  test("split-preview: 0 keeps only the links", async () => {
    const ws = tempDir();
    await go(ws, { split: "always", "split-preview": 0 });
    const index = readFileSync(join(ws, "README.md"), "utf8");
    expect(index).toContain("- [Rust (2)](stars/rust.md)");
    expect(index).not.toContain("## Rust");
  });

  test("auto split past the threshold, and previews never push the index over it", async () => {
    const many = Array.from({ length: 400 }, (_, i) =>
      repo({ nameWithOwner: `org/repo-${i}`, language: `Lang${i % 80}`, description: "x".repeat(200) }),
    );
    const ws = tempDir();
    const result = await go(
      ws,
      { "split-threshold": 30, "split-preview": 5, stats: false, "recent-count": 0 },
      { fetchData: fetchData(many) },
    );
    expect(result.files.filter((f) => f.startsWith("stars/"))).toHaveLength(80);
    const index = readFileSync(join(ws, "README.md"), "utf8");
    expect(Buffer.byteLength(index)).toBeLessThan(30_000);
    expect(index).not.toContain("→ All");

    // 400 groups: their links alone are over the threshold.
    const groups = Array.from({ length: 400 }, (_, i) =>
      repo({ nameWithOwner: `org/repo-${i}`, language: `Language ${i}` }),
    );
    const wide = tempDir();
    await go(wide, { "split-threshold": 10, stats: false }, { fetchData: fetchData(groups) });
    const top = readFileSync(join(wide, "README.md"), "utf8");
    expect(Buffer.byteLength(top)).toBeLessThan(10_000);
    expect(top).toContain("[Contents (400)](stars/contents.md)");
    const contents = readFileSync(join(wide, "stars/contents.md"), "utf8");
    expect(contents).toContain("](../README.md)");
    const links = [...contents.matchAll(/^- \[.*]\((.*)\)$/gm)].map((match) => match[1] as string);
    expect(links).toHaveLength(400);
    for (const link of links) expect(existsSync(join(wide, "stars", link))).toBe(true);

    // One group cannot be spread over several files, but the index can still be small.
    const rust = many.map((r) => ({ ...r, language: "Rust" }));
    const warn = spyOn(log, "warn").mockImplementation(() => {});
    try {
      const single = tempDir();
      await go(single, { "split-threshold": 30 }, { fetchData: fetchData(rust) });
      expect(Buffer.byteLength(readFileSync(join(single, "README.md")))).toBeLessThan(30_000);
      expect(readFileSync(join(single, "stars/rust.md"), "utf8")).toContain("repo-399");
      expect(warn.mock.calls.map((call) => String(call[0])).join()).toContain(
        "stars/rust.md is over split-threshold",
      );
    } finally {
      warn.mockRestore();
    }

    const small = tempDir();
    const unsplit = await go(small, { "split-threshold": 5000 }, { fetchData: fetchData(many) });
    expect(unsplit.files).toEqual(["README.md", STATE_PATH]);
  });

  test("html, json and feed outputs", async () => {
    const ws = tempDir();
    await go(ws, { "html-output": "docs/index.html", "json-output": "data.json", "feed-output": "feed.xml" });
    const html = readFileSync(join(ws, "docs/index.html"), "utf8");
    expect(html).toStartWith("<!DOCTYPE html>");
    expect(html).not.toContain("<tags>");
    expect(html).toContain("\\u003ctags>");
    const data = JSON.parse(readFileSync(join(ws, "data.json"), "utf8"));
    expect(data.total).toBe(8);
    expect(data.updated).toBe("2026-11-12");
    expect(data.repos.find((r: { name: string }) => r.name === "facebook/react").stars).toBe(240_000);
    expect(readFileSync(join(ws, "feed.xml"), "utf8")).toContain("<title>vercel/next.js</title>");
  });

  test("overrides apply whatever the case of the repository name", async () => {
    const ws = tempDir();
    const result = await go(ws, {
      overrides: { "Vercel/Next.js": { hide: true }, "Facebook/React": { description: "My words" } },
    });
    const readme = readFileSync(join(ws, "README.md"), "utf8");
    expect(result.total).toBe(7);
    expect(readme).not.toContain("vercel/next.js");
    expect(readme).toContain("My words");
  });

  test("a hidden repository leaves no trace, whatever was cached about it", async () => {
    const ws = tempDir();
    const options = { ai: true, "site-dir": "docs", "split-dir": "groups", split: "always" };
    const secret = repo({ nameWithOwner: "org/skills1", starredAt: "2026-11-12T08:00:00Z" });
    const data = { fetchData: fetchData([...REPOS, secret]) };
    const ai = fakeAi((prompt, kind) => {
      if (kind === "text") return "Lately: org/skills1.";
      if (prompt.includes("Propose")) return { categories: ["Tools", "Web", "Data"] };
      const lines = prompt.split("\n").filter((line) => /^\d+\. /.test(line));
      return { items: lines.map((line, i) => ({ n: i + 1, category: "Tools", description: line })) };
    });
    await go(ws, options, { ...data, aiClient: ai });
    expect(readFileSync(join(ws, STATE_PATH), "utf8")).toContain("org/skills1");

    // Written twice, as when a later entry only meant to add a description.
    const overrides = { "Org/Skills1": { hide: true }, "org/skills1": { description: "changed" } };
    const prompts: string[] = [];
    const next = fakeAi((prompt) => {
      prompts.push(prompt);
      return "";
    });
    const info = spyOn(log, "info").mockImplementation(() => {});
    const result = await go(ws, { ...options, overrides }, { ...data, aiClient: next });
    const logs = JSON.stringify(info.mock.calls);
    info.mockRestore();
    expect(result.total).toBe(8);
    for (const text of [...result.files.map((f) => readFileSync(join(ws, f), "utf8")), ...prompts, logs]) {
      expect(text).not.toContain("skills1");
      expect(text).not.toContain(secret.starredAt);
    }
  });

  test("the feed stays well-formed with control characters in a description", async () => {
    const ws = tempDir();
    const odd = repo({ nameWithOwner: "a/b", description: "bell \u0007 escape \u001b[1m bad \uffff end 🚀" });
    await go(ws, { "feed-output": "feed.xml" }, { fetchData: fetchData([odd]) });
    const feed = readFileSync(join(ws, "feed.xml"), "utf8");
    // biome-ignore lint/suspicious/noControlCharactersInRegex: the characters XML 1.0 forbids
    expect(feed).not.toMatch(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/);
    expect(feed).toContain("bell  escape [1m bad  end 🚀");
  });

  test("a locale with a region builds the site", async () => {
    const ws = tempDir();
    await go(ws, { locale: "fr_FR", "html-output": "index.html" });
    expect(readFileSync(join(ws, "index.html"), "utf8")).toContain('<html lang="fr-FR">');
    expect(readFileSync(join(ws, "README.md"), "utf8")).toContain("## Sommaire");
  });

  test("links in the description become anchors on the site, nothing else does", async () => {
    const ws = tempDir();
    await go(ws, {
      "html-output": "index.html",
      description:
        "Built with [starsmith](https://github.com/maxgfr/starsmith) <b>x</b> [bad](javascript:alert(1))",
    });
    const html = readFileSync(join(ws, "index.html"), "utf8");
    expect(html).toContain(
      '<p class="lede">Built with <a href="https://github.com/maxgfr/starsmith">starsmith</a> &lt;b&gt;x&lt;/b&gt; [bad](javascript:alert(1))</p>',
    );
    expect(html).toContain('<meta name="description" content="Built with starsmith &lt;b&gt;x&lt;/b&gt;');
  });

  test("site-dir writes a website, site-url links it", async () => {
    const ws = tempDir();
    const result = await go(ws, { "site-dir": "docs", "site-url": "https://me.github.io/stars" });
    expect(result.files).toEqual(
      expect.arrayContaining(["docs/index.html", "docs/stars.json", "docs/feed.xml", "docs/.nojekyll"]),
    );
    const readme = readFileSync(join(ws, "README.md"), "utf8");
    expect(readme).toContain("**[🔎 Search all 8 stars](https://me.github.io/stars/)**");
    const html = readFileSync(join(ws, "docs/index.html"), "utf8");
    expect(html).toContain('<link rel="canonical" href="https://me.github.io/stars/">');
    expect(html).toContain(
      '<link rel="alternate" type="application/atom+xml" title="Awesome Stars" href="feed.xml">',
    );
    expect(html).toContain('<a href="stars.json">JSON data</a>');
    expect(html).toContain("8 repositories · 5 languages · 6 groups");
    expect(readFileSync(join(ws, "docs/feed.xml"), "utf8")).toContain(
      '<link href="https://me.github.io/stars/"/>',
    );
  });

  test("an explicit output wins over site-dir", async () => {
    const ws = tempDir();
    const result = await go(ws, { "site-dir": "docs", "html-output": "index.html" });
    expect(result.files).toContain("index.html");
    expect(result.files).not.toContain("docs/index.html");
    expect(result.files).toContain("docs/stars.json");
  });

  test("french locale", async () => {
    const ws = tempDir();
    await go(ws, { locale: "fr" });
    const readme = readFileSync(join(ws, "README.md"), "utf8");
    expect(readme).toContain("## Sommaire");
    expect(readme).toContain("Mis_%C3%A0_jour");
    expect(readme).toContain("| Nom | Description | Auteur | Stars |");
  });

  test("refuses outputs outside the workspace", () => {
    expect(() => safePath("../x.md")).toThrow();
    expect(() => safePath("/etc/x")).toThrow();
    expect(safePath("./docs//index.html")).toBe("docs/index.html");
  });
});

describe("run with AI", () => {
  const categories = ["Frontend", "Runtimes", "Developer Tools"];
  const answer = (prompt: string, kind: "json" | "text") => {
    if (kind === "text") return "Lately: **frontend** work, with next.js.";
    if (prompt.includes("Propose 12 to 30 categories")) return { categories };
    const lines = prompt.split("\n").filter((l) => /^\d+\. /.test(l));
    if (prompt.includes("Categories:")) {
      return {
        items: lines.map((l, i) => ({
          n: i + 1,
          category: /react|next/.test(l) ? "frontend" : /deno/.test(l) ? "Runtimes" : "Other",
        })),
      };
    }
    return { items: lines.map((_, i) => ({ n: i + 1, description: `"AI summary ${i + 1}"` })) };
  };

  test("auth failures stop provider calls across features and preserve the catalog", async () => {
    const ws = tempDir();
    const ai = fakeAi(() => {
      throw new AiCallError({ code: "auth", status: 401, retryable: false, message: "unauthorized" });
    });
    const result = await go(ws, { ai: true, "ai-categories": "Tools,Other" }, { aiClient: ai });
    expect(result.aiStatus).toBe("auth-error");
    expect(ai.calls).toBe(1);
    expect(result.total).toBe(8);
    expect(readFileSync(join(ws, "README.md"), "utf8")).toContain("vercel/next.js");
  });

  test("the digest that names a repository goes when it becomes private, also from the state", async () => {
    for (const later of [{ ai: true, "ai-max-calls": 0 }, { ai: false }]) {
      const ws = tempDir();
      const starred = [
        repo({ nameWithOwner: "a/public", starredAt: "2026-11-10T00:00:00Z" }),
        repo({ nameWithOwner: "a/next.js", starredAt: "2026-11-09T10:00:00Z" }),
      ];
      const options = { commit: false, ai: true };
      await go(ws, options, { fetchData: fetchData(starred), aiClient: fakeAi(answer) });
      const state = () => readFileSync(join(ws, STATE_PATH), "utf8");
      expect(state()).toContain("next.js");

      const now = starred.map((r) => (r.name === "next.js" ? { ...r, private: true } : r));
      await go(ws, later, { fetchData: fetchData(now), aiClient: fakeAi(answer) });
      expect(state()).not.toContain("next.js");
      expect(readFileSync(join(ws, "README.md"), "utf8")).not.toContain("next.js");
    }
  });

  test("an AI that fails or answers nothing usable is reported as degraded", async () => {
    const options = { ai: true, "ai-features": "categorize,describe", "ai-categories": "CLI" };
    const refused = () => {
      throw new AiCallError({ code: "invalid-request", status: 400, retryable: false, message: "bad" });
    };
    for (const reply of [refused, () => ({ items: [] })]) {
      const failed = await go(tempDir(), options, { aiClient: fakeAi(reply) });
      expect(failed.aiStatus).toBe("degraded");
    }
    const emptyDigest = await go(
      tempDir(),
      { ai: true, "ai-features": "digest" },
      { aiClient: fakeAi(() => "") },
    );
    expect(emptyDigest.aiStatus).toBe("degraded");

    const working = await go(tempDir(), { ai: true }, { aiClient: fakeAi(answer) });
    expect(working.aiStatus).toBe("ready");
    // Out of budget is not a failure: the next run goes on.
    const partial = await go(tempDir(), { ai: true, "ai-batch-size": 2 }, { aiClient: fakeAi(answer, 3) });
    expect(partial.aiStatus).toBe("ready");
  });

  test("cache-only mode preserves valid annotations but hides a digest when a star disappears", async () => {
    const ws = tempDir();
    const starred = [
      repo({ nameWithOwner: "a/newer", starredAt: "2026-11-10T00:00:00Z" }),
      repo({ nameWithOwner: "a/older", starredAt: "2026-11-09T10:00:00Z" }),
    ];
    await go(ws, { ai: true }, { fetchData: fetchData(starred), aiClient: fakeAi(answer) });
    const read = () => readFileSync(join(ws, "README.md"), "utf8");
    expect(read()).toContain("Lately:");
    const ai = fakeAi(answer);
    const result = await go(
      ws,
      { ai: true, "ai-max-calls": 0 },
      { fetchData: fetchData(starred.slice(0, 1)), aiClient: ai },
    );
    expect(result.aiStatus).toBe("cache-only");
    expect(ai.calls).toBe(0);
    expect(read()).toContain("AI summary");
    expect(read()).not.toContain("Lately:");
  });

  test("categorizes, describes and digests, then caches everything", async () => {
    const ws = tempDir();
    const ai = fakeAi(answer);
    const options = { ai: true, "group-by": "ai-category", "ai-batch-size": 3 };
    const result = await go(ws, options, { aiClient: ai });
    expect(result.groupBy).toBe("ai-category");
    // 1 taxonomy + 3 category batches + 3 description batches (no-lang has no description) + 1 digest
    expect(ai.calls).toBe(8);
    const readme = readFileSync(join(ws, "README.md"), "utf8");
    expect(readme).toContain("## Frontend");
    expect(readme).toContain("## Runtimes");
    expect(readme).toContain("## Others");
    expect(readme).toContain("AI summary");
    expect(readme).not.toContain('"AI summary');
    expect(readme).toContain("## ✨ Digest");
    const state = JSON.parse(readFileSync(join(ws, STATE_PATH), "utf8"));
    expect(state.taxonomy).toEqual({ categories, source: "ai" });

    const split = tempDir();
    await go(split, { ...options, split: "always" }, { aiClient: fakeAi(answer) });
    expect(existsSync(join(split, "stars/frontend.md"))).toBe(true);
    expect(readFileSync(join(split, "stars/runtimes.md"), "utf8")).toContain("# Runtimes");

    const again = fakeAi(answer);
    const second = await go(ws, options, { aiClient: again });
    expect(again.calls).toBe(0);
    expect(second.changed).toBe(false);
  });

  test("falls back to language grouping until categories cover enough stars", async () => {
    const ws = tempDir();
    // Budget for the taxonomy and one batch only.
    const ai = fakeAi(answer, 2);
    const result = await go(
      ws,
      { ai: true, "group-by": "ai-category", "ai-batch-size": 2, "ai-features": "categorize" },
      { aiClient: ai },
    );
    expect(result.groupBy).toBe("language");
    const next = await go(
      ws,
      { ai: true, "group-by": "ai-category", "ai-batch-size": 2, "ai-features": "categorize" },
      { aiClient: fakeAi(answer) },
    );
    expect(next.groupBy).toBe("ai-category");
  });

  test("configured categories replace the derived ones", async () => {
    const ws = tempDir();
    const ai = fakeAi(answer);
    await go(
      ws,
      { ai: true, "ai-features": "categorize", "ai-categories": "Frontend,Runtimes" },
      { aiClient: ai },
    );
    const state = JSON.parse(readFileSync(join(ws, STATE_PATH), "utf8"));
    expect(state.taxonomy).toEqual({ categories: ["Frontend", "Runtimes"], source: "config" });
    expect(ai.calls).toBe(1);
  });

  test("ai without a provider, or with the retired GitHub Models, skips the AI and keeps going", async () => {
    for (const provider of [undefined, "github-models"]) {
      const ws = tempDir();
      const options = { ai: true, "group-by": "ai-category", ...(provider && { "ai-provider": provider }) };
      const result = await run({
        config: config(options),
        workspace: ws,
        gql: noGraphql,
        today: "2026-11-12",
        fetchData: fetchData(),
      });
      expect(result.groupBy).toBe("language");
      expect(readFileSync(join(ws, "README.md"), "utf8")).toContain("## Rust");
    }
  });

  test("without a provider, the coverage warning says what to fix", async () => {
    const warn = spyOn(log, "warn").mockImplementation(() => {});
    try {
      await go(tempDir(), { ai: true, "group-by": "ai-category" });
      const messages = warn.mock.calls.map((call) => String(call[0]));
      expect(messages.some((m) => m.includes("cannot progress without ai-provider and ai-api-key"))).toBe(
        true,
      );
      expect(messages.some((m) => m.includes("until then"))).toBe(false);
    } finally {
      warn.mockRestore();
    }
  });

  test("an AI failure never fails the run", async () => {
    const ws = tempDir();
    const broken = fakeAi(() => {
      throw new Error("boom");
    });
    const result = await go(ws, { ai: true, "group-by": "ai-category" }, { aiClient: broken });
    expect(result.groupBy).toBe("language");
    expect(readFileSync(join(ws, "README.md"), "utf8")).toContain("## Rust");
  });

  test("a corrupt state file is ignored", async () => {
    const ws = tempDir();
    await go(ws);
    writeFileSync(join(ws, STATE_PATH), "{not json");
    const result = await go(ws);
    expect(result.changes.map((c) => c.path)).toEqual([STATE_PATH]);
  });
});

test("the language chart does not count the repositories without a language as another language", async () => {
  const t = messages("en");
  const repos = [
    ...["Go", "Go", "Rust", "Zig"].map((language, i) => repo({ nameWithOwner: `a/${i}`, language })),
    repo({ nameWithOwner: "a/list", language: null }),
  ];
  const chart = renderStats(repos, t, 1);
  expect(chart).toContain('"Other languages" : 2');
  expect(chart).toContain('"No language" : 1');
  expect(renderStats(repos.slice(0, 4), t, 1)).not.toContain("No language");
});
