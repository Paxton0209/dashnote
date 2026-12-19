#!/usr/bin/env node
// Offline integrity check for data/rules.json, data/tokens.json and data/components.json.
// Zero dependencies. Reads only; never modifies the data.
//
// Every finding is { level, code, file, path, message } where path is an RFC 6901 JSON pointer
// that always resolves in that file (for a missing member it points at the parent object).
// level "error": the data breaks a stated contract (DTCG $type, rule/README text, or behaviour
// of server.mjs / check.mjs that consumes the field). level "warning": a stated convention is
// not met (e.g. Day and Night both provided) but consumers still work.
//
// CLI: node data-qa.mjs [dataDir] [--json] [--strict]
//   exit 0 = no errors (warnings allowed unless --strict), 1 = findings, 2 = usage / unreadable dir.
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const FILES = ['rules.json', 'tokens.json', 'components.json'];
export const MODES = ['light', 'dark']; // cockpit_tokens / cockpit_check enum in server.mjs
export const CODES = {
  JSON_UNREADABLE: 'error', JSON_PARSE: 'error', ROOT_TYPE: 'error',
  FIELD_MISSING: 'error', FIELD_TYPE: 'error',
  RULE_ID_DUPLICATE: 'error', RULE_ID_FORMAT: 'warning', RULE_SEVERITY: 'error', RULE_KEY_DUPLICATE: 'warning',
  DANGLING_RULE_REF: 'error',
  COMPONENT_LOOKUP_CONFLICT: 'error', COMPONENT_NAME_CASE: 'warning',
  SCREEN_LOOKUP_CONFLICT: 'error', SCREEN_CANVAS: 'error', SCREEN_MODE_UNKNOWN: 'error', SCREEN_MODE_MISSING: 'warning',
  SCREEN_REGION: 'error', SCREEN_SURFACE_MISSING: 'error', SCREEN_SPLIT: 'error', SCREEN_GOLDEN_SPLIT: 'error',
  SCREEN_BAR: 'error', SCREEN_TOP_LINE: 'error',
  TOKEN_NOT_TOKEN: 'error', TOKEN_TYPE_MISSING: 'error', TOKEN_TYPE_UNKNOWN: 'warning', TOKEN_TYPE_MISMATCH: 'error',
  TOKEN_MODE_UNKNOWN: 'error', TOKEN_MODE_MISSING: 'warning',
  CSS_NAME_INVALID: 'error', CSS_NAME_COLLISION: 'error', CSS_NAME_CASE_COLLISION: 'warning',
};

const ptr = parts => parts.length ? '/' + parts.map(p => String(p).replace(/~/g, '~0').replace(/\//g, '~1')).join('/') : '';
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const typeOf = v => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);
const RULE_REF = /\b[A-Z]{2}-\d{2}\b/g;
const DIMENSION = /^-?\d+(\.\d+)?(px|rem)$/;
const COLOR = /^(#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(,\s*(0|1|0?\.\d+|1\.0+)\s*)?\))$/i;
const KNOWN_TYPES = new Set(['color', 'dimension', 'number', 'typography', 'fontFamily', 'fontWeight', 'duration', 'cubicBezier', 'strokeStyle', 'border', 'transition', 'shadow', 'gradient']);

export function validateData(dir) {
  const findings = [];
  const add = (code, file, parts, message) => findings.push({ level: CODES[code], code, file, path: ptr(parts), message });
  const docs = {};
  for (const f of FILES) {
    let raw;
    try { raw = readFileSync(join(dir, f), 'utf8'); } catch (e) { add('JSON_UNREADABLE', f, [], `Cannot read file (${e.code || e.message}).`); continue; }
    try { docs[f] = JSON.parse(raw); } catch (e) { add('JSON_PARSE', f, [], `Invalid JSON: ${e.message}`); }
  }
  const field = (file, obj, parts, name, type, required) => {
    if (!(name in obj)) { if (required) add('FIELD_MISSING', file, parts, `Missing required "${name}".`); return false; }
    if (typeOf(obj[name]) !== type) { add('FIELD_TYPE', file, [...parts, name], `"${name}" must be ${type}, got ${typeOf(obj[name])}.`); return false; }
    return true;
  };
  const strArray = (file, obj, parts, name) => {
    if (!field(file, obj, parts, name, 'array', false)) return [];
    obj[name].forEach((v, i) => { if (typeof v !== 'string') add('FIELD_TYPE', file, [...parts, name, i], `"${name}" items must be string, got ${typeOf(v)}.`); });
    return obj[name].filter(v => typeof v === 'string');
  };

  // ---- rules.json: fields used by server fmtRule / check.mjs ----
  const R = 'rules.json';
  const ruleIds = new Set();
  const refs = []; // [file, parts, text-or-id, isText]
  if (R in docs) {
    const rules = docs[R];
    if (!Array.isArray(rules)) add('ROOT_TYPE', R, [], `Root must be an array, got ${typeOf(rules)}.`);
    else {
      const seenId = new Map(), seenKey = new Map();
      rules.forEach((r, i) => {
        const p = [i];
        if (!isObj(r)) return add('FIELD_TYPE', R, p, `Rule must be an object, got ${typeOf(r)}.`);
        const ok = Object.fromEntries(['id', 'section', 'key', 'rule', 'severity'].map(k => [k, field(R, r, p, k, 'string', true)]));
        field(R, r, p, 'ref', 'string', false);
        field(R, r, p, 'check', 'string', false);
        if (ok.id) {
          ruleIds.add(r.id);
          if (!/^[A-Z]{2}-\d{2}$/.test(r.id)) add('RULE_ID_FORMAT', R, [...p, 'id'], `Id "${r.id}" does not follow the XX-NN pattern used for cross-references.`);
          const k = r.id.toLowerCase(); // cockpit_guidelines matches ids case-insensitively
          if (seenId.has(k)) add('RULE_ID_DUPLICATE', R, [...p, 'id'], `Id "${r.id}" duplicates /${seenId.get(k)}/id.`); else seenId.set(k, i);
        }
        if (ok.severity && !['must', 'should'].includes(r.severity)) add('RULE_SEVERITY', R, [...p, 'severity'], `Severity "${r.severity}" is not must or should.`);
        if (ok.key && ok.section) {
          const k = `${r.section}\u0000${r.key}`;
          if (seenKey.has(k)) add('RULE_KEY_DUPLICATE', R, [...p, 'key'], `Key "${r.key}" repeats /${seenKey.get(k)}/key in section "${r.section}".`); else seenKey.set(k, i);
        }
        if (ok.rule) refs.push([R, [...p, 'rule'], r.rule, true]);
        if (typeof r.ref === 'string') refs.push([R, [...p, 'ref'], r.ref, true]);
      });
    }
  }

  // ---- components.json ----
  const C = 'components.json';
  if (C in docs) {
    const lib = docs[C];
    if (!isObj(lib)) add('ROOT_TYPE', C, [], `Root must be an object, got ${typeOf(lib)}.`);
    else {
      if (field(C, lib, [], 'components', 'array', true)) {
        const comps = lib.components;
        comps.forEach((c, i) => {
          const p = ['components', i];
          if (!isObj(c)) return add('FIELD_TYPE', C, p, `Component must be an object, got ${typeOf(c)}.`);
          if (field(C, c, p, 'name', 'string', true) && !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(c.name))
            add('COMPONENT_NAME_CASE', C, [...p, 'name'], `Name "${c.name}" is not kebab-case (BT-04).`);
          field(C, c, p, 'category', 'string', true); // printed by cockpit_component listing
          for (const k of ['library', 'size', 'spec']) field(C, c, p, k, 'string', false);
          strArray(C, c, p, 'aliases'); strArray(C, c, p, 'variants');
          strArray(C, c, p, 'rules').forEach((id, j) => refs.push([C, [...p, 'rules', j], id, false]));
          if (typeof c.spec === 'string') refs.push([C, [...p, 'spec'], c.spec, true]);
          if (field(C, c, p, 'props', 'object', false))
            for (const [k, v] of Object.entries(c.props)) {
              if (!Array.isArray(v)) add('FIELD_TYPE', C, [...p, 'props', k], `props.${k} must be array, got ${typeOf(v)}.`);
              else v.forEach((x, j) => { if (typeof x !== 'string') add('FIELD_TYPE', C, [...p, 'props', k, j], `props.${k} items must be string, got ${typeOf(x)}.`); });
            }
        });
        // Mirror of server.mjs find(): first component whose name, alias, or library (case-insensitive) matches.
        const find = q => comps.findIndex(c => isObj(c) && (c.name === q || (Array.isArray(c.aliases) && c.aliases.includes(q)) || (typeof c.library === 'string' && c.library.toLowerCase() === String(q).toLowerCase())));
        comps.forEach((c, i) => {
          if (!isObj(c)) return;
          const handles = [[c.name, ['components', i, 'name']], ...(Array.isArray(c.aliases) ? c.aliases.map((a, j) => [a, ['components', i, 'aliases', j]]) : [])];
          for (const [q, parts] of handles) {
            if (typeof q !== 'string') continue;
            const hit = find(q);
            if (hit !== i) add('COMPONENT_LOOKUP_CONFLICT', C, parts, `cockpit_component("${q}") resolves to /components/${hit} (${comps[hit].name}), not this component.`);
          }
        });
      }
      if (field(C, lib, [], 'screens', 'array', true)) checkScreens(lib.screens, docs['tokens.json']);
    }
  }

  function checkScreens(screens, tokens) {
    const px = (group, key) => { const v = tokens?.[group]?.[key]?.$value; return typeof v === 'string' && DIMENSION.test(v) && v.endsWith('px') ? Number.parseFloat(v) : undefined; };
    const golden = tokens?.layout?.['golden-split']?.$value;
    const names = new Map();
    screens.forEach((s, i) => {
      const p = ['screens', i];
      if (!isObj(s)) return add('FIELD_TYPE', C, p, `Screen must be an object, got ${typeOf(s)}.`);
      if (field(C, s, p, 'name', 'string', true)) {
        if (names.has(s.name)) add('SCREEN_LOOKUP_CONFLICT', C, [...p, 'name'], `cockpit_screen("${s.name}") resolves to /screens/${names.get(s.name)}.`); else names.set(s.name, i);
      }
      field(C, s, p, 'content', 'string', false);
      const modes = strArray(C, s, p, 'modes');
      if (Array.isArray(s.modes)) {
        s.modes.forEach((m, j) => { if (typeof m === 'string' && !MODES.includes(m)) add('SCREEN_MODE_UNKNOWN', C, [...p, 'modes', j], `Mode "${m}" is not one of ${MODES.join(', ')}.`); });
        const miss = MODES.filter(m => !modes.includes(m));
        if (miss.length) add('SCREEN_MODE_MISSING', C, [...p, 'modes'], `No ${miss.join(', ')} mode; screens provide Day and Night (QA-01).`);
      }
      let W, H;
      if (field(C, s, p, 'canvas', 'string', true)) {
        const m = s.canvas.match(/^(\d+) [×x] (\d+)$/);
        if (!m) add('SCREEN_CANVAS', C, [...p, 'canvas'], `Canvas "${s.canvas}" is not "W × H".`); else { W = +m[1]; H = +m[2]; }
      }
      if (!field(C, s, p, 'layout', 'object', true)) return;
      const L = s.layout, lp = [...p, 'layout'];
      const region = {};
      for (const [k, v] of Object.entries(L)) {
        if (typeof v === 'number') { if (!Number.isInteger(v) || v < 0) add('SCREEN_REGION', C, [...lp, k], `${k} = ${v} is not a whole, non-negative pixel (BG-01).`); continue; }
        if (!isObj(v)) { add('FIELD_TYPE', C, [...lp, k], `Region must be an object or number, got ${typeOf(v)}.`); continue; }
        let ok = true;
        for (const [a, n] of Object.entries(v)) {
          if (!['x', 'y', 'w', 'h'].includes(a)) continue;
          if (typeof n !== 'number' || !Number.isInteger(n) || n < 0) { add('SCREEN_REGION', C, [...lp, k, a], `${k}.${a} = ${JSON.stringify(n)} is not a whole, non-negative pixel (BG-01).`); ok = false; }
        }
        if (!ok) continue;
        region[k] = v;
        if (W != null && v.x != null && v.w != null && v.x + v.w > W) add('SCREEN_REGION', C, [...lp, k], `${k} ends at x = ${v.x + v.w}, past the ${W} px canvas.`);
        if (H != null && v.y != null && v.h != null && v.y + v.h > H) add('SCREEN_REGION', C, [...lp, k], `${k} ends at y = ${v.y + v.h}, past the ${H} px canvas.`);
      }
      // FW-01..FW-05: two full-bleed surfaces, one seam, split ≈ golden.
      const sc = region['scene-panel'], ap = region['app-panel'];
      for (const [k, need] of [['scene-panel', 'x'], ['scene-panel', 'w'], ['app-panel', 'x'], ['app-panel', 'w']])
        if (!(k in L)) { add('SCREEN_SURFACE_MISSING', C, lp, `Missing ${k} (FW-01).`); break; }
        else if (region[k] && region[k][need] == null) add('SCREEN_SURFACE_MISSING', C, [...lp, k], `${k} has no ${need}.`);
      if (sc?.x != null && sc.x !== 0) add('SCREEN_SPLIT', C, [...lp, 'scene-panel', 'x'], `scene-panel starts at x = ${sc.x}; it is full-bleed from the left edge (FW-02).`);
      if (sc?.x != null && sc.w != null && ap?.x != null && ap.x !== sc.x + sc.w) add('SCREEN_SPLIT', C, [...lp, 'app-panel', 'x'], `app-panel starts at x = ${ap.x}, not at the seam ${sc.x + sc.w} (FW-05).`);
      if (W != null && ap?.x != null && ap.w != null && ap.x + ap.w !== W) add('SCREEN_SPLIT', C, [...lp, 'app-panel', 'w'], `app-panel ends at x = ${ap.x + ap.w}, not the right edge ${W} (FW-03).`);
      if (W && sc?.w != null && typeof golden === 'number' && Math.abs(sc.w / W - golden) > 0.01)
        add('SCREEN_GOLDEN_SPLIT', C, [...lp, 'scene-panel', 'w'], `Split ${(sc.w / W).toFixed(4)} is more than 0.01 from tokens layout.golden-split ${golden} (FW-04).`);
      // FW-06 / FW-07 bars and top line, against size tokens.
      const sb = region['status-bar'], dock = region.dock, barH = px('size', 'status-bar-height'), dockH = px('size', 'dock-height'), top = px('size', 'status-bar-top-line');
      if (sb?.y != null && sb.y !== 0) add('SCREEN_BAR', C, [...lp, 'status-bar', 'y'], `status-bar starts at y = ${sb.y}, not 0.`);
      if (sb?.h != null && barH != null && sb.h !== barH) add('SCREEN_BAR', C, [...lp, 'status-bar', 'h'], `status-bar is ${sb.h} px; size.status-bar-height is ${barH}.`);
      if (dock?.h != null && dockH != null && dock.h !== dockH) add('SCREEN_BAR', C, [...lp, 'dock', 'h'], `dock is ${dock.h} px; size.dock-height is ${dockH}.`);
      if (H != null && dock?.y != null && dock.h != null && dock.y + dock.h !== H) add('SCREEN_BAR', C, [...lp, 'dock', 'y'], `dock ends at y = ${dock.y + dock.h}, not the bottom edge ${H}.`);
      if ('top-line' in L && typeof L['top-line'] === 'number' && top != null && L['top-line'] !== top) add('SCREEN_TOP_LINE', C, [...lp, 'top-line'], `top-line ${L['top-line']} differs from size.status-bar-top-line ${top}.`);
    });
  }

  // ---- cross-references to rule ids (only when rules.json loaded) ----
  if (Array.isArray(docs[R]))
    for (const [file, parts, v, isText] of refs)
      for (const id of isText ? (v.match(RULE_REF) || []) : [v])
        if (!ruleIds.has(id)) add('DANGLING_RULE_REF', file, parts, `Rule "${id}" does not exist in rules.json.`);

  // ---- tokens.json (DTCG; flattened as <group>-<key> by server.mjs tokensFor) ----
  const T = 'tokens.json';
  if (T in docs) {
    const tokens = docs[T];
    if (!isObj(tokens)) add('ROOT_TYPE', T, [], `Root must be an object, got ${typeOf(tokens)}.`);
    else {
      const css = new Map(), cssLower = new Map();
      for (const [g, items] of Object.entries(tokens)) {
        if (g.startsWith('$')) continue;
        if (!isObj(items)) { add('FIELD_TYPE', T, [g], `Group must be an object, got ${typeOf(items)}.`); continue; }
        for (const [k, tok] of Object.entries(items)) {
          if (k.startsWith('$')) continue;
          const p = [g, k];
          if (!isObj(tok) || !('$value' in tok)) { add('TOKEN_NOT_TOKEN', T, p, 'Expected a token with $value; tokensFor flattens one group level only.'); continue; }
          const name = `${g}-${k}`;
          if (!/^[A-Za-z0-9_-]+$/.test(name)) add('CSS_NAME_INVALID', T, p, `CSS variable --${name} contains characters tokensFor does not escape.`);
          if (css.has(name)) add('CSS_NAME_COLLISION', T, p, `--${name} is also generated by ${css.get(name)}.`); else css.set(name, ptr(p));
          const lower = name.toLowerCase();
          if (cssLower.has(lower) && cssLower.get(lower)[0] !== name) add('CSS_NAME_CASE_COLLISION', T, p, `--${name} differs only in case from --${cssLower.get(lower)[0]} (${cssLower.get(lower)[1]}).`);
          else if (!cssLower.has(lower)) cssLower.set(lower, [name, ptr(p)]);
          const type = tok.$type ?? items.$type;
          if (type === undefined) { add('TOKEN_TYPE_MISSING', T, p, 'No $type on the token or its group.'); continue; }
          if (typeof type !== 'string') { add('FIELD_TYPE', T, tok.$type !== undefined ? [...p, '$type'] : [g, '$type'], `$type must be string, got ${typeOf(type)}.`); continue; }
          if (!KNOWN_TYPES.has(type)) { add('TOKEN_TYPE_UNKNOWN', T, p, `$type "${type}" is not a DTCG type; value not checked.`); continue; }
          const v = tok.$value, vp = [...p, '$value'];
          if (type !== 'typography' && isObj(v)) { // per-mode value, as read by tokensFor and check.mjs
            const keys = Object.keys(v);
            keys.filter(m => !MODES.includes(m)).forEach(m => add('TOKEN_MODE_UNKNOWN', T, [...vp, m], `Mode "${m}" is not one of ${MODES.join(', ')}.`));
            const miss = MODES.filter(m => !keys.includes(m));
            if (miss.length === MODES.length) add('TOKEN_MODE_UNKNOWN', T, vp, 'Per-mode value has no light or dark entry.');
            else if (miss.length) add('TOKEN_MODE_MISSING', T, vp, `No ${miss.join(', ')} value; cockpit_tokens returns null and the CSS output omits it.`);
            for (const m of keys.filter(x => MODES.includes(x))) checkValue(type, v[m], [...vp, m]);
          } else checkValue(type, v, vp);
        }
      }
    }
  }
  function checkValue(type, v, p) {
    const bad = want => add('TOKEN_TYPE_MISMATCH', T, p, `${JSON.stringify(v)} is not ${want} ($type ${type}).`);
    if (type === 'color') { if (typeof v !== 'string' || !COLOR.test(v.trim())) bad('a hex or rgb()/rgba() color'); }
    else if (type === 'dimension') { if (typeof v !== 'string' || !DIMENSION.test(v)) bad('a single dimension (number + px|rem)'); }
    else if (type === 'number') { if (typeof v !== 'number' || !Number.isFinite(v)) bad('a finite number'); }
    else if (type === 'typography') {
      if (!isObj(v)) return bad('a typography object');
      if (typeof v.fontFamily !== 'string') add('TOKEN_TYPE_MISMATCH', T, p, `typography needs a string fontFamily, got ${typeOf(v.fontFamily)}.`);
      if (typeof v.fontSize !== 'string' || !DIMENSION.test(v.fontSize)) add('TOKEN_TYPE_MISMATCH', T, 'fontSize' in v ? [...p, 'fontSize'] : p, `typography fontSize ${JSON.stringify(v.fontSize)} is not a dimension; tokensFor also uses fontSize to tell typography from per-mode values.`);
      if ('lineHeight' in v && !(typeof v.lineHeight === 'number' || (typeof v.lineHeight === 'string' && DIMENSION.test(v.lineHeight)))) add('TOKEN_TYPE_MISMATCH', T, [...p, 'lineHeight'], `typography lineHeight ${JSON.stringify(v.lineHeight)} is not a number or dimension.`);
    }
  }

  findings.sort((a, b) => a.file.localeCompare(b.file) || a.path.localeCompare(b.path, 'en', { numeric: true }) || a.code.localeCompare(b.code) || a.message.localeCompare(b.message));
  return { findings, stats: stats(docs), errors: findings.filter(f => f.level === 'error').length, warnings: findings.filter(f => f.level === 'warning').length };
}

function stats(docs) {
  const s = {};
  const r = docs['rules.json'];
  if (Array.isArray(r)) s.rules = { total: r.length, sections: new Set(r.map(x => x?.section)).size, must: r.filter(x => x?.severity === 'must').length, should: r.filter(x => x?.severity === 'should').length, withCheck: r.filter(x => x?.check).length };
  const c = docs['components.json'];
  if (isObj(c)) s.components = { components: Array.isArray(c.components) ? c.components.length : 0, screens: Array.isArray(c.screens) ? c.screens.length : 0 };
  const t = docs['tokens.json'];
  if (isObj(t)) {
    const groups = Object.entries(t).filter(([g, v]) => !g.startsWith('$') && isObj(v));
    s.tokens = { groups: groups.length, tokens: groups.reduce((n, [, v]) => n + Object.keys(v).filter(k => !k.startsWith('$')).length, 0) };
  }
  return s;
}

const isMain = (() => { try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
if (isMain) {
  const args = process.argv.slice(2);
  const flags = new Set(args.filter(a => a.startsWith('--')));
  const dirs = args.filter(a => !a.startsWith('--'));
  const unknown = [...flags].filter(f => !['--json', '--strict'].includes(f));
  if (unknown.length || dirs.length > 1) { console.error('usage: node data-qa.mjs [dataDir] [--json] [--strict]'); process.exit(2); }
  const dir = dirs[0] ?? fileURLToPath(new URL('data', import.meta.url));
  const res = validateData(dir);
  if (res.findings.length && res.findings.every(f => f.code === 'JSON_UNREADABLE')) { console.error(`cannot read data files in ${dir}`); process.exit(2); }
  if (flags.has('--json')) console.log(JSON.stringify(res, null, 2));
  else {
    console.log(`data-qa: ${JSON.stringify(res.stats)}`);
    for (const f of res.findings) console.log(`${f.level} ${f.code} ${f.file}#${f.path} ${f.message}`);
    console.log(`data-qa: ${res.errors} error(s), ${res.warnings} warning(s).`);
  }
  process.exit(res.errors || (flags.has('--strict') && res.warnings) ? 1 : 0);
}
