/**
 * #1118 decision 5: the offline validation page. Data is embedded safely,
 * the inline script parses, and its CSV export uses analyse's columns.
 */
import { describe, expect, it } from "vitest";
import { VALIDATION_COLUMNS, readJudgements, toCsv } from "./analyse";
import { recordsFromRows, validationHtml } from "./validation-page";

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
