/**
 * validation.html (#1118, maintainer decision 5): one self-contained page,
 * opened from disk with no server, for judging the validation sample.
 *
 * Per item: the pin (image, PinHunt id, title, set, origin, edition, year),
 * the listing (title, price, sold date, country, condition, image when
 * Soldgraph returned one, link) and the matcher's decision, reason and score.
 * Big Correct match / Wrong pin / Unsure buttons (keys 1/2/3), an optional
 * note, arrow keys to move, a progress counter, autosave to localStorage and
 * "Export CSV" (validation-results.csv, which `analyse` reads).
 *
 * The data is embedded as JSON and every value is put on the page with
 * textContent or as an attribute, never as HTML. A Content-Security-Policy
 * allows only https images: the page itself makes no other request.
 * Private: listing images are for the maintainer's review only (RIGHTS.md).
 */
import { VALIDATION_COLUMNS, toCsv } from "./analyse";
import { hashString } from "./core";

export type ValidationRecord = Record<(typeof VALIDATION_COLUMNS)[number], string>;
/** Mixed sheets (one page for both experiments) add `listing_kind`: "sold" | "active". */
export type PageRecord = ValidationRecord & { listing_kind?: string };

/** validation.csv rows (header first) → records keyed by column; `listing_kind` is kept when the sheet has it. */
export function recordsFromRows(rows: readonly (readonly string[])[]): PageRecord[] {
  const head = rows[0] ?? [];
  const cols: string[] = head.includes("listing_kind") ? [...VALIDATION_COLUMNS, "listing_kind"] : [...VALIDATION_COLUMNS];
  return rows.slice(1).map(r => Object.fromEntries(cols.map(c => [c, r[head.indexOf(c)] ?? ""])) as PageRecord);
}

const HOST_COUNTRY: [RegExp, string][] = [[/\.co\.uk$/, "UK"], [/\.fr$/, "FR"], [/\.de$/, "DE"], [/\.it$/, "IT"], [/\.es$/, "ES"], [/\.nl$/, "NL"], [/\.be$/, "BE"], [/\.ie$/, "IE"], [/\.com\.au$/, "AU"]];

/** Source badge for a mixed-page item: "eBay sold", "Vinted UK listing", "Vinted FR listing"… */
export function sourceBadge(r: PageRecord): string {
  let host = "";
  try { host = new URL(r.listing_url).hostname.toLowerCase(); } catch { host = ""; }
  const source = /(^|\.)ebay\./.test(host) ? "eBay" : /(^|\.)vinted\./.test(host) ? "Vinted" : "Marketplace";
  if (r.listing_kind !== "active") return `${source} sold`;
  const country = HOST_COUNTRY.find(([re]) => re.test(host))?.[1] ?? r.market ?? "";
  return `${source} ${country ? country + " " : ""}listing`;
}

/** JSON safe inside a <script> element. */
function scriptJson(v: unknown): string {
  return JSON.stringify(v).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

export function validationHtml(records: readonly PageRecord[], meta: { generatedAt: string; listingKind?: "sold" | "active" | "mixed" }): string {
  // "active" (live listings, active-listing experiment): labels say asking price, not sold.
  // "mixed" (both experiments on one page): labels and a source badge follow each item's listing_kind.
  const mixed = meta.listingKind === "mixed";
  const active = meta.listingKind === "active";
  const storageKey = `${mixed ? "valx-mixed" : active ? "valx-active" : "valx-1118"}:${hashString(records.map(r => r.id).join("\n")).toString(16)}`;
  const cols: string[] = mixed ? [...VALIDATION_COLUMNS, "listing_kind"] : [...VALIDATION_COLUMNS];
  const header = toCsv([cols]).trim();
  const exportName = mixed ? "combined-validation-results.csv" : "validation-results.csv";
  const badges = mixed ? records.map(sourceBadge) : [];
  const kinds = {
    sold: { heading: "Sold listing", date: "Sold" },
    active: { heading: "Live listing (asking price)", date: "Seen" },
  };
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https: data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<meta name="referrer" content="no-referrer">
<title>Valuation experiment: listing validation</title>
<style>
  :root { color-scheme: light dark; --bg: #fff; --fg: #1a1a1a; --muted: #5c5c5c; --line: #d6d6d6; --ok: #0b6e2e; --bad: #a3141b; --unsure: #6b5200; --focus: #1a56db; }
  @media (prefers-color-scheme: dark) { :root { --bg: #141414; --fg: #f0f0f0; --muted: #b0b0b0; --line: #3a3a3a; --ok: #4ccb77; --bad: #ff7a7f; --unsure: #e8c34a; --focus: #7aa7ff; } }
  * { box-sizing: border-box; }
  body { margin: 0; font: 16px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; background: var(--bg); color: var(--fg); }
  header, main, footer { max-width: 1100px; margin: 0 auto; padding: 12px 16px; }
  header { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; justify-content: space-between; border-bottom: 1px solid var(--line); }
  h1 { font-size: 1.1rem; margin: 0; }
  .progress { font-variant-numeric: tabular-nums; }
  .cols { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
  @media (max-width: 760px) { .cols { grid-template-columns: 1fr; } }
  section.card { border: 1px solid var(--line); border-radius: 10px; padding: 12px; }
  section.card h2 { font-size: 1rem; margin: 0 0 8px; color: var(--muted); text-transform: uppercase; letter-spacing: .04em; }
  .img { width: 100%; aspect-ratio: 1; object-fit: contain; background: #8881; border-radius: 8px; }
  .noimg { display: grid; place-items: center; color: var(--muted); }
  .title { font-size: 1.15rem; font-weight: 600; margin: 8px 0 4px; overflow-wrap: anywhere; }
  dl { display: grid; grid-template-columns: max-content 1fr; gap: 2px 12px; margin: 6px 0 0; }
  dt { color: var(--muted); } dd { margin: 0; overflow-wrap: anywhere; }
  .decision { margin: 12px 0; padding: 8px 12px; border-radius: 8px; border: 1px solid var(--line); }
  .buttons { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin: 12px 0; }
  button { font: inherit; padding: 14px 10px; border-radius: 10px; border: 2px solid var(--line); background: transparent; color: var(--fg); cursor: pointer; }
  button.big { font-size: 1.1rem; font-weight: 700; min-height: 64px; }
  button.correct { border-color: var(--ok); color: var(--ok); } button.wrong { border-color: var(--bad); color: var(--bad); } button.unsure { border-color: var(--unsure); color: var(--unsure); }
  button[aria-pressed="true"].correct { background: var(--ok); color: var(--bg); }
  button[aria-pressed="true"].wrong { background: var(--bad); color: var(--bg); }
  button[aria-pressed="true"].unsure { background: var(--unsure); color: var(--bg); }
  button:focus-visible, textarea:focus-visible, a:focus-visible { outline: 3px solid var(--focus); outline-offset: 2px; }
  textarea { width: 100%; min-height: 3.2em; font: inherit; padding: 8px; border-radius: 8px; border: 1px solid var(--line); background: transparent; color: var(--fg); }
  .nav { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; }
  .hint { color: var(--muted); font-size: .9rem; }
  .badge { display: inline-block; margin: 0 0 8px; padding: 2px 10px; border-radius: 999px; border: 1px solid var(--focus); color: var(--focus); font-weight: 600; font-size: .9rem; }
  .badge[hidden] { display: none; }
  a { color: var(--focus); }
</style>
</head>
<body>
<header>
  <h1>Listing validation <span class="hint">(${records.length} items, generated ${meta.generatedAt.replace(/[^0-9T:-]/g, "").slice(0, 16).replace("T", " ")} UTC)</span></h1>
  <div class="nav">
    <span class="progress" id="progress" aria-live="polite"></span>
    <button type="button" id="export">Export CSV</button>
  </div>
</header>
<main id="main">
  <p class="hint">Is the listing the same pin as the catalogue record? Keys: <kbd>1</kbd> correct match, <kbd>2</kbd> wrong pin, <kbd>3</kbd> unsure, <kbd>←</kbd>/<kbd>→</kbd> previous/next. Answers save in this browser as you go.</p>
  <div class="nav"><button type="button" id="prev" aria-keyshortcuts="ArrowLeft">← Previous</button><span id="pos" class="progress"></span><button type="button" id="next" aria-keyshortcuts="ArrowRight">Next →</button><button type="button" id="nextOpen">Next unanswered</button></div>
  <div class="decision" id="decision"></div>
  <div class="cols">
    <section class="card" aria-labelledby="pinh"><h2 id="pinh">Catalogue pin</h2><div id="pin"></div></section>
    <section class="card" aria-labelledby="listh"><h2 id="listh">${active ? kinds.active.heading : kinds.sold.heading}</h2><span class="badge" id="badge"${mixed ? "" : " hidden"}></span><div id="listing"></div></section>
  </div>
  <div class="buttons" role="group" aria-label="Judgement">
    <button type="button" class="big correct" data-j="correct" aria-keyshortcuts="1">1 · Correct match</button>
    <button type="button" class="big wrong" data-j="wrong" aria-keyshortcuts="2">2 · Wrong pin</button>
    <button type="button" class="big unsure" data-j="unsure" aria-keyshortcuts="3">3 · Unsure</button>
  </div>
  <label for="note">Note (optional)</label>
  <textarea id="note" placeholder="e.g. different year, a lot of several pins, a fake"></textarea>
</main>
<footer class="hint">${mixed
    ? "Private review only. Export CSV saves combined-validation-results.csv; run <code>validation-split</code> with it to update both experiments' results files."
    : "Private review only. Export CSV saves validation-results.csv; put it in the experiment's --out folder and run <code>analyse</code>."}</footer>
<script id="data" type="application/json">${scriptJson(records)}</script>
<script id="badges" type="application/json">${scriptJson(badges)}</script>
<script>
(function () {
  "use strict";
  var items = JSON.parse(document.getElementById("data").textContent);
  var KEY = ${JSON.stringify(storageKey)};
  var COLS = ${JSON.stringify(cols)};
  var MIXED = ${JSON.stringify(mixed)};
  var BADGES = JSON.parse(document.getElementById("badges").textContent);
  var KINDS = ${JSON.stringify(kinds)};
  var PAGE_KIND = ${JSON.stringify(active ? "active" : "sold")};
  var HEADER = ${JSON.stringify(header)};
  var state = {};
  try { state = JSON.parse(localStorage.getItem(KEY) || "{}") || {}; } catch (e) { state = {}; }
  if (MIXED) items.forEach(function (it) {
    // Judgements carried from either experiment's earlier results show as answered.
    var v = String(it.judgement || "").trim().toLowerCase();
    var j = /^(correct|c|y|yes|1|right|ok)$/.test(v) ? "correct" : /^(wrong|w|n|no|0|incorrect)$/.test(v) ? "wrong" : v ? "unsure" : "";
    if ((j || it.notes) && !(state[it.id] && state[it.id].j)) state[it.id] = { j: j, n: (state[it.id] && state[it.id].n) || it.notes || "" };
  });
  var i = 0;
  for (var k = 0; k < items.length; k++) { if (!state[items[k].id] || !state[items[k].id].j) { i = k; break; } }
  function save() { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) {} }
  function el(tag, attrs, text) {
    var n = document.createElement(tag);
    for (var a in attrs) if (attrs[a] !== undefined && attrs[a] !== null) n.setAttribute(a, attrs[a]);
    if (text !== undefined) n.textContent = text;
    return n;
  }
  function img(url, alt) {
    if (url && /^https:\\/\\//i.test(url)) {
      var m = el("img", { src: url, alt: alt, class: "img", loading: "lazy", referrerpolicy: "no-referrer" });
      m.onerror = function () { m.replaceWith(el("div", { class: "img noimg", role: "img", "aria-label": alt + " (failed to load)" }, "Image failed to load")); };
      return m;
    }
    return el("div", { class: "img noimg", role: "img", "aria-label": "No image" }, "No image");
  }
  function list(pairs) {
    var dl = el("dl");
    pairs.forEach(function (p) { if (p[1]) { dl.appendChild(el("dt", {}, p[0])); dl.appendChild(el("dd", {}, p[1])); } });
    return dl;
  }
  function done() { return items.filter(function (it) { return state[it.id] && state[it.id].j; }).length; }
  function render() {
    var it = items[i];
    if (!it) return;
    var pin = document.getElementById("pin"); pin.replaceChildren();
    pin.appendChild(img(it.pin_image_url, "Catalogue image of " + it.pin_title));
    pin.appendChild(el("div", { class: "title" }, it.pin_title));
    pin.appendChild(list([["PinHunt id", it.pinhunt_id], ["Set", it.pin_set], ["Origin", it.pin_origin], ["Edition", it.pin_edition + (it.pin_le_size ? " " + it.pin_le_size : "")], ["Year", it.pin_year], ["Market", it.market]]));
    var kind = KINDS[MIXED ? (it.listing_kind === "active" ? "active" : "sold") : PAGE_KIND];
    document.getElementById("listh").textContent = kind.heading;
    if (MIXED) document.getElementById("badge").textContent = BADGES[i] || "";
    var li = document.getElementById("listing"); li.replaceChildren();
    li.appendChild(img(it.listing_image_url, "Listing image"));
    li.appendChild(el("div", { class: "title" }, it.listing_title));
    li.appendChild(list([["Price", it.listing_price ? it.listing_price + " " + it.currency : ""], [kind.date, (it.sold_date || "").slice(0, 10)], ["Country", it.listing_country], ["Condition", it.condition], ["Found by", "scenario " + it.scenarios]]));
    if (it.listing_url && /^https:\\/\\//i.test(it.listing_url)) { var p = el("p"); p.appendChild(el("a", { href: it.listing_url, target: "_blank", rel: "noopener noreferrer" }, "Open the listing")); li.appendChild(p); }
    var d = document.getElementById("decision");
    d.textContent = "Matcher: " + (it.decision === "accepted" ? "ACCEPTED" : "REJECTED (" + (it.reason || "unknown") + ")") + " · score " + it.score;
    var s = state[it.id] || {};
    document.querySelectorAll("button[data-j]").forEach(function (b) { b.setAttribute("aria-pressed", String(s.j === b.getAttribute("data-j"))); });
    document.getElementById("note").value = s.n || "";
    document.getElementById("pos").textContent = "Item " + (i + 1) + " of " + items.length;
    document.getElementById("progress").textContent = done() + " of " + items.length + " judged";
  }
  function judge(j) {
    var it = items[i];
    state[it.id] = { j: j, n: document.getElementById("note").value };
    save();
    if (i < items.length - 1) i++;
    render();
  }
  function move(d) { i = Math.max(0, Math.min(items.length - 1, i + d)); render(); }
  document.querySelectorAll("button[data-j]").forEach(function (b) { b.addEventListener("click", function () { judge(b.getAttribute("data-j")); }); });
  document.getElementById("prev").addEventListener("click", function () { move(-1); });
  document.getElementById("next").addEventListener("click", function () { move(1); });
  document.getElementById("nextOpen").addEventListener("click", function () {
    for (var k = 1; k <= items.length; k++) { var n = (i + k) % items.length; if (!state[items[n].id] || !state[items[n].id].j) { i = n; break; } }
    render();
  });
  document.getElementById("note").addEventListener("input", function (e) {
    var it = items[i]; var s = state[it.id] || {}; s.n = e.target.value; state[it.id] = s; save();
  });
  document.addEventListener("keydown", function (e) {
    if (e.target && e.target.tagName === "TEXTAREA") return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "1") judge("correct"); else if (e.key === "2") judge("wrong"); else if (e.key === "3") judge("unsure");
    else if (e.key === "ArrowRight") move(1); else if (e.key === "ArrowLeft") move(-1); else return;
    e.preventDefault();
  });
  function cell(v) { v = v == null ? "" : String(v); return /[",\\r\\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }
  document.getElementById("export").addEventListener("click", function () {
    var lines = [HEADER];
    items.forEach(function (it) {
      var s = state[it.id] || {};
      lines.push(COLS.map(function (c) { return cell(c === "judgement" ? (s.j || "") : c === "notes" ? (s.n || "") : it[c]); }).join(","));
    });
    var blob = new Blob([lines.join("\\n") + "\\n"], { type: "text/csv" });
    var a = el("a", { href: URL.createObjectURL(blob), download: ${JSON.stringify(exportName)} });
    document.body.appendChild(a); a.click(); a.remove();
  });
  render();
})();
</script>
</body>
</html>
`;
}
