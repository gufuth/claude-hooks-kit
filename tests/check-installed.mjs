// Runs the copy of the plugin that Claude Code installed, not this checkout.
// Used by .github/workflows/install.yml after `claude plugin install`.
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const config = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const installed = JSON.parse(fs.readFileSync(path.join(config, 'plugins', 'installed_plugins.json'), 'utf8'));
const entry = [installed.plugins['hooks-kit@claude-hooks-kit']].flat()[0];
const root = entry.installPath;
console.log(`installed at ${root}`);

const hooks = JSON.parse(fs.readFileSync(path.join(root, 'hooks', 'hooks.json'), 'utf8')).hooks;
const run = (script, payload) => {
  const command = Object.values(hooks).flat().flatMap(g => g.hooks).map(h => h.command).find(c => c.includes(script));
  const r = spawnSync(command.replaceAll('${CLAUDE_PLUGIN_ROOT}', root.replace(/\\/g, '/')),
    { shell: true, encoding: 'utf8', input: JSON.stringify(payload), env: { ...process.env, CLAUDE_PLUGIN_ROOT: root } });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
};

let failed = 0;
const check = (name, ok, out) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '  -> ' + out}`); if (!ok) failed++; };

const cwd = process.cwd();
let r = run('pretool-guard.mjs', { tool_name: 'Write', tool_input: { file_path: path.join(cwd, '.env'), content: 'x' }, cwd });
check('installed pretool-guard blocks writing .env', r.code === 2, r.out);
r = run('pretool-guard.mjs', { tool_name: 'Bash', tool_input: { command: 'ls' }, cwd });
check('installed pretool-guard allows ls', r.code === 0, r.out);
r = run('rm_guard.py', { tool_name: 'Bash', tool_input: { command: 'rm -rf /opt/somewhere/else' }, cwd });
check('installed rm_guard asks about a delete outside the project', r.code === 0 && /ask/i.test(r.out), r.out);
r = run('brand-contract-check.mjs', { cwd });
check('installed brand-contract-check is quiet without a contract', r.code === 0, r.out);
for (const s of ['evidence-check', 'check-with-the-community']) check(`skill ${s} is installed`, fs.existsSync(path.join(root, 'skills', s, 'SKILL.md')), '');
process.exit(failed ? 1 : 0);
