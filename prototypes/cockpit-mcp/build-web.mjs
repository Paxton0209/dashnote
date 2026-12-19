import { readFileSync, writeFileSync } from 'node:fs';

const read = path => readFileSync(path, 'utf8');
const template = read('web/template.html');
const sections = {
  RULES: read('data/rules.json'),
  TOKENS: read('data/tokens.json'),
  LIB: read('data/components.json'),
  CHECK: read('check.mjs').replace('export function', 'function'),
  COMPONENTS: read('web/components.js')
};

// Only scan the original template. Neither dollar patterns nor markers in
// embedded JSON and JavaScript should change the generated source.
const missing = new Set(Object.keys(sections));
const marker = new RegExp('/\\*(' + Object.keys(sections).join('|') + ')\\*/', 'g');
const out = template.replace(marker, (_, name) => {
  if (!missing.delete(name)) throw new Error('Duplicate template marker: ' + name);
  return sections[name];
});
if (missing.size) throw new Error('Missing template markers: ' + [...missing].join(', '));
writeFileSync('web/index.html', out);
console.log('built', out.length);
