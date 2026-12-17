import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runAudit } from './audit.mjs';

function server(messages, env = process.env) {
  const res = spawnSync(process.execPath, [fileURLToPath(new URL('server.mjs', import.meta.url))], {
    env, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout: 60000,
    input: messages.map((msg, id) => JSON.stringify({ jsonrpc: '2.0', id, ...msg })).join('\n') + '\n',
  });
  assert.equal(res.status, 0, res.stderr);
  return res.stdout.trim().split('\n').map(line => JSON.parse(line));
}
const call = (name, files) => ({ method: 'tools/call', params: { name, arguments: { files } } });

test('optional tools do not break existing clients', () => {
  const [listing, brief, missing] = server([{ method: 'tools/list' }, call('cockpit_brief', []),
    call('audit_icon', ['sample.svg'])], { ...process.env, COCKPIT_AUDIT_CLI: '' });
  const names = listing.result.tools.map(t => t.name);
  for (const name of ['audit_icon', 'audit_screen', 'cockpit_check']) assert.ok(names.includes(name));
  assert.ok(brief.result.content[0].text.length);
  assert.match(missing.error.message, /COCKPIT_AUDIT_CLI/);
});

test('reject unsafe fixture selectors before invoking the engine', () => {
  const env = { ...process.env, COCKPIT_AUDIT_CLI: fileURLToPath(import.meta.url), COCKPIT_AUDIT_ROOT: process.cwd() };
  for (const file of ['../sample.svg', '.hidden.svg', 'a.png+b.json', '/absolute.svg']) {
    assert.match(server([call('audit_icon', [file])], env)[0].error.message, /relative fixture/);
  }
});

const { AUDIT_SAMPLE_ICON: icon, AUDIT_SAMPLE_SCREEN: screen } = process.env;
test('configured engine returns its real CLI result via stdio', { skip: !icon || !screen }, () => {
  const responses = server([call('audit_icon', [icon]), call('audit_screen', [screen])]);
  for (const [i, response] of responses.entries()) {
    const result = JSON.parse(response.result.content[0].text);
    assert.equal(result.summary.objects, 1);
    assert.equal(result.summary.levels.input, undefined);
    assert.deepEqual(result, runAudit(i ? 'audit_screen' : 'audit_icon', { files: [i ? screen : icon] }));
  }
});
