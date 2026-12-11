import { readFileSync } from 'node:fs';
import path from 'node:path';
import { git, out, resolveRev, emptyTree, listFiles, LockstepError } from './git.js';
import { parseDiff, touchesNew, isAddedLine } from './diff.js';
import { scanSnapshot } from './markers.js';
import { evaluateRules, ruleCovers } from './rules.js';
import { matchesAny } from './glob.js';
import { mineHistory, couplings } from './mine.js';

const DIFF_FLAGS = ['--no-ext-diff', '--no-textconv', '--no-renames', '--no-color', '-U0', '--src-prefix=a/', '--dst-prefix=b/', '--ignore-submodules'];

/** Work out what is being checked: which diff, and which snapshots are "before" and "after". */
export function resolveTarget(root, opts) {
  let mode = opts.mode || 'auto';
  if (opts.base) mode = 'range';
  if (mode === 'auto') {
    const staged = git(['diff', '--cached', '--quiet', '--ignore-submodules'], { cwd: root, okCodes: [0, 1] }).status === 1;
    mode = staged ? 'staged' : 'working';
  }
  const head = resolveRev(root, 'HEAD');
  if (mode === 'staged') {
    const oldRev = head || emptyTree(root);
    return { mode, oldRev, newSnap: { kind: 'index' }, diffArgs: ['diff', '--cached', ...DIFF_FLAGS, oldRev], label: 'staged changes' };
  }
  if (mode === 'working') {
    const oldRev = head || emptyTree(root);
    return { mode, oldRev, newSnap: { kind: 'worktree' }, diffArgs: ['diff', ...DIFF_FLAGS, oldRev], label: 'uncommitted changes', untracked: true };
  }
  if (mode === 'range') {
    const headRef = opts.head || 'HEAD';
    const headRev = resolveRev(root, headRef);
    if (!headRev) throw new LockstepError(`Unknown revision "${headRef}".`);
    const baseRev = resolveRev(root, opts.base);
    if (!baseRev) {
      throw new LockstepError(`Unknown revision "${opts.base}". In CI, fetch full history (e.g. actions/checkout with fetch-depth: 0).`);
    }
    const mb = git(['merge-base', baseRev, headRev], { cwd: root, okCodes: [0, 1] }).stdout.trim() || baseRev;
    return {
      mode,
      oldRev: mb,
      headRev,
      newSnap: { kind: 'rev', rev: headRev },
      diffArgs: ['diff', ...DIFF_FLAGS, mb, headRev],
      label: `${opts.base}...${headRef}`,
    };
  }
  throw new LockstepError(`Unknown mode "${mode}".`);
}

/** Collect skip requests: commit-message trailers, --skip and $LOCKSTEP_SKIP. */
export function collectSkips(root, target, opts) {
  const skips = new Set();
  const add = (s) => String(s || '').split(/[,\s]+/).map((x) => x.trim()).filter(Boolean).forEach((x) => skips.add(x));
  (opts.skip || []).forEach(add);
  add(process.env.LOCKSTEP_SKIP);
  const texts = [];
  if (opts.messageFile) {
    try {
      texts.push(readFileSync(path.resolve(opts.messageFile), 'utf8'));
    } catch {
      /* missing message file: nothing to skip */
    }
  }
  if (target.mode === 'range') texts.push(out(['log', '--format=%B%x00', `${target.oldRev}..${target.headRev}`], { cwd: root }));
  for (const text of texts) {
    for (const line of text.split('\n')) {
      if (line.startsWith('#')) continue;
      const m = /^\s*lockstep-skip\s*:\s*(.+)$/i.exec(line);
      if (m) add(m[1]);
      if (/\[(lockstep skip|skip lockstep)\]/i.test(line)) skips.add('all');
    }
  }
  return skips;
}

function inProgressOperation(root) {
  for (const ref of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD']) {
    if (resolveRev(root, ref)) return ref.replace('_HEAD', '').toLowerCase().replace('_', '-');
  }
  return null;
}

export function runCheck(root, config, opts = {}) {
  const target = resolveTarget(root, opts);
  const report = {
    mode: target.mode,
    label: target.label,
    changedFiles: [],
    groups: [],
    rules: [],
    problems: [],
    hints: [],
    skipped: [],
    ok: true,
    note: null,
  };

  if (opts.messageFile && target.mode === 'staged') {
    const op = inProgressOperation(root);
    if (op) {
      report.note = `Skipped during ${op}: the commit contains other people's changes.`;
      return report;
    }
  }

  // 1. What changed?
  const changes = parseDiff(out(target.diffArgs, { cwd: root }));
  if (target.untracked) {
    const untracked = out(['ls-files', '-z', '--others', '--exclude-standard'], { cwd: root }).split('\0').filter(Boolean);
    for (const f of untracked) if (!changes.has(f)) changes.set(f, { path: f, status: 'A', binary: false, hunks: [] });
  }
  if (config.ignore.length) for (const f of [...changes.keys()]) if (matchesAny(config.ignore, f)) changes.delete(f);
  report.changedFiles = [...changes.keys()].sort();
  if (changes.size === 0) return report;

  const skips = collectSkips(root, target, opts);
  const skipAll = skips.has('all') || skips.has('*');
  const isSkipped = (name) => skipAll || skips.has(name);

  // 2. Blocks after the change (whole repo) and before the change (changed files only).
  const after = scanSnapshot(root, target.newSnap, { ignore: config.ignore });
  const touchedPaths = [...changes.values()].filter((c) => c.status !== 'A').map((c) => c.path);
  const before = scanSnapshot(root, { kind: 'rev', rev: target.oldRev }, { paths: touchedPaths, ignore: config.ignore });

  const oldCount = countBy(before.blocks);
  const newCount = countBy(after.blocks);

  // 3. Classify every block: changed / new / untouched.
  const groups = new Map();
  const groupOf = (name) => {
    if (!groups.has(name)) groups.set(name, { name, blocks: [], removed: [], movedIn: 0 });
    return groups.get(name);
  };
  for (const b of after.blocks) {
    const ch = changes.get(b.file);
    let state = 'untouched';
    if (ch) {
      const hadGroupHere = (oldCount.get(key(b.file, b.group)) || 0) > 0;
      if (ch.status === 'A') state = 'new';
      else if (b.kind === 'file') state = hadGroupHere ? 'changed' : 'new';
      else if (!hadGroupHere && isAddedLine(ch, b.start)) state = 'new';
      else if (touchesNew(ch, b.start, b.end)) state = 'changed';
    }
    groupOf(b.group).blocks.push({ ...b, state });
  }
  // Blocks that disappeared (deleted file or removed markers).
  for (const [k, n] of oldCount) {
    const lost = n - (newCount.get(k) || 0);
    if (lost <= 0) continue;
    const [file, group] = k.split('\0');
    const g = groupOf(group);
    for (let i = 0; i < lost; i++) g.removed.push({ file, deleted: changes.get(file)?.status === 'D' });
  }

  // 4. Decide which groups fell out of sync.
  for (const g of groups.values()) {
    const changed = g.blocks.filter((b) => b.state === 'changed');
    const added = g.blocks.filter((b) => b.state === 'new');
    // A block removed in one place and added in another is a move, not a change.
    const realRemovals = Math.max(0, g.removed.length - added.length);
    const triggered = changed.length > 0 || realRemovals > 0;
    if (!triggered) continue;
    const behind = g.blocks.filter((b) => b.state === 'untouched');
    let status = behind.length ? 'out-of-sync' : 'in-sync';
    if (status === 'out-of-sync' && isSkipped(g.name)) status = 'skipped';
    report.groups.push({
      name: g.name,
      status,
      blocks: g.blocks.map(({ group, ...rest }) => rest),
      removed: realRemovals > 0 ? g.removed : [],
    });
    if (status === 'skipped') report.skipped.push({ type: 'group', name: g.name });
  }
  report.groups.sort((a, b) => order(a.status) - order(b.status) || a.name.localeCompare(b.name));

  // 5. Path rules.
  if (config.rules.length) {
    const allFiles = listFiles(root, target.newSnap);
    const { violations } = evaluateRules(config.rules, report.changedFiles, allFiles);
    for (const v of violations) {
      const skipped = isSkipped(v.rule.name);
      if (skipped) report.skipped.push({ type: 'rule', name: v.rule.name });
      report.rules.push({
        name: v.rule.name,
        severity: skipped ? 'skipped' : v.rule.severity,
        message: v.rule.message,
        triggers: v.triggers,
        expected: v.expected,
        exists: v.exists,
      });
    }
  }

  // 6. Marker problems in the files being changed.
  const changedSet = new Set(report.changedFiles);
  report.problems = after.problems.filter((p) => changedSet.has(p.file));
  for (const g of report.groups) {
    if (g.blocks.length === 1 && g.removed.length === 0 && g.status === 'in-sync') {
      report.problems.push({
        file: g.blocks[0].file,
        line: g.blocks[0].start === 1 && g.blocks[0].kind === 'file' ? g.blocks[0].markerLine : g.blocks[0].start,
        severity: 'warn',
        message: `Group "${g.name}" has only one block; nothing is linked to it. Typo in the name?`,
      });
    }
  }

  // 7. Hints from history: soft, never fail the check.
  if (opts.hints !== false && config.hints.enabled) {
    try {
      report.hints = historyHints(root, config, changes, after, report);
    } catch {
      report.hints = [];
    }
  }

  report.ok =
    !report.groups.some((g) => g.status === 'out-of-sync') &&
    !report.rules.some((r) => r.severity === 'error') &&
    !report.problems.some((p) => p.severity === 'error');
  return report;
}

function historyHints(root, config, changes, after, report) {
  const mined = mineHistory(root, { ...config.mine, useCache: true });
  if (!mined.commits) return [];
  const directed = couplings(mined, { minSupport: config.hints.minSupport, minConfidence: config.hints.minConfidence });
  const changed = new Set(changes.keys());
  const groupFiles = new Map();
  for (const b of after.blocks) {
    if (!groupFiles.has(b.file)) groupFiles.set(b.file, new Set());
    groupFiles.get(b.file).add(b.group);
  }
  const shareGroup = (a, b) => {
    const ga = groupFiles.get(a);
    const gb = groupFiles.get(b);
    return ga && gb && [...ga].some((g) => gb.has(g));
  };
  const flagged = new Set();
  for (const g of report.groups) for (const b of g.blocks) if (b.state === 'untouched') flagged.add(b.file);
  const hints = [];
  const seen = new Set();
  for (const c of directed) {
    if (!changed.has(c.from) || changed.has(c.to)) continue;
    if (changes.get(c.from).status === 'D') continue;
    if (flagged.has(c.to) || seen.has(c.to)) continue;
    if (shareGroup(c.from, c.to) || ruleCovers(config.rules, c.from, c.to)) continue;
    seen.add(c.to);
    hints.push({ from: c.from, to: c.to, together: c.together, total: c.total, confidence: c.confidence });
    if (hints.length >= config.hints.max) break;
  }
  return hints;
}

const key = (file, group) => file + '\0' + group;
function countBy(blocks) {
  const m = new Map();
  for (const b of blocks) m.set(key(b.file, b.group), (m.get(key(b.file, b.group)) || 0) + 1);
  return m;
}
function order(status) {
  return { 'out-of-sync': 0, skipped: 1, 'in-sync': 2 }[status] ?? 3;
}
