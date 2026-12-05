// Colour themes (#885): primary fills (`homeCoral`, `homeCoralDeep`) are dark
// in light mode and light in dark mode, and in Noir & Gold dark they are
// near-white. A label, icon or spinner on them must use `homeSurface` (the
// matching contrast colour in every theme), never white (`#fff`, `'white'`,
// `rgba(255,255,255,…)`, a constant holding one) or the always-light
// `homeHeroText` / `homeHeroMuted` / `homeHeroSubtitle`, or it turns into
// white on white.
//
// A source scan. An element counts as a primary fill when its style sets
// `backgroundColor` to homeCoral / homeCoralDeep directly, through a local
// variable holding one (`const tone = … colors.homeCoral`), or through a
// StyleSheet entry that does. Everything inside that element, down to its
// matching closing tag (nested children included), must not set a colour to
// white, directly, through a variable or constant that holds white in any
// branch, or through a StyleSheet entry (single- or multi-line) whose `color`
// is white.
//
// Allowed: `cond ? colors.homeSurface : WHITE`, where white is the colour for
// the other, non-primary fill of the same condition (e.g. the board cover
// toggle over a dark photo scrim).
// Plain JS: reads source files, and the app tsconfig has no Node types.
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../..');
const DIRS = ['app', 'components'];
const MAX_ELEMENT_LINES = 80;

function sourceFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === '__tests__' ? [] : sourceFiles(full);
    return /\.tsx$/.test(e.name) ? [full] : [];
  });
}

const PRIMARY = String.raw`colors\.homeCoral(?:Deep)?\b`;
const WHITE_LITERAL = String.raw`'(?:#fff|#ffffff|white)'|"(?:#fff|#ffffff|white)"|rgba?\(\s*255\s*,\s*255\s*,\s*255\b`;
const HERO = String.raw`\bhomeHero(?:Text|Muted|Subtitle)\b`;
// A colour-valued prop or style key, other than fills, borders and shadows.
const COLOUR_KEY = String.raw`(?<![\w.])(?!(?:background|border\w*|shadow|underlay|overlay)Color\b)(?:\w*[Cc]olor|fg)\s*[:=]\s*`;
// A style object entry, allowing one level of nested braces (shadowOffset).
const STYLE_ENTRY = /^\s+(\w+):\s*\{((?:[^{}]|\{[^{}]*\})*)\}/gm;

function escape(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function analyse(src) {
  // Constants and variables that hold white or homeHero* (in any branch).
  const whiteConsts = [...src.matchAll(new RegExp(String.raw`(?:const|let)\s+(\w+)\s*=\s*[^;\n]*?(?:${WHITE_LITERAL}|${HERO})`, 'gi'))].map(m => m[1]);
  const white = new RegExp(
    [WHITE_LITERAL, HERO, ...whiteConsts.map(c => String.raw`\b${escape(c)}\b`)].join('|'),
    'i',
  );
  const fillVars = [...src.matchAll(new RegExp(String.raw`(?:const|let)\s+(\w+)\s*=\s*[^;\n]*${PRIMARY}(?!\s*\+)`, 'g'))].map(m => m[1]);
  const fillValue = [PRIMARY, ...fillVars.map(v => String.raw`\b${escape(v)}\b`)].join('|');
  const inlineFill = new RegExp(String.raw`backgroundColor:\s*[^,}\n]*?(?:${fillValue})(?!\s*\+)`);
  const colourIsWhite = new RegExp(String.raw`${COLOUR_KEY}\{?\s*[^,;\n]*?(?:${white.source})`, 'i');
  // White in the non-primary branch of `cond ? homeSurface : white` is fine.
  const allowed = new RegExp(String.raw`colors\.homeSurface\s*:\s*(?:${white.source})`, 'gi');

  const fillStyles = new Set();
  const whiteStyles = new Set();
  for (const m of src.matchAll(STYLE_ENTRY)) {
    if (new RegExp(String.raw`backgroundColor:\s*(?:${PRIMARY})(?!\s*\+)`).test(m[2])) fillStyles.add(m[1]);
    if (new RegExp(String.raw`(?:^|[\s{,])color:\s*(?:${white.source})`, 'i').test(m[2])) whiteStyles.add(m[1]);
  }
  return { inlineFill, fillStyles, whiteStyles, colourIsWhite, allowed };
}

// The JSX element whose opening tag contains line i: [tag, line], or null
// when line i is not inside an opening tag (e.g. a style factory entry).
function openingTag(lines, i) {
  for (let k = i; k >= Math.max(0, i - 15); k--) {
    const t = lines[k];
    const tags = [...t.matchAll(/<([A-Z][\w.]*)\b/g)];
    if (tags.length) return [tags[tags.length - 1][1], k];
    if (k < i && /^\s*\w+:\s*\{\s*$/.test(t)) return null; // a style entry, not JSX
    if (k < i && /(?<!=)>\s*$/.test(t)) return null; // passed the end of another tag
  }
  return null;
}

function whiteLabelsOnPrimary(file) {
  const src = fs.readFileSync(file, 'utf8');
  const lines = src.split('\n');
  const { inlineFill, fillStyles, whiteStyles, colourIsWhite, allowed } = analyse(src);
  const hits = new Set();
  const checked = new Set();

  lines.forEach((line, i) => {
    const viaFillSheet = [...line.matchAll(/styles\.(\w+)/g)].some(m => fillStyles.has(m[1]));
    if (!inlineFill.test(line) && !viaFillSheet) return;
    const open = openingTag(lines, i);
    if (!open) return;
    const [tag, start] = open;
    if (checked.has(start)) return;
    checked.add(start);

    // End of the opening tag: self-closing elements have no children to label.
    let tagEnd = i;
    while (tagEnd < lines.length && !/(?<!=)>\s*$/.test(lines[tagEnd])) tagEnd++;
    if (/\/>\s*$/.test(lines[tagEnd] ?? '')) return;

    const opens = new RegExp(String.raw`<${escape(tag)}(?=[\s>/]|$)`, 'g');
    const selfCloses = new RegExp(String.raw`<${escape(tag)}\b[^<>]*\/>`, 'g');
    const closes = new RegExp(String.raw`</${escape(tag)}>`, 'g');
    let depth = 0;
    for (let j = start; j < Math.min(lines.length, start + MAX_ELEMENT_LINES); j++) {
      const t = lines[j];
      if (j >= i) {
        const scrubbed = t.replace(allowed, 'colors.homeSurface : ALLOWED');
        const viaWhiteSheet = [...t.matchAll(/styles\.(\w+)/g)].some(m => whiteStyles.has(m[1])) && !/\{\s*color:/.test(t);
        if (colourIsWhite.test(scrubbed) || viaWhiteSheet) hits.add(`${path.relative(ROOT, file)}:${j + 1}: ${t.trim()}`);
      }
      depth += (t.match(opens) || []).length - (t.match(selfCloses) || []).length - (t.match(closes) || []).length;
      if (j >= tagEnd && depth <= 0) break;
    }
  });
  return [...hits];
}

describe('labels on primary fills follow the colour theme (#885)', () => {
  it('no label, icon or spinner on homeCoral / homeCoralDeep is white or homeHero*', () => {
    const hits = DIRS.flatMap(d => sourceFiles(path.join(ROOT, d))).flatMap(f => whiteLabelsOnPrimary(f));
    expect(hits).toEqual([]);
  });

  function scan(source) {
    const tmp = path.join(require('node:os').tmpdir(), `primaryLabels-${process.pid}-${Math.random().toString(36).slice(2)}.tsx`);
    fs.writeFileSync(tmp, source.join('\n'));
    try {
      return whiteLabelsOnPrimary(tmp).map(h => h.replace(/^.*?:(\d+): /, '$1: '));
    } finally {
      fs.unlinkSync(tmp);
    }
  }

  it('catches white set directly or through a single-line StyleSheet entry', () => {
    expect(scan([
      '<TouchableOpacity style={[styles.btn, { backgroundColor: colors.homeCoral }]}>',
      '  <Feather name="plus" color="#fff" />',
      '  <Text style={styles.label}>Go</Text>',
      '</TouchableOpacity>',
      "const styles = StyleSheet.create({",
      "  label: { color: '#fff', fontSize: 14 },",
      '});',
    ])).toEqual(['2: <Feather name="plus" color="#fff" />', '3: <Text style={styles.label}>Go</Text>']);
  });

  it('catches a fill set through a local variable', () => {
    expect(scan([
      'const tone = destructive ? colors.destructive : colors.homeCoral;',
      'const onTone = destructive ? colors.destructiveForeground : colors.homeHeroText;',
      '<Pressable style={[styles.bar, { backgroundColor: tone }]}>',
      '  <Text style={{ color: colors.homeHeroText }}>Confirm</Text>',
      '  <Feather name="check" color={onTone} />',
      '</Pressable>',
    ])).toEqual(['4: <Text style={{ color: colors.homeHeroText }}>Confirm</Text>', '5: <Feather name="check" color={onTone} />']);
  });

  it("catches 'white', rgba white and a constant holding white", () => {
    expect(scan([
      "const ON_PRIMARY = '#FFFFFF';",
      '<View style={{ backgroundColor: colors.homeCoralDeep }}>',
      "  <Text style={{ color: 'white' }}>A</Text>",
      '  <Text style={{ color: "rgba(255, 255, 255, 0.8)" }}>B</Text>',
      '  <Feather name="x" color={ON_PRIMARY} />',
      '</View>',
    ])).toEqual([
      "3: <Text style={{ color: 'white' }}>A</Text>",
      '4: <Text style={{ color: "rgba(255, 255, 255, 0.8)" }}>B</Text>',
      '5: <Feather name="x" color={ON_PRIMARY} />',
    ]);
  });

  it('catches a multi-line StyleSheet entry and a fill from a StyleSheet entry', () => {
    expect(scan([
      '<TouchableOpacity style={[styles.button, busy && styles.dim]}>',
      '  <Text style={styles.buttonText}>Save</Text>',
      '</TouchableOpacity>',
      'const styles = StyleSheet.create({',
      '  button: {',
      '    height: 50,',
      '    backgroundColor: colors.homeCoral,',
      '    shadowOffset: { width: 0, height: 5 },',
      '  },',
      '  buttonText: {',
      '    fontSize: 16,',
      "    color: '#fff',",
      '  },',
      '});',
    ])).toEqual(['2: <Text style={styles.buttonText}>Save</Text>']);
  });

  it('follows nested children to the matching closing tag', () => {
    expect(scan([
      '<View style={{ backgroundColor: colors.homeCoral }}>',
      '  <View style={styles.row}>',
      '    <Feather name="star" color={colors.homeSurface} />',
      '  </View>',
      '  <Text style={{ color: "#fff" }}>Late label</Text>',
      '</View>',
      '<Text style={{ color: "#fff" }}>Outside, on the page</Text>',
    ])).toEqual(['5: <Text style={{ color: "#fff" }}>Late label</Text>']);
  });

  it('allows self-closing fills, tinted fills, white borders and white for the other branch', () => {
    expect(scan([
      '<View style={[styles.bar, { backgroundColor: colors.homeCoral }]} />',
      '<ActivityIndicator color="#fff" />',
      "<View style={{ backgroundColor: colors.homeCoral + '14' }}>",
      '  <Text style={{ color: "#fff" }}>On a pale wash</Text>',
      '</View>',
      "<View style={{ backgroundColor: colors.homeCoral, borderColor: '#fff' }}>",
      '  <Text style={{ color: colors.homeSurface }}>Ok</Text>',
      '</View>',
      "const SCRIM_ICON = '#fff';",
      "<Pressable style={{ backgroundColor: isCover ? colors.homeCoral : 'rgba(0,0,0,0.55)' }}>",
      '  <Feather name="image" color={isCover ? colors.homeSurface : SCRIM_ICON} />',
      '</Pressable>',
    ])).toEqual([]);
  });
});
