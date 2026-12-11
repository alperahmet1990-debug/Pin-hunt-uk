/**
 * #1118 decision 5: the offline validation page. Data is embedded safely,
 * the inline script parses, and its CSV export uses analyse's columns.
 */
import { describe, expect, it } from "vitest";
import { VALIDATION_COLUMNS, readJudgements, toCsv } from "./analyse";
import { recordsFromRows, sourceBadge, validationHtml } from "./validation-page";

const row = (id: string, title: string) =>
  VALIDATION_COLUMNS.map(c => (c === "id" ? id : c === "listing_title" ? title : c === "decision" ? "rejected" : c === "listing_url" ? "https://www.ebay.com/itm/1" : ""));

describe("validation.html", () => {
  const evil = `</script><img src=x onerror="alert(1)">`;
  const records = recordsFromRows([[...VALIDATION_COLUMNS], row("PHUK-1|a", evil), row("PHUK-2|b", "Hatbox Ghost")]);
  const html = validationHtml(records, { generatedAt: "2026-12-11T12:00:00.000Z" });

  it("embeds the data as JSON that cannot close the script element", () => {
    expect(html.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(html).not.toContain(evil);
    const json = html.match(/<script id="data" type="application\/json">([\s\S]*?)<\/script>/)![1];
    expect(JSON.parse(json)).toEqual(records);
  });

  it("is self-contained: a CSP allowing only https images, no external scripts or styles", () => {
    expect(html).toMatch(/Content-Security-Policy" content="default-src 'none'; img-src https: data:/);
    expect(html).not.toMatch(/<script[^>]+src=/);
    expect(html).not.toMatch(/<link[^>]+stylesheet/);
  });

  it("has a script that parses, keyboard shortcuts, autosave and the CSV export", () => {
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
    expect(scripts).toHaveLength(1);
    expect(() => new Function(scripts[0])).not.toThrow();
    expect(scripts[0]).toContain("localStorage");
    expect(scripts[0]).toContain("validation-results.csv");
    expect(html).toContain('aria-keyshortcuts="1"');
    expect(html).toContain(JSON.stringify(toCsv([[...VALIDATION_COLUMNS]]).trim()));
  });

  it("an exported sheet is what analyse reads", () => {
    const exported = toCsv([[...VALIDATION_COLUMNS], ...records.map(r => VALIDATION_COLUMNS.map(c => (c === "judgement" ? "correct" : r[c])))]);
    expect(readJudgements(exported).get("PHUK-1|a")).toBe("correct");
  });
});

describe("validation.html, mixed (sold + active on one page)", () => {
  const head = [...VALIDATION_COLUMNS, "listing_kind"];
  const mrow = (id: string, kind: string, url: string, market = "UK") =>
    head.map(c => (c === "id" ? id : c === "listing_kind" ? kind : c === "listing_url" ? url : c === "market" ? market : c === "decision" ? "accepted" : ""));
  const records = recordsFromRows([
    head,
    mrow("sold:PHUK-1|1", "sold", "https://www.ebay.com/itm/1", "US"),
    mrow("active:PHUK-1|2", "active", "https://www.vinted.co.uk/items/2"),
    mrow("active:PHUK-2|3", "active", "https://www.vinted.fr/items/3", "FR"),
  ]);
  const html = validationHtml(records, { generatedAt: "2026-12-11T12:00:00.000Z", listingKind: "mixed" });
  const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1])[0];

  it("keeps listing_kind on the records and badges each item by market and kind", () => {
    expect(records.map(r => r.listing_kind)).toEqual(["sold", "active", "active"]);
    expect(records.map(sourceBadge)).toEqual(["eBay sold", "Vinted UK listing", "Vinted FR listing"]);
    const badges = html.match(/<script id="badges" type="application\/json">([\s\S]*?)<\/script>/)![1];
    expect(JSON.parse(badges)).toEqual(["eBay sold", "Vinted UK listing", "Vinted FR listing"]);
  });

  it("switches heading and date label per item, with its own storage key and export", () => {
    expect(() => new Function(script)).not.toThrow();
    expect(script).toContain('"heading":"Live listing (asking price)"');
    expect(script).toContain('"date":"Seen"');
    expect(script).toContain('var MIXED = true');
    expect(script).toMatch(/var KEY = "valx-mixed:[0-9a-f]+"/);
    expect(script).toContain("combined-validation-results.csv");
    expect(html).toContain(JSON.stringify(toCsv([head]).trim()));
  });

  it("leaves the sold and active pages as they were", () => {
    const sold = validationHtml(records, { generatedAt: "2026-12-11T12:00:00.000Z" });
    const active = validationHtml(records, { generatedAt: "2026-12-11T12:00:00.000Z", listingKind: "active" });
    expect(sold).toMatch(/var KEY = "valx-1118:/);
    expect(active).toMatch(/var KEY = "valx-active:/);
    expect(sold).toContain('<h2 id="listh">Sold listing</h2><span class="badge" id="badge" hidden>');
    expect(active).toContain('<h2 id="listh">Live listing (asking price)</h2>');
    expect(sold).toContain('var MIXED = false');
    expect(sold).toContain('download: "validation-results.csv"');
    expect(sold).toContain(JSON.stringify(toCsv([[...VALIDATION_COLUMNS]]).trim()));
  });
});
