import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('build-web.mjs', import.meta.url));
const template = 'const RULES=/*RULES*/;\nconst TOKENS=/*TOKENS*/;\nconst LIB=/*LIB*/;\n/*CHECK*/\n/*COMPONENTS*/';
const files = ['data/rules.json', 'data/tokens.json', 'data/components.json'];

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), '构建 test '));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  for (const path of ['web', 'data']) mkdirSync(join(dir, path));
  const write = (name, value) => writeFileSync(join(dir, name), value);
  for (const f of files) write(f, '{}');
  write('check.mjs', 'export function check() {}');
  write('web/components.js', '// components');
  write('web/index.html', 'previous');
  return {
    write,
    build(html = template) {
      write('web/template.html', html);
      return spawnSync(process.execPath, [script], {cwd: dir, encoding: 'utf8'});
    },
    output: () => readFileSync(join(dir, 'web/index.html'), 'utf8')
  };
}

test('all five inputs are inserted literally, once, without interpreting nested markers', t => {
  const {write, build, output} = fixture(t);
  const tricky = "$& $$ $' $` $1 /*RULES*/ /*TOKENS*/ /*LIB*/ /*CHECK*/ /*COMPONENTS*/ 中文";
  const values = files.map(file => JSON.stringify({file, tricky}));
  files.forEach((f, i) => write(f, values[i]));
  write('check.mjs', 'export function check() {} //' + tricky);
  write('web/components.js', '//' + tricky);
  const result = build();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(output(), ['const RULES='+values[0]+';', 'const TOKENS='+values[1]+';',
    'const LIB='+values[2]+';', 'function check() {} //'+tricky, '//'+tricky].join('\n'));
});

for (const name of ['RULES', 'TOKENS', 'LIB', 'CHECK', 'COMPONENTS']) {
  const marker = '/*' + name + '*/';
  for (const count of [0,2]) test(name + ' occurs ' + count + ' times', t => {
    const {build, output} = fixture(t);
    const r = build(template.replace(marker, marker.repeat(count)));
    assert.equal(r.status, 1);
    assert.match(r.stderr, new RegExp(name));
    assert.equal(output(), 'previous');
  });
}
