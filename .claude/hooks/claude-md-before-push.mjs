// PreToolUse hook (Bash): holds back `git push` until CLAUDE.md has been checked against what's
// about to be pushed. The check is recorded by writing the HEAD commit it covered to
// .git/claude-md-checked; any new commit after that (e.g. a CLAUDE.md update) needs a new check.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const input = JSON.parse(readFileSync(0, 'utf8') || '{}');
const command = input.tool_input?.command ?? '';
// `git push` as a command of its own: at the start, or after `;`, `&&`, `||`, `|`, `(` or a new
// line (so not the words inside a commit message), with options allowed before the subcommand
// (`git -C dir push`).
if (!/(^|[;&|(\n])\s*git(\s+-[^\s]+(\s+[^-\s][^\s]*)?)*\s+push(\s|$)/.test(command)) process.exit(0);

const cwd = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
let head, marker;
try {
  head = git('rev-parse', 'HEAD');
  marker = join(cwd, git('rev-parse', '--git-dir'), 'claude-md-checked');
} catch {
  process.exit(0); // not a git checkout: nothing to check
}
let checked = '';
try { checked = readFileSync(marker, 'utf8').trim(); } catch { /* never checked */ }
if (checked === head) process.exit(0);

const reason = [
  'Before pushing, check CLAUDE.md against the codebase (see its Conventions).',
  '1. Review what will be pushed: `git log --oneline origin/main..HEAD` and `git diff --stat origin/main`.',
  '2. Check every CLAUDE.md claim those changes touch (file map, rules, constants, test commands and counts) and fix any that are out of date.',
  '3. Commit any CLAUDE.md changes on main.',
  `4. Record the check: \`git rev-parse HEAD > "$(git rev-parse --git-dir)/claude-md-checked"\`, then push again.`,
].join('\n');
process.stdout.write(JSON.stringify({
  hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason },
}));
