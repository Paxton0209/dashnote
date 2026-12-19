// Table-driven regression tests for the cockpit layout checker (check.mjs).
// Run: node --test check.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkLayout } from './check.mjs';

const load = f => JSON.parse(readFileSync(new URL(`data/${f}`, import.meta.url), 'utf8'));
const RULES = load('rules.json');
const TOKENS = load('tokens.json');
const RULE = Object.fromEntries(RULES.map(r => [r.id, r]));
const check = input => checkLayout(input, RULES, TOKENS);
const ids = res => res.violations.map(v => v.rule).sort();

// Shorthand: one element, optional mode.
const el = (e, mode) => ({ ...(mode ? { mode } : {}), elements: [e] });

// A complete layout that follows every implemented rule.
const valid = mode => ({
  mode,
  screen: { width: 1600, split: 617 },
  elements: [
    { id: 'speed', type: 'speed', x: 32, y: 96, width: 200, height: 96 },
    { id: 'hdr', type: 'section-header', x: 649, y: 96, width: 400, height: 32 },
    { id: 'card', type: 'card', x: 649, y: 140, width: 776, height: 400, radius: 20,
      children: ['choice', 'toggle-group', 'switch', 'switch', 'chevron', 'value'] },
    { id: 'seg', type: 'toggle-group', x: 681, y: 152, width: 712, height: 64, options: 3, radius: 16, parentRadius: 20, inset: 4 },
    { id: 'item', type: 'segment', height: 64, options: 3, radius: 12, parentRadius: 16, inset: 4 },
    { id: 'row', type: 'row', x: 649, y: 228, width: 776, height: 76, inCard: true },
    { id: 'sw', type: 'switch', context: 'row', width: 52, height: 32, color: TOKENS.color['accent-fill'].$value[mode] },
    { id: 'title', type: 'text', inCard: true, fontSize: 28, color: TOKENS.color.foreground.$value[mode] },
    { id: 'helper', type: 'text', inCard: true, fontSize: 24 },
    { id: 'icon', type: 'icon', width: 48, height: 48 },
    { id: 'go', type: 'icon-button', width: 68, height: 68 },
    { id: 'ok', type: 'button', context: 'dialog', size: 'M', labelWidth: 116 },
    { id: 'tiles', type: 'tile-button', columns: { container: 774, gap: 12, n: 3 } },
    { id: 'p', type: 'chip', state: 'pressed', opacity: 0.7, shape: 'pill' },
    { id: 'd', type: 'row', height: 76, state: 'disabled', opacity: 0.4 },
    { id: 'slider', type: 'slider', steps: 10 },
  ],
});

// [name, input, expected rule ids (sorted, with duplicates)]
const CASES = [
  // Valid and partial inputs
  ['valid layout, light', valid('light'), []],
  ['valid layout, dark', valid('dark'), []],
  ['empty input', {}, []],
  ['empty elements', { elements: [] }, []],
  ['type only, no geometry', { elements: [{ type: 'row' }, { type: 'switch' }, { type: 'icon' }, { type: 'icon-button' }, { type: 'segment' }, { type: 'button' }] }, []],
  ['unknown type', el({ type: 'gauge', width: 3, height: 7 }), []],

  // FW-04 split (0.3856 ± 0.01)
  ['FW-04 617/1600 ok', { screen: { width: 1600, split: 617 } }, []],
  ['FW-04 740/1920 ok', { screen: { width: 1920, split: 740 } }, []],
  ['FW-04 upper inside 632', { screen: { width: 1600, split: 632 } }, []],
  ['FW-04 upper outside 634', { screen: { width: 1600, split: 634 } }, ['FW-04']],
  ['FW-04 lower inside 601', { screen: { width: 1600, split: 601 } }, []],
  ['FW-04 lower outside 600', { screen: { width: 1600, split: 600 } }, ['FW-04']],
  ['FW-04 split 0', { screen: { width: 1600, split: 0 } }, ['FW-04']],
  ['FW-04 split missing', { screen: { width: 1600 } }, []],
  ['FW-04 width missing', { screen: { split: 617 } }, []],
  ['FW-04 width 0 (cannot compute)', { screen: { width: 0, split: 617 } }, []],

  // BG-01 whole pixels
  ['BG-01 integer', el({ type: 'box', x: 0, y: 0, width: 10, height: 10 }), []],
  ['BG-01 fractional x', el({ type: 'box', x: 10.5 }), ['BG-01']],
  ['BG-01 fractional height', el({ type: 'box', height: 0.5 }), ['BG-01']],
  ['BG-01 reported once per element', el({ type: 'box', x: 0.5, y: 0.5 }), ['BG-01']],

  // PR-01 row ≥ 76
  ['PR-01 76', el({ type: 'row', height: 76 }), []],
  ['PR-01 75', el({ type: 'row', height: 75 }), ['PR-01']],
  ['PR-01 0', el({ type: 'row', height: 0 }), ['PR-01']],

  // PR-03 inline control ≤ 38 in a row
  ['PR-03 checkbox 38 in row', el({ type: 'checkbox', context: 'row', height: 38 }), []],
  ['PR-03 checkbox 39 in row', el({ type: 'checkbox', context: 'row', height: 39 }), ['PR-03']],
  ['PR-03 checkbox 39 outside row', el({ type: 'checkbox', context: 'card', height: 39 }), []],
  ['PR-03 chevron 40 in row', el({ type: 'chevron', context: 'row', height: 40 }), ['PR-03']],

  // CT-02 switch 52 × 32
  ['CT-02 52×32', el({ type: 'switch', width: 52, height: 32 }), []],
  ['CT-02 53×32', el({ type: 'switch', width: 53, height: 32 }), ['CT-02']],
  ['CT-02 51×32', el({ type: 'switch', width: 51, height: 32 }), ['CT-02']],
  ['CT-02 52×31', el({ type: 'switch', width: 52, height: 31 }), ['CT-02']],
  ['CT-02 52×33', el({ type: 'switch', width: 52, height: 33 }), ['CT-02']],
  ['CT-02 width 0', el({ type: 'switch', width: 0, height: 32 }), ['CT-02']],
  ['CT-02 height 0', el({ type: 'switch', width: 52, height: 0 }), ['CT-02']],
  ['CT-02 width only, wrong', el({ type: 'switch', width: 60 }), ['CT-02']],
  ['CT-02 height only, right', el({ type: 'switch', height: 32 }), []],
  ['CT-02 + PR-03 switch 52×40 in row', el({ type: 'switch', context: 'row', width: 52, height: 40 }), ['CT-02', 'PR-03']],
  ['CT-02 pill on button', el({ type: 'button', shape: 'pill' }), ['CT-02']],
  ['CT-02 pill on switch', el({ type: 'switch', shape: 'pill' }), []],

  // PR-04 track 64
  ['PR-04 segment 64', el({ type: 'segment', height: 64 }), []],
  ['PR-04 segment 63', el({ type: 'segment', height: 63 }), ['PR-04']],
  ['PR-04 segment 65', el({ type: 'segment', height: 65 }), ['PR-04']],
  ['PR-04 segment 0', el({ type: 'segment', height: 0 }), ['PR-04']],
  ['PR-04 toggle-group 0', el({ type: 'toggle-group', height: 0 }), ['PR-04']],

  // PR-05 radius chain
  ['PR-05 20−4=16', el({ type: 'segment', radius: 16, parentRadius: 20, inset: 4 }), []],
  ['PR-05 20−4≠12', el({ type: 'segment', radius: 12, parentRadius: 20, inset: 4 }), ['PR-05']],
  ['PR-05 zeros concentric', el({ type: 'box', radius: 0, parentRadius: 4, inset: 4 }), []],
  ['PR-05 inset 0 not concentric', el({ type: 'box', radius: 0, parentRadius: 4, inset: 0 }), ['PR-05']],
  ['PR-05 inset missing', el({ type: 'box', radius: 12, parentRadius: 20 }), []],

  // TY-01 card type sizes
  ...[24, 26, 28, 48].map(fs => [`TY-01 ${fs} ok`, el({ type: 'text', inCard: true, fontSize: fs }), []]),
  ['TY-01 25', el({ type: 'text', inCard: true, fontSize: 25 }), ['TY-01']],
  ['TY-01 0', el({ type: 'text', inCard: true, fontSize: 0 }), ['TY-01']],
  ['TY-01 outside card', el({ type: 'text', fontSize: 25 }), []],

  // TY-06, IC-02
  ['TY-06 subtitle', el({ type: 'row', hasSubtitle: true }), ['TY-06']],
  ['IC-02 leading icon in card', el({ type: 'row', inCard: true, hasLeadingIcon: true }), ['IC-02']],
  ['IC-02 leading icon outside card', el({ type: 'row', hasLeadingIcon: true }), []],

  // IC-06 icon 48
  ['IC-06 48×48', el({ type: 'icon', width: 48, height: 48 }), []],
  ['IC-06 47', el({ type: 'icon', width: 47 }), ['IC-06']],
  ['IC-06 49', el({ type: 'icon', width: 49 }), ['IC-06']],
  ['IC-06 width 0', el({ type: 'icon', width: 0 }), ['IC-06']],
  ['IC-06 height 32', el({ type: 'icon', width: 48, height: 32 }), ['IC-06']],
  ['IC-06 height only 48', el({ type: 'icon', height: 48 }), []],

  // BC-05 touch target 68
  ['BC-05 68×68', el({ type: 'icon-button', width: 68, height: 68 }), []],
  ['BC-05 100×100', el({ type: 'icon-button', width: 100, height: 100 }), []],
  ['BC-05 67×68', el({ type: 'icon-button', width: 67, height: 68 }), ['BC-05']],
  ['BC-05 68×67', el({ type: 'icon-button', width: 68, height: 67 }), ['BC-05']],
  ['BC-05 0×80', el({ type: 'icon-button', width: 0, height: 80 }), ['BC-05']],
  ['BC-05 80×0', el({ type: 'icon-button', width: 80, height: 0 }), ['BC-05']],
  ['BC-05 width only 67', el({ type: 'icon-button', width: 67 }), ['BC-05']],

  // CT-03 2–4 options
  ['CT-03 2', el({ type: 'choice', options: 2 }), []],
  ['CT-03 4', el({ type: 'choice', options: 4 }), []],
  ['CT-03 1', el({ type: 'choice', options: 1 }), ['CT-03']],
  ['CT-03 5', el({ type: 'toggle-group', options: 5 }), ['CT-03']],
  ['CT-03 0', el({ type: 'segment', options: 0 }), ['CT-03']],

  // CT-04 / CT-06 button context
  ['CT-04 button in row', el({ type: 'button', context: 'row' }), ['CT-04']],
  ['CT-06 button in card', el({ type: 'button', context: 'card' }), ['CT-06']],
  ...['dialog', 'popup', 'sheet', 'banner', 'empty-state', 'list-row-action'].map(c => [`CT-06 button in ${c}`, el({ type: 'button', context: c }), []]),

  // BG-04 button label
  ['BG-04 M 116', el({ type: 'button', labelWidth: 116 }), []],
  ['BG-04 M 115', el({ type: 'button', labelWidth: 115 }), ['BG-04']],
  ['BG-04 M 100', el({ type: 'button', size: 'M', labelWidth: 100 }), ['BG-04']],
  ['BG-04 S 100', el({ type: 'button', size: 'S', labelWidth: 100 }), []],
  ['BG-04 S 99', el({ type: 'button', size: 'S', labelWidth: 99 }), ['BG-04']],
  ['BG-04 label 0', el({ type: 'button', labelWidth: 0 }), ['BG-04']],

  // PT-03 stepped slider
  ['PT-03 2 steps', el({ type: 'slider', steps: 2 }), []],
  ['PT-03 3 steps', el({ type: 'slider', steps: 3 }), ['PT-03']],
  ['PT-03 5 steps', el({ type: 'slider', steps: 5 }), ['PT-03']],
  ['PT-03 6 steps', el({ type: 'slider', steps: 6 }), []],
  ['PT-03 0 steps', el({ type: 'slider', steps: 0 }), []],

  // PT-07
  ['PT-07 radio in card', el({ type: 'radio', inCard: true }), ['PT-07']],
  ['PT-07 radio outside card', el({ type: 'radio' }), []],

  // SC-04 / SC-05 opacity
  ['SC-04 0.7', el({ type: 'chip', state: 'pressed', opacity: 0.7 }), []],
  ['SC-04 0.69', el({ type: 'chip', state: 'pressed', opacity: 0.69 }), ['SC-04']],
  ['SC-04 0', el({ type: 'chip', state: 'pressed', opacity: 0 }), ['SC-04']],
  ['SC-04 missing opacity', el({ type: 'chip', state: 'pressed' }), []],
  ['SC-05 0.4', el({ type: 'chip', state: 'disabled', opacity: 0.4 }), []],
  ['SC-05 0.41', el({ type: 'chip', state: 'disabled', opacity: 0.41 }), ['SC-05']],
  ['SC-05 0', el({ type: 'chip', state: 'disabled', opacity: 0 }), ['SC-05']],

  // SC-06 / BT-01 colors by mode
  ['light accent in light', el({ type: 'switch', color: '#007AFF' }, 'light'), []],
  ['light accent lower-case in light', el({ type: 'switch', color: '#007aff' }, 'light'), []],
  ['dark accent in dark', el({ type: 'switch', color: '#0C6FD2' }, 'dark'), []],
  ['SC-06 dark accent in light', el({ type: 'switch', color: '#0C6FD2' }, 'light'), ['SC-06']],
  ['SC-06 light accent in dark', el({ type: 'switch', color: '#007AFF' }, 'dark'), ['SC-06']],
  ['SC-06 mode defaults to light', el({ type: 'switch', color: '#0c6fd2' }), ['SC-06']],
  ['BT-01 raw hex light', el({ type: 'text', color: '#123456' }, 'light'), ['BT-01']],
  ['BT-01 raw hex dark', el({ type: 'text', color: '#123456' }, 'dark'), ['BT-01']],
  ['BT-01 dark-only token in light', el({ type: 'box', color: '#141416' }, 'light'), ['BT-01']],
  ['dark-only token in dark', el({ type: 'box', color: '#141416' }, 'dark'), []],
  ['BT-01 light foreground in dark', el({ type: 'text', color: '#1d1d1f' }, 'dark'), ['BT-01']],

  // BG-02 equal columns
  ['BG-02 774/12/3 = 250', el({ type: 'tile-button', columns: { container: 774, gap: 12, n: 3 } }), []],
  ['BG-02 776/12/3', el({ type: 'tile-button', columns: { container: 776, gap: 12, n: 3 } }), ['BG-02']],
  ['BG-02 gap 0 100/4', el({ type: 'tile-button', columns: { container: 100, gap: 0, n: 4 } }), []],
  ['BG-02 gap 0 102/4', el({ type: 'tile-button', columns: { container: 102, gap: 0, n: 4 } }), ['BG-02']],
  ['BG-02 n 1', el({ type: 'tile-button', columns: { container: 775, gap: 12, n: 1 } }), []],
  ['BG-02 gap missing (partial)', el({ type: 'tile-button', columns: { container: 774, n: 3 } }), []],
  ['BG-02 n 0 (partial)', el({ type: 'tile-button', columns: { container: 774, gap: 12, n: 0 } }), []],
  ['BG-02 empty columns', el({ type: 'tile-button', columns: {} }), []],

  // FW-07 top line 96
  ['FW-07 speed 96', el({ type: 'speed', y: 96 }), []],
  ['FW-07 speed 95', el({ type: 'speed', y: 95 }), ['FW-07']],
  ['FW-07 section-header 0', el({ type: 'section-header', y: 0 }), ['FW-07']],
  ['FW-07 nav-item 50', el({ type: 'nav-item', y: 50 }), ['FW-07']],
  ['FW-07 text 0 not tracked', el({ type: 'text', y: 0 }), []],

  // GS-05 order in card
  ['GS-05 valid order', el({ type: 'card', children: ['choice', 'switch', 'chevron', 'value'] }), []],
  ['GS-05 switch → choice', el({ type: 'card', children: ['switch', 'choice'] }), ['GS-05']],
  ['GS-05 chevron → switch', el({ type: 'card', children: ['chevron', 'switch'] }), ['GS-05']],
  ['GS-05 switch → segment', el({ type: 'card', children: ['switch', 'segment'] }), ['GS-05']],
  ['GS-05 value → toggle-group', el({ type: 'card', children: ['value', 'toggle-group'] }), ['GS-05']],
  ['GS-05 unranked children ignored', el({ type: 'card', children: ['row', 'switch', 'divider', 'chevron'] }), []],
  ['GS-05 empty children', el({ type: 'card', children: [] }), []],
];

for (const [name, input, expected] of CASES) {
  test(name, () => {
    const res = check(input);
    assert.deepEqual(ids(res), [...expected].sort());
    assert.equal(res.passed, expected.length === 0);
    for (const v of res.violations) {
      assert.ok(RULE[v.rule], `unknown rule ${v.rule}`);
      assert.equal(v.key, RULE[v.rule].key);
      assert.equal(v.severity, RULE[v.rule].severity);
      assert.equal(typeof v.message, 'string');
      assert.equal(typeof v.fix, 'string');
      assert.doesNotMatch(v.message + v.fix, /undefined|NaN/);
    }
  });
}

test('every rule with a check field is exercised as a violation', () => {
  const seen = new Set(CASES.flatMap(c => c[2]));
  const declared = RULES.filter(r => r.check).map(r => r.id);
  assert.deepEqual([...seen].sort(), [...declared].sort());
});

test('result shape, mode and summary', () => {
  assert.equal(check({}).mode, 'light');
  assert.equal(check({ mode: 'dark' }).mode, 'dark');
  assert.equal(check({ mode: 'Dark' }).mode, 'light');
  assert.equal(check({}).summary, 'No issues found against the cockpit rules.');
  const res = check({ elements: [{ type: 'row', height: 0 }, { type: 'row', hasSubtitle: true }] });
  assert.equal(res.summary, '2 issue(s), 1 must-fix.');
});

test('element label: id when given (0 included), else type, else screen', () => {
  const res = check({ screen: { width: 1600, split: 0 }, elements: [
    { id: 0, type: 'row', height: 0 }, { id: '', type: 'row', height: 0 }, { type: 'row', height: 0 }, { id: 'r1', type: 'row', height: 0 }] });
  assert.deepEqual(res.violations.map(v => v.element), ['screen', 0, 'row', 'row', 'r1']);
});

test('messages report the provided dimensions', () => {
  const msg = e => check(el(e)).violations[0].message;
  assert.equal(msg({ type: 'switch', width: 0, height: 32 }), 'Switch is 0 × 32.');
  assert.equal(msg({ type: 'switch', width: 60 }), 'Switch is 60 × ?.');
  assert.equal(msg({ type: 'icon', width: 64 }), 'Icon instance is 64 px.');
  assert.equal(msg({ type: 'icon', width: 48, height: 32 }), 'Icon instance is 48 × 32 px.');
  assert.equal(msg({ type: 'icon-button', width: 0, height: 80 }), 'Touch target is 0 × 80.');
  assert.equal(msg({ type: 'segment', height: 0 }), 'Track is 0 px.');
  assert.equal(check({ screen: { width: 1600, split: 700 } }).violations[0].fix,
    'Put the seam at 617 px (golden split ≈ 0.382; Figma uses 617 / 1600 and 740 / 1920).');
});

const deepFreeze = o => { if (o && typeof o === 'object') { Object.values(o).forEach(deepFreeze); Object.freeze(o); } return o; };

test('inputs, rules and tokens are not mutated', () => {
  const inputs = CASES.map(c => structuredClone(c[1]));
  const rules = structuredClone(RULES), tokens = structuredClone(TOKENS);
  const before = structuredClone({ inputs, rules, tokens });
  deepFreeze(inputs); deepFreeze(rules); deepFreeze(tokens);
  for (const input of inputs) checkLayout(input, rules, tokens); // frozen: any write would throw in strict mode
  assert.deepEqual({ inputs, rules, tokens }, before);
});

test('cockpit_check over real stdio matches checkLayout for every case', () => {
  const msgs = [{ method: 'initialize', params: { protocolVersion: '2025-06-18' } },
    ...CASES.map(c => ({ method: 'tools/call', params: { name: 'cockpit_check', arguments: c[1] } }))];
  const res = spawnSync(process.execPath, [fileURLToPath(new URL('server.mjs', import.meta.url))], {
    encoding: 'utf8', timeout: 60000, maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, COCKPIT_AUDIT_CLI: '', COCKPIT_AUDIT_ROOT: '' },
    input: msgs.map((m, id) => JSON.stringify({ jsonrpc: '2.0', id, ...m })).join('\n') + '\n',
  });
  assert.equal(res.status, 0, res.stderr);
  const out = res.stdout.trim().split('\n').map(l => JSON.parse(l));
  assert.equal(out.length, msgs.length);
  assert.equal(out[0].result.serverInfo.name, 'cockpit-mcp');
  CASES.forEach(([name, input], i) => {
    const r = out[i + 1];
    assert.equal(r.id, i + 1);
    assert.equal(r.error, undefined, name);
    assert.deepEqual(JSON.parse(r.result.content[0].text), check(input), name);
  });
});
