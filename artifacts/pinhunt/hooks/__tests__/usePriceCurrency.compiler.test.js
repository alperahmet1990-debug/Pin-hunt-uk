const fs = require('node:fs');
const path = require('node:path');
const React = require('react');
const { Text } = require('react-native');
const { act, render } = require('@testing-library/react-native');
const { transformSync } = require('@babel/core');
const format = require('@/utils/format');

// The app builds with React Compiler (app.json experiments.reactCompiler);
// jest doesn't. usePriceCurrency once read a module variable during render,
// which the compiler memoised, so the UK £ / US $ switch did nothing on
// device while every unit test passed. Compile the real hook with the
// compiler here and check that switching still re-renders.

function compiledHook() {
  const filename = path.join(__dirname, '..', 'usePriceCurrency.ts');
  const out = transformSync(fs.readFileSync(filename, 'utf8'), {
    filename,
    babelrc: false,
    configFile: false,
    plugins: [
      ['babel-plugin-react-compiler', {}],
      '@babel/plugin-transform-modules-commonjs',
    ],
    presets: ['@babel/preset-typescript'],
  });
  expect(out?.code).toMatch(/react\/compiler-runtime|_c\(/); // the compiler did run
  const mod = { exports: {} };
  const req = (id) => {
    if (id === '@/utils/format') return format;
    if (id === '@workspace/pin-repository') return {};
    return require(id);
  };
  // eslint-disable-next-line no-new-func
  new Function('require', 'module', 'exports', out.code)(req, mod, mod.exports);
  return mod.exports;
}

it('the currency switch re-renders under React Compiler', async () => {
  const hook = compiledHook();
  hook.resetPriceCurrencyForTests();
  function Shown() {
    const [currency, , home] = hook.usePriceCurrency();
    return <Text testID="shown">{`${currency}/${home}`}</Text>;
  }
  const screen = await render(<Shown />);
  expect(screen.getByTestId('shown').props.children).toBe('GBP/GBP');
  await act(async () => hook.setPriceCurrency('USD'));
  expect(screen.getByTestId('shown').props.children).toBe('USD/GBP');
  await act(async () => hook.setPriceCurrency('GBP'));
  expect(screen.getByTestId('shown').props.children).toBe('GBP/GBP');
  await act(async () => format.setFormatMarket('US'));
  expect(screen.getByTestId('shown').props.children).toBe('USD/USD');
  await act(async () => format.setFormatMarket('UK'));
});
