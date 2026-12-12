// PreToolUse guard (Bash|PowerShell|Edit|MultiEdit|Write|NotebookEdit). Exit 2 + stderr reason blocks the call.
// Any internal error or unreadable stdin exits 0 so a guard bug never freezes every tool.
import fs from 'fs';
import path from 'path';

const norm = p => String(p || '').replace(/\\/g, '/');
const base = p => norm(p).split('/').pop().toLowerCase();

function block(reason) {
  process.stderr.write(`pretool-guard blocked: ${reason}\n`);
  process.exit(2);
}

// --- path rules -----------------------------------------------------------
// Any .env or .env.* file is secret, except these explicit templates.
const ENV_ALLOW = new Set(['.env.example', '.env.sample', '.env.template']);
const KEY_NAMES = /^(id_rsa|id_dsa|id_ecdsa|id_ed25519)(\.old)?$|\.(pem|key|p12|pfx|ppk)$/i;

function protectedPath(p) {
  // Windows ignores trailing dots/spaces and a ":stream" suffix, so ".env.", ".env " and ".env::$DATA" are ".env".
  // A drive-relative path like "C:.env" must lose its "C:" first, or the stream strip below would eat the name.
  const b = base(p).replace(/^[a-z]:/i, '').replace(/:.*$/, '').replace(/[. ]+$/, '');
  if (!b) return null;
  if (ENV_ALLOW.has(b)) return null;
  if (b === '.claude.json') return '.claude.json (holds auth and MCP config)';
  if (b === '.env' || b.startsWith('.env.')) return `secret env file ${b}`;
  if (KEY_NAMES.test(b)) return `private key file ${b}`;
  return null;
}

function repoRoot(start) {
  let d = path.resolve(start || process.cwd());
  for (let i = 0; i < 40; i++) {
    if (fs.existsSync(path.join(d, '.git'))) return d;
    const up = path.dirname(d);
    if (up === d) break;
    d = up;
  }
  return null;
}

// Real test-file shapes only: *.test.*, *.spec.*, test_*.py, *_test.*, or inside __tests__/ or tests/.
function isTestFile(relPath) {
  const p = '/' + norm(relPath).toLowerCase();
  const b = p.split('/').pop();
  return /\.(test|spec)\.[^.\/]+$/.test(b) || /^test_.*\.py$/.test(b) || /_test\.[^.\/]+$/.test(b) ||
    p.includes('/__tests__/') || p.includes('/tests/');
}

function testLocked(filePath, cwd) {
  if (!filePath) return false;
  const abs = path.isAbsolute(filePath) ? filePath : path.resolve(cwd || process.cwd(), filePath);
  const root = repoRoot(path.dirname(abs)) || repoRoot(cwd);
  if (!root || !fs.existsSync(path.join(root, '.claude', 'lock-tests'))) return false;
  return isTestFile(path.relative(root, abs));
}

// --- shell parsing --------------------------------------------------------
// Split into simple commands on ; & | and newlines outside quotes, then tokenize with quotes removed.
function segments(cmd) {
  const out = [];
  let cur = '', q = null;
  for (const ch of String(cmd)) {
    if (q) { if (ch === q) q = null; cur += ch; continue; }
    if (ch === '"' || ch === "'") { q = ch; cur += ch; continue; }
    if (ch === ';' || ch === '&' || ch === '|' || ch === '\n') { out.push(cur); cur = ''; continue; }
    cur += ch;
  }
  out.push(cur);
  return out;
}
function tokens(seg) {
  const out = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(seg))) out.push(m[1] ?? m[2] ?? m[3].replace(/["']/g, ''));
  return out;
}
// Shells that run their argument as a nested command (bash -c "...", powershell -Command '...').
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'powershell', 'pwsh', 'cmd', 'eval']);
// Drop only the shell's own leading switches (-c, -NoProfile, -Command, /c, -ExecutionPolicy X), keep the rest as one command.
function nestedCommand(args) {
  let i = 0;
  while (i < args.length && /^[-\/]\w+$/.test(args[i])) {
    i += /^-(executionpolicy|ep|windowstyle|w|file|f|inputformat|outputformat|configurationname|workingdirectory|wd)$/i.test(args[i]) ? 2 : 1;
  }
  return args.slice(i).join(' ');
}
const PREFIX = new Set(['sudo', 'doas', 'env', 'nohup', 'time', 'command', 'exec', '&', '.']);
function head(toks) {
  let i = 0;
  while (i < toks.length && (PREFIX.has(toks[i].toLowerCase()) || /^\w+=/.test(toks[i]))) i++;
  const name = base(toks[i] || '').replace(/\.exe$/, '');
  return { name, args: toks.slice(i + 1) };
}

// A delete target that wipes a root, a drive, the home folder, or a parent folder.
function dangerousTarget(t) {
  let s = norm(t).trim().toLowerCase();
  s = s.replace(/\/\*$/, '').replace(/\/+$/, '');
  if (s === '' || s === '*') return true;                                  // / or /*
  if (/^(\.\.)(\/\.\.)*$/.test(s)) return true;                            // .. ../..
  if (/^(~|\$home|\$\{home\}|\$env:userprofile|\$env:homepath|%userprofile%|%homepath%)$/.test(s)) return true;
  if (/^[a-z]:$/.test(s)) return true;                                     // C: C:/ D:\
  if (/^\/(mnt\/|cygdrive\/)?[a-z]$/.test(s)) return true;                 // /c /mnt/c
  if (/^([a-z]:|\/(mnt\/|cygdrive\/)?[a-z])\/users(\/[^/]+)?$/.test(s)) return true; // C:/Users[/name]
  if (/^\/(home|users)(\/[^/]+)?$/.test(s)) return true;
  return false;
}

// rm (bash or PowerShell alias), Remove-Item and its aliases, with recursion on a dangerous target.
const PS_DELETE = new Set(['remove-item', 'ri', 'del', 'erase', 'rd', 'rmdir']);
function recursiveDelete(name, args) {
  if (name !== 'rm' && !PS_DELETE.has(name)) return null;
  let recursive = false;
  const targets = [];
  for (const a of args) {
    const l = a.toLowerCase();
    // --recursive, PowerShell -Recurse/-rec/-r, or a bash short-flag cluster with r/R (-rf, -fR, -r).
    if (l === '--recursive' || /^-rec\w*$/.test(l) || /^-[rRfivdI]*[rR][rRfivdI]*$/.test(a)) {
      recursive = true; continue;
    }
    // cmd.exe switches for rd/rmdir/del/erase: /s is recursion, /q and the rest are not targets.
    if (name !== 'rm' && /^\/[a-z]$/.test(l)) { if (l === '/s') recursive = true; continue; }
    if (l.startsWith('-')) {
      const eq = a.indexOf(':');                   // -Path:C:\  or -LiteralPath:~
      if (/^-(path|literalpath)/.test(l) && eq > 0) targets.push(a.slice(eq + 1));
      continue;
    }
    targets.push(a);
  }
  if (!recursive) return null;
  const hit = targets.find(dangerousTarget);
  return hit !== undefined ? `recursive delete of ${hit || '/'} (${name})` : null;
}

// git with global options skipped (-C dir, -c k=v, --git-dir d, ...), then the subcommand.
function gitCall(name, args) {
  if (name !== 'git') return null;
  let i = 0;
  while (i < args.length && args[i].startsWith('-')) {
    if (/^(-C|-c|--git-dir|--work-tree|--namespace|--exec-path|--super-prefix|--config-env)$/.test(args[i])) i += 2;
    else i += 1;
  }
  return { sub: (args[i] || '').toLowerCase(), rest: args.slice(i + 1) };
}
function gitRule(name, args) {
  const g = gitCall(name, args);
  if (!g) return null;
  if (g.sub === 'push') {
    const force = g.rest.find(a => a === '--force' || a.startsWith('--force-with-lease') ||
      (/^-[a-zA-Z]+$/.test(a) && a.includes('f')) || (a.startsWith('+') && a.length > 1));
    if (force) return `git force push (${force}); normal pushes are allowed`;
  }
  if (g.sub === 'reset' && g.rest.includes('--hard')) return 'git reset --hard';
  return null;
}

const PIPE_RULES = [
  [/\bcurl\b[^|]*\|\s*(sudo\s+)?(ba|z|da)?sh\b/i, 'curl | bash (piped remote script)'],
  [/\bwget\b[^|]*\|\s*(sudo\s+)?(ba|z|da)?sh\b/i, 'wget | sh (piped remote script)'],
  [/\b(iwr|Invoke-WebRequest|irm|Invoke-RestMethod)\b[^|]*\|\s*(iex|Invoke-Expression)\b/i, 'iwr | iex (piped remote script)'],
];

// Shell writes into a protected file: >, >>, tee, Out-File, Set-Content, Add-Content, cp/mv onto it.
function shellWriteTarget(cmd) {
  const targets = [];
  const re = /(?:>>?|\btee\s+(?:-a\s+)?|\bOut-File\s+(?:-FilePath\s+)?|\b(?:Set|Add)-Content\s+(?:-Path\s+)?)\s*["']?([^\s"';|&>]+)/gi;
  let m;
  while ((m = re.exec(cmd))) targets.push(m[1]);
  const cpmv = /\b(?:cp|mv|copy|move|Copy-Item|Move-Item)\s+(?:-\S+\s+)*\S+\s+["']?([^\s"';|&]+)/gi;
  while ((m = cpmv.exec(cmd))) targets.push(m[1]);
  for (const t of targets) {
    const why = protectedPath(t);
    if (why) return why;
  }
  return null;
}

function checkShell(cmd, depth = 0) {
  for (const [re, why] of PIPE_RULES) if (re.test(cmd)) return why;
  for (const seg of segments(cmd)) {
    const { name, args } = head(tokens(seg));
    const why = recursiveDelete(name, args) || gitRule(name, args) ||
      (depth < 2 && SHELLS.has(name) ? checkShell(nestedCommand(args), depth + 1) : null);
    if (why) return why;
  }
  const w = shellWriteTarget(cmd);
  if (w) return `shell write to ${w}`;
  return null;
}

function main() {
  let raw = '';
  try { raw = fs.readFileSync(0, 'utf8'); } catch { return 0; }
  if (!raw.trim()) return 0;
  let data;
  try { data = JSON.parse(raw); } catch { return 0; }
  if (!data || typeof data !== 'object') return 0;

  const tool = String(data.tool_name || '');
  const input = data.tool_input || {};
  const cwd = data.cwd || process.env.CLAUDE_PROJECT_DIR || process.cwd();

  if (tool === 'Bash' || tool === 'PowerShell') {
    const why = checkShell(String(input.command || ''));
    if (why) block(why);
    return 0;
  }

  if (tool === 'Edit' || tool === 'Write' || tool === 'MultiEdit' || tool === 'NotebookEdit') {
    const fp = input.file_path || input.notebook_path || input.path || '';
    const why = protectedPath(fp);
    if (why) block(`${tool} on ${why}`);
    if (testLocked(fp, cwd)) block(`${tool} on test file ${base(fp)} while .claude/lock-tests exists in this repo`);
    return 0;
  }
  return 0;
}

try { process.exit(main()); } catch { process.exit(0); }
