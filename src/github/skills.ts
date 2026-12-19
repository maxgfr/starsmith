import { log } from "../log.js";
import type { JsonRepo } from "../render/json.js";
import type { State } from "../state.js";
import type { Entry } from "../types.js";
import type { RestFn } from "./client.js";

interface Tree {
  truncated: boolean;
  tree: { type: string; path: string; sha: string; mode: string }[];
}

// Keep one path per distinct file when the same skill ships for several clients.
function skillPaths(tree: Tree): string[] {
  const paths = new Map<string, string>();
  for (const { type, path, sha, mode } of tree.tree) {
    if (type !== "blob" || mode === "120000" || !/(^|\/)SKILL\.md$/.test(path)) continue;
    if (/(^|\/)(__tests__|tests?|fixtures|node_modules)\//i.test(path)) continue;
    const previous = paths.get(sha);
    if (!previous || path.length < previous.length) paths.set(sha, path);
  }
  return [...paths.values()].sort();
}

/** Only inspect listed repositories advertising skills. Cache negative results too. */
export async function indexSkills(
  repos: JsonRepo[],
  entries: Entry[],
  state: State,
  rest: RestFn,
  limit: number,
): Promise<void> {
  const sources = new Map(entries.map((entry) => [entry.nameWithOwner, entry]));
  const pending: { repo: JsonRepo; entry: Entry }[] = [];
  for (const repo of repos) {
    const entry = sources.get(repo.name);
    if (!entry || entry.private) continue;
    const text = [repo.name, repo.description, repo.originalDescription, ...repo.topics].join(" ");
    if (!/skills?\b|\bskill[._-]/i.test(text)) continue;
    const cached = state.repos[entry.id]?.skills;
    if (cached?.paths.length) repo.skills = cached.paths;
    if (cached?.partial) repo.skillsPartial = true;
    if (!cached || cached.pushedAt !== entry.pushedAt) {
      repo.skillsStale = true;
      pending.push({ repo, entry });
    }
  }

  // Prioritize never-scanned repositories so busy projects cannot exhaust every day's budget.
  pending.sort(
    (a, b) => Number(!!state.repos[a.entry.id]?.skills) - Number(!!state.repos[b.entry.id]?.skills),
  );
  let next = 0;
  let stopped = false;
  async function worker() {
    while (!stopped && next < limit && next < pending.length) {
      const job = pending[next++];
      if (!job) break;
      const { repo, entry } = job;
      try {
        const { data } = await rest<Tree>(`/repos/${repo.name}/git/trees/HEAD?recursive=1`);
        if (data.truncated) log.warn(`Partial skill tree for ${repo.name}`);
        delete repo.skillsStale;
        const paths = skillPaths(data);
        if (paths.length) repo.skills = paths;
        else delete repo.skills;
        if (data.truncated) repo.skillsPartial = true;
        else delete repo.skillsPartial;
        state.repos[entry.id] = {
          ...state.repos[entry.id],
          skills: { pushedAt: entry.pushedAt, paths, ...(data.truncated && { partial: true }) },
        };
      } catch (error) {
        const status = (error as { status?: number }).status;
        log.warn(`Could not refresh skills for ${repo.name} (${status ?? "network error"})`);
        if (status === 403 || status === 429) stopped = true;
      }
    }
  }
  await Promise.all([worker(), worker()]);
  log.info(`Checked ${next} of ${pending.length} pending skill trees`);
}
