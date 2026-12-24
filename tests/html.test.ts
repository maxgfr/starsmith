import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { run } from "../src/run.js";
import type { Repo } from "../src/types.js";
import { config, noGraphql, REPOS, repo, tempDir } from "./helpers.js";

const HOSTILE = `</article></script><script>alert("x")</script><img src=x onerror='alert(1)'> & $& $'`;

const MANY = Array.from({ length: 5000 }, (_, i) =>
  repo({
    nameWithOwner: `owner-${i % 700}/project-${i}`,
    description:
      i === 4990 ? HOSTILE : `Repository number ${i}: ${"a toolkit for the web and more ".repeat(5)}`,
    homepageUrl: i === 4990 ? "javascript:alert(1)" : `https://project-${i}.example.org/?a=1&b=2`,
    language: `Language ${i % 60}`,
    topics: Array.from({ length: 8 }, (_, t) => `topic-${(i + t) % 300}`),
    stars: i,
  }),
);

async function build(repos: Repo[], options: Record<string, unknown>) {
  const ws = tempDir();
  const { files } = await run({
    workspace: ws,
    gql: noGraphql,
    today: "2026-12-19",
    fetchData: async () => ({ repos, lists: [] }),
    config: config(options),
  });
  const read = (path: string) => readFileSync(join(ws, path), "utf8");
  const page = (options["html-output"] as string) ?? "docs/index.html";
  const html = read(page);
  const data = JSON.parse(html.match(/id="data">([\s\S]*?)<\/script>/)?.[1] ?? "");
  return { files, read, html, data, dir: dirname(page) };
}

const cards = (html: string) => html.match(/<article class="card">.*<\/article>/g) ?? [];

describe("the page of a large catalogue", () => {
  const layouts: [name: string, options: Record<string, unknown>, file: string][] = [
    ["site-dir", { "site-dir": "docs" }, "docs/stars.json"],
    [
      "a renamed data file",
      { "site-dir": "docs", "json-output": "docs/data/my stars#1.json" },
      "docs/data/my stars#1.json",
    ],
    // Nothing says that a file outside the page's folder is published with it.
    [
      "data out of the page's folder",
      { "html-output": "docs/list.html", "json-output": "data.json" },
      "docs/list.stars.json",
    ],
    ["html-output alone", { "html-output": "index.html" }, "index.stars.json"],
  ];
  for (const [name, options, file] of layouts) {
    test(`${name}: small, script early, everything in a file beside it`, async () => {
      const { files, read, html, data, dir } = await build(MANY, options);
      expect(Buffer.byteLength(html)).toBeLessThan(500_000);
      expect(html.indexOf("function createSearch")).toBeGreaterThan(0);
      expect(html.indexOf("function createSearch")).toBeLessThan(400_000);
      expect(data.repos).toBeUndefined();
      expect(data.total).toBe(5000);
      expect(join(dir, decodeURIComponent(data.src))).toBe(file);
      const link = html.match(/<a href="([^"]*)">JSON data</)?.[1];
      if (options["json-output"] ?? options["site-dir"]) {
        const { pathname } = new URL(link as string, `https://example.org/${dir}/`);
        expect(decodeURIComponent(pathname)).toBe(`/${options["json-output"] ?? file}`);
      }
      expect(files).toContain(file);
      const { total, repos } = JSON.parse(read(file));
      expect(total).toBe(5000);
      expect(repos.map((r: { name: string }) => r.name).sort()).toEqual(
        MANY.map((r) => r.nameWithOwner).sort(),
      );
      const hostile = repos.find((r: { name: string }) => r.name.endsWith("/project-4990"));
      expect(hostile.description).toBe(HOSTILE);
    });
  }

  test("starts with the most starred repositories, escaped", async () => {
    const { html } = await build(MANY, { "site-dir": "docs", "star-format": "exact" });
    const list = cards(html);
    expect(list).toHaveLength(120);
    expect(list[0]).toContain('<a href="https://github.com/owner-99/project-4999" ');
    expect(list[0]).toContain("<p>Repository number 4999: a toolkit");
    expect(list[0]).toContain("https://project-4999.example.org/?a=1&amp;b=2");
    expect(list[119]).toContain("/project-4880");
    const hostile = list[9] as string;
    expect(hostile).toContain("&lt;/article&gt;&lt;/script&gt;&lt;script&gt;alert(&quot;x&quot;)");
    expect(hostile).toContain("&amp; $&amp; $&#39;</p>");
    expect(hostile).not.toMatch(/<script|<img|javascript:/);
    expect(html).toContain('aria-live="polite">5,000 repositories</p>');
  });
});

test("a small catalogue stays one file, which works from the disk, and is readable without its script", async () => {
  const { files, html, data } = await build(REPOS, { "html-output": "index.html", locale: "fr" });
  expect(files).not.toContain("index.stars.json");
  expect(data.src).toBeUndefined();
  expect(data.repos).toHaveLength(8);
  expect(cards(html)).toHaveLength(8);
  expect(cards(html)[0]).toContain("facebook / </span>react</a></h3><p>Description of react</p>");
  expect(html).toContain('aria-live="polite">8 dépôts</p>');
});

test("the header counts one repository, language or group in the singular", async () => {
  const { html } = await build(REPOS, { "html-output": "index.html", "group-by": "none" });
  expect(html).toContain("<span>8 repositories · 5 languages · 1 group</span>");
  const one = await build(REPOS.slice(0, 1), { "html-output": "index.html", locale: "fr" });
  expect(one.html).toContain("<span>1 dépôt · 1 langage · 1 groupe</span>");
});
