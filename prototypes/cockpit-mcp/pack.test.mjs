// Offline package acceptance for cockpit-mcp.
// Packs the real package with `npm pack --ignore-scripts --offline`, inspects the tarball,
// installs it into a temporary prefix (never global, no lifecycle scripts) and unpacks it,
// then drives the installed bin over stdio from cwds with spaces and CJK characters.
// Minimal broken packages prove the checks fail when they should.
// Zero dependencies; Node 18+. The external audit engine is disabled. Run: node --test pack.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, parse, posix, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

const HERE = dirname(fileURLToPath(import.meta.url));
const WIN = process.platform === 'win32';
const NPM_TIMEOUT = 120000, RUN_TIMEOUT = 30000;
const BASE_TOOLS = ['cockpit_brief', 'cockpit_guidelines', 'cockpit_tokens', 'cockpit_component', 'cockpit_screen', 'cockpit_check'];
const RESIDUE = /(^|\/)(test|tests|__tests__|web|node_modules|\.git|\.github|coverage)\/|\.test\.[cm]?js$|^build-web\.mjs$|^data-qa\.mjs$|\.tgz$|\.log$|(^|\/)\.(DS_Store|env[^/]*|npmrc)$|~$|\.swp$/;

// ---------- npm, sandboxed ----------
function findNpm() {
  const cands = [join(dirname(process.execPath), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')];
  const cli = cands.find(existsSync);
  const viaCli = cli && { cmd: process.execPath, pre: [cli], shell: false };
  const viaPath = { cmd: WIN ? 'npm.cmd' : 'npm', pre: [], shell: WIN };
  for (const n of [viaCli, viaPath].filter(Boolean)) {
    const r = spawnSync(n.cmd, [...n.pre, '--version'], { encoding: 'utf8', timeout: NPM_TIMEOUT, shell: n.shell });
    if (r.status === 0) return { ...n, version: r.stdout.trim() };
  }
  return null;
}
const NPM = findNpm();

function npmEnv(sandbox) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^npm_/i.test(k)));
  mkdirSync(join(sandbox, 'npm-cache'), { recursive: true });
  writeFileSync(join(sandbox, 'npmrc-user'), '');
  writeFileSync(join(sandbox, 'npmrc-global'), '');
  return { ...env,
    npm_config_cache: join(sandbox, 'npm-cache'), npm_config_userconfig: join(sandbox, 'npmrc-user'), npm_config_globalconfig: join(sandbox, 'npmrc-global'),
    npm_config_offline: 'true', npm_config_ignore_scripts: 'true', npm_config_global: 'false',
    npm_config_audit: 'false', npm_config_fund: 'false', npm_config_update_notifier: 'false',
    npm_config_registry: 'http://127.0.0.1:9/', npm_config_loglevel: 'warn' };
}
function npm(args, cwd, sandbox) {
  const r = spawnSync(NPM.cmd, [...NPM.pre, ...args], { cwd, env: npmEnv(sandbox), encoding: 'utf8', timeout: NPM_TIMEOUT, killSignal: 'SIGKILL', shell: NPM.shell, maxBuffer: 32 * 1024 * 1024 });
  if (r.error) throw r.error;
  return r;
}
function pack(srcDir, outDir, sandbox) {
  mkdirSync(outDir, { recursive: true });
  const r = npm(['pack', '--ignore-scripts', '--offline', '--json', '--pack-destination', outDir], srcDir, sandbox);
  assert.equal(r.status, 0, `npm pack failed: ${r.stderr}`);
  const [manifest] = JSON.parse(r.stdout);
  return { tgz: join(outDir, manifest.filename), manifest, stderr: r.stderr };
}
function install(tgz, prefix, sandbox) {
  mkdirSync(prefix, { recursive: true });
  const r = npm(['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', '--no-save', '--no-package-lock', '--prefix', prefix, tgz], prefix, sandbox);
  assert.equal(r.status, 0, `npm install failed: ${r.stderr}`);
  return r;
}

// ---------- tarball (gzip + ustar/pax), no system tar ----------
function readTgz(file) {
  const buf = gunzipSync(readFileSync(file));
  const entries = [];
  let pax = {};
  const str = (o, n) => buf.toString('utf8', o, o + n).replace(/\0.*$/s, '');
  const oct = (o, n) => parseInt(str(o, n).trim() || '0', 8);
  for (let off = 0; off + 512 <= buf.length;) {
    if (buf.subarray(off, off + 512).every(b => b === 0)) break;
    const size = oct(off + 124, 12), type = str(off + 156, 1) || '0';
    const prefix = str(off + 345, 155), name = str(off + 0, 100);
    const data = buf.subarray(off + 512, off + 512 + size);
    off += 512 + Math.ceil(size / 512) * 512;
    if (type === 'x') { // pax extended header for the next entry
      for (const rec of data.toString('utf8').split('\n')) { const m = rec.match(/^\d+ ([^=]+)=(.*)$/s); if (m) pax[m[1]] = m[2]; }
      continue;
    }
    if (type === 'g') continue;
    const full = pax.path || (prefix ? `${prefix}/${name}` : name);
    pax = {};
    entries.push({ path: full.replace(/^package\//, ''), root: full.split('/')[0], mode: oct(off - 512 - Math.ceil(size / 512) * 512 + 100, 8), type, data: Buffer.from(data) });
  }
  return entries;
}
function extract(entries, dir) {
  for (const e of entries) {
    if (e.type !== '0') continue;
    const f = join(dir, ...e.path.split('/'));
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, e.data);
    if (!WIN) chmodSync(f, e.mode & 0o777);
  }
}

// ---------- what the package must contain ----------
function runtimeFiles(srcDir) {
  const pkg = JSON.parse(readFileSync(join(srcDir, 'package.json'), 'utf8'));
  const bins = typeof pkg.bin === 'string' ? { [pkg.name]: pkg.bin } : (pkg.bin || {});
  const binFiles = [...new Set(Object.values(bins).map(b => posix.normalize(b)))];
  const need = new Set(binFiles);
  const queue = [...binFiles];
  while (queue.length) { // transitive static and dynamic relative imports
    const f = queue.shift();
    let src; try { src = readFileSync(join(srcDir, f), 'utf8'); } catch { continue; }
    for (const m of src.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)['"](\.{1,2}\/[^'"]+)['"]/g)) {
      const dep = posix.normalize(posix.join(posix.dirname(f), m[1]));
      if (!need.has(dep)) { need.add(dep); queue.push(dep); }
    }
  }
  const dataDir = join(srcDir, 'data');
  if (existsSync(dataDir)) for (const f of readdirSync(dataDir)) if (statSync(join(dataDir, f)).isFile()) need.add(`data/${f}`);
  return { pkg, bins, binFiles, need: [...need].sort() };
}

// Returns a list of problems; [] means the tarball is acceptable.
function auditTarball(entries, srcDir) {
  const problems = [];
  const { pkg, binFiles, need } = runtimeFiles(srcDir);
  const byPath = new Map(entries.map(e => [e.path, e]));
  for (const e of entries) {
    if (e.root !== 'package') problems.push(`ROOT ${e.path}: entry outside package/`);
    if (e.type !== '0') problems.push(`NON_FILE ${e.path}: tar type ${e.type}`);
    if (RESIDUE.test(e.path)) problems.push(`DEV_RESIDUE ${e.path}`);
  }
  for (const f of need) if (!byPath.has(f)) problems.push(`MISSING_FILE ${f}`);
  const allowed = new Set([...need, 'package.json']);
  for (const e of entries) if (!allowed.has(e.path) && !/^(README|LICEN[CS]E|CHANGELOG)(\.[a-z]+)?$/i.test(e.path)) problems.push(`UNEXPECTED_FILE ${e.path}`);
  for (const b of binFiles) {
    const e = byPath.get(b);
    if (!e) continue;
    if (!WIN && (e.mode & 0o111) === 0) problems.push(`BIN_MODE ${b}: mode ${e.mode.toString(8)} has no execute bit`);
    if (!/^#!\/usr\/bin\/env node\r?\n/.test(e.data.toString('utf8', 0, 64))) problems.push(`SHEBANG ${b}: first line is not #!/usr/bin/env node`);
  }
  for (const e of entries) {
    if (e.path === 'package.json' || !need.includes(e.path)) continue;
    const src = join(srcDir, ...e.path.split('/'));
    if (existsSync(src) && !readFileSync(src).equals(e.data)) problems.push(`CONTENT_DIFF ${e.path}: differs from source`);
  }
  const pj = byPath.get('package.json');
  if (!pj) problems.push('MISSING_FILE package.json');
  else {
    const p = JSON.parse(pj.data.toString('utf8'));
    for (const k of ['name', 'version', 'type', 'bin']) if (JSON.stringify(p[k]) !== JSON.stringify(pkg[k])) problems.push(`PACKAGE_JSON ${k} differs from source`);
    if (p.type !== 'module') problems.push('PACKAGE_JSON type is not module (server is ESM .mjs)');
  }
  return problems;
}

// ---------- stdio smoke test of a launched server ----------
function smoke(cmd, args, cwd, srcDir) {
  const problems = [];
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(npm_|AUDIT_SAMPLE_)/i.test(k)));
  Object.assign(env, { COCKPIT_AUDIT_CLI: '', COCKPIT_AUDIT_ROOT: '' });
  const call = (id, name, a) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: a } });
  const msgs = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'packqa', version: '0' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { jsonrpc: '2.0', id: 3, method: 'resources/list' },
    ...['rules', 'tokens', 'components'].map((r, i) => ({ jsonrpc: '2.0', id: 10 + i, method: 'resources/read', params: { uri: `cockpit://${r}` } })),
    call(20, 'cockpit_brief', { task: '空调 界面' }),
    call(21, 'cockpit_guidelines', { id: 'FW-04' }),
    call(22, 'cockpit_tokens', { mode: 'dark', format: 'css' }),
    call(23, 'cockpit_component', { name: 'switch' }),
    call(24, 'cockpit_screen', { name: 'settings' }),
    call(25, 'cockpit_check', { elements: [] }),
    call(26, 'audit_icon', { files: ['a.svg'] }),
    { jsonrpc: '2.0', id: 27, method: 'prompts/list' },
  ];
  const r = spawnSync(cmd, args, { cwd, env, encoding: 'utf8', timeout: RUN_TIMEOUT, killSignal: 'SIGKILL', shell: WIN && /\.cmd$/i.test(cmd),
    input: msgs.map(m => JSON.stringify(m)).join('\n') + '\n', maxBuffer: 16 * 1024 * 1024 });
  if (r.error) return [`SPAWN ${r.error.code || r.error.message}`];
  if (r.status !== 0) problems.push(`EXIT ${r.status ?? r.signal}`);
  if (r.stderr) problems.push(`STDERR ${r.stderr.split('\n').find(l => /Error|error:/.test(l)) || r.stderr.slice(0, 200)}`);
  let res;
  try { res = new Map(r.stdout.split('\n').filter(Boolean).map(l => { const j = JSON.parse(l); return [j.id, j]; })); } catch (e) { return [...problems, `STDOUT not JSON lines: ${e.message}`]; }
  const ok = id => { const x = res.get(id); if (!x) problems.push(`NO_RESPONSE ${id}`); else if (x.error && id !== 26) problems.push(`ERROR ${id} ${x.error.message}`); return x?.result; };
  const text = id => ok(id)?.content?.[0]?.text;
  const pkg = JSON.parse(readFileSync(join(srcDir, 'package.json'), 'utf8'));
  const init = ok(1);
  if (init && (init.serverInfo?.name !== pkg.name || init.serverInfo?.version !== pkg.version)) problems.push(`INIT serverInfo ${JSON.stringify(init.serverInfo)} ≠ ${pkg.name}@${pkg.version}`);
  if (res.size !== msgs.filter(m => 'id' in m).length && res.size > 0) problems.push(`RESPONSES ${res.size}`);
  const names = (ok(2)?.tools || []).map(t => t.name);
  for (const n of [...BASE_TOOLS, 'audit_icon', 'audit_screen']) if (res.get(2) && !names.includes(n)) problems.push(`TOOLS missing ${n}`);
  ['rules', 'tokens', 'components'].forEach((name, i) => {
    const c = ok(10 + i)?.contents?.[0];
    if (!c) return;
    const want = JSON.parse(readFileSync(join(srcDir, 'data', `${name}.json`), 'utf8'));
    if (JSON.stringify(JSON.parse(c.text)) !== JSON.stringify(want)) problems.push(`RESOURCE ${name} differs from data/${name}.json`);
  });
  const brief = text(20); if (brief !== undefined && !brief.startsWith('# Cockpit design brief — 空调 界面')) problems.push('BRIEF unexpected text');
  const fw = text(21); if (fw !== undefined && !fw.startsWith('[FW-04] Framework')) problems.push('GUIDELINES FW-04 not returned');
  const css = text(22); if (css !== undefined && !css.startsWith(':root[data-mode="dark"] {') ) problems.push('TOKENS css header');
  const sw = text(23); if (sw !== undefined && JSON.parse(sw).name !== 'switch') problems.push('COMPONENT switch');
  const sc = text(24); if (sc !== undefined && JSON.parse(sc).canvas !== '1920 × 1200') problems.push('SCREEN settings');
  const chk = text(25); if (chk !== undefined && JSON.parse(chk).passed !== true) problems.push('CHECK empty layout should pass');
  const audit = res.get(26); if (audit && !/COCKPIT_AUDIT_CLI/.test(audit.error?.message || '')) problems.push('AUDIT engine not disabled');
  if (res.get(27) && ok(27)?.prompts?.[0]?.name !== 'design_cockpit_screen') problems.push('PROMPTS list');
  return problems;
}

function binPath(prefix, name) {
  return join(prefix, 'node_modules', '.bin', WIN ? `${name}.cmd` : name);
}
function listTree(dir, base = dir, out = []) { // manual walk: readdirSync({ recursive }) needs Node 18.17+
  for (const n of readdirSync(dir).sort()) {
    const f = join(dir, n), s = statSync(f);
    out.push(`${relative(base, f).split(sep).join('/')}|${s.size}|${s.mtimeMs}|${s.mode}`);
    if (s.isDirectory()) listTree(f, base, out);
  }
  return out;
}
function sandbox(label) { return mkdtempSync(join(tmpdir(), `packqa ${label} 验收 `)); }
function stage(root) { // copy of the source package for building broken variants
  const dir = join(root, 'stage 源码');
  cpSync(HERE, dir, { recursive: true, filter: s => !/(^|[\\/])(node_modules|\.git)([\\/]|$)|\.tgz$/.test(relative(HERE, s)) });
  return dir;
}
const editJson = (dir, f, fn) => { const p = join(dir, f); const j = JSON.parse(readFileSync(p, 'utf8')); fn(j); writeFileSync(p, JSON.stringify(j, null, 2) + '\n'); };

// ---------- the real package ----------
test('real package: pack, inspect, install, unpack and run from any cwd', { skip: !NPM && 'npm not found', timeout: 600000 }, t => {
  const root = sandbox('real');
  try {
    t.diagnostic(`node ${process.version}, npm ${NPM.version}, platform ${process.platform}`);
    const before = listTree(HERE);
    const { tgz, manifest, stderr } = pack(HERE, join(root, 'out 输出'), root);
    assert.deepEqual(listTree(HERE), before, 'npm pack must not change the source tree');
    assert.equal(stderr.trim(), '', `npm pack warnings: ${stderr}`);

    const entries = readTgz(tgz);
    assert.deepEqual(entries.map(e => e.path).sort(), manifest.files.map(f => f.path).sort(), 'own tar reader agrees with npm --json');
    assert.deepEqual(auditTarball(entries, HERE), []);
    const { need, binFiles, pkg } = runtimeFiles(HERE);
    t.diagnostic(`tarball ${manifest.filename}: ${entries.length} files, ${manifest.size} bytes; required: ${need.join(', ')}`);
    for (const e of entries) t.diagnostic(`  ${e.mode.toString(8)} ${e.path}`);
    if (!entries.some(e => /^LICEN[CS]E/i.test(e.path))) t.diagnostic(`note: package.json declares license "${pkg.license}" but no LICENSE file is shipped`);
    if (!WIN) {
      const srcMode = statSync(join(HERE, binFiles[0])).mode & 0o777;
      t.diagnostic(`source ${binFiles[0]} mode ${srcMode.toString(8)} (snapshots may lose it); tarball mode ${entries.find(e => e.path === binFiles[0]).mode.toString(8)}`);
    }

    // install into a local prefix whose path has spaces and CJK characters
    const prefix = join(root, '安装 目录 with space');
    install(tgz, prefix, root);
    const installed = join(prefix, 'node_modules', pkg.name);
    assert.deepEqual(readdirSync(join(prefix, 'node_modules')).filter(n => !n.startsWith('.')), [pkg.name], 'only this package, locally');
    for (const f of need) assert.ok(existsSync(join(installed, ...f.split('/'))), `installed ${f}`);
    const bin = binPath(prefix, Object.keys(runtimeFiles(HERE).bins)[0]);
    assert.ok(existsSync(bin), `bin link ${bin}`);
    if (!WIN) assert.ok(statSync(bin).mode & 0o111, 'installed bin is executable');

    const cwds = [join(root, '任意 工作 目录'), parse(root).root, tmpdir()];
    for (const c of cwds) { mkdirSync(c, { recursive: true }); assert.deepEqual(smoke(bin, [], c, HERE), [], `installed bin from cwd ${c}`); }

    // unpack without npm and launch the raw files
    const un = join(root, '解包 目录');
    extract(entries, un);
    assert.deepEqual(smoke(process.execPath, [join(un, binFiles[0])], cwds[0], HERE), [], 'node <unpacked server>');
    if (!WIN) assert.deepEqual(smoke(join(un, binFiles[0]), [], cwds[0], HERE), [], 'direct exec of unpacked bin (shebang + mode)');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// ---------- minimal broken packages: the checks must fail ----------
const BROKEN = [
  ['files list drops data/', d => editJson(d, 'package.json', p => { p.files = p.files.filter(f => f !== 'data'); }),
    { tar: [/^MISSING_FILE data\/components\.json$/, /^MISSING_FILE data\/rules\.json$/, /^MISSING_FILE data\/tokens\.json$/], run: /EXIT|STDERR/ }],
  ['files list drops a module (check.mjs)', d => editJson(d, 'package.json', p => { p.files = p.files.filter(f => f !== 'check.mjs'); }),
    { tar: [/^MISSING_FILE check\.mjs$/], run: /EXIT|STDERR/ }],
  ['bin points to a missing file', d => editJson(d, 'package.json', p => { p.bin = { 'cockpit-mcp': 'missing.mjs' }; }),
    { tar: [/^MISSING_FILE missing\.mjs$/], run: /SPAWN|EXIT/ }],
  ['bin without shebang', d => { const f = join(d, 'server.mjs'); writeFileSync(f, readFileSync(f, 'utf8').replace(/^#![^\n]*\n/, '')); },
    { tar: [/^SHEBANG server\.mjs/], run: WIN ? null : /EXIT|STDERR|SPAWN/ }],
  ['test files and build script shipped', d => editJson(d, 'package.json', p => { p.files.push('*.test.mjs', 'build-web.mjs'); }),
    { tar: [/^DEV_RESIDUE audit\.test\.mjs$/, /^DEV_RESIDUE build-web\.mjs$/], run: null }],
];

for (const [name, mutate, expect] of BROKEN) {
  test(`broken package is rejected: ${name}`, { skip: !NPM && 'npm not found', timeout: 300000 }, t => {
    const root = sandbox('broken');
    try {
      const src = stage(root);
      mutate(src);
      const { tgz } = pack(src, join(root, 'out'), root);
      const entries = readTgz(tgz);
      const problems = auditTarball(entries, src);
      t.diagnostic(`tarball problems: ${problems.join(' | ')}`);
      for (const re of expect.tar) assert.ok(problems.some(p => re.test(p)), `${re} in ${JSON.stringify(problems)}`);
      if (!expect.run) return;
      const prefix = join(root, '安装 目录');
      install(tgz, prefix, root);
      const runProblems = smoke(binPath(prefix, 'cockpit-mcp'), [], root, src);
      t.diagnostic(`run problems: ${runProblems.slice(0, 3).join(' | ')}`);
      assert.ok(runProblems.some(p => expect.run.test(p)), `run should fail: ${JSON.stringify(runProblems)}`);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}

test('broken tarballs built in memory are rejected: no execute bit, tampered content, odd entries', { skip: !NPM && 'npm not found', timeout: 300000 }, () => {
  const root = sandbox('memory');
  try {
    const { tgz } = pack(HERE, join(root, 'out'), root);
    const good = readTgz(tgz);
    const clone = () => good.map(e => ({ ...e, data: Buffer.from(e.data) }));
    const bin = runtimeFiles(HERE).binFiles[0];
    const variants = [
      [e => { e.find(x => x.path === bin).mode = 0o644; }, WIN ? null : /^BIN_MODE server\.mjs/],
      [e => { const d = e.find(x => x.path === 'data/tokens.json'); d.data = Buffer.concat([d.data, Buffer.from(' ')]); }, /^CONTENT_DIFF data\/tokens\.json/],
      [e => { e.push({ path: 'web/index.html', root: 'package', mode: 0o644, type: '0', data: Buffer.from('x') }); }, /^DEV_RESIDUE web\/index\.html$/],
      [e => { e.push({ path: 'notes.txt', root: 'package', mode: 0o644, type: '0', data: Buffer.from('x') }); }, /^UNEXPECTED_FILE notes\.txt$/],
      [e => { e.push({ path: 'link', root: 'package', mode: 0o777, type: '2', data: Buffer.alloc(0) }); }, /^NON_FILE link/],
      [e => { e.push({ path: '../evil', root: 'other', mode: 0o644, type: '0', data: Buffer.alloc(0) }); }, /^ROOT /],
      [e => { const p = e.find(x => x.path === 'package.json'); const j = JSON.parse(p.data); j.type = 'commonjs'; p.data = Buffer.from(JSON.stringify(j)); }, /^PACKAGE_JSON type/],
      [e => { e.splice(e.findIndex(x => x.path === 'audit.mjs'), 1); }, /^MISSING_FILE audit\.mjs$/],
    ];
    for (const [mutate, re] of variants) {
      if (!re) continue;
      const e = clone(); mutate(e);
      const problems = auditTarball(e, HERE);
      assert.ok(problems.some(p => re.test(p)), `${re} in ${JSON.stringify(problems)}`);
    }
    if (!WIN) { // an unpacked bin without the execute bit cannot be launched directly
      const e = clone(); e.find(x => x.path === bin).mode = 0o644;
      const un = join(root, '解包'); extract(e, un);
      assert.ok(smoke(join(un, bin), [], root, HERE).some(p => /^SPAWN EACCES/.test(p)));
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('no temp directories are left behind', { skip: !NPM && 'npm not found' }, () => {
  assert.deepEqual(readdirSync(tmpdir()).filter(n => n.startsWith('packqa ')), []);
});
