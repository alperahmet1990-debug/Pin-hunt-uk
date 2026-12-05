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

const isComponentOrHookName = (name) => typeof name === 'string' && /^(use[A-Z0-9]|[A-Z])/.test(name);

/** The name a function is known by: its own, or the variable it's assigned to. */
function functionName(fnPath) {
  const node = fnPath.node;
  if (node.id && node.id.name) return node.id.name;
  const parent = fnPath.parentPath;
  if (parent && parent.isVariableDeclarator() && parent.node.id.type === 'Identifier') return parent.node.id.name;
  // React.memo(function X() {}), forwardRef((props, ref) => ...) assigned to a capitalised name
  if (parent && parent.isCallExpression()) {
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

function checkSource(code, relFile) {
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
  traverse(ast, {
    ImportDeclaration(p) {
      if (!FORMAT_MODULE.test(p.node.source.value)) return;
      for (const s of p.node.specifiers) {
        if (s.type === 'ImportSpecifier') formatImports.set(s.local.name, s.imported.name || s.imported.value);
      }
    },
  });

  traverse(ast, {
    Program(programPath) {
      // Rule 1: module-level variables that are reassigned, read in a component or hook body.
      for (const [name, binding] of Object.entries(programPath.scope.bindings)) {
        if (binding.kind !== 'let' && binding.kind !== 'var') continue;
        if (binding.constantViolations.length === 0) continue;
        for (const ref of binding.referencePaths) {
          const fn = ref.getFunctionParent();
          if (!fn) continue;
          const fnName = functionName(fn);
          if (!isComponentOrHookName(fnName)) continue;
          if (isInitialValue(ref, fn)) continue;
          report('module-state', ref.node, `${fnName} reads module variable "${name}" during render. React Compiler caches it; read it through useSyncExternalStore.`);
        }
      }
    },
    CallExpression(p) {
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
  return problems;
}

function checkApp(root) {
  const problems = [];
  for (const file of listSources(root)) {
    const rel = path.relative(root, file).split(path.sep).join('/');
    if (rel === 'utils/format.ts') continue;
    problems.push(...checkSource(fs.readFileSync(file, 'utf8'), rel));
  }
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
