import { TOOL_NAME, TOOL_URL } from "../constants.js";
import { format, type Messages } from "../i18n/index.js";
import { escapeHtml, UPDATED } from "./format.js";
import { type JsonRepo, reposToLines } from "./json.js";
import search from "./search.mjs" with { type: "text" };

export interface HtmlModel {
  title: string;
  description: string;
  locale: string;
  username: string;
  repos: JsonRepo[];
  groups: { name: string; count: number }[];
  digest: string | null;
  t: Messages;
  /** Public URL of the site, for canonical and sharing tags. */
  siteUrl?: string | null;
  /** Feed and data files, relative to the page. */
  feedHref?: string | null;
  jsonHref?: string | null;
  /** The JSON file the page loads its repositories from, relative to it. They are embedded without it. */
  dataHref?: string | null;
  agentsHref?: string | null;
  /** owner/name of the repository the list is built in. */
  sourceRepo?: string | null;
}

const FAVICON =
  "data:image/svg+xml," +
  encodeURIComponent(
    "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><text y='.9em' font-size='90'>⭐</text></svg>",
  );

/** Repositories shown at first, then added each time the end of the list comes near. */
const PAGE_SIZE = 120;

const BADGES: Record<string, string> = { archived: "🗄️", stale: "💤", new: "🆕", fork: "🍴" };

/**
 * Bytes of repositories the page may embed. Search engines read only the start of a page (2 MB for
 * Google) and a phone parses all of it, so a bigger catalogue is loaded from a file.
 */
const EMBED_LIMIT = 500_000;

export function fitsInPage(repos: JsonRepo[]): boolean {
  return Buffer.byteLength(reposToLines(repos)) <= EMBED_LIMIT;
}

/** JSON safe inside a <script> element: no `</script>`, no HTML comment openers. */
function scriptJson(text: string): string {
  return text
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

const STYLE = `
:root{--bg:#fbfaf8;--panel:#fff;--text:#1d1c1a;--muted:#6b6862;--line:#e7e4de;--accent:#b4531c;--chip:#f2efe9;--shadow:0 1px 2px rgba(0,0,0,.04),0 4px 16px rgba(0,0,0,.04)}
[data-theme=dark]{--bg:#141312;--panel:#1c1b19;--text:#ecebe8;--muted:#9a968e;--line:#2d2b28;--accent:#f0915a;--chip:#26241f;--shadow:none}
@media (prefers-color-scheme:dark){:root:not([data-theme=light]){--bg:#141312;--panel:#1c1b19;--text:#ecebe8;--muted:#9a968e;--line:#2d2b28;--accent:#f0915a;--chip:#26241f;--shadow:none}}
*{box-sizing:border-box}
html{color-scheme:light dark}
body{margin:0;background:var(--bg);color:var(--text);font:15px/1.5 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
a{color:inherit}
.wrap{max-width:1200px;margin:0 auto;padding:32px 20px 64px}
header{display:flex;gap:16px;align-items:flex-start;justify-content:space-between;margin-bottom:24px}
h1{font-size:clamp(28px,4vw,40px);line-height:1.1;margin:0 0 8px;letter-spacing:-.02em}
.lede{color:var(--muted);margin:0;max-width:65ch}
.meta{color:var(--muted);font-size:13px;margin-top:8px;display:flex;flex-wrap:wrap;gap:4px 14px}
.meta a{color:var(--muted)}
.meta a:hover{color:var(--accent)}
.icon-btn{border:1px solid var(--line);background:var(--panel);color:var(--text);border-radius:10px;width:40px;height:40px;cursor:pointer;font-size:18px;flex:none}
.digest{background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:16px 20px;margin-bottom:24px;box-shadow:var(--shadow)}
.digest p{margin:.4em 0}
.controls{position:sticky;top:0;z-index:2;background:var(--bg);padding:12px 0;display:grid;grid-template-columns:1fr auto auto auto;gap:8px;align-items:center;border-bottom:1px solid var(--line)}
.controls input[type=search],.controls select{height:40px;border:1px solid var(--line);background:var(--panel);color:var(--text);border-radius:10px;padding:0 12px;font:inherit;min-width:0}
.controls label{display:flex;gap:6px;align-items:center;color:var(--muted);font-size:14px;white-space:nowrap}
.layout{display:grid;grid-template-columns:240px 1fr;gap:28px;margin-top:20px}
nav{position:sticky;top:76px;align-self:start;max-height:calc(100vh - 96px);overflow:auto;font-size:14px}
nav button{display:flex;justify-content:space-between;width:100%;text-align:left;border:0;background:none;color:var(--muted);padding:5px 8px;border-radius:8px;cursor:pointer;font:inherit}
nav button:hover{background:var(--chip);color:var(--text)}
nav button[aria-pressed=true]{background:var(--chip);color:var(--text);font-weight:600}
nav .count{font-variant-numeric:tabular-nums;opacity:.7}
#group-select{display:none}
.status{color:var(--muted);font-size:14px;margin:0 0 12px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:12px}
.partial{grid-column:1/-1;margin:12px 0 0;color:var(--muted);font-size:14px;font-weight:400}
.card{background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:14px 16px;display:flex;flex-direction:column;gap:8px;box-shadow:var(--shadow);min-width:0}
.card h3{margin:0;font-size:15px;line-height:1.3;overflow-wrap:anywhere}
.card h3 a{text-decoration:none}
.card h3 a:hover{color:var(--accent)}
.card h3 .owner{color:var(--muted);font-weight:400}
.card p{margin:0;color:var(--muted);font-size:14px;overflow-wrap:anywhere}
.card .foot{margin-top:auto;display:flex;flex-wrap:wrap;gap:6px 12px;align-items:center;font-size:13px;color:var(--muted)}
.chips{display:flex;flex-wrap:wrap;gap:4px}
.chip{border:0;background:var(--chip);color:var(--muted);border-radius:999px;padding:2px 8px;font:inherit;font-size:12px;cursor:pointer}
.chip:hover{color:var(--accent)}
.badge{font-size:12px;border:1px solid var(--line);border-radius:6px;padding:0 6px}
.empty{color:var(--muted);padding:40px 0;text-align:center}
.empty button{margin-top:12px;border:1px solid var(--line);background:var(--panel);color:var(--text);border-radius:10px;padding:8px 14px;font:inherit;cursor:pointer}
footer a{color:var(--accent)}
footer{margin-top:48px;color:var(--muted);font-size:13px;text-align:center}
:disabled{opacity:.5;cursor:default}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
@media (max-width:820px){.layout{grid-template-columns:1fr}nav{display:none}#group-select{display:block}.controls{grid-template-columns:1fr 1fr}.controls input[type=search]{grid-column:1/-1}}
`;

// Plain DOM, no framework. Embedded repositories work from a file:// URL, where fetch() does not.
const SCRIPT = `
const D=JSON.parse(document.getElementById("data").textContent);
const T=D.t, $=(s)=>document.querySelector(s);
const fmt=(s,v)=>s.replace(/\\{(\\w+)\\}/g,(m,k)=>k in v?v[k]:m);
const nf=new Intl.NumberFormat(D.locale,{notation:"compact",maximumFractionDigits:1});
const state={q:"",group:"",lang:"",sort:"auto",hideArchived:false,limit:${PAGE_SIZE}};
const params=new URLSearchParams(location.hash.slice(1));
for(const k of ["q","group","lang","sort"]) if(params.get(k)) state[k]=params.get(k);
state.hideArchived=params.get("archived")==="hide";
const el=(tag,attrs={},...kids)=>{const n=document.createElement(tag);for(const[k,v]of Object.entries(attrs)){if(v==null)continue;if(k==="text")n.textContent=v;else if(k.startsWith("on"))n.addEventListener(k.slice(2),v);else n.setAttribute(k,v)}for(const c of kids)if(c)n.append(c);return n};
const safeUrl=(u)=>/^https?:\\/\\//i.test(u||"")?u:null;
const BADGES=${JSON.stringify(BADGES)};
let rank,waiting=T.loading;

const q=$("#q"),langSel=$("#lang"),sortSel=$("#sort"),arch=$("#archived"),groupSel=$("#group-select");
q.value=state.q;sortSel.value=state.sort;arch.checked=state.hideArchived;
const nav=$("nav");
const navButtons=[];
const addGroup=(name,label,count)=>{const b=el("button",{type:"button","aria-pressed":String(state.group===name),onclick:()=>{state.group=name;sync()}},el("span",{text:label}),el("span",{class:"count",text:String(count)}));navButtons.push([name,b]);nav.append(b);groupSel.append(el("option",{value:name,text:label+" ("+count+")"}))};
addGroup("",T.allGroups,D.total);
$("#clear").addEventListener("click",()=>{Object.assign(state,{q:"",group:"",lang:"",hideArchived:false});q.value="";langSel.value="";arch.checked=false;sync()});
for(const g of D.groups) addGroup(g.name,g.name,g.count);
groupSel.value=state.group;

function matches(r){if(state.group&&!r.groups.includes(state.group))return false;if(state.lang&&r.language!==state.lang)return false;if(state.hideArchived&&r.archived)return false;return true}
const sorters={stars:(a,b)=>b.stars-a.stars||a.name.localeCompare(b.name),starred:(a,b)=>b.starredAt.localeCompare(a.starredAt),pushed:(a,b)=>(b.pushedAt||"").localeCompare(a.pushedAt||"")||b.stars-a.stars,name:(a,b)=>a.name.localeCompare(b.name)};

// Same markup as staticCard(), which writes the first ones in the page.
function card({repo:r,skills}){
  const [owner,name]=r.name.split("/");
  const topics=el("div",{class:"chips"});
  for(const t of r.topics.slice(0,6)) topics.append(el("button",{type:"button",class:"chip",text:t}));
  const foot=el("div",{class:"foot"},el("span",{text:"★ "+nf.format(r.stars)}),r.language?el("span",{text:r.language}):null,r.license?el("span",{text:r.license}):null);
  for(const b of r.badges) foot.append(el("span",{class:"badge",title:b,text:BADGES[b]||b}));
  if(skills?.length) foot.append(el("a",{href:safeUrl(skills[0]),rel:"noopener",target:"_blank",text:"SKILL.md ↗"}));
  const home=safeUrl(r.homepage);
  if(home) foot.append(el("a",{href:home,rel:"noopener",target:"_blank",text:T.homepage+" ↗"}));
  return el("article",{class:"card"},el("h3",{},el("a",{href:safeUrl(r.url),rel:"noopener",target:"_blank"},el("span",{class:"owner",text:owner+" / "}),name)),r.description?el("p",{text:r.description}):null,r.topics.length?topics:null,foot);
}

let list=[];
function render(){
  const grid=$("#grid");grid.replaceChildren();
  const frag=document.createDocumentFragment();
  const full=list.filter(hit=>!hit.missing?.length).length,partial=list.length-full;
  const partialText=partial?fmt(T.partial,{count:partial.toLocaleString(D.locale)}):"";
  list.slice(0,state.limit).forEach((hit,i)=>{if(partial&&full&&i===full)frag.append(el("h2",{class:"partial",text:partialText}));frag.append(card(hit))});
  grid.append(frag);
  $("#status").textContent=[fmt(full===1?T.result:T.results,{count:full.toLocaleString(D.locale)}),partialText].filter(Boolean).join(" · ");
  $("#empty").hidden=list.length>0;
}
function sync(){
  state.limit=${PAGE_SIZE};
  for(const[name,b]of navButtons)b.setAttribute("aria-pressed",String(state.group===name));
  groupSel.value=state.group;
  const p=new URLSearchParams();
  if(state.q)p.set("q",state.q);if(state.group)p.set("group",state.group);if(state.lang)p.set("lang",state.lang);if(state.sort!=="auto")p.set("sort",state.sort);if(state.hideArchived)p.set("archived","hide");
  history.replaceState(null,"",p.toString()?"#"+p:location.pathname+location.search);
  if(!D.repos){$("#status").textContent=waiting;return}
  if(state.q) {
    rank ??= createSearch(D.repos);
    list=rank(state.q).filter(hit=>matches(hit.repo));
  } else list=D.repos.filter(matches).map(repo=>({repo}));
  const compare=Object.hasOwn(sorters,state.sort)?sorters[state.sort]:state.q?null:sorters.stars;
  if(compare)list.sort((a,b)=>!!a.missing?.length-!!b.missing?.length||compare(a.repo,b.repo));
  render();
}
let timer;q.addEventListener("input",()=>{clearTimeout(timer);timer=setTimeout(()=>{state.q=q.value.trim();sync()},120)});
langSel.addEventListener("change",()=>{state.lang=langSel.value;sync()});
sortSel.addEventListener("change",()=>{state.sort=sortSel.value;sync()});
arch.addEventListener("change",()=>{state.hideArchived=arch.checked;sync()});
groupSel.addEventListener("change",()=>{state.group=groupSel.value;sync()});
$("#grid").addEventListener("click",e=>{const chip=e.target.closest(".chip");if(chip){q.value=state.q=chip.textContent;sync()}});
document.addEventListener("keydown",e=>{if(e.key==="/"&&document.activeElement!==q){e.preventDefault();q.focus()}});
// Reading the storage throws when the browser blocks site data: the list must show all the same.
const store={get(){try{return localStorage.getItem("theme")}catch{return null}},set(v){try{localStorage.setItem("theme",v)}catch{}}};
const root=document.documentElement,stored=store.get();if(stored)root.dataset.theme=stored;
$("#theme").addEventListener("click",()=>{const dark=root.dataset.theme?root.dataset.theme==="dark":matchMedia("(prefers-color-scheme: dark)").matches;root.dataset.theme=dark?"light":"dark";store.set(root.dataset.theme)});
function start(){
  const langs=[...new Set(D.repos.map(r=>r.language).filter(Boolean))].sort((a,b)=>a.localeCompare(b));
  for(const l of langs) langSel.append(el("option",{value:l,text:l}));
  langSel.value=state.lang;
  sync();
  new IntersectionObserver(es=>{if(es[0].isIntersecting&&state.limit<list.length){state.limit+=${PAGE_SIZE};render()}},{rootMargin:"600px"}).observe($("#more"));
}
if(D.repos)start();
else{
  // The repositories written in the page stay until the others are there, and for good if they never come.
  sync();
  fetch(D.src,{cache:"no-cache"}).then(r=>{if(!r.ok)throw Error("HTTP "+r.status);return r.json()}).then(data=>{if(!Array.isArray(data.repos))throw Error("No repositories");D.repos=data.repos}).then(start,e=>{
    console.error(e);
    waiting=fmt(T.loadError,{file:decodeURIComponent(D.src),count:$("#grid").children.length});
    for(const c of document.querySelectorAll(".controls input,.controls select,nav button,.chip"))c.disabled=true;
    sync();
  });
}
`;

const MD_LINK = /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g;

/** Markdown links as plain text, for attributes and the page title. */
export function stripLinks(text: string): string {
  return text.replace(MD_LINK, "$1");
}

/** Escaped text where Markdown links to http(s) URLs become anchors. */
export function inlineHtml(text: string): string {
  let out = "";
  let last = 0;
  for (const match of text.matchAll(MD_LINK)) {
    const [whole, label = "", url = ""] = match;
    out += escapeHtml(text.slice(last, match.index));
    out += `<a href="${escapeHtml(url)}">${escapeHtml(label)}</a>`;
    last = (match.index ?? 0) + whole.length;
  }
  return out + escapeHtml(text.slice(last));
}

function digestHtml(text: string): string {
  return text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${escapeHtml(p).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")}</p>`)
    .join("");
}

/** A path as a relative URL: a `#` or a `?` in a file name would end it. */
const pathUrl = (path: string) => path.split("/").map(encodeURIComponent).join("/");

const safeUrl = (url: string | null) => (url && /^https?:\/\//i.test(url) ? escapeHtml(url) : null);

/** Same markup as card() of the script, which redraws the list once it has the repositories. */
function staticCard(repo: JsonRepo, stars: Intl.NumberFormat, t: Messages): string {
  const [owner = "", name = ""] = repo.name.split("/");
  const url = safeUrl(repo.url);
  const home = safeUrl(repo.homepage);
  const chips = repo.topics
    .slice(0, 6)
    .map((topic) => `<button type="button" class="chip">${escapeHtml(topic)}</button>`);
  const foot = [
    `<span>★ ${stars.format(repo.stars)}</span>`,
    repo.language ? `<span>${escapeHtml(repo.language)}</span>` : "",
    repo.license ? `<span>${escapeHtml(repo.license)}</span>` : "",
    ...repo.badges.map(
      (b) => `<span class="badge" title="${escapeHtml(b)}">${BADGES[b] ?? escapeHtml(b)}</span>`,
    ),
    home ? `<a href="${home}" rel="noopener" target="_blank">${escapeHtml(t.html.homepage)} ↗</a>` : "",
  ];
  return [
    '<article class="card"><h3>',
    `<a${url ? ` href="${url}"` : ""} rel="noopener" target="_blank"><span class="owner">${escapeHtml(owner)} / </span>${escapeHtml(name)}</a></h3>`,
    repo.description ? `<p>${escapeHtml(repo.description)}</p>` : "",
    chips.length ? `<div class="chips">${chips.join("")}</div>` : "",
    `<div class="foot">${foot.join("")}</div></article>`,
  ].join("");
}

/**
 * A static site: search, filters, sort and dark mode over the stars. The first ones are in the HTML,
 * for search engines and readers without JavaScript; the script has them all, embedded or loaded.
 */
export function renderHtml(model: HtmlModel): string {
  const { t } = model;
  const data = {
    locale: model.locale,
    t: t.html,
    groups: model.groups,
    total: model.repos.length,
    ...(model.dataHref ? { src: pathUrl(model.dataHref) } : { repos: "__REPOS__" }),
  };
  // Repositories go one per line, like data.json, so a changed star is a one-line diff.
  const json = scriptJson(JSON.stringify(data)).replace('"__REPOS__"', () =>
    scriptJson(reposToLines(model.repos)),
  );
  const description =
    model.description || format(t.defaultDescription, { tool: `[${TOOL_NAME}](${TOOL_URL})` });
  const plain = escapeHtml(stripLinks(description));
  const title = escapeHtml(model.title);
  const lang = escapeHtml(model.locale);
  const languages = new Set(model.repos.map((r) => r.language).filter(Boolean)).size;
  const counted = (n: number, one: string, many: string) =>
    format(n === 1 ? one : many, { count: n.toLocaleString(model.locale) });
  const status = counted(model.repos.length, t.html.result, t.html.results);
  const summary = [
    status,
    counted(languages, t.html.language, t.html.languages),
    counted(model.groups.length, t.html.group, t.html.groups),
  ].join(" · ");
  const stars = new Intl.NumberFormat(model.locale, { notation: "compact", maximumFractionDigits: 1 });
  const first = [...model.repos]
    .sort((a, b) => b.stars - a.stars || a.name.localeCompare(b.name))
    .slice(0, PAGE_SIZE);
  const user = escapeHtml(model.username);
  const links = [
    `<a href="https://github.com/${user}?tab=stars">${escapeHtml(t.html.stars)} ↗</a>`,
    model.feedHref ? `<a href="${escapeHtml(pathUrl(model.feedHref))}">${escapeHtml(t.html.feed)}</a>` : "",
    model.agentsHref ? `<a href="${escapeHtml(pathUrl(model.agentsHref))}">llms.txt</a>` : "",
    model.jsonHref ? `<a href="${escapeHtml(pathUrl(model.jsonHref))}">${escapeHtml(t.html.data)}</a>` : "",
    model.sourceRepo
      ? `<a href="https://github.com/${escapeHtml(model.sourceRepo)}">${escapeHtml(t.html.source)} ↗</a>`
      : "",
  ].filter(Boolean);
  const site = model.siteUrl ? escapeHtml(model.siteUrl) : "";
  const head = [
    `<meta name="description" content="${plain}">`,
    `<meta name="generator" content="${TOOL_NAME}">`,
    '<meta name="theme-color" content="#b4531c">',
    `<link rel="icon" href="${FAVICON}">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:title" content="${title}">`,
    `<meta property="og:description" content="${plain}">`,
    '<meta name="twitter:card" content="summary">',
    site ? `<link rel="canonical" href="${site}">` : "",
    site ? `<meta property="og:url" content="${site}">` : "",
    model.feedHref
      ? `<link rel="alternate" type="application/atom+xml" title="${title}" href="${escapeHtml(pathUrl(model.feedHref))}">`
      : "",
  ].filter(Boolean);
  const promo = format(escapeHtml(t.html.makeYourOwn), { tool: `<a href="${TOOL_URL}">${TOOL_NAME}</a>` });
  return `<!DOCTYPE html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
${head.join("\n")}
<style>${STYLE.trim()}</style>
</head>
<body>
<div class="wrap">
<header>
<div>
<h1>${title}</h1>
<p class="lede">${inlineHtml(description)}</p>
<p class="meta"><span>${escapeHtml(summary)}</span><span>${escapeHtml(t.updated)} ${UPDATED}</span>${links.map((l) => `<span>${l}</span>`).join("")}</p>
</div>
<button id="theme" class="icon-btn" type="button" aria-label="${escapeHtml(t.html.theme)}" title="${escapeHtml(t.html.theme)}">◐</button>
</header>
${model.digest ? `<section class="digest" aria-label="${escapeHtml(t.digest)}">${digestHtml(model.digest)}</section>` : ""}
<div class="controls">
<input id="q" type="search" placeholder="${escapeHtml(t.html.search)}" aria-label="${escapeHtml(t.html.search)}" autocomplete="off">
<select id="group-select" aria-label="${escapeHtml(t.html.allGroups)}"></select>
<select id="lang" aria-label="${escapeHtml(t.html.allLanguages)}"><option value="">${escapeHtml(t.html.allLanguages)}</option></select>
<select id="sort" aria-label="${escapeHtml(t.html.sort)}">
<option value="auto">${escapeHtml(t.html.sortAuto)}</option>
<option value="stars">${escapeHtml(t.html.sortStars)}</option>
<option value="starred">${escapeHtml(t.html.sortStarred)}</option>
<option value="pushed">${escapeHtml(t.html.sortPushed)}</option>
<option value="name">${escapeHtml(t.html.sortName)}</option>
</select>
<label><input id="archived" type="checkbox"> ${escapeHtml(t.html.hideArchived)}</label>
</div>
<div class="layout">
<nav aria-label="${escapeHtml(t.contents)}"></nav>
<main>
<p id="status" class="status" aria-live="polite">${escapeHtml(status)}</p>
<div id="grid" class="grid">
${first.map((repo) => staticCard(repo, stars, t)).join("\n")}
</div>
<div id="empty" class="empty" hidden><p>${escapeHtml(t.html.noResults)}</p><button id="clear" type="button">${escapeHtml(t.html.clear)}</button></div>
<div id="more"></div>
</main>
</div>
<footer>${promo}</footer>
</div>
<script type="application/json" id="data">${json}</script>
<script>${search}
${SCRIPT.trim()}</script>
</body>
</html>
`;
}
