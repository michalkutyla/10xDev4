// Proof for the Claude Code agent hooks in `.claude/hooks/` (wired in `.claude/settings.json`).
// Each case pipes a hook payload into the real script inside a throwaway git repo and asserts the exit code and the
// channel: exit 2 + stderr is the only signal Claude sees; exit 0 means "checked, clean" or "nothing to check".
// Only `npx` is stubbed (a fake eslint / vitest / astro that react to markers in files); git, jq and the scripts are real.

import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const HOOKS_DIR = path.resolve(import.meta.dirname, "../.claude/hooks");
const SETTINGS = path.resolve(import.meta.dirname, "../.claude/settings.json");
const LINT = ".claude/hooks/lint-edited-file.sh";
const STOP = ".claude/hooks/end-of-turn.sh";
const PUSH = ".claude/hooks/block-push-to-main.mjs";

// Fake `npx --no-install <tool>`: eslint flags files containing LINT_ERROR, vitest fails on a test file containing
// TEST_FAIL (honouring --exclude), astro check fails (with ANSI colours, like the real one) on TYPE_ERROR under src/.
// STUB_MISSING=<tool> behaves like an uninstalled package. Every call is logged to STUB_LOG.
const NPX_STUB = `#!/bin/sh
[ "$1" = "--no-install" ] && shift
tool=$1; shift
echo "$tool $*" >> "\${STUB_LOG:-/dev/null}"
if [ "$tool" = "$STUB_MISSING" ]; then echo "npm error could not determine executable to run" >&2; exit 1; fi
case "$tool" in
  eslint)
    rc=0; skip=0
    for a in "$@"; do
      if [ $skip = 1 ]; then skip=0; continue; fi
      case "$a" in
        --rule) skip=1 ;;
        -*) ;;
        *) if grep -q LINT_ERROR "$a" 2>/dev/null; then echo "$a  1:1  error  lint-marker"; rc=1; fi ;;
      esac
    done
    exit $rc ;;
  vitest)
    shift
    ex=""
    while [ $# -gt 0 ]; do case "$1" in --exclude) ex="$ex $2"; shift 2 ;; *) shift ;; esac; done
    rc=0
    for t in tests/*.test.ts; do
      [ -f "$t" ] || continue
      case " $ex " in *" $t "*) continue ;; esac
      if grep -q TEST_FAIL "$t"; then echo "FAIL $t > assertion-marker"; rc=1; fi
    done
    exit $rc ;;
  astro)
    out=$(grep -rl TYPE_ERROR src 2>/dev/null)
    if [ -n "$out" ]; then printf '\\033[96m%s\\033[0m:1:1 - error ts(2322): type-marker\\n' $out; exit 1; fi
    exit 0 ;;
esac
echo "stub npx: unknown tool $tool" >&2
exit 1
`;

// Built by concatenation so this file is not itself classified as a Supabase-backed test by end-of-turn.sh.
const SUPABASE_IMPORT = 'import { createClient } from "@supabase/' + 'supabase-js";';

let base: string;
let repo: string;
let stubLog: string;
let env: NodeJS.ProcessEnv;

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", ["-c", "user.email=hooks@test", "-c", "user.name=hooks", ...args], {
    cwd,
    encoding: "utf8",
  });
}

function write(file: string, content: string) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function newRepo(dir: string) {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  write(path.join(dir, "src/ok.ts"), "export const ok = 1;\n");
  write(path.join(dir, "tests/unit.test.ts"), "// passing test\n");
  write(path.join(dir, "README.md"), "# fixture\n");
  for (const script of ["lint-edited-file.sh", "end-of-turn.sh", "block-push-to-main.mjs"]) {
    const target = path.join(dir, ".claude/hooks", script);
    mkdirSync(path.dirname(target), { recursive: true });
    copyFileSync(path.join(HOOKS_DIR, script), target);
    chmodSync(target, 0o755);
  }
  copyFileSync(SETTINGS, path.join(dir, ".claude/settings.json"));
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "fixture");
}

function run(script: string, payload: unknown, opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {}) {
  const cwd = opts.cwd ?? repo;
  const input = typeof payload === "string" ? payload : JSON.stringify(payload);
  const result = spawnSync(path.join(cwd, script), [], { cwd, input, encoding: "utf8", env: { ...env, ...opts.env } });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

function edit(file: string, extra: Record<string, unknown> = {}) {
  return { hook_event_name: "PostToolUse", tool_name: "Edit", cwd: repo, tool_input: { file_path: file }, ...extra };
}

function stop(extra: Record<string, unknown> = {}) {
  return { hook_event_name: "Stop", cwd: repo, stop_hook_active: false, ...extra };
}

function bash(command: string, extra: Record<string, unknown> = {}) {
  return { hook_event_name: "PreToolUse", tool_name: "Bash", cwd: repo, tool_input: { command }, ...extra };
}

function pushDecision(command: string) {
  const r = run(PUSH, bash(command));
  expect(r.code).toBe(0);
  if (!r.stdout) return "pass";
  return (JSON.parse(r.stdout) as { hookSpecificOutput: { permissionDecision: string } }).hookSpecificOutput
    .permissionDecision;
}

function stubCalls() {
  try {
    return readFileSync(stubLog, "utf8");
  } catch {
    return "";
  }
}

beforeEach(() => {
  base = realpathSync(mkdtempSync(path.join(tmpdir(), "agent-hooks-")));
  repo = path.join(base, "repo");
  newRepo(repo);
  const bin = path.join(base, "bin");
  write(path.join(bin, "npx"), NPX_STUB);
  chmodSync(path.join(bin, "npx"), 0o755);
  stubLog = path.join(base, "npx.log");
  const tmp = path.join(base, "tmp");
  mkdirSync(tmp);
  env = { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}`, TMPDIR: tmp, STUB_LOG: stubLog };
  // Vitest loads .env into process.env; the hooks must not reach the developer's Supabase from here.
  delete env.SUPABASE_URL;
  delete env.STUB_MISSING;
  delete env.CLAUDE_PROJECT_DIR;
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

describe("lint-edited-file.sh (PostToolUse Write|Edit)", () => {
  it("blocks on a lint error in the edited file and names it on stderr", () => {
    write(path.join(repo, "src/bad.ts"), "const LINT_ERROR = 1;\n");
    const r = run(LINT, edit(path.join(repo, "src/bad.ts")));
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("src/bad.ts");
    expect(r.stderr).toContain("lint-marker");
  });

  it("covers .astro files", () => {
    write(path.join(repo, "src/pages/bad.astro"), "---\nconst LINT_ERROR = 1;\n---\n");
    expect(run(LINT, edit(path.join(repo, "src/pages/bad.astro"))).code).toBe(2);
  });

  it("lints only the edited file, with prettier off", () => {
    write(path.join(repo, "src/other.ts"), "const LINT_ERROR = 1;\n");
    const r = run(LINT, edit(path.join(repo, "src/ok.ts")));
    expect(r.code).toBe(0);
    expect(r.stderr).toBe("");
    expect(stubCalls()).toBe(`eslint --quiet --rule {"prettier/prettier":"off"} ${path.join(repo, "src/ok.ts")}\n`);
  });

  it("skips file types ESLint does not cover", () => {
    write(path.join(repo, "README.md"), "LINT_ERROR\n");
    expect(run(LINT, edit(path.join(repo, "README.md"))).code).toBe(0);
    expect(stubCalls()).toBe("");
  });

  it("passes for a nonexistent file", () => {
    expect(run(LINT, edit(path.join(repo, "src/gone.ts"))).code).toBe(0);
  });

  it.each([
    ["empty object", {}],
    ["empty stdin", ""],
    ["not json", "not json"],
    ["tool call without a path", { tool_name: "Bash", cwd: "/", tool_input: { command: "ls" } }],
  ])("passes for a payload with no path (%s)", (_name, payload) => {
    const r = run(LINT, payload);
    expect(r.code).toBe(0);
    expect(r.stderr).toBe("");
  });

  it("resolves a relative path against the payload cwd", () => {
    write(path.join(repo, "src/bad.ts"), "const LINT_ERROR = 1;\n");
    expect(run(LINT, edit("src/bad.ts")).code).toBe(2);
  });

  it("skips a broken file of another repository", () => {
    const other = path.join(base, "other");
    newRepo(other);
    write(path.join(other, "src/bad.ts"), "const LINT_ERROR = 1;\n");
    expect(run(LINT, edit(path.join(other, "src/bad.ts"))).code).toBe(0);
  });

  it("fails visibly when the linter is not installed", () => {
    const r = run(LINT, edit(path.join(repo, "src/ok.ts")), { env: { STUB_MISSING: "eslint" } });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("could not determine executable");
  });
});

describe("end-of-turn.sh (Stop)", () => {
  it("passes without running any check when nothing changed", () => {
    const r = run(STOP, stop());
    expect(r.code).toBe(0);
    expect(r.stderr).toBe("");
    expect(stubCalls()).toBe("");
  });

  it("passes on a clean change and runs lint, the whole suite and astro check", () => {
    write(path.join(repo, "src/new.ts"), "export const fresh = 2;\n");
    const r = run(STOP, stop());
    expect(r.code).toBe(0);
    expect(r.stderr).toBe("");
    const calls = stubCalls();
    expect(calls).toContain("eslint --quiet");
    expect(calls).toContain("vitest run");
    expect(calls).toContain("astro check --minimumSeverity error");
  });

  it("blocks on a lint error written on disk without a per-edit payload", () => {
    write(path.join(repo, "src/bypass.ts"), "const LINT_ERROR = 1;\n");
    const r = run(STOP, stop());
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("src/bypass.ts");
    expect(r.stderr).toContain("lint-marker");
  });

  it("blocks on a failing test", () => {
    write(path.join(repo, "tests/unit.test.ts"), "// TEST_FAIL\n");
    const r = run(STOP, stop());
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("Unit tests fail");
    expect(r.stderr).toContain("tests/unit.test.ts");
  });

  it("blocks on a type error with plain (uncoloured) output", () => {
    write(path.join(repo, "src/ok.ts"), "export const ok: number = 'TYPE_ERROR';\n");
    const r = run(STOP, stop());
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("src/ok.ts:1:1 - error ts(2322)");
    expect(r.stderr).not.toContain("\u001b");
  });

  it("skips tests and typecheck when only docs or context/ changed", () => {
    write(path.join(repo, "context/notes.md"), "notes\n");
    write(path.join(repo, "README.md"), "changed\n");
    expect(run(STOP, stop()).code).toBe(0);
    expect(stubCalls()).toBe("");
  });

  it.each([
    ["stop_hook_active", { stop_hook_active: true }],
    ["Cursor loop_count", { loop_count: 1 }],
  ])("lets the agent finish on the retry (%s) even while the error is present", (_name, flag) => {
    write(path.join(repo, "src/bypass.ts"), "const LINT_ERROR = 1;\n");
    expect(run(STOP, stop(flag)).code).toBe(0);
  });

  it("skips Supabase-backed tests when local Supabase is unreachable, and says so", () => {
    write(path.join(repo, "tests/db.test.ts"), `${SUPABASE_IMPORT}\n// TEST_FAIL\n`);
    const r = run(STOP, stop());
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("systemMessage");
    expect(r.stdout).toContain("tests/db.test.ts");
    expect(stubCalls()).toContain("vitest run --exclude tests/db.test.ts");
  });

  it("fails visibly when the typechecker is not installed", () => {
    write(path.join(repo, "src/new.ts"), "export const fresh = 2;\n");
    const r = run(STOP, stop(), { env: { STUB_MISSING: "astro" } });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("astro check");
  });

  it("passes for an empty or unparseable payload when nothing changed", () => {
    expect(run(STOP, "").code).toBe(0);
    expect(run(STOP, "not json").code).toBe(0);
  });
});

describe("block-push-to-main.mjs (PreToolUse Bash)", () => {
  it.each([
    "git push origin main",
    "git push -u origin main",
    "git push origin HEAD:main",
    "git push origin +feat:refs/heads/main",
    "git push origin :main",
    "git push --all origin",
    "git add -A && git push origin main",
  ])("denies `%s`", (command) => {
    git(repo, "switch", "-q", "-c", "feat");
    expect(pushDecision(command)).toBe("deny");
  });

  it.each(["git push", "git push origin", "git push origin HEAD"])("denies `%s` while on main", (command) => {
    expect(pushDecision(command)).toBe("deny");
  });

  it("denies a bare push from a branch whose push target is main", () => {
    git(repo, "remote", "add", "origin", repo);
    git(repo, "fetch", "-q", "origin");
    git(repo, "switch", "-q", "-c", "tracks-main", "--track", "origin/main");
    git(repo, "config", "push.default", "upstream");
    expect(pushDecision("git push")).toBe("deny");
  });

  it.each([
    "git push",
    "git push -u origin feat",
    "git push origin HEAD",
    "git push origin maintenance",
    "git status",
    "echo main",
  ])("lets `%s` through from a feature branch", (command) => {
    git(repo, "switch", "-q", "-c", "feat");
    expect(pushDecision(command)).toBe("pass");
  });
});

describe("checkout resolution", () => {
  it("ignores a broken checkout named by CLAUDE_PROJECT_DIR", () => {
    const other = path.join(base, "other");
    newRepo(other);
    write(path.join(other, "src/bad.ts"), "const LINT_ERROR = 1;\n");
    const opts = { env: { CLAUDE_PROJECT_DIR: other } };
    expect(run(LINT, edit(path.join(repo, "src/ok.ts")), opts).code).toBe(0);
    expect(run(STOP, stop(), opts).code).toBe(0);
  });

  it("sweeps a sibling worktree the per-edit hook registered for the session", () => {
    const wt = path.join(base, "wt");
    git(repo, "worktree", "add", "-q", wt);
    write(path.join(wt, "src/bad.ts"), "const LINT_ERROR = 1;\n");
    expect(run(LINT, edit(path.join(wt, "src/bad.ts"), { session_id: "s1" })).code).toBe(2);
    const r = run(STOP, stop({ session_id: "s1" }));
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(wt);
  });

  it("every configured command reaches an executable script from a worktree with a stale CLAUDE_PROJECT_DIR", () => {
    const wt = path.join(base, "wt");
    git(repo, "worktree", "add", "-q", wt);
    const settings = JSON.parse(readFileSync(SETTINGS, "utf8")) as {
      hooks: Record<string, { hooks: { command: string }[] }[]>;
    };
    const commands = Object.values(settings.hooks).flatMap((groups) =>
      groups.flatMap((group) => group.hooks.map((hook) => hook.command)),
    );
    expect(commands).toHaveLength(3);
    for (const command of commands) {
      const r = spawnSync("sh", ["-c", command], {
        cwd: wt,
        input: "{}",
        encoding: "utf8",
        env: { ...env, CLAUDE_PROJECT_DIR: path.join(base, "missing") },
      });
      expect(r.status, `${command}: ${r.stderr}`).toBe(0);
    }
  });
});
