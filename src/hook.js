import { existsSync, readFileSync, writeFileSync, mkdirSync, chmodSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { git, gitPath, LockstepError } from './git.js';

const START = '# >>> git-lockstep >>>';
const END = '# <<< git-lockstep <<<';
const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'lockstep.js').split(path.sep).join('/');

export function hooksDir(root) {
  const r = git(['config', '--get', 'core.hooksPath'], { cwd: root, okCodes: [0, 1] });
  const configured = r.status === 0 ? r.stdout.trim() : '';
  if (configured) {
    const abs = path.resolve(root, configured.replace(/^~(?=\/)/, process.env.HOME || '~'));
    // husky v9 points core.hooksPath at .husky/_ and expects user hooks in .husky/
    if (path.basename(abs) === '_' && path.basename(path.dirname(abs)) === '.husky') return { dir: path.dirname(abs), husky: true };
    return { dir: abs, husky: false };
  }
  return { dir: gitPath(root, 'hooks'), husky: false };
}

function block() {
  const cmd = 'check --staged --message-file "$1"';
  return [
    START,
    '# Blocks commits that change one side of linked code but not the other.',
    '# Skip once: add "Lockstep-Skip: <group>" to the message, or LOCKSTEP_DISABLE=1 git commit ...',
    'if [ -z "$LOCKSTEP_DISABLE" ]; then',
    '  if [ -x ./node_modules/.bin/git-lockstep ]; then ./node_modules/.bin/git-lockstep ' + cmd + ' || exit $?',
    '  elif command -v git-lockstep >/dev/null 2>&1; then git-lockstep ' + cmd + ' || exit $?',
    `  elif [ -f "${BIN}" ]; then node "${BIN}" ${cmd} || exit $?`,
    '  else echo "lockstep: not installed, skipping check (npm i -D bhool-chuk)" >&2',
    '  fi',
    'fi',
    END,
  ].join('\n');
}

export function installHook(root) {
  const { dir, husky } = hooksDir(root);
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'commit-msg');
  let content;
  let action;
  if (existsSync(file)) {
    const existing = readFileSync(file, 'utf8');
    if (existing.includes(START)) {
      content = replaceBlock(existing, block());
      action = 'updated';
    } else {
      const lines = existing.split('\n');
      if (lines[0].startsWith('#!') && !/\b(sh|bash|zsh|dash)\b/.test(lines[0])) {
        throw new LockstepError(`${file} exists and is not a shell script. Add this line to it yourself:\n  npx --no-install bhool-chuk check --staged --message-file "$1"`);
      }
      const at = lines[0].startsWith('#!') ? 1 : 0;
      lines.splice(at, 0, block());
      content = lines.join('\n');
      action = 'added to existing hook';
    }
  } else {
    content = (husky ? '' : '#!/bin/sh\n') + block() + '\n';
    action = 'created';
  }
  writeFileSync(file, content);
  chmodSync(file, 0o755);
  return { file, action, husky };
}

export function uninstallHook(root) {
  const { dir } = hooksDir(root);
  const file = path.join(dir, 'commit-msg');
  if (!existsSync(file)) return { file, action: 'not installed' };
  const existing = readFileSync(file, 'utf8');
  if (!existing.includes(START)) return { file, action: 'not installed' };
  const rest = replaceBlock(existing, '').replace(/\n{3,}/g, '\n\n');
  if (rest.replace(/^#!.*\n?/, '').trim() === '') {
    unlinkSync(file);
    return { file, action: 'removed' };
  }
  writeFileSync(file, rest);
  return { file, action: 'removed from hook' };
}

function replaceBlock(text, replacement) {
  const s = text.indexOf(START);
  const e = text.indexOf(END, s);
  if (s < 0 || e < 0) return text;
  let after = text.slice(e + END.length);
  if (!replacement && after.startsWith('\n')) after = after.slice(1);
  return text.slice(0, s) + replacement + after;
}
