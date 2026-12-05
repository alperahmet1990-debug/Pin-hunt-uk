/**
 * Static checks for values React Compiler can't see change.
 *
 * The app builds with React Compiler (app.json experiments.reactCompiler);
 * jest doesn't run it. The compiler caches what a component computes until
 * that component's own inputs (props, state, hook results) change. A value
 * read from somewhere else during render is cached with the old result:
 *
 *   1. module-state: a component or hook reads a module-level variable that
 *      is reassigned. This broke the UK £ / US $ switch (usePriceCurrency).
 *      Fix: read it through useSyncExternalStore.
 *   2. market: formatDate / formatDayMonth / localeFor without a market fall
 *      back to the home market held in utils/format. A date formatted that
 *      way keeps the old format after the home market changes. Fix: pass the
 *      market from useFormatMarket(). Only the hooks below may read
 *      formatMarket() directly.
 *   3. clock: Date.now() or new Date() read during render, directly or through
 *      a helper in the same file. "5m ago" then stays "5m ago" until the data
 *      changes. Fix: take the time from useNow() and pass it in.
 *
 * Code inside .map / .filter / ... callbacks runs during render, so it counts
 * as the component's own. Event handlers, effects and other callbacks don't.
 *
 * Reads inside useState(...) / useRef(...) / useReducer(...) arguments are
 * fine: React uses them on mount only.
 *
 * A line can opt out with a comment containing "compiler-safe:" and a reason,
 * on the line itself or the line above.
 */
const fs = require('node:fs');
const path = require('node:path');
const { parseSync, traverse } = require('@babel/core');

const SOURCE_DIRS = ['app', 'components', 'hooks', 'context', 'lib', 'utils'];
const FORMAT_MODULE = /(^@\/utils\/format$|(^|\/)utils\/format$|^\.\/format$)/;
/** Formatter -> index of the argument that carries the market. */
const MARKET_ARG = { formatDate: 2, formatDayMonth: 1, localeFor: 0 };
const FORMAT_MARKET_READERS = new Set(['hooks/useFormatMarket.ts', 'hooks/usePriceCurrency.ts']);

function listSources(root) {
  const out = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '__tests__' || entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(ts|tsx|js|jsx)$/.test(entry.name) && !/\.(test|spec)\./.test(entry.name) && !entry.name.endsWith('.d.ts')) out.push(full);
    }
  };
  for (const d of SOURCE_DIRS) if (fs.existsSync(path.join(root, d))) walk(path.join(root, d));
  return out.sort();
}

const INITIAL_VALUE_HOOKS = new Set(['useState', 'useRef', 'useReducer']);

/** Inside useState(x) / useRef(x): React reads x on mount only, before anything is cached. */
function isInitialValue(refPath, fn) {
  for (let p = refPath.parentPath; p && p !== fn; p = p.parentPath) {
    if (p.isCallExpression()) {
      const c = p.node.callee;
      const name = c.type === 'Identifier' ? c.name : c.type === 'MemberExpression' && c.property.type === 'Identifier' ? c.property.name : null;
      if (INITIAL_VALUE_HOOKS.has(name)) return true;
    }
  }
  return false;
}

const ARRAY_METHODS = new Set(['map', 'filter', 'reduce', 'reduceRight', 'flatMap', 'find', 'findIndex', 'some', 'every', 'forEach', 'sort', 'toSorted']);

/** The function whose render this code runs in: skips .map(...) style callbacks, which run there too. */
function renderOwner(p) {
  let fn = p.getFunctionParent();
  while (fn) {
    const parent = fn.parentPath;
    const isArrayCallback = parent && parent.isCallExpression() && parent.node.arguments.includes(fn.node)
      && parent.node.callee.type === 'MemberExpression' && parent.node.callee.property.type === 'Identifier'
      && ARRAY_METHODS.has(parent.node.callee.property.name);
    if (!isArrayCallback) return fn;
    fn = parent.getFunctionParent();
  }
  return null;
}

/** Date.now() or new Date() with no arguments. */
function isClockRead(node) {
  if (node.type === 'NewExpression') return node.callee.type === 'Identifier' && node.callee.name === 'Date' && node.arguments.length === 0;
  if (node.type !== 'CallExpression') return false;
  const c = node.callee;
  return c.type === 'MemberExpression' && c.object.type === 'Identifier' && c.object.name === 'Date' && c.property.type === 'Identifier' && c.property.name === 'now';
}

const isComponentOrHookName = (name) => typeof name === 'string' && /^(use[A-Z0-9]|[A-Z])/.test(name);

/** The name a function is known by: its own, or the variable it's assigned to. */
function functionName(fnPath) {
  const node = fnPath.node;
  if (node.id && node.id.name) return node.id.name;
  const parent = fnPath.parentPath;
  if (parent && parent.isVariableDeclarator() && parent.node.id.type === 'Identifier') return parent.node.id.name;
  // React.memo(function X() {}), forwardRef((props, ref) => ...) assigned to a capitalised name
  const wrapper = parent && parent.isCallExpression() && parent.node.callee;
  const wrapperName = wrapper && (wrapper.type === 'Identifier' ? wrapper.name : wrapper.type === 'MemberExpression' && wrapper.property.type === 'Identifier' ? wrapper.property.name : null);
  if (wrapperName === 'memo' || wrapperName === 'forwardRef') {
    const decl = parent.parentPath;
    if (decl && decl.isVariableDeclarator() && decl.node.id.type === 'Identifier') return decl.node.id.name;
  }
  return null;
}

function hasMarketArg(name, args) {
  const index = MARKET_ARG[name];
  const arg = args[index];
  if (!arg) return false;
  if (name !== 'formatDate') return arg.type !== 'Identifier' || arg.name !== 'undefined';
  if (arg.type !== 'ObjectExpression') return true; // an options variable: trust it
  return arg.properties.some(p => p.type === 'SpreadElement' || (p.key && (p.key.name === 'market' || p.key.value === 'market')));
}

function checkSource(code, relFile, clockExports = {}) {
  const ast = parseSync(code, {
    filename: relFile,
    babelrc: false,
    configFile: false,
    sourceType: 'module',
    parserOpts: { plugins: ['jsx', 'typescript'] },
  });
  const lines = code.split('\n');
  const optedOut = (line) => [lines[line - 1], lines[line - 2]].some(l => l && l.includes('compiler-safe:'));
  const problems = [];
  const report = (rule, node, message) => {
    const line = node.loc ? node.loc.start.line : 0;
    if (!optedOut(line)) problems.push({ rule, file: relFile, line, message });
  };

  const formatImports = new Map(); // local name -> imported name
  const importedClockHelpers = new Set();
  traverse(ast, {
    ImportDeclaration(p) {
      const exported = clockExports[resolveImport(relFile, p.node.source.value)];
      if (exported) {
        for (const s of p.node.specifiers) {
          if (s.type === 'ImportSpecifier' && exported.has(s.imported.name || s.imported.value)) importedClockHelpers.add(s.local.name);
        }
      }
      if (!FORMAT_MODULE.test(p.node.source.value)) return;
      for (const s of p.node.specifiers) {
        if (s.type === 'ImportSpecifier') formatImports.set(s.local.name, s.imported.name || s.imported.value);
      }
    },
  });

  // Module-level helpers that read the clock themselves (one level, same file).
  const clockHelpers = new Set(importedClockHelpers);
  const ownClockHelpers = new Set();
  const onClockRead = (p) => {
    if (!isClockRead(p.node)) return;
    const owner = renderOwner(p);
    if (!owner) return;
    const name = functionName(owner);
    const topLevel = owner.parentPath.isProgram() || owner.parentPath.parentPath?.parentPath?.isProgram()
      || owner.parentPath.isExportNamedDeclaration();
    if (name && !isComponentOrHookName(name) && topLevel) { clockHelpers.add(name); ownClockHelpers.add(name); }
  };
  traverse(ast, { CallExpression: onClockRead, NewExpression: onClockRead });

  const inRender = (p) => {
    const fn = renderOwner(p);
    const name = fn && functionName(fn);
    return isComponentOrHookName(name) && !isInitialValue(p, fn) ? name : null;
  };
  const checkClock = (p) => {
    let what = null;
    if (isClockRead(p.node)) what = p.node.type === 'NewExpression' ? 'new Date()' : 'Date.now()';
    else if (p.node.type === 'CallExpression' && p.node.callee.type === 'Identifier' && clockHelpers.has(p.node.callee.name)
      && p.scope.getBinding(p.node.callee.name)?.kind !== 'param') what = `${p.node.callee.name}(), which reads the clock,`;
    if (!what) return;
    const owner = inRender(p);
    if (owner) report('clock', p.node, `${owner} calls ${what} during render. React Compiler caches the result; take the time from useNow() and pass it in.`);
  };

  traverse(ast, {
    NewExpression: checkClock,
    Program(programPath) {
      // Rule 1: module-level variables that are reassigned, read in a component or hook body.
      for (const [name, binding] of Object.entries(programPath.scope.bindings)) {
        if (binding.kind !== 'let' && binding.kind !== 'var') continue;
        if (binding.constantViolations.length === 0) continue;
        for (const ref of binding.referencePaths) {
          const fn = renderOwner(ref);
          if (!fn) continue;
          const fnName = functionName(fn);
          if (!isComponentOrHookName(fnName)) continue;
          if (isInitialValue(ref, fn)) continue;
          report('module-state', ref.node, `${fnName} reads module variable "${name}" during render. React Compiler caches it; read it through useSyncExternalStore.`);
        }
      }
    },
    CallExpression(p) {
      checkClock(p);
      const callee = p.node.callee;
      if (callee.type !== 'Identifier') return;
      const imported = formatImports.get(callee.name);
      if (!imported) return;
      const binding = p.scope.getBinding(callee.name);
      if (!binding || binding.kind !== 'module') return;
      if (imported === 'formatMarket') {
        if (!FORMAT_MARKET_READERS.has(relFile)) report('market', p.node, 'formatMarket() is hidden state for React Compiler. Use useFormatMarket() in components and hooks.');
        return;
      }
      if (imported in MARKET_ARG && !hasMarketArg(imported, p.node.arguments)) {
        report('market', p.node, `${imported}() needs the market (from useFormatMarket()), or the formatted text keeps the old format after a home-market change.`);
      }
    },
  });
  problems.clockHelpers = ownClockHelpers;
  return problems;
}

/** '@/utils/events' or './events' from utils/x.ts -> 'utils/events' (no extension). */
function resolveImport(fromFile, source) {
  if (source.startsWith('@/')) return source.slice(2).replace(/\.(tsx?|jsx?)$/, '');
  if (!source.startsWith('.')) return null;
  return path.posix.join(path.posix.dirname(fromFile), source).replace(/\.(tsx?|jsx?)$/, '');
}

function checkApp(root) {
  const files = listSources(root).map(file => {
    const rel = path.relative(root, file).split(path.sep).join('/');
    return { rel, code: fs.readFileSync(file, 'utf8') };
  }).filter(f => f.rel !== 'utils/format.ts');
  // First pass: which modules export helpers that read the clock.
  const clockExports = {};
  for (const f of files) {
    const helpers = checkSource(f.code, f.rel).clockHelpers;
    if (helpers.size) clockExports[f.rel.replace(/\.(tsx?|jsx?)$/, '').replace(/\/index$/, '')] = helpers;
  }
  const problems = [];
  for (const f of files) problems.push(...checkSource(f.code, f.rel, clockExports));
  return problems;
}

const describeProblem = (p) => `${p.file}:${p.line} [${p.rule}] ${p.message}`;

module.exports = { checkApp, checkSource, describeProblem, listSources };

if (require.main === module) {
  const problems = checkApp(path.join(__dirname, '..', '..'));
  for (const p of problems) console.log(describeProblem(p));
  console.log(problems.length ? `\n${problems.length} problem(s).` : 'No React Compiler hidden-state problems.');
  process.exitCode = problems.length ? 1 : 0;
}
