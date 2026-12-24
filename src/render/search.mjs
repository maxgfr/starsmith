// Shared by the standalone page and the Node CLI. No requests or model downloads.
// biome-ignore lint/correctness/noUnusedVariables: called from the page and CLI templates
function createSearch(repos) {
  const aliases = new Map([
    ["skills", "skill"],
    ["competence", "skill"],
    ["competences", "skill"],
    ["conception", "design"],
    ["interfaces", "interface"],
    ["agents", "agent"],
    ["outils", "tool"],
    ["outil", "tool"],
    ["tools", "tool"],
    ["bibliotheque", "library"],
    ["bibliotheques", "library"],
    ["libraries", "library"],
    ["recherche", "search"],
    ["vectorielle", "vector"],
    ["vectorise", "vector"],
  ]);
  const stop = new Set(
    "a an and the for of in my from please find show me github repos repositories starred regarde trouve cherche mes les le la un une des du de dans en et pour que sur aux like likes depots favoris".split(
      " ",
    ),
  );
  // "d'interface" is "interface", in a query as in a description. Not "C's", the language C.
  const elision =
    /(?<![\p{L}\p{N}])(?:[cdjlmnst]|(?:jus|lors|puis)?qu)['’](?=[\p{L}\p{N}])(?!s(?![\p{L}\p{N}]))/gu;
  const tokens = (text) =>
    (
      text
        .normalize("NFKD")
        .replace(/\p{M}/gu, "")
        .toLowerCase()
        .replace(elision, "")
        .match(/[\p{L}\p{N}]+(?:\+\+|#)?/gu) || []
    ).map((t) => aliases.get(t) ?? t);
  const related = new Map([
    ["design", ["ui", "ux", "interface", "typography", "frontend"]],
    ["interface", ["ui", "ux"]],
    ["ui", ["interface"]],
    ["frontend", ["ui"]],
  ]);
  const frequency = new Map();
  const documents = repos.map((repo) => {
    const vector = new Map();
    function add(text, weight) {
      for (const word of new Set(tokens(text))) vector.set(word, (vector.get(word) || 0) + weight);
    }
    add(repo.name, 3);
    add([repo.description, repo.originalDescription].join(" "), 1);
    add([repo.language, ...repo.topics].join(" "), 2);
    add([repo.category, ...repo.groups].join(" "), 0.6);
    if (repo.skills?.length) {
      add("skill", 4);
      add(repo.skills.map((path) => path.split("/").at(-2)).join(" "), 2);
    }
    for (const word of vector.keys()) frequency.set(word, (frequency.get(word) || 0) + 1);
    return { repo, vector, norm: 0 };
  });
  const idf = (word) => Math.log((repos.length + 1) / ((frequency.get(word) || 0) + 1)) + 1;
  for (const doc of documents) {
    for (const [word, tf] of doc.vector) {
      const weight = Math.log1p(tf) * idf(word);
      doc.vector.set(word, weight);
      doc.norm += weight ** 2;
    }
    doc.norm = Math.sqrt(doc.norm) || 1;
  }

  return (query, skillsOnly = false) => {
    const literal = query.trim().toLowerCase();
    const raw = [...new Set(tokens(literal.replace(/\bj['’]ai\b/g, "")))];
    const meaningful = raw.filter((t) => !stop.has(t));
    const terms = meaningful.length ? meaningful : raw;
    const matches = [];
    for (const { repo, vector, norm } of documents) {
      if (skillsOnly && !repo.skills?.length) continue;
      let dot = 0;
      const matched = [];
      let missing = [];
      for (const term of terms) {
        let word = vector.has(term) ? term : related.get(term)?.find((t) => vector.has(t));
        // Preserve partial keyword searches while a word is still being typed.
        if (!word && term.length >= 3 && !frequency.has(term)) {
          for (const token of vector.keys()) {
            if (token.includes(term)) {
              word = token;
              break;
            }
          }
        }
        if (word) {
          matched.push(word);
          dot += idf(term) * vector.get(word) * (word === term ? 1 : 0.4);
        } else missing.push(term);
      }
      const name = repo.name.toLowerCase();
      const exact = literal && (name === literal || name.split("/")[1] === literal);
      const partial = literal.length >= 2 && name.includes(literal);
      if (partial) missing = [];
      else if (literal && !matched.length) continue;
      // The query norm is constant for all documents. Exact repository names win.
      // Inside a word it can be there by chance ("git" in "digitalsamba"): shown, but not put first.
      const starts =
        partial &&
        name
          .split(literal)
          .slice(0, -1)
          .some((before) => !/[\p{L}\p{N}]$/u.test(before));
      const score = dot / norm + (exact ? 100 : starts ? 1 : 0);
      const paths = repo.skills || [];
      const links = paths
        .map((path) => {
          const words = tokens(path.slice(0, -"SKILL.md".length));
          const hits = matched.filter((word) => word !== "skill" && words.includes(word)).length;
          const near = terms.some((term) => related.get(term)?.some((word) => words.includes(word)));
          return { path, hits: hits + (near ? 0.5 : 0) };
        })
        .sort((a, b) => b.hits - a.hits || a.path.length - b.path.length);
      const skills = links
        .filter((link) => !links[0]?.hits || link.hits > 0)
        .slice(0, 3)
        .map(({ path }) => `${repo.url}/blob/HEAD/${path.split("/").map(encodeURIComponent).join("/")}`);
      matches.push({ repo, score, matched, missing, skills });
    }
    // Every word first, then the repositories that miss the fewest of them.
    return matches.sort(
      (a, b) =>
        a.missing.length - b.missing.length ||
        b.score - a.score ||
        b.repo.stars - a.repo.stars ||
        a.repo.name.localeCompare(b.repo.name),
    );
  };
}
