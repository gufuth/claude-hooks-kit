// Behavior tests for the guard hooks. Run: node tests/run-tests.mjs
// Each case pipes a hook-event JSON to the hook and checks the exit code / output.
import { spawnSync } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const hook = f => path.join(root, 'hooks', f);
const tmp = process.env.TEMP || process.env.TMPDIR || '/tmp';
const project = path.join(tmp, 'kit-test-project');
let failed = 0;

function run(cmd, args, payload) {
  const r = spawnSync(cmd, args, { input: JSON.stringify(payload), encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', CLAUDE_PROJECT_DIR: project } });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
}
function check(name, ok, detail) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '  -> ' + detail}`);
  if (!ok) failed++;
}

// pretool-guard: exit 2 blocks, exit 0 allows
const pg = (tool, input) => run('node', [hook('pretool-guard.mjs')], { tool_name: tool, tool_input: input, cwd: project });
let r = pg('Bash', { command: 'echo KEY=1 > .env' });
check('pretool-guard blocks a shell write to .env', r.code === 2, r.out);
r = pg('Edit', { file_path: path.join(project, '.env'), old_string: 'a', new_string: 'b' });
check('pretool-guard blocks an Edit on .env', r.code === 2, r.out);
r = pg('Bash', { command: 'echo KEY=1 > .env.example' });
check('pretool-guard allows writing .env.example', r.code === 0, r.out);
r = pg('Write', { file_path: path.join(project, 'id_rsa'), content: 'x' });
check('pretool-guard blocks writing a private key file', r.code === 2, r.out);
r = pg('Bash', { command: 'ls src' });
check('pretool-guard allows a plain ls', r.code === 0, r.out);
r = pg('Bash', { command: 'rm -rf ~' });
check('pretool-guard blocks deleting the home folder', r.code === 2, r.out);

// rm_guard: prints a JSON decision. Silent allow = no "ask"/"deny"; unsure = asks.
const rg = command => run('python', [hook('rm_guard.py')], { tool_name: 'Bash', tool_input: { command }, cwd: project });
r = rg('rm -rf /c/Users/someone/Documents/x');
check('rm_guard asks about a delete outside the project', /ask|deny|block/i.test(r.out) || r.code === 2, r.out);
r = rg('ls -la');
check('rm_guard ignores a non-delete', r.code === 0 && !/ask|deny/i.test(r.out), r.out);

console.log(failed ? `\n${failed} test(s) failed` : '\nall tests passed');
process.exit(failed ? 1 : 0);
