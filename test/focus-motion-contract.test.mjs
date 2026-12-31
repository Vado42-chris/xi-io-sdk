import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// Regression checks for the focus and reduced-motion contract.
// Falsifiers: stripping the reduced-motion block fails test 1; removing the surface scope fails test 2;
// removing the playground link or root class fails test 3.
const css = fs.readFileSync(new URL('../src/accessibility/focus-motion.css', import.meta.url), 'utf8');
const html = fs.readFileSync(new URL('../playground/index.html', import.meta.url), 'utf8');

test('reduced-motion block disables animation and transition durations inside the surface', () => {
  const block = css.match(/@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/);
  assert.ok(block, 'prefers-reduced-motion block missing');
  assert.match(block[1], /\.xiio-surface \*/);
  assert.match(block[1], /animation-duration:\s*0\.01ms\s*!important/);
  assert.match(block[1], /transition-duration:\s*0\.01ms\s*!important/);
});

test('every selector is scoped to .xiio-surface (no global restyling of host pages)', () => {
  const selectorsOnly = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@media[^{]*\{/g, '').replace(/\{[^}]*\}/g, '{').split('{').slice(0, -1).map((s) => s.trim()).filter(Boolean);
  const unscoped = selectorsOnly.flatMap((s) => s.split(',').map((x) => x.trim())).filter((s) => s && !s.startsWith('.xiio-surface'));
  assert.deepEqual(unscoped, [], `unscoped selectors: ${unscoped.join(' | ')}`);
});

test('the SDK playground is a real consumer: it links the contract and carries the surface root', () => {
  assert.match(html, /<link rel="stylesheet" href="\.\.\/src\/accessibility\/focus-motion\.css">/, 'playground does not link focus-motion.css');
  assert.match(html, /<body class="[^"]*\bxiio-surface\b/, 'playground body lacks the xiio-surface root class');
});

test('shared focus-motion stylesheet is loadable through the public SDK CSS export', () => {
  const publicCss = import.meta.resolve('@xi-io/sdk/styles/focus-motion.css');
  assert.equal(fs.readFileSync(new URL(publicCss), 'utf8'), css);
});

test('standard check and raw check execute the focus-motion regression once via the existing rotor', () => {
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const gate = 'node --test test/focus-motion-contract.test.mjs';
  const rotor = 'node scripts/run-runtime-rotfl-sdk-check.mjs';
  const commands = name => pkg.scripts[name].split(/\s+&&\s+/).map(command => command.trim());
  const count = (name, command) => commands(name).filter(item => item === command).length;
  assert.equal(count('check', rotor), 1, 'standard check must invoke the runtime rotor once');
  assert.equal(count('check', gate), 0, 'standard check must not repeat the raw focus gate');
  assert.equal(count('check:raw', gate), 1, 'raw check must invoke the focus gate once');
  assert.equal(count('check:raw', rotor), 0, 'raw check must not recursively invoke the rotor');
});

test('focus-visible requires the scoped, tokenized ring and offset', () => {
  const focus = css.match(/\.xiio-surface :focus-visible\s*\{([^}]+)\}/);
  assert.ok(focus, 'scoped focus-visible rule missing');
  assert.match(focus[1], /outline:\s*var\(--xiio-focus-ring-width\) solid var\(--xiio-focus-ring-color\)/);
  assert.match(focus[1], /outline-offset:\s*var\(--xiio-focus-ring-offset\)/);
  for (const token of ['width', 'offset', 'color']) {
    assert.match(css, new RegExp(`--xiio-focus-ring-${token}:\\s*[^;]+;`));
  }
});

test('existing primitive focus rings consume opt-in tokens without changing host defaults', () => {
  for (const style of ['core', 'shell', 'progressive-disclosure']) {
    const source = fs.readFileSync(new URL(`../src/styles/${style}.css`, import.meta.url), 'utf8');
    const blocks = [...source.matchAll(/([^{}]+)\{([^{}]+)\}/g)].filter(match => match[1].includes(':focus-visible') && match[2].includes('outline:'));
    const legacy = blocks.filter(match => !match[1].includes(':where(.xiio-surface)'));
    const scoped = blocks.filter(match => match[1].includes(':where(.xiio-surface)'));
    assert.equal(legacy.length, 1, `${style}: preserve the existing host focus group`);
    assert.equal(scoped.length, 1, `${style}: one opt-in focus token consumer`);
    assert.equal(scoped[0][1].trim().replaceAll(':where(.xiio-surface) ', ''), legacy[0][1].trim(), `${style}: exact same primitive selectors, scoped only`);
    assert.match(legacy[0][2], /outline:\s*3px solid color-mix/);
    assert.match(legacy[0][2], /outline-offset:\s*2px/);
    assert.match(scoped[0][2], /outline:\s*var\(--xiio-focus-ring-width, 3px\) solid var\(--xiio-focus-ring-color, color-mix/);
    assert.match(scoped[0][2], /outline-offset:\s*var\(--xiio-focus-ring-offset, 2px\)/);
    assert.ok(source.indexOf(legacy[0][0]) < source.indexOf(scoped[0][0]), `${style}: opted-in rule must follow legacy rule`);
  }
});
