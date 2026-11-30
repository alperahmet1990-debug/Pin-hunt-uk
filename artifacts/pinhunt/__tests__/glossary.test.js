// Plain JS (not TS): it reads source files from disk, and the app tsconfig has no Node types.
const { readFileSync, readdirSync, statSync } = require('node:fs');
const path = require('node:path');

// Retired user-facing labels from the collecting glossary (docs/design/glossary.md, #108).
// Patterns match string literals and JSX text, not code comments.
const RETIRED = [
  ['"Trade" as a filter or post-type label (use "For Trade")', /label:\s*'Trade'/],
  ['"Traders" as a tab label (use "For Trade")', /label:\s*'Traders'/],
  ['"On Your ISO" (use "On your ISO")', /['"`>]\s*On Your ISO/],
  ['"In your ISO" (use "On your ISO")', /['"`>]\s*In your ISO/],
  ['"In Collection" (use "Owned" / "You own N")', /['"`>]\s*In Collection\b/],
  ['"For trade" as a badge label (use "For Trade")', /label:\s*'For trade'/],
  ['"Light Mode" (use "Light Side", #224)', /['"`>]\s*Light Mode\b/],
  ['"Dark Mode" (use "Dark Side", #224)', /['"`>]\s*Dark Mode\b/],
  ['"Scan" as the scan tab label (use "Find", UXR-DEC-6, #737)', /title:\s*'Scan'|Label>\s*Scan\s*</],
  ['"Manually Search" / "Search by name instead" (use "Search by name", #737)', /['"`>]\s*(Manually Search|Search by name instead)\b/],
  ['"What\'s Happening" (use "Events", #737)', /['"`>]\s*What(’|')s Happening\b/],
  ['"In Search Of" as a badge label (use "ISO", #737)', /:\s*'In Search Of'/],
  ['"Chat" as the feed chip (use "Discussion", #737)', /label:\s*'Chat'/],
  ['"My Pin Submissions" / "Submission updates" (use "My submissions", #737)', /['"`>]\s*(My Pin Submissions|Submission updates)\b/],
  ['"Add a New Pin" (use "Submit a new pin", #737)', /['"`>]\s*Add a New Pin\b/],
  ['"Pin Catalogue" (use "Catalogue", #462)', /['"`>]\s*Pin Catalogue\b/],
  ['"Entire Catalogue" (use "Catalogue", #462)', /['"`>]\s*(Browse )?Entire Catalogue\b/i],
  ['a heart icon for the ISO action (use "bookmark", #462)', /key:\s*'iso',[^}]*icon:\s*'heart'/],
  ['"Not yet catalogued" for a missing value (use "No value yet", #461)', /['"`>]\s*Not yet catalogued/],
];

const ROOT = path.resolve(__dirname, '..');
function sourceFiles(dir) {
  return readdirSync(dir).flatMap(name => {
    const full = path.join(dir, name);
    if (name === '__tests__' || name === 'node_modules') return [];
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return /\.tsx?$/.test(name) ? [full] : [];
  });
}

describe('collecting glossary', () => {
  const files = ['app', 'components', 'hooks'].flatMap(d => sourceFiles(path.join(ROOT, d)));

  it('scans the app source', () => {
    expect(files.length).toBeGreaterThan(20);
  });

  it.each(RETIRED)('no %s', (_what, pattern) => {
    const hits = files.filter(f => pattern.test(readFileSync(f, 'utf8'))).map(f => path.relative(ROOT, f));
    expect(hits).toEqual([]);
  });
});
