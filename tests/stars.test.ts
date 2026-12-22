import { expect, test } from "bun:test";
import type { GraphqlFn, RestFn } from "../src/github/client.js";
import { fetchStarLists, fetchStarredRepos, lastPage, type RestRepo } from "../src/github/stars.js";
import "./helpers.js";

const restRepo = (n: number): RestRepo => ({
  node_id: `R_${n}`,
  full_name: `o/r${n}`,
  name: `r${n}`,
  owner: { login: "o" },
  html_url: `https://github.com/o/r${n}`,
  description: `  repo\n ${n} `,
  homepage: "",
  language: n % 2 ? "Go" : null,
  topics: ["t"],
  stargazers_count: n,
  forks_count: 0,
  license: { spdx_id: n % 3 ? "MIT" : "NOASSERTION" },
  archived: false,
  fork: false,
  pushed_at: "2026-01-01T00:00:00Z",
  created_at: "2020-01-01T00:00:00Z",
});

test("lastPage reads the Link header", () => {
  const link =
    '<https://api.github.com/user/1/starred?per_page=100&page=2>; rel="next", <https://api.github.com/user/1/starred?per_page=100&page=49>; rel="last"';
  expect(lastPage(link)).toBe(49);
  expect(lastPage(null)).toBe(1);
});

test("fetches every page in parallel, keeps the order and drops duplicates", async () => {
  const requested: number[] = [];
  const rest: RestFn = async <T>(path: string) => {
    const page = Number(new URL(`https://x${path}`).searchParams.get("page"));
    requested.push(page);
    // Page 3 repeats the last star of page 2, as when a star is added mid-fetch.
    const ids = { 1: [10, 11], 2: [20, 21], 3: [21, 30] }[page] ?? [];
    return {
      data: ids.map((n) => ({ starred_at: "2026-01-01T00:00:00Z", repo: restRepo(n) })) as T,
      link: page === 1 ? '<https://x/?page=3>; rel="last"' : null,
    };
  };
  const repos = await fetchStarredRepos(rest, "o");
  expect(requested.sort()).toEqual([1, 2, 3]);
  expect(repos.map((r) => r.id)).toEqual(["R_10", "R_11", "R_20", "R_21", "R_30"]);
  expect(repos[0]).toMatchObject({
    nameWithOwner: "o/r10",
    description: "repo 10",
    homepageUrl: null,
    language: null,
    license: "MIT",
  });
  expect(repos.find((r) => r.id === "R_21")?.license).toBe(null);
});

test("follows the next pages when GitHub does not say which one is the last", async () => {
  const pages: Record<number, { ids: number[]; link: string | null }> = {
    1: { ids: [1, 2], link: '<https://x/?page=2>; rel="next"' },
    2: { ids: [3], link: '<https://x/?page=3>; rel="next"' },
    3: { ids: [4], link: '<https://x/?page=2>; rel="prev"' },
  };
  const rest: RestFn = async <T>(path: string) => {
    const page = pages[Number(new URL(`https://x${path}`).searchParams.get("page"))];
    if (!page) throw new Error(`unexpected page ${path}`);
    const { ids, link } = page;
    return { data: ids.map((n) => ({ starred_at: "2026-01-01T00:00:00Z", repo: restRepo(n) })) as T, link };
  };
  expect((await fetchStarredRepos(rest, "o")).map((r) => r.id)).toEqual(["R_1", "R_2", "R_3", "R_4"]);
});

test("refuses an answer that is not a page of stars, instead of reading no star in it", async () => {
  for (const data of [[restRepo(1)], { message: "Moved" }, [null], [{ starred_at: "2026", repo: {} }]]) {
    const rest: RestFn = async <T>() => ({ data: data as T, link: null });
    await expect(fetchStarredRepos(rest, "o")).rejects.toThrow("unexpected format");
  }
  const none: RestFn = async <T>() => ({ data: [] as T, link: null });
  expect(await fetchStarredRepos(none, "o")).toEqual([]);
});

test("leaves private lists out: their names would become public headings", async () => {
  const pageInfo = { hasNextPage: false, endCursor: null };
  const nodes = [
    { id: "L1", name: "Tools", description: null, isPrivate: false },
    { id: "L2", name: "Job hunt", description: null, isPrivate: true },
  ];
  const queries: string[] = [];
  const gql: GraphqlFn = async <T>(query: string, variables = {}) => {
    queries.push(query);
    if ("login" in variables) return { user: { lists: { pageInfo, nodes } } } as T;
    return { node: { items: { pageInfo, nodes: [{ id: "R_1" }] } } } as T;
  };
  expect(await fetchStarLists(gql, "o")).toEqual([{ name: "Tools", description: null, repoIds: ["R_1"] }]);
  expect(queries).toHaveLength(2);
  expect(queries[0]).toContain("isPrivate");
});
