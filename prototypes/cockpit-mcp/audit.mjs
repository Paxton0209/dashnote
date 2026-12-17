// The optional local audit engine is configured by the server operator.
// Requests can select fixtures, never an executable or arbitrary CLI options.
import { spawnSync } from 'node:child_process';
import { realpathSync, statSync } from 'node:fs';
import { extname, isAbsolute, join, relative, sep } from 'node:path';

export const auditTools = ['icon', 'screen'].map(kind => ({
  name: 'audit_' + kind,
  description: kind === 'icon'
    ? 'Check one or more local SVG fixtures using the configured HMI audit engine.'
    : 'Check static HTML or a PNG with a matching JSON sidecar. Use an explicit profile for unmarked regions.',
  inputSchema: {
    type: 'object', additionalProperties: false, required: ['files'],
    properties: {
      files: { type: 'array', minItems: 1, maxItems: 64, items: { type: 'string' },
        description: 'Paths relative to COCKPIT_AUDIT_ROOT. A PNG requires a same-stem .json file.' },
      ...(kind === 'screen' ? {
        profile: { type: 'string', enum: ['hmi', 'web'] },
        mode: { type: 'string', enum: ['Dark', 'Light'] },
      } : {}),
    },
  },
}));

export function runAudit(name, args) {
  const cli = process.env.COCKPIT_AUDIT_CLI;
  const base = process.env.COCKPIT_AUDIT_ROOT;
  if (!cli || !base) throw Error('Set COCKPIT_AUDIT_CLI and COCKPIT_AUDIT_ROOT on the server.');
  const root = realpathSync(base);
  const kind = name === 'audit_icon' ? 'icon' : 'screen';
  const { files, profile, mode } = args;
  if (!Array.isArray(files) || !files.length || files.length > 64) throw Error('Provide 1–64 files.');
  function fixture(input) {
    if (typeof input !== 'string' || isAbsolute(input) || input.includes('+') || input.split(/[\\/]/).some(s => s.startsWith('.')))
      throw Error('Expected a relative fixture path.');
    const file = realpathSync(join(root, input));
    const r = relative(root, file);
    if (isAbsolute(r) || r.startsWith('..' + sep) || r.split(sep).some(s => s.startsWith('.')) || !statSync(file).isFile())
      throw Error('Fixture outside the configured root.');
    return file;
  }
  const argv = [realpathSync(cli), kind, '--stdout'];
  if (profile !== undefined) {
    if (!['hmi', 'web'].includes(profile)) throw Error('Invalid profile.');
    argv.push('--profile', profile);
  }
  if (mode !== undefined) {
    if (!['Dark', 'Light'].includes(mode)) throw Error('Invalid mode.');
    argv.push('--mode', mode);
  }
  for (const input of files) {
    const f = fixture(input), ext = extname(f).toLowerCase();
    if (!(kind === 'icon' ? ['.svg'] : ['.html', '.htm', '.png']).includes(ext)) throw Error('Unsupported fixture type.');
    if (ext === '.png') {
      const side = f.slice(0, -4) + '.json';
      if (fixture(relative(root, side)) !== side) throw Error('Sidecar must be a regular sibling.');
    }
    argv.push(f);
  }
  const result = spawnSync(process.execPath, argv, {
    encoding: 'utf8', timeout: 120000, maxBuffer: 16 * 1024 * 1024,
    windowsHide: true, shell: false,
  });
  if (result.error || ![0, 2].includes(result.status) || !result.stdout)
    throw Error('Local audit failed. Check the engine installation and fixture permissions.');
  return JSON.parse(result.stdout);
}
