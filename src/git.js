import { spawnSync } from 'node:child_process';
import { readFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';

export class LockstepError extends Error {
  constructor(message, exitCode = 2) {
    super(message);
    this.exitCode = exitCode;
  }
}

const BASE_ARGS = ['-c', 'core.quotePath=false', '-c', 'color.ui=never'];

/** Run git and return stdout. `okCodes` lists exit codes that are not errors. */
export function git(args, { cwd, okCodes = [0], input } = {}) {
  const r = spawnSync('git', [...BASE_ARGS, ...args], {
    cwd,
    input,
    encoding: 'utf8',
    maxBuffer: 1024 * 1024 * 1024,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' },
  });
  if (r.error) {
    if (r.error.code === 'ENOENT') throw new LockstepError('git is not installed or not on PATH.');
    throw r.error;
  }
  if (!okCodes.includes(r.status)) {
    const err = new LockstepError(`git ${args.join(' ')} failed:\n${(r.stderr || '').trim()}`);
    err.status = r.status;
    throw err;
  }
  return { stdout: r.stdout, status: r.status };
}

export const out = (args, opts) => git(args, opts).stdout;

export function repoRoot(cwd = process.cwd()) {
  const r = git(['rev-parse', '--show-toplevel'], { cwd, okCodes: [0, 128] });
  if (r.status !== 0) throw new LockstepError('Not inside a git repository.');
  return r.stdout.trim();
}

export function resolveRev(root, rev) {
  const r = git(['rev-parse', '--verify', '--quiet', `${rev}^{commit}`], { cwd: root, okCodes: [0, 1, 128] });
  return r.status === 0 ? r.stdout.trim() : null;
}

let emptyTreeCache;
export function emptyTree(root) {
  if (!emptyTreeCache) emptyTreeCache = out(['hash-object', '-t', 'tree', '--stdin'], { cwd: root, input: '' }).trim();
  return emptyTreeCache;
}

export function gitPath(root, name) {
  return path.resolve(root, out(['rev-parse', '--git-path', name], { cwd: root }).trim());
}

/**
 * A snapshot is a version of the repository's files:
 *   { kind: 'worktree' } | { kind: 'index' } | { kind: 'rev', rev }
 */
export function describeSnapshot(s) {
  if (s.kind === 'worktree') return 'working tree';
  if (s.kind === 'index') return 'staged changes';
  return s.rev.slice(0, 10);
}

export function listFiles(root, snapshot) {
  let raw;
  if (snapshot.kind === 'index') raw = out(['ls-files', '-z'], { cwd: root });
  else if (snapshot.kind === 'rev') raw = out(['ls-tree', '-r', '-z', '--name-only', snapshot.rev], { cwd: root });
  else raw = out(['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root });
  let files = raw.split('\0').filter(Boolean);
  if (snapshot.kind === 'worktree') files = [...new Set(files)].filter((f) => existsSync(path.join(root, f)));
  return files;
}

export function readFile(root, snapshot, file) {
  if (snapshot.kind === 'worktree') {
    const p = path.join(root, file);
    try {
      if (!statSync(p).isFile()) return null;
      return readFileSync(p, 'utf8');
    } catch {
      return null;
    }
  }
  const spec = snapshot.kind === 'index' ? `:${file}` : `${snapshot.rev}:${file}`;
  const r = git(['show', spec], { cwd: root, okCodes: [0, 128] });
  return r.status === 0 ? r.stdout : null;
}

/**
 * Find every line mentioning "lockstep:" in a snapshot. Returns Map<file, [{line, text}]>.
 * `paths` optionally limits the search (literal pathspecs).
 */
export function grepMarkers(root, snapshot, paths) {
  const result = new Map();
  if (paths && paths.length === 0) return result;
  const chunks = paths ? chunk(paths, 200) : [null];
  for (const part of chunks) {
    const args = ['grep', '-z', '-n', '-I', '-i', '-F', '--full-name', '--no-color', '-e', 'lockstep:'];
    if (snapshot.kind === 'index') args.push('--cached');
    if (snapshot.kind === 'worktree') args.push('--untracked');
    if (snapshot.kind === 'rev') args.push(snapshot.rev);
    if (part) args.push('--', ...part.map((p) => `:(literal)${p}`));
    const { stdout } = git(args, { cwd: root, okCodes: [0, 1] });
    for (const rec of stdout.split('\n')) {
      if (!rec) continue;
      const a = rec.indexOf('\0');
      const b = rec.indexOf('\0', a + 1);
      if (a < 0 || b < 0) continue;
      let file = rec.slice(0, a);
      if (snapshot.kind === 'rev' && file.startsWith(snapshot.rev + ':')) file = file.slice(snapshot.rev.length + 1);
      const line = Number(rec.slice(a + 1, b));
      const text = rec.slice(b + 1);
      if (!result.has(file)) result.set(file, []);
      result.get(file).push({ line, text });
    }
  }
  return result;
}

function chunk(arr, n) {
  const res = [];
  for (let i = 0; i < arr.length; i += n) res.push(arr.slice(i, i + n));
  return res;
}
