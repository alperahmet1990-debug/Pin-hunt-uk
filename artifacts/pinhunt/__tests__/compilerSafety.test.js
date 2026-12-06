const path = require('node:path');
const React = require('react');
const { Text } = require('react-native');
const { act, render } = require('@testing-library/react-native');
const { transformSync } = require('@babel/core');
const format = require('@/utils/format');
const formatMarketHook = require('@/hooks/useFormatMarket');
const nowHook = require('@/hooks/useNow');
const { checkApp, checkSource, describeProblem } = require('../scripts/lib/compilerSafety');

// The app builds with React Compiler; jest doesn't. Values the compiler can't
// see change get cached with their first result: this broke the UK £ / US $
// switch while every unit test passed. scripts/lib/compilerSafety.js finds
// the two ways it happens here. Run it by hand with:
//   node scripts/lib/compilerSafety.js

describe('the app', () => {
  it('has no React Compiler hidden-state problems', () => {
    const problems = checkApp(path.join(__dirname, '..')).map(describeProblem);
    expect(problems).toEqual([]);
  });
});

describe('the check', () => {
  const rules = (code, file = 'components/X.tsx') => checkSource(code, file).map(p => `${p.rule}:${p.line}`);

  it('flags a hook reading a reassigned module variable during render (the usePriceCurrency bug)', () => {
    const code = [
      'let peek = null;',
      'export function setPeek(c) { peek = c; }',
      'export function usePriceCurrency() {',
      '  const [, force] = useState(0);',
      '  return peek ?? "GBP";',
      '}',
    ].join('\n');
    expect(rules(code)).toEqual(['module-state:5']);
  });

  it('allows module variables in callbacks, effects, initial state, constants and non-components', () => {
    const code = [
      'let cache = null;',
      'const LIMIT = 5;',
      'export function prime(v) { cache = v; }',
      'function helper() { return cache; }',
      'export function useThing() {',
      '  const [v] = useState(cache);',
      '  const r = useRef(cache ?? LIMIT);',
      '  useEffect(() => { if (cache) prime(null); }, []);',
      '  return () => cache;',
      '}',
    ].join('\n');
    expect(rules(code)).toEqual([]);
  });

  it('flags date and number formatting without the market', () => {
    const code = [
      "import { formatDate, formatDayMonth, localeFor, formatMarket } from '@/utils/format';",
      'export function Row({ iso }) {',
      "  const a = formatDate(iso, 'medium');",
      '  const b = formatDayMonth(iso);',
      '  const c = (1234).toLocaleString(localeFor());',
      '  const d = formatMarket();',
      "  const e = formatDate(iso, 'time', { timeZone: 'Europe/London' });",
      '  return null;',
      '}',
    ].join('\n');
    expect(rules(code)).toEqual(['market:3', 'market:4', 'market:5', 'market:6', 'market:7']);
  });

  it('passes them with the market, and honours a reasoned opt-out', () => {
    const code = [
      "import { formatDate as fd, formatDayMonth, localeFor } from '@/utils/format';",
      "import { useFormatMarket } from '@/hooks/useFormatMarket';",
      'export function Row({ iso }) {',
      '  const market = useFormatMarket();',
      "  const a = fd(iso, 'medium', { market });",
      '  const b = formatDayMonth(iso, market);',
      '  const c = (1234).toLocaleString(localeFor(market));',
      '  // compiler-safe: shown once on a screen that closes when the market changes',
      "  const d = fd(iso, 'medium');",
      '  return null;',
      '}',
    ].join('\n');
    expect(rules(code)).toEqual([]);
  });

  it('flags the clock read during render, directly, through a helper, or inside .map', () => {
    const code = [
      'function ago(iso) { return Date.now() - new Date(iso).getTime(); }',
      'export function Row({ iso, items }) {',
      '  const a = Date.now();',
      '  const b = new Date();',
      '  const c = ago(iso);',
      '  const d = items.map(i => ago(i));',
      '  return null;',
      '}',
    ].join('\n');
    expect(rules(code)).toEqual(['clock:3', 'clock:4', 'clock:5', 'clock:6']);
  });

  it('allows the clock in handlers, effects, first values and module constants, and dated parsing', () => {
    const code = [
      'const YEARS = Array.from({ length: 3 }, (_, i) => new Date().getFullYear() - i);',
      'function ago(iso, now) { return now - new Date(iso).getTime(); }',
      'export function Row({ iso }) {',
      '  const now = useNow();',
      '  const [opened] = useState(Date.now());',
      '  useEffect(() => { console.log(Date.now()); }, []);',
      '  const onPress = () => ago(iso, Date.now());',
      '  return ago(iso, now) + new Date(iso).getTime();',
      '}',
    ].join('\n');
    expect(rules(code)).toEqual([]);
  });

  it('follows clock helpers imported from another file', () => {
    const code = "import { timeAgo } from '@/utils/events';\nexport function Card({ iso }) { return timeAgo(iso); }";
    expect(checkSource(code, 'components/Card.tsx', { 'utils/events': new Set(['timeAgo']) }).map(p => p.rule)).toEqual(['clock']);
    expect(rules(code)).toEqual([]);
  });

  it('only the listed hooks may read formatMarket()', () => {
    const code = "import { formatMarket } from '@/utils/format';\nexport const read = () => formatMarket();";
    expect(rules(code, 'hooks/useFormatMarket.ts')).toEqual([]);
    expect(rules(code, 'components/Other.tsx')).toEqual(['market:2']);
  });
});

describe('under React Compiler', () => {
  // Compile a small component the way the app build does, then change the
  // home market while it is on screen.
  function compiled(body) {
    const source = [
      "import React from 'react';",
      "import { Text } from 'react-native';",
      "import { formatDate } from '@/utils/format';",
      "import { useFormatMarket } from '@/hooks/useFormatMarket';",
      "import { useNow } from '@/hooks/useNow';",
      body,
    ].join('\n');
    const out = transformSync(source, {
      filename: 'Fixture.tsx',
      babelrc: false,
      configFile: false,
      plugins: [['babel-plugin-react-compiler', {}], '@babel/plugin-transform-modules-commonjs'],
    });
    expect(out.code).toMatch(/\$\[\d+\]/); // the compiler did run: memo cache slots
    const mod = { exports: {} };
    const modules = { react: React, 'react-native': { Text }, '@/utils/format': format, '@/hooks/useFormatMarket': formatMarketHook, '@/hooks/useNow': nowHook };
    // eslint-disable-next-line no-new-func
    new Function('require', 'module', 'exports', out.code)((id) => modules[id] ?? require(id), mod, mod.exports);
    return mod.exports.Fixture;
  }

  const ISO = '2026-11-08T12:00:00';

  beforeEach(() => format.setFormatMarket('UK'));
  afterEach(() => format.setFormatMarket('UK'));

  it('without the market, a formatted date stays in the old format (why the check exists)', async () => {
    const Fixture = compiled(`export function Fixture({ iso }) {
      const market = useFormatMarket();
      return React.createElement(Text, { testID: 'd', accessibilityHint: market }, formatDate(iso, 'medium'));
    }`);
    const screen = await render(<Fixture iso={ISO} />);
    expect(screen.getByTestId('d').props.children).toBe('8 Nov 2026');
    await act(async () => format.setFormatMarket('US'));
    expect(screen.getByTestId('d').props.accessibilityHint).toBe('US'); // it did re-render
    expect(screen.getByTestId('d').props.children).toBe('8 Nov 2026'); // but kept the cached date
  });

  it('with the market, the date follows a home-market change on screen', async () => {
    const Fixture = compiled(`export function Fixture({ iso }) {
      const market = useFormatMarket();
      return React.createElement(Text, { testID: 'd' }, formatDate(iso, 'medium', { market }));
    }`);
    const screen = await render(<Fixture iso={ISO} />);
    expect(screen.getByTestId('d').props.children).toBe('8 Nov 2026');
    await act(async () => format.setFormatMarket('US'));
    expect(screen.getByTestId('d').props.children).toBe('Nov 8, 2026');
  });

  describe('relative times', () => {
    const label = (iso, now) => {
      const min = Math.floor((now - new Date(iso).getTime()) / 60000);
      return min < 1 ? 'just now' : `${min}m ago`;
    };
    beforeEach(() => {
      jest.useFakeTimers();
      jest.setSystemTime(new Date('2026-12-05T12:00:10Z'));
    });
    afterEach(() => jest.useRealTimers());

    it('without useNow, "just now" stays "just now" (why the check exists)', async () => {
      const Fixture = compiled(`export function Fixture({ iso, label, tick }) {
        React.useState(0); // a hook, so the compiler treats this as a component
        return React.createElement(Text, { testID: 't', accessibilityHint: String(tick) }, label(iso, Date.now()));
      }`);
      const iso = '2026-12-05T12:00:00Z';
      const screen = await render(<Fixture iso={iso} label={label} tick={0} />);
      expect(screen.getByTestId('t').props.children).toBe('just now');
      await act(async () => { jest.advanceTimersByTime(5 * 60_000); });
      await screen.rerender(<Fixture iso={iso} label={label} tick={1} />);
      expect(screen.getByTestId('t').props.accessibilityHint).toBe('1'); // it did re-render
      expect(screen.getByTestId('t').props.children).toBe('just now'); // but kept the cached label
    });

    it('with useNow, the label moves on while the screen is open', async () => {
      const Fixture = compiled(`export function Fixture({ iso, label }) {
        const now = useNow();
        return React.createElement(Text, { testID: 't' }, label(iso, now));
      }`);
      const screen = await render(<Fixture iso="2026-12-05T12:00:00Z" label={label} />);
      expect(screen.getByTestId('t').props.children).toBe('just now');
      await act(async () => { jest.advanceTimersByTime(5 * 60_000); });
      expect(screen.getByTestId('t').props.children).toBe('5m ago');
      expect(nowHook.isNowTickingForTests()).toBe(true);
      await screen.unmount();
      expect(nowHook.isNowTickingForTests()).toBe(false); // the shared timer stops with its last reader
    });
  });
});
