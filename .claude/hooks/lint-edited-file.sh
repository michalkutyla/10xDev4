#!/usr/bin/env bash
# PostToolUse (Write|Edit): lint the file the agent just edited, nothing else.
# Exit 2 + stderr is the only combination Claude sees.
# prettier/prettier is off here: formatting is autofixed by lint-staged on commit, and reporting it
# per edit only makes the agent rewrite whitespace. Every other ESLint rule applies.
export NO_COLOR=1 FORCE_COLOR=0 NPM_CONFIG_LOGLEVEL=warn
command -v jq >/dev/null || { echo "Hook lint-edited-file.sh needs jq: install it (brew install jq) or port the hook to Node." >&2; exit 2; }

INPUT=$(cat)
FILE=$(printf '%s' "$INPUT" | jq -r '.tool_input.file_path // .tool_input.notebook_path // empty' 2>/dev/null)
CWD=$(printf '%s' "$INPUT" | jq -r '.cwd // empty' 2>/dev/null)
[ -n "$FILE" ] || exit 0
case "$FILE" in /*) ;; *) FILE="${CWD:-$PWD}/$FILE" ;; esac

# Extensions eslint.config.js covers (typescript-eslint, eslint-plugin-astro).
case "$FILE" in
  *.ts|*.tsx|*.js|*.jsx|*.mjs|*.cjs|*.astro) ;;
  *) exit 0 ;;
esac
[ -f "$FILE" ] || exit 0

# Checkout of the edited file, not $CLAUDE_PROJECT_DIR (after EnterWorktree, or for a
# sibling worktree, that variable names another checkout). Files of other repositories
# (~/.claude, other projects) are skipped; any worktree of this repository is checked.
ROOT=$(git -C "$(dirname "$FILE")" rev-parse --show-toplevel 2>/dev/null) || exit 0
REPO=$(git -C "$ROOT" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)
SESSION_REPO=$(git -C "${CWD:-$PWD}" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)
[ -n "$REPO" ] && [ "$REPO" = "$SESSION_REPO" ] || exit 0
cd "$ROOT" || exit 0

# Register the checkout so the Stop hook sweeps it too, even when it is not the session cwd.
SID=$(printf '%s' "$INPUT" | jq -r '.session_id // empty' 2>/dev/null | tr -cd 'A-Za-z0-9_-')
if [ -n "$SID" ] && mkdir -p "${TMPDIR:-/tmp}/claude-hooks"; then
  printf '%s\n' "$ROOT" >>"${TMPDIR:-/tmp}/claude-hooks/$SID.roots"
fi

# --no-install: a linter that is not installed fails here (exit 2) instead of passing.
if ! OUTPUT=$(npx --no-install eslint --quiet --rule '{"prettier/prettier":"off"}' "$FILE" 2>&1 </dev/null); then
  echo "ESLint reported errors in $FILE:" >&2
  echo "$OUTPUT" >&2
  exit 2
fi
exit 0
