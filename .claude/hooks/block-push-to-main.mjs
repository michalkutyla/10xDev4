#!/usr/bin/env node
// PreToolUse (Bash): refuse any `git push` that would update `main` on a remote.
// Pushes to other branches go through the normal permission rules. Force pushes stay on `ask` in settings.json.
// Covers: explicit refspecs (`origin main`, `HEAD:main`, `+x:refs/heads/main`, `:main`), `--all` / `--mirror`,
// and bare `git push` / `git push origin` / `git push origin HEAD` when the current branch is `main`
// or its push target (`@{push}`) is `<remote>/main`.
// Not a security boundary (aliases, `sh -c`, scripts get past it); GitHub branch protection is the real guard.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

const PROTECTED = "main";

function readStdin() {
  try {
    return JSON.parse(readFileSync(0, "utf8"));
  } catch {
    return null;
  }
}

function git(dir, args) {
  try {
    return execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

function deny(reason) {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: `${reason} Pushing to \`${PROTECTED}\` is human-only: push a branch and open a PR.`,
      },
    }),
  );
  process.exit(0);
}

/** Splits a shell line into simple commands and those into words (quotes stripped; good enough for git args). */
function commands(line) {
  return line
    .split(/&&|\|\||[;|\n]/)
    .map((segment) => (segment.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((w) => w.replace(/^["']|["']$/g, "")));
}

function isProtected(ref) {
  const name = ref.replace(/^refs\/heads\//, "");
  return name === PROTECTED;
}

function checkPush(words, cwd) {
  let i = words.indexOf("git");
  if (i === -1) return;
  let dir = cwd;
  i++;
  // git global options before the subcommand
  while (i < words.length && words[i].startsWith("-")) {
    if (words[i] === "-C") dir = path.resolve(dir, words[++i] ?? "");
    else if (words[i] === "-c") i++;
    i++;
  }
  if (words[i] !== "push") return;

  const positional = [];
  const withValue = new Set(["-o", "--push-option", "--repo", "--receive-pack", "--exec"]);
  for (let j = i + 1; j < words.length; j++) {
    const w = words[j];
    if (w === "--all" || w === "--mirror" || w === "--branches")
      deny(`\`git push ${w}\` would update \`${PROTECTED}\` too.`);
    if (withValue.has(w)) j++;
    else if (!w.startsWith("-")) positional.push(w);
  }

  const current = git(dir, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const refspecs = positional.slice(1);

  if (refspecs.length === 0) {
    const pushTarget = git(dir, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{push}"]);
    if (current === PROTECTED || pushTarget.endsWith(`/${PROTECTED}`)) {
      deny(`\`git push\` without a refspec from \`${current}\` targets \`${pushTarget || PROTECTED}\`.`);
    }
    return;
  }

  for (const raw of refspecs) {
    const spec = raw.replace(/^\+/, "");
    const colon = spec.lastIndexOf(":");
    let dest = colon === -1 ? spec : spec.slice(colon + 1);
    if (dest === "HEAD" || dest === "@") dest = current;
    if (isProtected(dest)) deny(`Refspec \`${raw}\` updates \`${PROTECTED}\`.`);
  }
}

const input = readStdin();
const command = input?.tool_input?.command;
if (typeof command !== "string" || !/\bgit\b[^\n]*\bpush\b/.test(command)) process.exit(0);
const cwd = input.cwd || process.cwd();
for (const words of commands(command)) checkPush(words, cwd);
process.exit(0);
