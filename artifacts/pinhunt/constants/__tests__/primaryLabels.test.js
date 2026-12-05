// Colour themes (#885): primary fills (`homeCoral`, `homeCoralDeep`) are dark
// in light mode and light in dark mode, and in Noir & Gold dark they are
// near-white. A label, icon or spinner on them must use `homeSurface` (the
// matching contrast colour in every theme), never `#fff` or the always-light
// `homeHeroText` / `homeHeroMuted` / `homeHeroSubtitle`, or it turns into
// white on white.
//
// A source scan: for each element whose style fills it with homeCoral or
// homeCoralDeep, the lines up to its closing tag must not set a white-ish
// colour, directly or through a StyleSheet entry with `color: '#fff'`.
// Plain JS: reads source files, and the app tsconfig has no Node types.
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../..');
const DIRS = ['app', 'components'];

function sourceFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === '__tests__' ? [] : sourceFiles(full);
    return /\.tsx$/.test(e.name) ? [full] : [];
  });
}

const PRIMARY_FILL = /backgroundColor:[^,}\n]*colors\.homeCoral(?:Deep)?\b/;
// A tinted fill such as `colors.homeCoral + '14'` is a light wash, not a primary fill.
const TINTED_ONLY = /colors\.homeCoral(?:Deep)?\s*\+\s*'/;
const WHITE = /(?<!borderColor:\s*)(['"])#(?:fff|FFF|ffffff|FFFFFF)\1|\bhomeHero(?:Text|Muted|Subtitle)\b/;
const CLOSES = /<\/(?:TouchableOpacity|View|LinearGradient|Pressable)>/;
const LOOKAHEAD = 14;

function whiteLabelsOnPrimary(file) {
  const src = fs.readFileSync(file, 'utf8');
  const lines = src.split('\n');
  const whiteStyles = new Set(
    [...src.matchAll(/^\s+(\w+):\s*\{[^}\n]*\bcolor:\s*['"]#(?:fff|FFF|ffffff|FFFFFF)['"]/gm)].map(m => m[1]),
  );
  const hits = [];
  lines.forEach((line, i) => {
    if (!PRIMARY_FILL.test(line)) return;
    if (TINTED_ONLY.test(line) && !/\?\s*colors\.homeCoral/.test(line)) return;
    // A self-closing element (a decorative bar or dot) has no children to label.
    if (/\/>\s*$/.test(line)) return;
    for (let j = i; j < Math.min(lines.length, i + LOOKAHEAD); j++) {
      const t = lines[j];
      if (j > i && CLOSES.test(t)) break;
      const viaSheet = [...t.matchAll(/styles\.(\w+)/g)].some(m => whiteStyles.has(m[1])) && !/\{\s*color:/.test(t);
      if (WHITE.test(t) || viaSheet) hits.push(`${path.relative(ROOT, file)}:${j + 1}: ${t.trim()}`);
    }
  });
  return hits;
}

describe('labels on primary fills follow the colour theme (#885)', () => {
  it('no label, icon or spinner on homeCoral / homeCoralDeep is #fff or homeHero*', () => {
    const hits = DIRS.flatMap(d => sourceFiles(path.join(ROOT, d))).flatMap(whiteLabelsOnPrimary);
    expect(hits).toEqual([]);
  });

  it('the scan catches the patterns it is meant to', () => {
    const tmp = path.join(require('node:os').tmpdir(), `primaryLabels-${process.pid}.tsx`);
    fs.writeFileSync(tmp, [
      "<TouchableOpacity style={[styles.btn, { backgroundColor: colors.homeCoral }]}>",
      '  <Feather name="plus" color="#fff" />',
      '  <Text style={styles.label}>Go</Text>',
      '</TouchableOpacity>',
      "<View style={[styles.bar, { backgroundColor: colors.homeCoral }]} />",
      '<ActivityIndicator color="#fff" />',
      'const styles = StyleSheet.create({',
      "  label: { color: '#fff', fontSize: 14 },",
      '});',
    ].join('\n'));
    try {
      const hits = whiteLabelsOnPrimary(tmp);
      expect(hits).toHaveLength(2); // the icon and the sheet-styled label; not the spinner after the self-closing bar
    } finally {
      fs.unlinkSync(tmp);
    }
  });
});
