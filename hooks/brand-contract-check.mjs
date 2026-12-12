// Stop hook: verify locked/forbidden brand strings in git-modified watched files,
// and in client folders this session touched that git does not list.
// Fast path (<20ms): no contract file or empty watched_globs -> exit 0 without spawning git.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { pathToFileURL } from 'url';

function readStdin() {
  try {
    const raw = fs.readFileSync(0, 'utf8');
    return raw.trim() ? JSON.parse(raw) : {};
  } catch { return {}; }
}

function findContract(start) {
  let d = path.resolve(start);
  for (let i = 0; i < 40; i++) {
    const f = path.join(d, '.claude', 'brand-contract.json');
    if (fs.existsSync(f)) return { file: f, root: d };
    if (fs.existsSync(path.join(d, '.git'))) return null; // stop at repo root
    const up = path.dirname(d);
    if (up === d) return null;
    d = up;
  }
  return null;
}

function globToRe(g) {
  let s = g.replace(/\\/g, '/');
  let re = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '*' && s[i + 1] === '*') { re += s[i + 2] === '/' ? '(?:.*/)?' : '.*'; i += s[i + 2] === '/' ? 2 : 1; }
    else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else if ('.+^${}()|[]'.includes(c)) re += '\\' + c;
    else re += c;
  }
  return new RegExp('^' + re + '$', 'i');
}

// The original check: the contract at or above the folder the session runs in, git-changed files only.
function checkHere(data) {
  const cwd = data.cwd || process.env.CLAUDE_PROJECT_DIR || process.cwd();
  const found = findContract(cwd);
  if (!found) return [];

  let c;
  try { c = JSON.parse(fs.readFileSync(found.file, 'utf8')); } catch { return []; }
  const globs = Array.isArray(c.watched_globs) ? c.watched_globs.filter(Boolean) : [];
  if (!globs.length) return [];
  const locked = Array.isArray(c.locked_strings) ? c.locked_strings : [];
  const forbidden = Array.isArray(c.forbidden_strings) ? c.forbidden_strings : [];

  let out = '';
  try {
    out = execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], {
      cwd: found.root, stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000, windowsHide: true,
    }).toString();
  } catch { return []; }

  const res = globs.map(globToRe);
  const changed = out.split(/\r?\n/).filter(Boolean)
    .map(l => l.slice(3).replace(/^"|"$/g, '').split(' -> ').pop().replace(/\\/g, '/'))
    .filter(f => res.some(r => r.test(f)))
    .filter(f => fs.existsSync(path.join(found.root, f)));
  if (!changed.length) return [];

  const problems = [];
  const texts = changed.map(f => [f, fs.readFileSync(path.join(found.root, f), 'utf8')]);
  for (const [f, t] of texts) {
    for (const s of forbidden) if (s && t.includes(s)) problems.push(`forbidden string "${s}" present in ${f}`);
  }
  // A locked string is drift if it is missing from changed files that previously held it (git HEAD).
  for (const s of locked) {
    if (!s) continue;
    for (const [f, t] of texts) {
      if (t.includes(s)) continue;
      let before = '';
      try {
        before = execFileSync('git', ['show', `HEAD:${f}`], {
          cwd: found.root, stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000, windowsHide: true,
        }).toString();
      } catch { before = ''; }
      if (before.includes(s)) problems.push(`locked string "${s}" no longer verbatim in ${f}`);
    }
  }
  return problems;
}

// Contracts of files this session touched, wherever they sit, including git-ignored client folders.
// Forbidden strings found there block like above. Design findings are only logged (RECORD_ONLY in brand-lint.mjs).
async function checkTouched(data) {
  try {
    const lint = path.join(os.homedir(), '.claude', 'skills', 'brand-director', 'scripts', 'brand-lint.mjs');
    if (!fs.existsSync(lint)) return [];
    const { endOfTurn } = await import(pathToFileURL(lint).href);
    const r = endOfTurn(data);
    return [...r.forbidden.map(f => ({ key: f, text: `forbidden string "${f.string}" present in ${f.root}/${f.file}` })),
      ...(r.block ? r.design.filter(f => f.level !== 'warn').map(f => ({ text: `${f.id} in ${f.file}: ${f.detail}` })) : [])];
  } catch { return []; }
}

async function main() {
  const data = readStdin();
  if (data.stop_hook_active === true) return 0;
  let problems = [];
  try { problems = checkHere(data); } catch { /* as before: a broken check never blocks */ }
  for (const t of await checkTouched(data)) {
    const old = t.key && `forbidden string "${t.key.string}" present in ${t.key.file}`;
    if (!problems.includes(old)) problems.push(t.text);
  }
  if (problems.length) {
    process.stderr.write('brand-contract drift (fix the copy, do not edit the contract):\n- ' + problems.join('\n- ') + '\n');
    return 2;
  }
  return 0;
}

main().then(c => process.exit(c), () => process.exit(0));
