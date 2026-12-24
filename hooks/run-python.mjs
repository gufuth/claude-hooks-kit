// Runs a Python hook with whichever Python 3 this machine has: many Linux and macOS systems only have
// `python3`, and on Windows `python3` is often a Microsoft Store placeholder that runs nothing.
// Usage: node run-python.mjs <script.py>   (the hook event JSON comes in on stdin and is passed on)
import { spawnSync } from 'child_process';
import fs from 'fs';

const script = process.argv[2];
const candidates = process.platform === 'win32'
  ? [['python'], ['py', '-3'], ['python3']]
  : [['python3'], ['python']];

const found = candidates.find(([cmd, ...args]) =>
  spawnSync(cmd, [...args, '-c', 'import sys; sys.exit(sys.version_info < (3, 9))'], { windowsHide: true }).status === 0);

if (!found) {
  // Exit 1 is a visible, non-blocking hook error. Say plainly that the guard is off.
  process.stderr.write('claude-hooks-kit: no Python 3.9+ found, so rm_guard is NOT checking deletes.\n');
  process.exit(1);
}

const [cmd, ...args] = found;
const r = spawnSync(cmd, [...args, script], { input: fs.readFileSync(0), windowsHide: true });
process.stdout.write(r.stdout ?? '');
process.stderr.write(r.stderr ?? '');
process.exitCode = r.status ?? 1;
