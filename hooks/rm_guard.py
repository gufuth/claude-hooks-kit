"""PreToolUse guard for deletes (Bash and PowerShell).

Replaces the blanket `Bash(rm:*)` / `PowerShell(Remove-Item*)` ask rules.
Deletes inside the project folder or a temp folder go through silently;
anything else (outside the project, home/drive roots, .git, broad globs,
unexpanded variables, wrappers it cannot see into) falls back to a normal
prompt. When in doubt it asks: a parse failure never lets a delete through.
"""

import fnmatch
import json
import os
import re
import shlex
import sys
import tempfile

DELETE_VERBS = {
    "rm",
    "rmdir",
    "unlink",
    "del",
    "erase",
    "rd",
    "remove-item",
    "ri",
    "shred",
}
CMD_VERBS = {
    "del",
    "erase",
    "rd",
    "rmdir",
}  # cmd built-ins whose /x tokens are switches
PREFIXES = {
    "sudo",
    "env",
    "command",
    "nohup",
    "time",
    "exec",
    "then",
    "do",
    "else",
    "elif",
    "(",
    "{",
    "&",
    "%",
    ".",
    "foreach-object",
    "builtin",
}
SHELLS = {"bash", "sh", "zsh", "cmd", "powershell", "pwsh"}
PS_VALUE_PARAMS = {
    "-exclude",
    "-include",
    "-filter",
    "-erroraction",
    "-ea",
    "-credential",
}
PS_PATH_PARAMS = {"-path", "-literalpath", "-lp"}
SAFE_VARS = {
    "$TEMP",
    "$TMP",
    "$TMPDIR",
    "$env:TEMP",
    "$env:TMP",
    "%TEMP%",
    "%TMP%",
    "$PWD",
}
PREFILTER = re.compile(
    r"(?i)(?<![\w.-])(rm|rmdir|unlink|del|erase|rd|remove-item|ri|shred)(\.exe)?(?![\w-])"
    r"|-delete\b|\brmtree\b|\brmSync\b|\bunlinkSync\b|::Delete\b|\.Delete\(|robocopy\b.*\/(MIR|PURGE)|rsync\b.*--delete"
    r"|\bos\.(remove|unlink|rmdir|removedirs)\b|\.unlink\(|\bfs\.(rm|rmdir|unlink)\b"
)
# the start of a command substitution, process substitution or PowerShell subexpression.
# A regex cannot match balanced bodies, so any delete word at or after the first opener asks.
SUBSTITUTION_OPEN = re.compile(r"\$\(|`|[<>]\(|@\(|\$\{[\s|]")
SEPARATORS = re.compile(r"\s*(?:&&|\|\||;|\||&|\r?\n)\s*")
LIST_COMMA = re.compile(r"""("[^"]*"|'[^']*')|,""")  # a comma outside quotes
UNKNOWN = object()
# a program that runs code or a sync tool: a delete word anywhere else is only text being written or searched
RUNS_CODE = re.compile(
    r"(?i)(?<![\w.-])(python\d*(\.\d+)?|py|node|bun|deno|npx|npm|pnpm|yarn|ruby|perl|php|powershell|pwsh|cmd|bash|sh|zsh|wsl|robocopy|rsync|uv|uvx|pytest|tsx|ts-node|make|cargo|go|dotnet|java|Rscript)(\.exe)?(?![\w-])|\./[\w.-]+|\[IO\.|::Delete"
)  # cwd after a cd we can't follow


class Ask(Exception):
    pass


def to_windows(path):
    # Git Bash style /c/Users/... -> C:/Users/...; /tmp -> real temp dir
    if os.name != "nt":
        # Linux/macOS: /c/... is a real absolute path. Rewriting it to C:/... would make it
        # relative here, so it would be judged as inside the project and pass silently.
        return path
    if path == "/tmp" or path.startswith("/tmp/"):
        return tempfile.gettempdir() + path[4:]
    m = re.match(r"^/([a-zA-Z])(/.*)?$", path)
    if m:
        return f"{m.group(1).upper()}:{m.group(2) or '/'}"
    return path


def norm(path, cwd):
    path = to_windows(path.strip("'\""))
    if not os.path.isabs(path):
        path = os.path.join(cwd, path)
    return os.path.normcase(os.path.abspath(path))


def under(path, root):
    root = os.path.normcase(os.path.abspath(root))
    return path == root or path.startswith(root.rstrip("\\/") + os.sep)


# Extra work trees where deletes go through without a prompt.
# Set RM_GUARD_EXTRA_ROOTS to a ";"-separated list of folders. A folder ending in "*"
# is a parent of repos: a whole repo directly under it still asks (protect_direct_children).
# Default: none, so only the project folder and temp folders are silent.
EXTRA_ROOTS = []
for _entry in filter(None, os.environ.get("RM_GUARD_EXTRA_ROOTS", "").split(";")):
    _protect = _entry.endswith("*")
    EXTRA_ROOTS.append((os.path.normcase(_entry.rstrip("*")), _protect))
VARS = {}  # PowerShell/bash variables assigned earlier in the same command, keyed by exact name


def lookup_var(name):
    """Exact name only. Bash names are case-sensitive and PowerShell's are not; rather than guess
    which shell a nested command uses, a name that was not assigned with this exact spelling stays
    unexpanded, which makes the path check ask."""
    return VARS.get(name)


def check_nested(command, cwd, root, shell, depth):
    """Check a command handed to another shell. That shell starts with its own empty variables, so
    values recorded in the outer command must not be used to judge it."""
    saved = dict(VARS)
    VARS.clear()
    try:
        check(command, cwd, root, shell, depth)
    finally:
        VARS.clear()
        VARS.update(saved)


def expand_vars(t):
    t = re.sub(
        r"\$env:(\w+)", lambda m: os.environ.get(m.group(1), m.group(0)), t, flags=re.I
    )
    t = re.sub(
        r"\$\{?([A-Za-z_]\w*)\}?",
        lambda m: lookup_var(m.group(1)) or m.group(0),
        t,
    )
    return t


def record_assignment(segment):
    """Remember `$x = 'literal'` (PowerShell) or `x="literal"` (bash) so later paths can be checked
    for real. True if recorded. A value built from a command (`$(...)`, backticks) is never recorded."""
    m = re.match(r"^\s*\$([A-Za-z_]\w*)\s*=\s*(.+?)\s*$", segment) or re.match(
        r"^\s*(?:export\s+)?([A-Za-z_]\w*)=(\"[^\"]*\"|'[^']*'|[^\s'\"]+)\s*$", segment
    )
    if not m:
        return False
    value = m.group(2)
    if PREFILTER.search(value):
        raise Ask("a delete hidden inside a variable assignment")
    value = expand_vars(value.strip("'\""))
    if re.search(r"[$%`(]", value):
        return False
    name = m.group(1)
    for other, other_value in VARS.items():
        if other != name and other.lower() == name.lower() and other_value != value:
            raise Ask("two variables whose names differ only in letter case")
    VARS[name] = value
    return True


def safe_roots(root):
    roots = [root, tempfile.gettempdir()] + [r for r, _ in EXTRA_ROOTS]
    for var in ("TEMP", "TMP"):
        if os.environ.get(var):
            roots.append(os.environ[var])
    return [os.path.normcase(os.path.abspath(to_windows(r))) for r in roots]


def expand_safe_var(t):
    for var in SAFE_VARS:
        if t.startswith(var):
            return (
                tempfile.gettempdir() + t[len(var) :]
                if "PWD" not in var
                else "." + t[len(var) :]
            )
    return t


def risky_target(raw, cwd, root):
    """Return a reason string if deleting `raw` deserves a prompt."""
    t = expand_vars(expand_safe_var(raw.strip("'\"")))
    if cwd is UNKNOWN:
        return f"could not tell which folder `{t}` is in"
    if re.search(r"[$%`~]", t):
        return f"unexpanded path `{t}`"
    if "{" in t and "," in t:
        return f"brace expansion `{t}`"
    if t in (".", "..", "/", "\\") or t.startswith(".."):
        return f"broad target `{t}`"
    if re.match(r"^([a-zA-Z]:[\\/]?|/[a-zA-Z]/?)$", t):
        return f"drive root `{t}`"
    full = norm(t, cwd)
    parts = [p for p in re.split(r"[\\/]", full) if p]
    if any(
        p == ".git"
        or (
            p.startswith(".") and re.search(r"[*?\[]", p) and fnmatch.fnmatch(".git", p)
        )
        for p in parts
    ):
        tail = parts[parts.index(".git") + 1 :] if ".git" in parts else []
        if not (
            len(tail) == 1 and tail[0].endswith(".lock")
        ):  # stale git lock files are routine
            return f"git internals `{t}`"
    if full == root:
        return "the whole working folder"
    for extra, protect_children in EXTRA_ROOTS:
        if full == extra or (protect_children and os.path.dirname(full) == extra):
            return f"a whole project folder `{t}`"
    if (
        re.search(r"[*?]", t)
        and os.path.dirname(full) == root
        and parts[-1] in ("*", "*.*")
    ):
        return "the whole working folder"
    if not any(under(full, r) for r in safe_roots(root)):
        return f"`{t}` is outside the working folder"
    return None


def verb_of(token):
    v = token.strip("'\"").lstrip("\\").lower()
    v = re.split(r"[\\/]", v)[-1]
    if v.endswith(".exe"):
        v = v[:-4]
    return v


def strip_redirections(args):
    out, skip = [], False
    for a in args:
        if skip:
            skip = False
            continue
        if re.match(
            r"^\d*[<>]{1,2}&?\d*$", a
        ):  # bare operator: the next token is its file
            skip = True
            continue
        if re.match(r"^\d*[<>]", a):  # operator with its file attached (2>/dev/null)
            continue
        out.append(a)
    return out


def delete_targets(verb, args, shell):
    targets, take_next, skip_next = [], False, False
    for a in args:
        low = a.lower()
        if skip_next:
            skip_next = False
            continue
        if take_next:
            targets.append(a)
            take_next = False
            continue
        if verb in ("remove-item", "ri"):
            name, _, value = low.partition(":")
            if name in PS_PATH_PARAMS:
                if value:
                    targets.append(a.split(":", 1)[1])
                else:
                    take_next = True
                continue
            if name in PS_VALUE_PARAMS:
                skip_next = not value
                continue
        if a.startswith("-") or a == "--":
            continue
        if verb in CMD_VERBS and shell == "cmd" and re.match(r"^/[a-zA-Z]$", a):
            continue
        targets.append(a)
    return targets


HEREDOC = re.compile(r"<<-?\s*(['\"]?)([A-Za-z_]\w*)\1")


def drop_heredoc_bodies(command):
    """Text fed to a program with <<TAG is that program's input, not shell commands. Keep it only when
    the program on that line is a shell, which would run it as commands."""
    lines, out, i = command.split("\n"), [], 0
    while i < len(lines):
        line = lines[i]
        out.append(line)
        m = HEREDOC.search(line)
        i += 1
        if not m:
            continue
        feeds_shell = any(
            verb_of(w) in SHELLS for w in re.findall(r"[^\s|&;()]+", line)
        )
        body = []
        while i < len(lines) and lines[i].strip() != m.group(2):
            body.append(lines[i])
            i += 1
        if feeds_shell:
            out.extend(body)
        if i < len(lines):
            out.append("")  # the closing tag line
            i += 1
    return "\n".join(out)


def split_commands(command):
    """Split on ; & | and new lines that are outside quotes. Unbalanced quotes: the old plain split."""
    parts, cur, q, i = [], [], None, 0
    while i < len(command):
        ch = command[i]
        if q:
            cur.append(ch)
            if ch == q:
                q = None
            elif ch == "\\" and q == '"' and i + 1 < len(command):
                cur.append(command[i + 1])
                i += 1
        elif ch in "'\"":
            q = ch
            cur.append(ch)
        elif ch in ";&|\n":
            parts.append("".join(cur))
            cur = []
        else:
            cur.append(ch)
        i += 1
    if q:
        return SEPARATORS.split(command)
    parts.append("".join(cur))
    return [x.strip() for x in parts]


def check(command, cwd, root, shell, depth=0):
    if depth > 3:
        raise Ask("nested shells too deep to read")
    for segment in split_commands(drop_heredoc_bodies(command)):
        if record_assignment(segment):
            continue
        if shell == "powershell" and PREFILTER.search(
            segment
        ):  # "a","b" is two files, not one odd name
            segment = LIST_COMMA.sub(lambda m: m.group(1) or " ", segment)
        try:
            args = shlex.split(segment, posix=False) if segment.strip() else []
        except ValueError:
            # A line of a script or a quoted note that shlex can't split (in one real 30-day log, 323 of 473
            # pop-ups came from here). Ask only when that line itself starts with a delete,
            # a shell, find or xargs; anything else is not a delete this check can see.
            first = re.match(
                r"^\s*[({]*\s*(?:(?:sudo|env|nohup|time|command|exec|then|do|else|&)\s+)*(\"[^\"]+\"|'[^']+'|[^\s'\"]+)",
                segment,
            )
            v = verb_of(first.group(1)) if first else ""
            if not v or v in DELETE_VERBS or v in SHELLS or v in ("find", "xargs"):
                raise Ask("could not read part of the command")
            continue
        args = strip_redirections(args)
        if args:  # (rm ...) / { rm ...; } with the bracket stuck to a word
            args[0] = args[0].lstrip("({")
            args[-1] = args[-1].rstrip(")}") or args[-1]
            args = [a for a in args if a]
        while args and verb_of(args[0]) in PREFIXES:
            args = args[1:]
        while args and re.match(r"^\w+=", args[0]):  # VAR=value prefixes
            args = args[1:]
        if not args:
            continue
        verb = verb_of(args[0])
        if verb in ("cd", "set-location", "sl", "pushd", "chdir"):
            dest = args[-1] if len(args) > 1 else ""
            dest = expand_vars(expand_safe_var(dest.strip("'\""))) if dest else dest
            if (
                not dest
                or dest in ("-", "~")
                or re.search(r"[$%`~]", dest)
                or cwd is UNKNOWN
            ):
                cwd = UNKNOWN
            else:
                cwd = norm(dest, cwd)
            continue
        if verb == "popd":
            cwd = UNKNOWN
            continue
        if verb in (
            "wsl",
            "wsl2",
        ):  # Linux under Windows: its ~ and paths are never this project
            rest = [x for x in args[1:] if x.lower() not in ("-e", "--exec", "--")]
            while rest and re.match(
                r"^(-d|--distribution|-u|--user|--cd)$", rest[0], re.I
            ):
                rest = rest[2:]
            if rest:
                check_nested(" ".join(rest), UNKNOWN, root, "bash", depth + 1)
            continue
        if verb in SHELLS:
            for i, a in enumerate(args[1:], 1):
                if a.lower() in ("-c", "/c", "/k", "-command", "-encodedcommand"):
                    if a.lower() == "-encodedcommand":
                        raise Ask("encoded PowerShell command")
                    inner = " ".join(args[i + 1 :]).strip("'\"")
                    sub = (
                        "cmd"
                        if verb == "cmd"
                        else (
                            "powershell" if verb in ("powershell", "pwsh") else "bash"
                        )
                    )
                    check_nested(inner, cwd, root, sub, depth + 1)
                    break
            continue
        if verb == "xargs" and any(verb_of(a) in DELETE_VERBS for a in args[1:]):
            raise Ask("`xargs` feeds it files it can't see")
        if verb == "find":
            lowered = [a.lower() for a in args]
            if "-delete" in lowered or any(
                verb_of(a) in DELETE_VERBS for a in args[1:]
            ):
                starts = [
                    a
                    for a in args[1:]
                    if not a.startswith("-") and not a.startswith("(")
                ][:1] or ["."]
                for t in starts:
                    reason = risky_target(t, cwd, root)
                    if reason:
                        raise Ask(f"`find` deleting under {reason}")
            continue
        if verb not in DELETE_VERBS:
            continue
        targets = delete_targets(verb, args[1:], shell)
        if not targets:
            raise Ask(f"could not tell what `{verb}` deletes")
        for t in targets:
            if t in ("*", "*.*") and cwd is not UNKNOWN and cwd != root:
                t = os.path.join(cwd, "*")
            reason = risky_target(t, cwd, root)
            if reason:
                raise Ask(reason)
    return cwd


def pick_root(data):
    root = os.environ.get("CLAUDE_PROJECT_DIR") or data.get("cwd") or os.getcwd()
    root = os.path.normcase(os.path.abspath(to_windows(root)))
    home = os.path.normcase(os.path.expanduser("~"))
    if re.match(r"^[a-z]:\\?$", root) or root in (home, os.path.dirname(home)):
        return None  # never treat a drive root or home as a safe project
    return root


def decide(data):
    if data.get("tool_name") not in ("Bash", "PowerShell"):
        return None
    command = (data.get("tool_input") or {}).get("command", "")
    if not PREFILTER.search(command):
        return None
    opener = SUBSTITUTION_OPEN.search(command)
    if opener and PREFILTER.search(command[opener.start() :]):
        return "a delete word at or after a command or process substitution"
    if re.search(
        r"(?i)rmtree|rmSync|unlinkSync|::Delete|\.Delete\(|robocopy|rsync|os\.remove",
        command,
    ) and RUNS_CODE.search(
        command
    ):  # only a command that runs code can delete through it
        return "deletes through a script or sync tool"
    root = pick_root(data)
    if root is None:
        return "the session is running from a drive root or home folder"
    cwd = os.path.normcase(os.path.abspath(to_windows(data.get("cwd") or root)))
    shell = "powershell" if data.get("tool_name") == "PowerShell" else "bash"
    try:
        check(command, cwd, root, shell)
    except Ask as e:
        return str(e)
    return None


def main():
    try:
        reason = decide(json.load(sys.stdin))
    except Exception as e:  # noqa: BLE001 - fail closed: a crash must never let a delete through
        reason = f"delete check could not run ({type(e).__name__})"
    if reason:
        print(
            json.dumps(
                {
                    "hookSpecificOutput": {
                        "hookEventName": "PreToolUse",
                        "permissionDecision": "ask",
                        "permissionDecisionReason": f"Delete check: {reason}.",
                    }
                }
            )
        )


if __name__ == "__main__":
    main()
