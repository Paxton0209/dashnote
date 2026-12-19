// stdio protocol regression for the cockpit MCP server (newline-delimited JSON-RPC 2.0).
// Layout-checker behaviour is out of scope here; cockpit_check is only called with an empty layout.
// The optional external audit engine is disabled for every child process.
// Run: node --test protocol.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SERVER = fileURLToPath(new URL('server.mjs', import.meta.url));
const json = f => JSON.parse(readFileSync(new URL(f, import.meta.url), 'utf8'));
const RULES = json('data/rules.json');
const TOKENS = json('data/tokens.json');
const LIB = json('data/components.json');
const PKG = json('package.json');
const BASE_TOOLS = ['cockpit_brief', 'cockpit_guidelines', 'cockpit_tokens', 'cockpit_component', 'cockpit_screen', 'cockpit_check'];
const ENV = { ...process.env, COCKPIT_AUDIT_CLI: '', COCKPIT_AUDIT_ROOT: '' };

const req = (id, method, params) => ({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) });
const note = (method, params) => ({ jsonrpc: '2.0', method, ...(params === undefined ? {} : { params }) });
const callTool = (id, name, args) => req(id, 'tools/call', args === undefined ? { name } : { name, arguments: args });
const line = m => (typeof m === 'string' ? m : JSON.stringify(m)) + '\n';
const delay = ms => new Promise(r => setTimeout(r, ms));

// Real child process; stdout is collected as complete JSON lines.
function start() {
  const child = spawn(process.execPath, [SERVER], { env: ENV, stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '', err = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', d => { out += d; });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', d => { err += d; });
  const kill = setTimeout(() => child.kill('SIGKILL'), 30000);
  const closed = new Promise(res => child.on('close', (code, signal) => { clearTimeout(kill); res({ code, signal, stderr: err }); }));
  const lines = () => out.split('\n').filter(Boolean).map(l => JSON.parse(l));
  return {
    write: s => new Promise((res, rej) => child.stdin.write(s, e => (e ? rej(e) : res()))),
    lines,
    async waitFor(n, ms = 10000) {
      const until = Date.now() + ms;
      while (lines().length < n) { if (Date.now() > until) throw Error(`timed out waiting for ${n} responses, got ${lines().length}`); await delay(5); }
      return lines();
    },
    async end() {
      child.stdin.end();
      const r = await closed;
      return { ...r, responses: lines() };
    },
  };
}

// Write everything in one chunk, close stdin, return all responses after a clean exit.
async function session(messages) {
  const s = start();
  await s.write(messages.map(line).join(''));
  const r = await s.end();
  assert.equal(r.code, 0, `exit ${r.code} ${r.signal || ''} stderr: ${r.stderr}`);
  assert.equal(r.stderr, '');
  for (const res of r.responses) assert.equal(res.jsonrpc, '2.0');
  return r.responses;
}
const byId = (responses, id) => { const r = responses.filter(x => x.id === id); assert.equal(r.length, 1, `one response for id ${JSON.stringify(id)}`); return r[0]; };
const textOf = res => { assert.equal(res.error, undefined, JSON.stringify(res.error)); const c = res.result.content; assert.equal(c.length, 1); assert.equal(c[0].type, 'text'); return c[0].text; };

// Expected tokens, derived independently from the DTCG source by $type.
function expectedTokens(mode) {
  const flat = {};
  for (const [group, items] of Object.entries(TOKENS)) {
    if (group.startsWith('$')) continue;
    for (const [key, tok] of Object.entries(items)) {
      if (key.startsWith('$')) continue;
      const type = tok.$type || items.$type;
      const v = tok.$value;
      flat[`${group}-${key}`] = type === 'typography' || v === null || typeof v !== 'object' ? v : (v[mode] ?? null);
    }
  }
  return flat;
}

test('initialize handshake, then initialized notification gets no response', async () => {
  const r = await session([
    req(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } }),
    note('notifications/initialized'),
    req(2, 'initialize', {}),
    req(3, 'ping'),
  ]);
  assert.deepEqual(r.map(x => x.id), [1, 2, 3]);
  const init = byId(r, 1).result;
  assert.equal(init.protocolVersion, '2025-06-18');
  assert.deepEqual(init.capabilities, { tools: {}, resources: {}, prompts: {} });
  assert.deepEqual(init.serverInfo, { name: 'cockpit-mcp', version: PKG.version });
  assert.match(init.instructions, /cockpit_brief/);
  assert.equal(byId(r, 2).result.protocolVersion, '2025-06-18', 'default when the client sends none');
  assert.deepEqual(byId(r, 3).result, {});
});

test('notifications never produce a response, including unknown methods and tool calls', async () => {
  const r = await session([
    note('notifications/initialized'),
    note('notifications/cancelled', { requestId: 1, reason: 'x' }),
    note('no/such/method'),
    note('tools/call', { name: 'cockpit_brief' }),
    note('tools/call', { name: 'no_such_tool' }),
    req(10, 'ping'),
    note('notifications/progress', { progressToken: 'a', progress: 1 }),
  ]);
  assert.deepEqual(r, [{ jsonrpc: '2.0', id: 10, result: {} }]);
});

test('request ids: 0, strings (incl. empty) and negatives are echoed with their exact type', async () => {
  const ids = [0, 'zero', '0', '', -1, 42];
  const r = await session(ids.map(id => req(id, 'ping')));
  assert.deepEqual(r.map(x => x.id), ids);
  for (const x of r) assert.deepEqual(x.result, {});
  const [t0] = await session([callTool(0, 'cockpit_check', { elements: [] })]);
  assert.equal(t0.id, 0);
  assert.equal(JSON.parse(textOf(t0)).passed, true);
});

test('several messages in one chunk are answered in order', async () => {
  const r = await session([req('a', 'ping'), req('b', 'tools/list'), req('c', 'prompts/list'), req('d', 'resources/list')]);
  assert.deepEqual(r.map(x => x.id), ['a', 'b', 'c', 'd']);
});

test('chunked input: byte-by-byte, split UTF-8, CRLF, blank lines, and streaming replies', async () => {
  const s = start();
  // 1) one request delivered a byte at a time
  for (const b of Buffer.from(line(req(1, 'ping')))) await s.write(Buffer.from([b]));
  assert.equal((await s.waitFor(1))[0].id, 1, 'answered before stdin closes');
  // 2) a multi-byte character split across writes
  const msg = Buffer.from(line(callTool(2, 'cockpit_brief', { task: '空调界面' })));
  const at = msg.indexOf(Buffer.from('调')) + 1; // inside the 3-byte sequence
  await s.write(msg.subarray(0, at)); await delay(20); await s.write(msg.subarray(at));
  // 3) tail of one message + whole message + head of another in one write, CRLF and blank lines
  const m3 = JSON.stringify(req(3, 'ping')), m4 = JSON.stringify(req(4, 'ping')), m5 = JSON.stringify(req(5, 'ping'));
  await s.write(m3.slice(0, 10)); await delay(20);
  await s.write(m3.slice(10) + '\r\n\n   \n' + m4 + '\r\n' + m5.slice(0, 7)); await delay(20);
  await s.write(m5.slice(7) + '\n');
  const all = await s.waitFor(5);
  const r = await s.end();
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stderr, '');
  assert.deepEqual(all.map(x => x.id), [1, 2, 3, 4, 5]);
  assert.match(textOf(all[1]).split('\n')[0], /^# Cockpit design brief — 空调界面$/);
});

test('tools/list exposes the six base tools with object schemas (plus optional audit tools)', async () => {
  const [res] = await session([req(1, 'tools/list')]);
  const tools = res.result.tools;
  const names = tools.map(t => t.name);
  for (const n of [...BASE_TOOLS, 'audit_icon', 'audit_screen']) assert.ok(names.includes(n), n);
  assert.equal(new Set(names).size, names.length, 'unique names');
  for (const t of tools) {
    assert.equal(typeof t.description, 'string'); assert.ok(t.description.length > 10, t.name);
    assert.equal(t.inputSchema.type, 'object', t.name);
  }
  const tool = n => tools.find(t => t.name === n);
  assert.deepEqual(tool('cockpit_tokens').inputSchema.required, ['mode']);
  assert.deepEqual(tool('cockpit_tokens').inputSchema.properties.format.enum, ['json', 'css']);
  assert.deepEqual(tool('cockpit_check').inputSchema.required, ['elements']);
});

test('the six base tools return text content over stdio', async () => {
  const calls = [
    callTool(1, 'cockpit_brief', { task: 'climate control screen' }),
    callTool(2, 'cockpit_brief'),
    callTool(3, 'cockpit_guidelines', {}),
    callTool(4, 'cockpit_tokens', { mode: 'light' }),
    callTool(5, 'cockpit_component', {}),
    callTool(6, 'cockpit_component', { name: 'switch' }),
    callTool(7, 'cockpit_component', { name: 'segment' }),
    callTool(8, 'cockpit_component', { name: 'nope' }),
    callTool(9, 'cockpit_screen', {}),
    callTool(10, 'cockpit_screen', { name: 'settings' }),
    callTool(11, 'cockpit_screen', { name: 'nope' }),
    callTool(12, 'cockpit_check', { elements: [] }),
  ];
  const r = await session(calls);
  assert.deepEqual(r.map(x => x.id), calls.map(c => c.id));
  const t = id => textOf(byId(r, id));

  const brief = t(1);
  assert.match(brief, /^# Cockpit design brief — climate control screen\n/);
  const cited = [...brief.matchAll(/\[([A-Z]{2}-\d{2})\]$/gm)].map(m => m[1]);
  assert.ok(cited.length > 10);
  for (const id of cited) assert.ok(RULES.some(x => x.id === id), id);
  assert.match(t(2), /^# Cockpit design brief\n/);

  const all = t(3).split('\n\n');
  assert.equal(all.length, RULES.length, 'no filter returns every rule');
  assert.deepEqual(all.map(b => b.match(/^\[([A-Z]{2}-\d{2})\]/)[1]), RULES.map(x => x.id));

  assert.ok(Object.keys(JSON.parse(t(4))).length > 0);

  assert.deepEqual(t(5).split('\n').map(l => l.split(' — ')[0]), LIB.components.map(c => c.name));
  const sw = JSON.parse(t(6)), swSrc = LIB.components.find(c => c.name === 'switch');
  assert.equal(sw.size, swSrc.size);
  assert.deepEqual(sw.rules.map(x => x.id), swSrc.rules);
  for (const x of sw.rules) assert.equal(x.rule, RULES.find(y => y.id === x.id).rule);
  assert.equal(JSON.parse(t(7)).name, 'toggle-group', 'alias lookup');
  assert.match(t(8), /^Unknown component "nope"/);

  assert.deepEqual(t(9).split('\n'), LIB.screens.map(s => s.name));
  assert.deepEqual(JSON.parse(t(10)), LIB.screens.find(s => s.name === 'settings'));
  assert.match(t(11), /^Unknown screen\. Available: key-screen-map, settings$/);

  assert.deepEqual(JSON.parse(t(12)), { passed: true, mode: 'light', summary: 'No issues found against the cockpit rules.', violations: [] });
});

test('cockpit_guidelines: lookup by id (case-insensitive), section, query, and no match', async () => {
  const fmt = x => `[${x.id}] ${x.section} · ${x.key} (${x.severity})\n  ${x.rule}${x.ref ? `\n  ref: ${x.ref}` : ''}`;
  const pick = RULES.filter((x, i) => i % 9 === 0); // spread across sections, with and without ref
  const r = await session([
    ...pick.map((x, i) => callTool(i, 'cockpit_guidelines', { id: i % 2 ? x.id.toLowerCase() : x.id })),
    callTool(100, 'cockpit_guidelines', { section: 'icons' }),
    callTool(101, 'cockpit_guidelines', { query: 'GOLDEN' }),
    callTool(102, 'cockpit_guidelines', { id: 'ZZ-99' }),
    callTool(103, 'cockpit_guidelines', { id: 'SC-06', section: 'Framework' }),
  ]);
  pick.forEach((x, i) => assert.equal(textOf(byId(r, i)), fmt(x), x.id));
  assert.equal(textOf(byId(r, 100)), RULES.filter(x => x.section === 'Icons').map(fmt).join('\n\n'));
  assert.equal(textOf(byId(r, 101)), RULES.filter(x => /golden/i.test(`${x.key} ${x.rule} ${x.ref || ''} ${x.section}`)).map(fmt).join('\n\n'));
  const sections = [...new Set(RULES.map(x => x.section))].join(', ');
  assert.equal(textOf(byId(r, 102)), `No matching rules. Sections: ${sections}`);
  assert.equal(textOf(byId(r, 103)), `No matching rules. Sections: ${sections}`, 'filters combine with AND');
});

test('cockpit_tokens JSON and CSS match the DTCG source in both themes', async () => {
  const r = await session([
    callTool(1, 'cockpit_tokens', { mode: 'light' }),
    callTool(2, 'cockpit_tokens', { mode: 'dark' }),
    callTool(3, 'cockpit_tokens', { mode: 'light', format: 'css' }),
    callTool(4, 'cockpit_tokens', { mode: 'dark', format: 'css' }),
    callTool(5, 'cockpit_tokens', { mode: 'light', format: 'json' }),
  ]);
  for (const [id, mode] of [[1, 'light'], [2, 'dark']]) {
    const got = JSON.parse(textOf(byId(r, id))), want = expectedTokens(mode);
    assert.deepEqual(got, want, mode);
    assert.equal(got['color-accent-fill'], TOKENS.color['accent-fill'].$value[mode]);
  }
  assert.deepEqual(JSON.parse(textOf(byId(r, 5))), expectedTokens('light'));
  assert.equal(JSON.parse(textOf(byId(r, 1)))['color-fill-strong-dark'], null, 'dark-only token has no light value');
  assert.notEqual(JSON.parse(textOf(byId(r, 1)))['color-accent-fill'], JSON.parse(textOf(byId(r, 2)))['color-accent-fill']);

  for (const [id, mode] of [[3, 'light'], [4, 'dark']]) {
    const css = textOf(byId(r, id)).split('\n');
    assert.equal(css[0], `:root[data-mode="${mode}"] {`);
    assert.equal(css.at(-1), '}');
    const decl = css.slice(1, -1).map(l => { const m = l.match(/^ {2}--([A-Za-z0-9-]+): (.+);$/); assert.ok(m, `bad line: ${l}`); return [m[1], m[2]]; });
    const got = Object.fromEntries(decl);
    assert.equal(Object.keys(got).length, decl.length, 'no duplicate properties');
    const want = Object.entries(expectedTokens(mode)).filter(([, v]) => v != null);
    assert.deepEqual(Object.keys(got).sort(), want.map(([k]) => k).sort(), mode);
    for (const [k, v] of want) {
      if (typeof v === 'object') assert.equal(got[k], `${v.fontSize}/${v.lineHeight || 'normal'} ${v.fontFamily}`, k);
      else assert.equal(got[k], String(v), k);
    }
  }
});

test('resources: list and read return the data files verbatim', async () => {
  const files = { 'cockpit://rules': RULES, 'cockpit://tokens': TOKENS, 'cockpit://components': LIB };
  const uris = Object.keys(files);
  const r = await session([
    req(1, 'resources/list'),
    ...uris.map((uri, i) => req(10 + i, 'resources/read', { uri })),
    req(20, 'resources/read', { uri: 'cockpit://nope' }),
    req(21, 'ping'),
  ]);
  const list = byId(r, 1).result.resources;
  assert.deepEqual(list.map(x => x.uri), uris);
  for (const x of list) { assert.equal(x.mimeType, 'application/json'); assert.equal(typeof x.name, 'string'); }
  uris.forEach((uri, i) => {
    const { contents } = byId(r, 10 + i).result;
    assert.equal(contents.length, 1);
    assert.equal(contents[0].uri, uri);
    assert.equal(contents[0].mimeType, 'application/json');
    assert.deepEqual(JSON.parse(contents[0].text), files[uri]);
  });
  assert.equal(byId(r, 20).error.code, -32602);
  assert.deepEqual(byId(r, 21).result, {});
});

test('prompts: list and get, consistent with cockpit_brief', async () => {
  const r = await session([
    req(1, 'prompts/list'),
    req(2, 'prompts/get', { name: 'design_cockpit_screen', arguments: { task: 'seat heating' } }),
    callTool(3, 'cockpit_brief', { task: 'seat heating' }),
  ]);
  const [p] = byId(r, 1).result.prompts;
  assert.equal(byId(r, 1).result.prompts.length, 1);
  assert.equal(p.name, 'design_cockpit_screen');
  assert.deepEqual(p.arguments, [{ name: 'task', description: 'Screen to design', required: true }]);
  const { messages } = byId(r, 2).result;
  assert.equal(messages.length, 1);
  assert.equal(messages[0].role, 'user');
  assert.equal(messages[0].content.type, 'text');
  assert.equal(messages[0].content.text, textOf(byId(r, 3)) + '\n\nNow design: seat heating.');
});

test('errors do not stop the loop: unknown tool/method, parse errors, invalid shapes', async () => {
  const r = await session([
    callTool(1, 'no_such_tool', {}),
    req(2, 'ping'),
    req(3, 'no/such/method'),
    req(4, 'ping'),
    '{"jsonrpc":"2.0","id":5,"method":"ping"',          // truncated JSON → parse error, id unknown
    req(6, 'ping'),
    'null', '42', '"text"', '[]', 'true',               // valid JSON, not a request object
    req(7, 'ping'),
    req(8, 'tools/call', null),                          // params null
    callTool(9, 'cockpit_guidelines', { id: 7 }),        // wrong argument type
    callTool(10, 'cockpit_check', { elements: 5 }),      // not iterable
    callTool(11, 'cockpit_brief', null),                 // arguments null
    req(12, 'ping'),
    callTool(13, 'cockpit_component', { name: 'switch' }),
  ]);
  assert.deepEqual(r.map(x => x.id), [1, 2, 3, 4, null, 6, 7, 8, 9, 10, 11, 12, 13]);
  assert.deepEqual(byId(r, 1).error, { code: -32602, message: 'Unknown tool: no_such_tool' });
  assert.deepEqual(byId(r, 3).error, { code: -32601, message: 'Method not found: no/such/method' });
  assert.deepEqual(byId(r, null).error, { code: -32700, message: 'Parse error' });
  for (const id of [8, 9, 10, 11]) {
    const e = byId(r, id);
    assert.equal(e.result, undefined, `id ${id} should fail`);
    assert.equal(typeof e.error.code, 'number'); assert.equal(typeof e.error.message, 'string');
  }
  for (const id of [2, 4, 6, 7, 12]) assert.deepEqual(byId(r, id).result, {});
  assert.equal(JSON.parse(textOf(byId(r, 13))).name, 'switch');
});

test('audit tools are disabled without configuration and the session continues', async () => {
  const r = await session([callTool(1, 'audit_icon', { files: ['a.svg'] }), req(2, 'ping')]);
  assert.match(byId(r, 1).error.message, /COCKPIT_AUDIT_CLI/);
  assert.deepEqual(byId(r, 2).result, {});
});
