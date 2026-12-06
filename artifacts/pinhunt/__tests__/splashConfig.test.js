/**
 * #894: the launch splash follows the system light/dark mode, in the default
 * Storybook theme's background colours, so opening into Storybook has no
 * light/dark flash. The native splash runs before any JS, so it cannot read
 * the saved theme; other themes get a short fade instead (app/_layout.tsx).
 */
const fs = require('fs');
const path = require('path');
const colors = require('../constants/colors').default;

const expo = require('../app.json').expo;

const splash = expo.plugins.find(
  (p) => Array.isArray(p) && p[0] === 'expo-splash-screen',
)?.[1];

describe('launch splash (#894)', () => {
  it('has a light splash in Storybook light background colour', () => {
    expect(splash?.backgroundColor).toBe(colors.light.homeBackground);
  });

  it('has a dark splash in Storybook dark background colour', () => {
    expect(splash?.dark?.backgroundColor).toBe(colors.dark.homeBackground);
  });

  it('keeps the PinHunt mark in both, and the image exists', () => {
    expect(splash?.image).toBe('./assets/images/splash-icon.png');
    expect(splash?.dark?.image).toBe(splash?.image);
    expect(fs.existsSync(path.join(__dirname, '..', splash?.image))).toBe(true);
  });

  it('the app follows the system appearance, so the dark splash is used', () => {
    expect(expo.userInterfaceStyle).toBe('automatic');
  });

  it('fades the splash out once fonts are ready', () => {
    const layout = fs.readFileSync(path.join(__dirname, '..', 'app', '_layout.tsx'), 'utf8');
    expect(layout).toMatch(/SplashScreen\.setOptions\(\{\s*fade: true/);
    expect(layout).toMatch(/SplashScreen\.hideAsync\(\)/);
  });
});
