// Tests for data-qa.mjs: the real data as shipped, plus mutation tests on temporary copies.
// The repository data is never written. Run: node --test data-qa.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CODES, FILES, validateData } from './data-qa.mjs';

const DATA = fileURLToPath(new URL('data', import.meta.url));
const CLI = fileURLToPath(new URL('data-qa.mjs', import.meta.url));
const read = (dir, f) => JSON.parse(readFileSync(join(dir, f), 'utf8'));
const BASE = validateData(DATA);
const keyOf = f => `${f.level}|${f.code}|${f.file}|${f.path}|${f.message}`;
const resolve = (doc, path) => {
  if (path === '') return { ok: true };
  let cur = doc;
  for (const raw of path.slice(1).split('/')) {
    const k = raw.replace(/~1/g, '/').replace(/~0/g, '~');
    if (cur === null || typeof cur !== 'object' || !Object.hasOwn(cur, k)) return { ok: false };
    cur = cur[k];
  }
  return { ok: true };
};
const cli = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', timeout: 30000 });

function wellFormed(res, dir) {
  for (const f of res.findings) {
    assert.ok(f.code in CODES, f.code);
    assert.equal(f.level, CODES[f.code], f.code);
    assert.ok(FILES.includes(f.file), f.file);
    assert.match(f.path, /^(\/[^/]*)*$/);
    assert.equal(typeof f.message, 'string'); assert.ok(f.message.length > 5);
    let doc; try { doc = read(dir, f.file); } catch { assert.equal(f.path, '', 'unreadable/invalid file is reported at the root'); continue; }
    assert.ok(resolve(doc, f.path).ok, `${f.file}#${f.path} must resolve`);
  }
  assert.equal(res.errors, res.findings.filter(f => f.level === 'error').length);
  assert.equal(res.warnings, res.findings.filter(f => f.level === 'warning').length);
}

// Copy the real data to a temp dir, apply edits, validate. edits: { file: fn(json) -> json|undefined | {raw} | null(delete) }
function mutated(edits) {
  const dir = mkdtempSync(join(tmpdir(), 'dataqa-'));
  try {
    cpSync(DATA, dir, { recursive: true });
    for (const [f, edit] of Object.entries(edits)) {
      if (edit === null) { rmSync(join(dir, f)); continue; }
      if (typeof edit === 'object' && 'raw' in edit) { writeFileSync(join(dir, f), edit.raw); continue; }
      const doc = read(dir, f);
      writeFileSync(join(dir, f), JSON.stringify(edit(doc) ?? doc, null, 1));
    }
    const res = validateData(dir);
    wellFormed(res, dir);
    return { res, dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
  } catch (e) { rmSync(dir, { recursive: true, force: true }); throw e; }
}
// Findings that the mutation added, as sorted [code, file#path].
function added(edits) {
  const { res, cleanup } = mutated(edits);
  cleanup();
  const base = new Set(BASE.findings.map(keyOf));
  return res.findings.filter(f => !base.has(keyOf(f))).map(f => [f.code, `${f.file}#${f.path}`]).sort();
}

const real = { rules: read(DATA, 'rules.json'), lib: read(DATA, 'components.json'), tokens: read(DATA, 'tokens.json') };
const compIdx = name => real.lib.components.findIndex(c => c.name === name);
const ruleIdx = id => real.rules.findIndex(r => r.id === id);
const N_RULES = real.rules.length, N_COMPS = real.lib.components.length;

// ---------------- real data, unmodified ----------------

test('real data: structure statistics match an independent count', () => {
  const groups = Object.entries(real.tokens).filter(([g]) => !g.startsWith('$'));
  assert.deepEqual(BASE.stats, {
    rules: { total: N_RULES, sections: new Set(real.rules.map(r => r.section)).size,
      must: real.rules.filter(r => r.severity === 'must').length, should: real.rules.filter(r => r.severity === 'should').length,
      withCheck: real.rules.filter(r => r.check).length },
    components: { components: N_COMPS, screens: real.lib.screens.length },
    tokens: { groups: groups.length, tokens: groups.reduce((n, [, v]) => n + Object.keys(v).filter(k => !k.startsWith('$')).length, 0) },
  });
});

test('real data: findings are well-formed, locatable and deterministic', t => {
  wellFormed(BASE, DATA);
  assert.deepEqual(validateData(DATA), BASE);
  const sorted = [...BASE.findings].sort((a, b) => a.file.localeCompare(b.file) || a.path.localeCompare(b.path, 'en', { numeric: true }) || a.code.localeCompare(b.code) || a.message.localeCompare(b.message));
  assert.deepEqual(BASE.findings, sorted);
  t.diagnostic(`real data: ${BASE.errors} error(s), ${BASE.warnings} warning(s)`);
  for (const f of BASE.findings) t.diagnostic(`${f.level} ${f.code} ${f.file}#${f.path}`);
});

test('real data: CLI text, --json, --strict and exit codes agree with validateData', () => {
  const txt = cli(DATA);
  assert.equal(txt.status, BASE.errors ? 1 : 0, txt.stderr);
  const lines = txt.stdout.trim().split('\n');
  assert.equal(lines[0], `data-qa: ${JSON.stringify(BASE.stats)}`);
  assert.deepEqual(lines.slice(1, -1), BASE.findings.map(f => `${f.level} ${f.code} ${f.file}#${f.path} ${f.message}`));
  assert.equal(lines.at(-1), `data-qa: ${BASE.errors} error(s), ${BASE.warnings} warning(s).`);
  const js = cli('--json');
  assert.deepEqual(JSON.parse(js.stdout), BASE, 'default dir is ./data');
  assert.equal(cli(DATA, '--strict').status, BASE.errors || BASE.warnings ? 1 : 0);
  assert.equal(cli('--bogus').status, 2);
  assert.equal(cli(join(tmpdir(), 'dataqa-does-not-exist')).status, 2);
});

test('exit codes on a copy with only warnings, and a copy with no findings', () => {
  const fixTypes = { 'tokens.json': t => { for (const [g, items] of Object.entries(t)) for (const [k, tok] of Object.entries(items)) {
    if (g === '$schema' || g === '$description' || k.startsWith('$')) continue;
    const type = tok.$type ?? items.$type;
    if (type === 'dimension' && typeof tok.$value === 'string' && !/^-?\d+(\.\d+)?(px|rem)$/.test(tok.$value)) tok.$value = tok.$value.replace(/^.*x(\d+px)$/, '$1');
  } } };
  const w = mutated(fixTypes);
  try {
    assert.equal(w.res.errors, 0);
    assert.equal(cli(w.dir).status, 0);
    assert.equal(cli(w.dir, '--strict').status, w.res.warnings ? 1 : 0);
  } finally { w.cleanup(); }
  const clean = mutated({ 'tokens.json': t => {
    fixTypes['tokens.json'](t);
    for (const [, items] of Object.entries(t)) if (items && typeof items === 'object') for (const tok of Object.values(items))
      if (tok?.$value && typeof tok.$value === 'object' && !('fontSize' in tok.$value) && !('light' in tok.$value)) tok.$value.light = tok.$value.dark;
  } });
  try {
    assert.deepEqual(clean.res.findings, []);
    assert.equal(cli(clean.dir, '--strict').status, 0);
  } finally { clean.cleanup(); }
});

// ---------------- mutation tests: one or more fault samples per check ----------------

const R = 'rules.json', C = 'components.json', T = 'tokens.json';
const MUTATIONS = [
  // files and roots
  ['missing file', { [R]: null }, [['JSON_UNREADABLE', `${R}#`]]],
  ['invalid JSON', { [C]: { raw: '{"components": [' } }, [['JSON_PARSE', `${C}#`]]],
  ['rules root not an array', { [R]: () => ({}) }, [['ROOT_TYPE', `${R}#`]]],
  ['tokens root is an array', { [T]: () => [] }, [['ROOT_TYPE', `${T}#`]]],

  // rules.json
  ['rule missing key', { [R]: r => { delete r[3].key; } }, [['FIELD_MISSING', `${R}#/3`]]],
  ['rule severity wrong type', { [R]: r => { r[0].severity = 1; } }, [['FIELD_TYPE', `${R}#/0/severity`]]],
  ['rule ref wrong type', { [R]: r => { r[0].ref = ['x']; } }, [['FIELD_TYPE', `${R}#/0/ref`]]],
  ['rule entry not an object', { [R]: r => { r.push('FW-99'); } }, [['FIELD_TYPE', `${R}#/${N_RULES}`]]],
  ['rule severity outside enum', { [R]: r => { r[0].severity = 'may'; } }, [['RULE_SEVERITY', `${R}#/0/severity`]]],
  ['duplicate rule id', { [R]: r => { r.push({ ...r[0], key: 'Other key' }); } }, [['RULE_ID_DUPLICATE', `${R}#/${N_RULES}/id`]]],
  ['duplicate rule id differing in case', { [R]: r => { r.push({ ...r[0], id: 'fw-01', key: 'Other key' }); } },
    [['RULE_ID_DUPLICATE', `${R}#/${N_RULES}/id`], ['RULE_ID_FORMAT', `${R}#/${N_RULES}/id`]]],
  ['duplicate key within a section', { [R]: r => { r[1].key = r[0].key; } }, [['RULE_KEY_DUPLICATE', `${R}#/1/key`]]],
  ['dangling ref in rule text', { [R]: r => { r[0].rule += ' See QQ-01.'; } }, [['DANGLING_RULE_REF', `${R}#/0/rule`]]],

  // components.json: references
  ['dangling rule id in component.rules', { [C]: l => { l.components[0].rules.push('ZZ-99'); } },
    [['DANGLING_RULE_REF', `${C}#/components/0/rules/${real.lib.components[0].rules.length}`]]],
  ['dangling rule id in component spec text', { [C]: l => { l.components[compIdx('scene-panel')].spec += ' (XX-12)'; } },
    [['DANGLING_RULE_REF', `${C}#/components/${compIdx('scene-panel')}/spec`]]],
  ['removing a referenced rule', { [R]: r => r.filter(x => x.id !== 'CT-08') },
    real.lib.components.flatMap((c, i) => (c.rules || []).flatMap((id, j) => (id === 'CT-08' ? [['DANGLING_RULE_REF', `${C}#/components/${i}/rules/${j}`]] : [])))],

  // components.json: fields and lookups
  ['component missing category', { [C]: l => { delete l.components[5].category; } }, [['FIELD_MISSING', `${C}#/components/5`]]],
  ['component rules not an array', { [C]: l => { l.components[0].rules = 'FW-06'; } }, [['FIELD_TYPE', `${C}#/components/0/rules`]]],
  ['component alias not a string', { [C]: l => { l.components[compIdx('search')].aliases.push(7); } },
    [['FIELD_TYPE', `${C}#/components/${compIdx('search')}/aliases/1`]]],
  ['component props value not an array', { [C]: l => { l.components[compIdx('button')].props.size = 'M'; } },
    [['FIELD_TYPE', `${C}#/components/${compIdx('button')}/props/size`]]],
  ['component name not kebab-case', { [C]: l => { l.components[0].name = 'StatusBar'; } }, [['COMPONENT_NAME_CASE', `${C}#/components/0/name`]]],
  ['duplicate component name', { [C]: l => { l.components.push({ name: 'toast', category: 'feedback' }); } },
    [['COMPONENT_LOOKUP_CONFLICT', `${C}#/components/${N_COMPS}/name`]]],
  ['earlier alias shadows a name', { [C]: l => { l.components[compIdx('dock')].aliases = ['switch']; } },
    [['COMPONENT_LOOKUP_CONFLICT', `${C}#/components/${compIdx('switch')}/name`]]],
  ['earlier library shadows a name (case-insensitive)', { [C]: l => { l.components[0].library = 'SLIDER'; } },
    [['COMPONENT_LOOKUP_CONFLICT', `${C}#/components/${compIdx('slider')}/name`]]],

  // components.json: screens
  ['screens missing', { [C]: l => { delete l.screens; } }, [['FIELD_MISSING', `${C}#`]]],
  ['duplicate screen name', { [C]: l => { l.screens.push(structuredClone(l.screens[1])); } }, [['SCREEN_LOOKUP_CONFLICT', `${C}#/screens/2/name`]]],
  ['bad canvas', { [C]: l => { l.screens[0].canvas = '1600x900px'; } }, [['SCREEN_CANVAS', `${C}#/screens/0/canvas`]]],
  ['unknown screen mode', { [C]: l => { l.screens[0].modes.push('dusk'); } }, [['SCREEN_MODE_UNKNOWN', `${C}#/screens/0/modes/2`]]],
  ['screen without Day mode', { [C]: l => { l.screens[1].modes = ['dark']; } }, [['SCREEN_MODE_MISSING', `${C}#/screens/1/modes`]]],
  ['fractional region', { [C]: l => { l.screens[0].layout.dock.h = 92.5; } }, [['SCREEN_REGION', `${C}#/screens/0/layout/dock/h`]]],
  ['region past the canvas', { [C]: l => { l.screens[0].layout['app-panel'].w = 1000; } },
    [['SCREEN_REGION', `${C}#/screens/0/layout/app-panel`], ['SCREEN_SPLIT', `${C}#/screens/0/layout/app-panel/w`]]],
  ['region not an object', { [C]: l => { l.screens[0].layout.dock = 'bottom'; } }, [['FIELD_TYPE', `${C}#/screens/0/layout/dock`]]],
  ['missing app panel', { [C]: l => { delete l.screens[1].layout['app-panel']; } }, [['SCREEN_SURFACE_MISSING', `${C}#/screens/1/layout`]]],
  ['scene panel off the left edge', { [C]: l => { l.screens[0].layout['scene-panel'].x = 10; } },
    [['SCREEN_SPLIT', `${C}#/screens/0/layout/app-panel/x`], ['SCREEN_SPLIT', `${C}#/screens/0/layout/scene-panel/x`]]],
  ['split away from golden ratio', { [C]: l => { Object.assign(l.screens[1].layout, { 'scene-panel': { x: 0, w: 800 }, 'app-panel': { x: 800, w: 1120 } }); } },
    [['SCREEN_GOLDEN_SPLIT', `${C}#/screens/1/layout/scene-panel/w`]]],
  ['status bar height off token', { [C]: l => { l.screens[0].layout['status-bar'].h = 72; } }, [['SCREEN_BAR', `${C}#/screens/0/layout/status-bar/h`]]],
  ['dock not at the bottom', { [C]: l => { l.screens[0].layout.dock.y = 800; } }, [['SCREEN_BAR', `${C}#/screens/0/layout/dock/y`]]],
  ['dock token changed (cross-file)', { [T]: t => { t.size['dock-height'].$value = '90px'; } }, [['SCREEN_BAR', `${C}#/screens/0/layout/dock/h`]]],
  ['top line off token', { [C]: l => { l.screens[1].layout['top-line'] = 100; } }, [['SCREEN_TOP_LINE', `${C}#/screens/1/layout/top-line`]]],

  // tokens.json
  ['nested group not supported', { [T]: t => { t.radius.nested = { a: { $value: '1px' } }; } }, [['TOKEN_NOT_TOKEN', `${T}#/radius/nested`]]],
  ['group not an object', { [T]: t => { t.extra = 5; } }, [['FIELD_TYPE', `${T}#/extra`]]],
  ['no resolvable $type', { [T]: t => { delete t.layout['golden-split'].$type; } }, [['TOKEN_TYPE_MISSING', `${T}#/layout/golden-split`]]],
  ['$type wrong type', { [T]: t => { t.state['pressed-opacity'].$type = 5; } }, [['FIELD_TYPE', `${T}#/state/pressed-opacity/$type`]]],
  ['unknown $type', { [T]: t => { t.state['pressed-opacity'].$type = 'percent'; } }, [['TOKEN_TYPE_UNKNOWN', `${T}#/state/pressed-opacity`]]],
  ['color value not a color', { [T]: t => { t.color.foreground.$value.light = 'blue'; } }, [['TOKEN_TYPE_MISMATCH', `${T}#/color/foreground/$value/light`]]],
  ['number given as string', { [T]: t => { t.state['disabled-opacity'].$value = '0.4'; } }, [['TOKEN_TYPE_MISMATCH', `${T}#/state/disabled-opacity/$value`]]],
  ['dimension without unit', { [T]: t => { t.radius.card.$value = '20'; } }, [['TOKEN_TYPE_MISMATCH', `${T}#/radius/card/$value`]]],
  ['compound dimension value', { [T]: t => { t.radius.card.$value = '20x20px'; } }, [['TOKEN_TYPE_MISMATCH', `${T}#/radius/card/$value`]]],
  ['typography without fontSize', { [T]: t => { delete t.type.title.$value.fontSize; } }, [['TOKEN_TYPE_MISMATCH', `${T}#/type/title/$value`]]],
  ['typography bad lineHeight', { [T]: t => { t.type.title.$value.lineHeight = 'tall'; } }, [['TOKEN_TYPE_MISMATCH', `${T}#/type/title/$value/lineHeight`]]],
  ['unknown mode key', { [T]: t => { t.color.card.$value.night = '#000000'; } }, [['TOKEN_MODE_UNKNOWN', `${T}#/color/card/$value/night`]]],
  ['mode keys in wrong case', { [T]: t => { t.color.card.$value = { Light: '#ffffff', Dark: '#1c1c1e' }; } },
    [['TOKEN_MODE_UNKNOWN', `${T}#/color/card/$value`], ['TOKEN_MODE_UNKNOWN', `${T}#/color/card/$value/Dark`], ['TOKEN_MODE_UNKNOWN', `${T}#/color/card/$value/Light`]]],
  ['missing Night value', { [T]: t => { delete t.color.card.$value.dark; } }, [['TOKEN_MODE_MISSING', `${T}#/color/card/$value`]]],
  ['CSS name with an unescaped slash', { [T]: t => { t.space['1/2'] = { $value: '6px' }; } }, [['CSS_NAME_INVALID', `${T}#/space/1~12`]]],
  ['CSS name collision across groups', { [T]: t => { t['size-status'] = { $type: 'dimension', 'bar-height': { $value: '80px' } }; } },
    [['CSS_NAME_COLLISION', `${T}#/size-status/bar-height`]]],
  ['CSS names differing only in case', { [T]: t => { t.size['button-label-min-m'] = { $value: '116px' }; } },
    [['CSS_NAME_CASE_COLLISION', `${T}#/size/button-label-min-m`]]],

  // Not promised by the data contract: must not produce findings
  ['same key in different sections is allowed', { [R]: r => { r[1].key = 'Selected'; } }, []],
  ['component without spec/size/rules is allowed', { [C]: l => { const s = l.components[compIdx('switch')]; delete s.spec; delete s.size; delete s.rules; } }, []],
  ['components may share a library', { [C]: l => { l.components[compIdx('toast')].library = 'Navigation'; } }, []],
  ['extra fields are tolerated', { [C]: l => { l.components[0].figmaKey = 'abc'; l.screens[0].notes = 'x'; }, [R]: r => { r[0].owner = 'x'; } }, []],
  ['screen without bars is allowed', { [C]: l => { delete l.screens[0].layout['status-bar']; delete l.screens[0].layout.dock; } }, []],
  ['uppercase in token keys is allowed', { [T]: t => { t.radius.XL = { $value: '24px' }; } }, []],
  ['DTCG $-prefixed members are skipped', { [T]: t => { t.color.$extensions = { a: 1 }; t.$extensions = { b: 2 }; } }, []],
];

for (const [name, edits, expected] of MUTATIONS) {
  test(`mutation: ${name}`, () => {
    assert.deepEqual(added(edits), [...expected].sort());
  });
}

test('every finding code has at least one fault sample', () => {
  const covered = new Set(MUTATIONS.flatMap(m => m[2].map(e => e[0])));
  for (const code of BASE.findings.map(f => f.code)) covered.add(code);
  assert.deepEqual([...covered].sort(), Object.keys(CODES).sort());
});

test('known gaps are judged by the data, not by token names or descriptions', () => {
  const missing = BASE.findings.filter(f => f.code === 'TOKEN_MODE_MISSING');
  // Removing the explanatory $description does not change the verdict.
  const a = mutated({ [T]: t => { for (const tok of Object.values(t.color)) if (tok && typeof tok === 'object') delete tok.$description; } });
  try { assert.deepEqual(a.res.findings.filter(f => f.code === 'TOKEN_MODE_MISSING').map(f => f.path), missing.map(f => f.path)); } finally { a.cleanup(); }
  // Renaming every dark-only token keeps the same number of findings, at the new paths.
  const b = mutated({ [T]: t => { for (const f of missing) { const k = f.path.split('/')[2]; t.color[`renamed-${k}`] = t.color[k]; delete t.color[k]; } } });
  try {
    const got = b.res.findings.filter(f => f.code === 'TOKEN_MODE_MISSING').map(f => f.path);
    assert.deepEqual(got, missing.map(f => f.path.replace('/color/', '/color/renamed-')).sort());
  } finally { b.cleanup(); }
});

test('validation never writes to the data directory', () => {
  const before = Object.fromEntries(FILES.map(f => [f, readFileSync(join(DATA, f), 'utf8')]));
  validateData(DATA); cli(DATA); cli('--json');
  for (const f of FILES) assert.equal(readFileSync(join(DATA, f), 'utf8'), before[f], f);
});
