"use strict";

const CONFIG = {
  dataBase: "https://raw.githubusercontent.com/sheumais/esoforumarchive/main/data/",
  forumBase: "https://forums.elderscrollsonline.com",
  imgBase: "https://us.v-cdn.net/5020507/uploads/",
};

const $ = (sel, el = document) => el.querySelector(sel);
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const pad4 = n => String(n).padStart(4, "0");

const isGzip = u8 => u8.length >= 2 && u8[0] === 0x1f && u8[1] === 0x8b;
async function inflate(buf) {
  if (!isGzip(new Uint8Array(buf, 0, Math.min(2, buf.byteLength)))) return buf;
  if (typeof DecompressionStream === "undefined")
    throw new Error("This browser has no DecompressionStream (needs Chrome/Edge 80+, Firefox 113+ or Safari 16.4+).");
  const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).arrayBuffer();
}
async function inflateJSON(buf) {
  return JSON.parse(new TextDecoder().decode(await inflate(buf)));
}

let LOCAL = {}, LOCAL_N = null;
const normKey = u => {
  let s = String(u ?? "").trim().replace(/&amp;/g, "&").replace(/^https?:/i, "").replace(/^\/\//, "");
  try { s = decodeURIComponent(s); } catch (e) { }
  return s;
};
const loc = u => {
  if (!u) return u;
  if (LOCAL[u]) return LOCAL[u];
  if (!LOCAL_N) { LOCAL_N = new Map(); for (const k in LOCAL) LOCAL_N.set(normKey(k), LOCAL[k]); }
  return LOCAL_N.get(normKey(u)) || u;
};
const DEFAULT_AVATAR = "https://us.v-cdn.net/5020507/uploads/bf47ba6b81f347a352defdda0e8d80d5.png";
const ZOS_AVATAR     = "https://us.v-cdn.net/5020507/uploads/06301530861bfae62d56b72eef4ac33d.png";

const jsonCache = new Map();
function getGz(url) {
  if (!jsonCache.has(url)) {
    const p = fetch(url).then(r => {
      if (!r.ok) throw new Error(`${r.status} ${url}`);
      return r.arrayBuffer();
    }).then(inflateJSON);
    p.catch(() => jsonCache.delete(url));
    jsonCache.set(url, p);
  }
  return jsonCache.get(url);
}

const fullPackCache = new Map();
let rangeSupported = true;
async function getBytes(url, start, len) {
  if (rangeSupported && !fullPackCache.has(url)) {
    const r = await fetch(url, { headers: { Range: `bytes=${start}-${start + len - 1}` } });
    if (r.status === 206) return r.arrayBuffer();
    rangeSupported = false;
    if (r.ok) { const b = await r.arrayBuffer(); fullPackCache.set(url, Promise.resolve(b)); return b.slice(start, start + len); }
    throw new Error(`${r.status} ${url}`);
  }
  if (!fullPackCache.has(url)) fullPackCache.set(url, fetch(url).then(r => { if (!r.ok) throw new Error(`${r.status} ${url}`); return r.arrayBuffer(); }));
  return (await fullPackCache.get(url)).slice(start, start + len);
}

let meta, catById = new Map(), kids = new Map(), catByCode = new Map();

async function init() {
  meta = await fetch(CONFIG.dataBase + "meta.json").then(r => { if (!r.ok) throw new Error("meta.json not found"); return r.json(); });
  CONFIG.imgBase = meta.imgPrefix || CONFIG.imgBase;
  try { const r = await fetch("assets/map.json"); if (r.ok) LOCAL = await r.json(); } catch (e) {}
  for (const c of meta.cats) { catById.set(c.id, c); if (c.u) catByCode.set(c.u, c); }
  for (const c of meta.cats) {
    const p = catById.has(c.p) ? c.p : -1;
    if (!kids.has(p)) kids.set(p, []);
    kids.get(p).push(c);
  }
  const total = c => (c._tot ??= c.t + (kids.get(c.id) || []).reduce((s, k) => s + total(k), 0));
  meta.cats.forEach(total);
}

function packBase(n) {
  const k = (meta.packPart && meta.packPart[n]) || 0;
  return k === 0 ? CONFIG.dataBase : meta.parts[k];
}

const threadCache = new Map();
async function openThread(tid) {
  if (threadCache.has(tid)) return threadCache.get(tid);
  const p = (async () => {
    let lo = 0, hi = meta.packFirst.length - 1, pk = -1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (meta.packFirst[m] <= tid) { pk = m; lo = m + 1; } else hi = m - 1; }
    if (pk < 0) return null;
    const base = packBase(pk);
    const idx = await getGz(`${base}t/${pad4(pk)}.idx.gz`);
    lo = 0; hi = idx.length - 1; let ent = null;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (idx[m][0] === tid) { ent = idx[m]; break; } idx[m][0] < tid ? lo = m + 1 : hi = m - 1; }
    if (!ent) return null;
    const offs = []; let o = ent[1];
    for (let i = 2; i < ent.length; i++) { offs.push([o, ent[i]]); o += ent[i]; }
    return { tid, url: `${base}t/${pad4(pk)}.bin`, offs, pages: new Map(), rows: new Map(), head: null };
  })();
  threadCache.set(tid, p);
  return p;
}

async function loadPage(th, i) {
  if (!th.pages.has(i)) {
    th.pages.set(i, (async () => {
      const [o, l] = th.offs[i];
      const obj = await inflateJSON(await getBytes(th.url, o, l));
      if (obj.h) th.head = obj.h;
      let cid = obj.b[0], t = obj.b[1];
      const out = obj.p.map(r => {
        cid += r[0]; t += r[2];
        const c = { id: cid, u: r[1], t, body: r[3], rx: null, ed: 0, po: 0 };
        if (r.length === 5) c.rx = r[4]; else if (r.length >= 6) { c.rx = r[4] || null; c.ed = r[5]; if (r.length >= 7) c.po = r[6]; if (r.length >= 8) c.acc = r[7]; }
        th.rows.set(cid, c);
        return c;
      });
      return out;
    })());
  }
  return th.pages.get(i);
}

function pageOfComment(th, cid) {
  const pb = th.head && th.head.pb;
  if (!pb) return 0;
  let i = 0;
  for (let k = 0; k < pb.length; k++) if (pb[k] < cid) i = k;
  return i;
}

const cardChunk = n => getGz(`${CONFIG.dataBase}u/c${pad4(n)}.json.gz`);
async function loadCards(uixs) {
  const need = [...new Set(uixs.filter(u => u >= 0).map(u => Math.floor(u / meta.cardChunk)))];
  await Promise.all(need.map(cardChunk));
}
async function card(uix) {
  if (uix < 0) return ["[unknown user]", "", 0, 0];
  const ch = await cardChunk(Math.floor(uix / meta.cardChunk));
  return ch[uix % meta.cardChunk] || ["[unknown user]", "", 0, 0];
}
const cardMap = new Map();
async function cards(uixs) {
  await loadCards(uixs);
  for (const u of new Set(uixs)) if (u >= 0 && !cardMap.has(u)) cardMap.set(u, await card(u));
}
const C = uix => (uix < 0 ? ["[unknown user]", "", 0, 0] : cardMap.get(uix) || ["?", "", 0, 0]);

const nameShard = name => { const s = name.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 2); return s ? s.padEnd(2, "_") : "__"; };
async function findUsers(q) {
  const rows = await getGz(`${CONFIG.dataBase}n/${nameShard(q)}.json.gz`).catch(() => []);
  const l = q.toLowerCase();
  return rows.filter(r => r[0].toLowerCase().startsWith(l));
}

const dFmt = new Intl.DateTimeFormat(undefined, { year: "numeric", month: "short", day: "numeric" });
const dtFmt = new Intl.DateTimeFormat(undefined, { dateStyle: "long", timeStyle: "short" });
const date = t => t ? `<time title="${esc(dtFmt.format(t * 1000))}" datetime="${new Date(t * 1000).toISOString()}">${esc(dFmt.format(t * 1000))}</time>` : "";
const short = n => n >= 1e6 ? (n / 1e6).toFixed(1).replace(/\.0$/, "") + "M" : n >= 1e3 ? (n / 1e3).toFixed(1).replace(/\.0$/, "") + "K" : String(n);
const avatarRemote = p => {
  if (!p) return "";
  p = p.replace(/&amp;/g, "&");
  return /^https?:/i.test(p) ? p : p.startsWith("//") ? "https:" + p : CONFIG.imgBase + p.replace(/^\/+/, "");
};
const avatarSrc = p => (p ? loc(avatarRemote(p)) : "");

function avatar(c, cls = "ProfilePhotoMedium") {
  const [name, photo0] = c;
  const isDefault = !photo0 || avatarRemote(photo0) === DEFAULT_AVATAR;
  const photo = isDefault && /^ZOS_/i.test(name) ? ZOS_AVATAR : (photo0 || DEFAULT_AVATAR);
  const init = esc((name.match(/[A-Za-z0-9]/) || ["?"])[0].toUpperCase());
  return photo
    ? `<img class="ProfilePhoto ${cls}" src="${esc(avatarSrc(photo))}" data-fb="${esc(avatarRemote(photo))}" alt="" loading="lazy" data-init="${init}">`
    : `<span class="ProfilePhoto ${cls} init">${init}</span>`;
}
document.addEventListener("error", e => {
  const t = e.target;
  if (t.tagName === "IMG" && t.dataset.fb && t.getAttribute("src") !== t.dataset.fb) { const fb = t.dataset.fb; t.dataset.fb = ""; t.src = fb; return; }
  if (t.tagName === "IMG" && t.dataset.init) { console.warn("avatar failed to load:", t.currentSrc || t.src); const s = document.createElement("span"); s.className = t.className + " init"; s.textContent = t.dataset.init; s.dataset.failedSrc = t.currentSrc || t.src; t.replaceWith(s); }
}, true);

const isStaff = card => !!card && (/^ZOS_/i.test(card[0]) || ((meta.ranks[card[2]] || {}).l || 0) >= 100);
const uLink = uix => { const c = C(uix); return uix < 0 ? `<span class="Username">${esc(c[0])}</span>` : `<a class="Username${isStaff(c) ? " is-staff" : ""}" href="#/u/${uix}">${esc(c[0])}</a>`; };

function rankHtml(rankID) {
  const r = meta.ranks[rankID]; if (!r) return "";
  return `<span class="Rank ${esc(r.c)}" title="${esc(r.n)}">${r.t}</span>`;
}
const RX_ICON = { Insightful: "fa-lightbulb-o", Agree: "fa-smile-o", Awesome: "fa-heart" };
function reactionHtml(n, i) {
  const t = meta.reactions[i]; if (!n || !t || t.n === "Developer") return "";
  const ic = RX_ICON[t.n];
  return `<span class="Reaction R-${esc(t.n)}">${ic ? `<i class="fa ${ic}" aria-hidden="true"></i>` : ""}<b class="Count">${n.toLocaleString()}</b><span class="Label">${esc(t.l)}</span></span>`;
}
function reactionsHtml(rx) {
  if (!rx) return "";
  const parts = rx.map((n, i) => reactionHtml(n, i)).filter(Boolean);
  return parts.length ? `<div class="Reactions">${parts.join("")}</div>` : "";
}

function pager(base, cur, total, cls = "") {
  if (total <= 1) return "";
  const pages = new Set([1, total, cur, cur - 1, cur + 1, cur - 2, cur + 2]);
  const list = [...pages].filter(p => p >= 1 && p <= total).sort((a, b) => a - b);
  let h = '<div class="PagerWrap"><div class="Pager NumberedPager" role="navigation" aria-label="Pagination">';
  h += cur > 1 ? `<a class="Previous" href="${base}/p${cur - 1}" rel="prev">Prev</a>` : "";
  let last = 0;
  for (const p of list) {
    if (p - last > 1) h += '<span class="Ellipsis">\u2026</span>';
    h += `<a class="Pager-p${p === cur ? " Highlight" : ""}" href="${base}/p${p}"${p === cur ? ' aria-current="page"' : ""}>${p}</a>`;
    last = p;
  }
  h += cur < total ? `<a class="Next" href="${base}/p${cur + 1}" rel="next">Next</a>` : "";
  return `<div class="PageControls ${cls}">${h}</div></div></div>`;
}

function openQuote(u, c, d) {
  let s = '<blockquote class="Quote UserQuote blockquote">\n';
  if (u != null) {
    let name = u; try { name = decodeURIComponent(u); } catch (e) { }
    s += `<div class="QuoteAuthor blockquote-content"><a rel="nofollow" href="/profile/${u}">${esc(name).replace(/&quot;/g, '"')}</a> wrote:`;
    if (c) s += ` <a rel="nofollow" href="/discussion/comment/${c}#Comment_${c}" class="QuoteLink"><span>\u00bb</span></a>`;
    else if (d) s += ` <a rel="nofollow" href="/discussion/${d}" class="QuoteLink"><span>\u00bb</span></a>`;
    s += "</div>";
  }
  return s + '\n<div class="QuoteText blockquote-content">';
}
const QCLOSE = "</div>\n</blockquote>";
const BQ = /<bq([^>]*?)( r\/)?>|<\/bq>/g;

function expandQuotes(b, th, depth = 0) {
  return b.replace(BQ, (m, attrs, ref) => {
    if (m === "</bq>") return QCLOSE;
    const a = {}; (attrs || "").replace(/(\w+)="([^"]*)"/g, (_, k, v) => a[k] = v);
    const open = openQuote(a.u, a.c, a.d);
    if (!ref) return open;
    const t = th && th.rows.get(+a.c);
    if (t && depth < 8) return open + expandQuotes(t.body, th, depth + 1) + QCLOSE;
    return open + `<a class="bq-load" href="#/d/${th ? th.tid : 0}/c${a.c}" data-c="${a.c}">Quoted comment #${a.c} - click to load</a>` + QCLOSE;
  });
}

const FORUM_PATH = /^(?:https?:\/\/forums\.elderscrollsonline\.com)?(?:\/(?:en|en-gb|de|fr|es|ru))?\/(profile|discussion|categories)\/([^?#]*)(#.*)?$/;
const DROP = new Set(["SCRIPT", "STYLE", "OBJECT", "EMBED", "FORM", "INPUT", "BUTTON", "LINK", "META", "BASE", "TEXTAREA", "SELECT"]);

function rewriteHref(href, th) {
  const m = FORUM_PATH.exec(href);
  if (!m) return null;
  const [, kind, rest, frag] = m;
  if (kind === "profile") return "#/user/" + rest.replace(/\/.*$/, "");
  if (kind === "categories") { const c = catByCode.get(rest.split("/")[0]); return c ? "#/c/" + c.id : null; }
  const cm = /^comment\/(\d+)/.exec(rest);
  if (cm) return th ? `#/d/${th.tid}/c${cm[1]}` : null;
  const dm = /^(\d+)/.exec(rest);
  return dm ? "#/d/" + dm[1] : null;
}

function configureSpoilers(root) {
  for (const el of [...root.querySelectorAll("div.Spoiler, div.spoiler")].reverse()) {
    if (el.dataset.sp) continue;
    const st = el.querySelector(":scope > .SpoilerText, :scope > .spoiler-content > .SpoilerText");
    const title = el.querySelector(":scope > .SpoilerTitle, :scope > .spoiler-content > .SpoilerTitle");
    const label = (title ? [...title.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join("").trim() : "") || "Spoiler";
    const inner = st ? st.innerHTML : el.innerHTML;
    el.className = "Spoiler spoiler SpoilerConfigured";
    el.dataset.sp = "1";
    el.innerHTML = `<div class="SpoilerTitle">${esc(label)}<input type="button" value="show" class="SpoilerToggle"></div><div class="SpoilerText">${inner}</div>`;
  }
}
document.addEventListener("click", e => {
  const b = e.target.closest && e.target.closest("input.SpoilerToggle"); if (!b) return;
  const sp = b.closest("div.Spoiler");
  const txt = sp && [...sp.children].find(c => c.classList.contains("SpoilerText")); if (!txt) return;
  const show = txt.style.display !== "block";
  txt.style.display = show ? "block" : "none";
  b.value = show ? "hide" : "show";
});

function finishHtml(html, th) {
  const t = document.createElement("template");
  t.innerHTML = html;
  for (const el of [...t.content.querySelectorAll("*")]) {
    if (DROP.has(el.tagName)) { el.remove(); continue; }
    if (el.tagName === "IFRAME") {
      const src = el.getAttribute("src") || "";
      const a = document.createElement("a"); a.href = src; a.textContent = "[embedded content] " + src; a.target = "_blank"; a.rel = "noopener nofollow";
      el.replaceWith(a); continue;
    }
    for (const at of [...el.attributes]) {
      if (/^on/i.test(at.name) || (/^(href|src|xlink:href|srcset)$/i.test(at.name) && /^\s*javascript:/i.test(at.value))) el.removeAttribute(at.name);
    }
    if (el.tagName === "A") {
      const href = el.getAttribute("href") || "";
      const re = rewriteHref(href, th);
      if (re) el.setAttribute("href", re);
      else if (/^https?:/i.test(href)) { el.target = "_blank"; el.rel = "noopener nofollow"; }
      else if (href.startsWith("/")) { el.href = CONFIG.forumBase + href; el.target = "_blank"; el.rel = "noopener nofollow"; }
    } else if (el.tagName === "IMG") {
      el.loading = "lazy"; el.referrerPolicy = "no-referrer";
      const src0 = el.getAttribute("src") || "", local = loc(src0);
      if (local !== src0) { el.setAttribute("src", local); el.dataset.fb = src0; }   // local copy missing -> original link
      if (!el.className) el.className = "embedImage-img importedEmbed-img";
      if (!el.hasAttribute("alt")) el.alt = (el.getAttribute("src") || "").split("/").pop().split("?")[0];
    }
  }
  configureSpoilers(t.content);
  return t.innerHTML;
}

const renderBody = (b, th) => finishHtml(expandQuotes(b, th), th);

const view = $("#Content");
const setTitle = t => document.title = t ? `${t} - ESO Forums Archive` : "ESO Forums Archive";
const notFound = msg => { view.innerHTML = `<div class="Empty"><h1 class="H">Not found</h1><p>${esc(msg)}</p><p><a href="#/">Back to the forum index</a></p></div>`; setTitle("Not found"); };

function crumbs(catId, last) {
  const trail = []; let c = catById.get(catId);
  while (c) { trail.unshift(c); c = catById.get(c.p); }
  const items = [`<a href="#/">Forums</a>`, ...trail.map(c => `<a href="#/c/${c.id}">${esc(c.n)}</a>`)];
  if (last) items.push(`<span class="Last">${esc(last)}</span>`);
  return `<div id="Breadcrumbs">${items.map((x, i) => `<span class="CrumbLabel">${x}</span>`).join('<span class="Crumb"><i class="fa fa-chevron-right"></i></span>')}</div>`;
}

function tile(c) {
  const icon = c.i ? `<img class="CategoryPhoto" src="${esc(avatarSrc(c.i))}" alt="${esc(c.n)}" loading="lazy" referrerpolicy="no-referrer">` : "";
  return `<li class="Item Category-${c.id} Depth2 Depth-2 noPhotoWrap"><div class="ItemContent Category Wrap">
    <a href="#/c/${c.id}" class="big-link"><h3 class="CategoryName TitleWrap"><span class="Item-Icon PhotoWrap PhotoWrap-Category${c.i ? "" : " Hidden NoPhoto"}">${icon}</span><span class="Title">${esc(c.n)}</span></h3>
    ${c.d && c.d.trim() ? `<div class="CategoryDescription">${esc(c.d.trim())}</div>` : ""}</a></div></li>`;
}
const tileBox = list => `<div class="Box BoxCategoryBoxes"><div class="DataListWrap"><ul class="DataList CategoryList pageBox">${list.map(tile).join("")}</ul></div></div>`;

function catGroups(root) {
  const out = [], loose = [];
  for (const g of kids.get(root.id) || []) {
    const ch = kids.get(g.id) || [];
    if (ch.length) out.push(`<div class="CategoryRow CategoryGroup" id="CategoryGroup-${g.id}"><div class="TitleWrap"><h2 class="H Depth1 Depth-1"><a href="#/c/${g.id}">${esc(g.n)}</a></h2></div>${tileBox(ch)}</div>`);
    else if (g.m !== "heading") loose.push(g);
  }
  if (loose.length) out.push(`<div class="CategoryRow CategoryGroup">${tileBox(loose)}</div>`);
  return `<div class="CategoriesWrap">${out.join("")}</div>`;
}
const langSwitch = cur => {
  const roots = (kids.get(-1) || []).filter(r => r.m === "categories");
  return roots.length < 2 ? "" : `<div class="LangSwitch">${roots.map(r => r.id === cur ? `<span class="Active">${esc(r.n)}</span>` : `<a href="#/c/${r.id}">${esc(r.n)}</a>`).join("")}</div>`;
};

function viewHome() {
  const roots = kids.get(-1) || [];
  const root = catByCode.get("en") || roots.find(r => r.m === "categories") || roots[0];
  if (root) return viewCategories(root, true);
  view.innerHTML = '<p class="Empty">No categories.</p>';
}
function viewCategories(root, home) {
  setTitle(home ? "" : root.n);
  view.innerHTML = `${home ? crumbs() : crumbs(root.p, root.n)}${langSwitch(root.id)}<h1 class="H HomepageTitle">${esc(root.n)}</h1>${catGroups(root)}
    <p class="Meta ArchiveStats">${meta.nThreads.toLocaleString()} discussions · ${meta.nComments.toLocaleString()} comments · ${meta.nUsers.toLocaleString()} users archived</p>`;
}

async function viewCategory(id, page) {
  const cat = catById.get(id);
  if (!cat) return notFound("Unknown category " + id);
  if (cat.m === "categories") return viewCategories(cat, false);
  setTitle(cat.n);
  const pages = Math.max(1, Math.ceil(cat.t / meta.listPage));
  page = Math.min(Math.max(1, page), pages);
  view.innerHTML = `${crumbs(cat.p)}<h1>${esc(cat.n)}</h1>${cat.d ? `<p class="PageDescription">${esc(cat.d)}</p>` : ""}<p class="Loading">Loading…</p>`;
  const sub = kids.get(id) || [];
  let loadErr = "";
  const [rows, pins] = await Promise.all([
    cat.t ? getGz(`${CONFIG.dataBase}c/${id}/${page}.json.gz`).catch(e => { console.error(e); loadErr = e.message || String(e); return []; }) : [],
    page === 1 ? getGz(`${CONFIG.dataBase}c/${id}/pin.json.gz`).catch(() => []) : [],
  ]);
  const all = [...pins, ...rows];
  await cards(all.flatMap(r => [r[2], r[5]]));
  const flag = f => (f & 3 ? '<span class="px-pinned" title="Pinned"><i class="fa fa-thumb-tack"></i></span>' : "") + (f & 4 ? '<span class="px-pinned" title="Closed"><i class="fa fa-lock"></i></span>' : "") + (f & 8 ? '<span class="Tag" title="Question">?</span>' : "") + (f & 16 ? '<span class="Tag" title="Poll">Poll</span>' : "");
  const lastPin = pins.length ? pins.length - 1 : -1;
  const tr = (r, i) => `<tr class="Item ItemDiscussion${r[8] & 3 ? " Announcement" : ""}${i === lastPin ? " last-announcement" : ""}">
      <td class="Col-Icon"><div class="Wrap"><span class="icon"><i class="fa fa-${r[8] & 3 ? "thumb-tack" : "envelope-o"}"></i></span></div></td>
      <td class="DiscussionName"><div class="Wrap">${flag(r[8] & ~3)}<a class="Title" href="#/d/${r[0]}">${esc(r[1])}</a></div></td>
      <td class="FirstUser Col-User"><div class="Wrap">${uLink(r[2])}<div class="Meta">${date(r[3])}</div></div></td>
      <td class="BigCount CountComments" title="${r[6].toLocaleString()} comments">${short(r[6])}</td>
      <td class="BigCount CountViews" title="${(r[7] || 0).toLocaleString()} views">${short(r[7] || 0)}</td>
      <td class="LastUser Col-User"><div class="Wrap">${uLink(r[5])}<div class="Meta">${date(r[4])}</div></div></td></tr>`;
  const list = all.length ? `<div class="DataTableWrap"><table class="DataTable DiscussionsTable"><thead><tr><td class="Col-Icon"></td><td class="DiscussionName">Subject</td><td class="BlockColumn-User FirstUser Col-User">Author</td><td class="BigCount CountReplies">Replies</td><td class="BigCount CountViews">Views</td><td class="LastUser Col-User">Most Recent</td></tr></thead><tbody>${all.map(tr).join("")}</tbody></table></div>` : (loadErr ? `<p class="Empty"><b>Could not load this listing.</b> ${esc(loadErr)}<br>Check that the <code>data</code> folder is next to index.html and is served by a web server (not opened as a file).</p>` : (cat.m === "heading" ? "" : '<p class="Empty">No discussions with replies here.</p>'));
  const head = `${crumbs(cat.p, cat.n)}<h1 class="H HomepageTitle">${esc(cat.n)}</h1>${cat.d ? `<div class="P PageDescription">${esc(cat.d)}</div>` : ""}`;
  view.innerHTML = `${head}
    ${sub.length ? `<section class="SubCats">${tileBox(sub)}</section>` : ""}
    ${pager("#/c/" + id, page, pages, "Top")}${list}${pager("#/c/" + id, page, pages, "Bottom")}`;
}

const rxHtml = rx => { const h = reactionsHtml(rx); return h ? `<div class="dis-col dis-reactions">${h}</div>` : ""; };

const pollIndex = (po, optId) => po ? po.o.findIndex(o => o[0] === optId) : -1;
const pollColor = i => `PollColor PollColor${i + 1}`;

function pollVoteHtml(po, optId) {
  const i = pollIndex(po, optId);
  if (i < 0) return "";
  return `<div class="PollVote"><span class="${pollColor(i)}"></span><span class="PollVoteAnswer">${esc(po.o[i][1])}</span></div>`;
}

function pollResultsHtml(h) {
  const po = h.po; if (!po) return "";
  const total = po.v || po.o.reduce((s, o) => s + (o[2] || 0), 0);
  const votes = n => `${n.toLocaleString()} vote${n === 1 ? "" : "s"}`;
  const opts = po.o.map((o, i) => {
    const n = o[2] || 0, pct = total ? Math.floor(n * 100 / total) : 0;
    const voters = (o[3] || []).filter(u => u >= 0);
    const photos = voters.map(u => { const c = C(u); return `<a title="${esc(c[0])}" href="#/u/${u}" class="PhotoWrap PhotoWrapSmall">${avatar(c, "ProfilePhotoSmall")}</a>`; }).join("");
    return `<div class="PollOption PollOption${i + 1}">
      <div class="VoteOption">${esc(o[1])}</div>
      <div class="VoteBar"><div class="VoteBarBG"></div><span class="VoteBarWidth ${pollColor(i)}" style="width: ${pct}%"></span><span class="VotePercent">${pct}%</span></div>
      <div class="VoteUsers">${photos ? `<span class="PhotoGrid PhotoGridSmall">${photos}</span>` : ""}<span class="VoteCount">${votes(n)}</span></div>
    </div>`;
  }).join("");
  return `<div class="Poll PollResults Hero js-poll-results">
    <h2 class="PollQuestion">${esc(po.n || h.n)} <span class="TotalVotes Gloss">${votes(total)}</span></h2>
    <div class="PollOptions">${opts}</div></div>`;
}

const sigSlot = uix => `<div class="UserSignature" data-sig="${uix}" hidden></div>`;
const sigCache = new Map();

async function fillSignatures(root) {
  const slots = [...root.querySelectorAll(".UserSignature[data-sig]")];
  const byChunk = new Map();
  for (const el of slots) {
    const u = +el.dataset.sig, k = Math.floor(u / meta.profileChunk);
    if (!byChunk.has(k)) byChunk.set(k, []);
    byChunk.get(k).push([u, el]);
  }
  await Promise.all([...byChunk].map(async ([k, list]) => {
    let ch;
    try { ch = await getGz(`${CONFIG.dataBase}u/p${pad4(k)}.json.gz`); } catch (e) { console.error(e); return; }
    for (const [u, el] of list) {
      if (!sigCache.has(u)) { const s = (ch[u % meta.profileChunk] || {}).s; sigCache.set(u, s ? finishHtml(s, null) : ""); }
      const h = sigCache.get(u);
      if (h && el.isConnected) { el.innerHTML = h; el.hidden = false; }
    }
  }));
}

const ACCEPTED_TICK = '<span class="Tag QnA-Box QnA-Accepted" title="Answer \u2713"><span>Answer \u2713</span></span>';

function commentHtml(c, th, n) {
  const u = C(c.u);
  return `<li class="dis-row-wrap Item ItemComment${isStaff(u) ? " Rank-Staff" : ""}${c.acc ? " QnA-HasAccepted" : ""}" id="Comment_${c.id}" data-cid="${c.id}">
    ${c.acc ? ACCEPTED_TICK : ""}
    <div class="dis-row Comment">
      <div class="dis-col dis-col-avatar">${c.u >= 0 ? `<a class="PhotoWrap" href="#/u/${c.u}">${avatar(u)}</a>` : avatar(u)}</div>
      <div class="dis-col dis-col-user">${uLink(c.u)}<div class="AuthorInfo">${rankHtml(u[2])}</div></div>
      <div class="dis-col dis-col-body"><div class="Item-BodyWrap"><div class="Item-Body">${c.po ? pollVoteHtml(th.head && th.head.po, c.po) : ""}<div class="Message">${renderBody(c.body, th)}</div>${c.u >= 0 ? sigSlot(c.u) : ""}</div></div></div>
      <div class="dis-col dis-col-meta Meta CommentMeta CommentInfo">
        <div class="MItem"><span class="Num"><a class="Permalink" href="#/d/${th.tid}/c${c.id}">#${n+1}</a></span></div>
        <div class="MItem DateCreated">${date(c.t)}</div>
      </div>
      ${rxHtml(c.rx)}
    </div></li>`;
}

async function viewDiscussion(tid, page, focus) {
  setTitle("Loading…");
  view.innerHTML = '<p class="Loading">Loading…</p>';
  const th = await openThread(tid);
  if (!th) return notFound(`Discussion ${tid} is not in this archive (it had no replies, or was not captured).`);
  await loadPage(th, 0);
  const h = th.head;
  if (focus) page = pageOfComment(th, focus) + 1;
  const pages = th.offs.length;
  page = Math.min(Math.max(1, page || 1), pages);
  const rows = await loadPage(th, page - 1);
  await cards([h.u, ...rows.map(r => r.u), ...(page === 1 && h.po ? h.po.o.flatMap(o => o[3] || []) : [])]);
  setTitle(h.n);
  const per = meta.page, base = "#/d/" + tid;
  const op = page === 1 ? (() => {
    const u = C(h.u);
    return `<li class="dis-row-wrap Item ItemDiscussion OP${isStaff(u) ? " Rank-Staff" : ""}"><div class="dis-row">
      <div class="dis-col dis-col-avatar">${h.u >= 0 ? `<a class="PhotoWrap" href="#/u/${h.u}">${avatar(u)}</a>` : avatar(u)}</div>
      <div class="dis-col dis-col-user">${uLink(h.u)}<div class="AuthorInfo">${rankHtml(u[2])}</div></div>
      <div class="dis-col dis-col-body"><div class="Item-BodyWrap"><div class="Item-Body"><div class="Message">${h.x ? '<p class="Empty">The opening post was not captured.</p>' : renderBody(h.b || "", th)}</div>
        ${pollResultsHtml(h)}
        ${h.g && h.g.length ? `<div class="Tags">${h.g.map(t => `<span class="Tag">${esc(t)}</span>`).join("")}</div>` : ""}${h.u >= 0 ? sigSlot(h.u) : ""}</div></div></div>
      <div class="dis-col dis-col-meta Meta CommentMeta CommentInfo">
        <div class="MItem DateCreated">${date(h.t)}</div>
        <div class="MItem">${(h.v || 0).toLocaleString()} views</div>
      </div>
      ${rxHtml(h.r)}</div></li>`;
  })() : "";
  view.innerHTML = `${crumbs(h.c, h.n)}<div class="title-wrap"><h1 class="H PageTitle">${(h.f & 4) ? '<i class="fa fa-lock"></i> ' : ""}${esc(h.n)}</h1></div>
    ${pager(base, page, pages, "Top")}<div class="dis-bar"></div>
    <div class="MessageList Discussion"><ul class="DataList Comments">${op}${rows.map((c, i) => commentHtml(c, th, (page - 1) * per + i + 1)).join("")}</ul></div>
    ${pager(base, page, pages, "Bottom")}
    <p class="Meta Orig"><a href="${CONFIG.forumBase}/discussion/${tid}" target="_blank" rel="noopener">View on the original forum</a></p>`;
  if (focus) {
    const el = document.getElementById("Comment_" + focus);
    if (el) { el.classList.add("Highlight"); el.scrollIntoView({ block: "start" }); }
  } else window.scrollTo(0, 0);
  fillSignatures(view);
}

view.addEventListener("click", async e => {
  const a = e.target.closest("a.bq-load"); if (!a) return;
  e.preventDefault();
  const m = /^#\/d\/(\d+)\/c(\d+)/.exec(a.getAttribute("href"));
  const th = await openThread(+m[1]);
  a.textContent = "Loading…";
  await loadPage(th, pageOfComment(th, +m[2]));
  await cards([...th.rows.values()].map(r => r.u));
  const li = a.closest("li.ItemComment");
  const c = li ? th.rows.get(+li.dataset.cid) : null;
  if (c) li.querySelector(".Message").innerHTML = renderBody(c.body, th);
  else location.hash = a.getAttribute("href");
});

async function viewUser(uix) {
  if (!(uix >= 0 && uix < meta.nUsers)) return notFound("Unknown user");
  view.innerHTML = '<p class="Loading">Loading…</p>';
  const [ch, c] = await Promise.all([getGz(`${CONFIG.dataBase}u/p${pad4(Math.floor(uix / meta.profileChunk))}.json.gz`), card(uix)]);
  const p = ch[uix % meta.profileChunk] || {};
  setTitle(c[0]);
  const rx = reactionsHtml(p.r);
  const badges = (p.b || []).map(id => meta.badges[id]).filter(Boolean).map(b => `<span class="Badge" title="${esc(b.n)}"><img src="${esc(loc(/^https?:/.test(b.i) ? b.i : meta.badgePrefix + b.i))}" alt="${esc(b.n)}" loading="lazy"><span>${esc(b.n)}</span></span>`).join("");
  const stat = (k, v) => v ? `<dt>${k}</dt><dd>${typeof v === "number" ? v.toLocaleString() : v}</dd>` : "";
  const fields = Object.entries(p.f || {}).map(([k, v]) => stat(esc(k), esc(v))).join("");
  view.innerHTML = `<div id="Breadcrumbs"><span class="CrumbLabel"><a href="#/">Forums</a></span><span class="Crumb"><i class="fa fa-chevron-right"></i></span><span class="CrumbLabel Last">Users</span></div>
    <div class="Profile">
      <div class="ProfileHead">${avatar(c, "ProfilePhotoLarge")}<div><h1 class="H">${esc(c[0])}</h1>${rankHtml(c[2])}${p.x ? '<span class="Tag Tag-Banned">banned</span>' : ""}</div></div>
      <dl class="Stats">${stat("Joined", p.j ? date(p.j) : "")}${stat("Last active", p.a ? date(p.a) : "")}${stat("Comments", p.c)}${stat("Discussions", p.d)}${stat("Visits", p.v)}${stat("Points", p.p)}${fields}${stat("User ID", c[3] ? String(c[3]) : "")}</dl>
      ${rx ? `<h2>Reactions received</h2>${rx}` : ""}
      ${badges ? `<h2>Badges</h2><div class="Badges">${badges}</div>` : ""}
      ${p.s ? `<h2>Signature</h2><div class="Message Signature">${finishHtml(p.s, null)}</div>` : ""}
      ${p.l && p.l.length ? `<h2>Posts found in the archive <span class="Meta">(${p.l.length.toLocaleString()})</span></h2>
        <p class="Meta">This profile's own history is not available, so this list was rebuilt from the discussions and comments in the archive.</p>
        <ul class="UserComments" id="UserComments"></ul><p><button type="button" id="UserCommentsMore">Show more</button></p>` : ""}
      ${p.m ? '<p class="Meta">Only the name of this account was captured.</p>' : ""}
      <p class="Meta"><a href="${CONFIG.forumBase}/profile/${encodeURIComponent(c[0])}" target="_blank" rel="noopener">View on the original forum</a></p>
    </div>`;
  if (p.l && p.l.length) wireUserComments(p.l);
}

const threadTitles = new Map();
function wireUserComments(l) {
  const ul = $("#UserComments"), more = $("#UserCommentsMore"), PER = 50;
  if (!ul || !more) return;
  let shown = 0;
  const label = a => {
    const t = threadTitles.get(+a.dataset.tid), c = +a.dataset.cid;
    a.textContent = t ? (c ? "Comment in: " : "Started: ") + t : (c ? "Comment in thread " : "Discussion ") + a.dataset.tid;
  };
  async function resolveTitles(tids) {
    const need = [...new Set(tids)].filter(t => !threadTitles.has(t));
    let i = 0;
    const worker = async () => {
      while (i < need.length) {
        const tid = need[i++];
        try { const th = await openThread(tid); if (th) { await loadPage(th, 0); threadTitles.set(tid, th.head.n); } } catch (e) { }
        ul.querySelectorAll(`a[data-tid="${tid}"]`).forEach(label);
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
  }
  const next = () => {
    const chunk = l.slice(shown, shown + PER); shown += chunk.length;
    ul.insertAdjacentHTML("beforeend", chunk.map(([tid, cid, t]) =>
      `<li><a data-tid="${tid}" data-cid="${cid}" href="#/d/${tid}${cid ? "/c" + cid : ""}"></a> <span class="Meta">${date(t)}</span></li>`).join(""));
    ul.querySelectorAll("a[data-tid]:empty").forEach(label);
    more.hidden = shown >= l.length;
    resolveTitles(chunk.map(r => r[0]));
  };
  more.addEventListener("click", next);
  next();
}

async function viewUserByName(name) {
  view.innerHTML = '<p class="Loading">Loading…</p>';
  const rows = (await findUsers(name)).filter(r => r[0].toLowerCase() === name.toLowerCase());
  if (rows.length === 1) { location.replace("#/u/" + rows[0][1]); return; }
  if (rows.length > 1) return viewUserList(name);
  return notFound(`No user named "${name}" in this archive (users who never posted are not included).`);
}

async function viewUserList(q) {
  setTitle("Users: " + q);
  if (q.length < 2) { view.innerHTML = '<div class="Empty"><p>Type at least two characters.</p></div>'; return; }
  const rows = await findUsers(q);
  const shown = rows.slice(0, 200);
  await cards(shown.map(r => r[1]));
  view.innerHTML = `<h1 class="H">Users starting with “${esc(q)}”</h1><p class="Meta">${rows.length.toLocaleString()} match${rows.length === 1 ? "" : "es"}</p>
    <ul class="UserList">${shown.map(r => `<li><a href="#/u/${r[1]}">${avatar(C(r[1]), "ProfilePhotoSmall")} ${esc(r[0])}</a> ${rankHtml(C(r[1])[2])}</li>`).join("")}</ul>`;
}

async function route() {
  const h = decodeURIComponent(location.hash.replace(/^#\/?/, ""));
  const seg = h.split("/");
  const sect = (!h || (seg[0] === "c" && (catById.get(+seg[1]) || {}).m === "categories")) ? "Section-CategoryList" : seg[0] === "c" ? "Section-DiscussionList" : seg[0] === "d" ? "Section-Discussion" : "Section-Profile";
  document.body.className = "Vanilla isDesktop is-signedin " + sect;
  try {
    if (!h) return viewHome();
    if (seg[0] === "c") return await viewCategory(+seg[1], +(seg[2] || "p1").slice(1) || 1);
    if (seg[0] === "d") {
      const x = seg[2] || "";
      return await viewDiscussion(+seg[1], x[0] === "p" ? +x.slice(1) : 1, x[0] === "c" ? +x.slice(1) : 0);
    }
    if (seg[0] === "u") return await viewUser(+seg[1]);
    if (seg[0] === "user") return await viewUserByName(seg.slice(1).join("/"));
    if (seg[0] === "users") return await viewUserList(seg.slice(1).join("/"));
    notFound("Unknown address");
  } catch (e) {
    console.error(e);
    view.innerHTML = `<div class="Empty"><h1>Something went wrong</h1><p>${esc(e.message || e)}</p><p><a href="#/">Back to the forum index</a></p></div>`;
  }
}

$("#userSearch").addEventListener("submit", async e => {
  e.preventDefault();
  const q = $("#userQuery").value.trim(); if (!q) return;
  const rows = await findUsers(q);
  const exact = rows.filter(r => r[0].toLowerCase() === q.toLowerCase());
  location.hash = exact.length === 1 ? "#/u/" + exact[0][1] : "#/users/" + encodeURIComponent(q);
});

init().then(() => { window.addEventListener("hashchange", route); route(); })
  .catch(e => { view.innerHTML = `<div class="Empty"><h1>Could not load the archive</h1><p>${esc(e.message)}</p></div>`; });

view.addEventListener("click", e => {
  const h = e.target.closest(".CategoryGroup h2");
  if (!h || e.target.closest("a")) return;
  h.closest(".CategoryGroup").classList.toggle("Collapsed");
});