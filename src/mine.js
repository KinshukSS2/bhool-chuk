import { readFileSync, writeFileSync } from 'node:fs';
import { out, resolveRev, gitPath, listFiles } from './git.js';
import { matchesAny } from './glob.js';

const CACHE_VERSION = 2;

/**
 * Mine `git log` for files that keep changing together.
 * For every pair (a, b): together = commits touching both, confidence(a→b) = together / commits(a).
 */
export function mineHistory(root, opts) {
  const { lookback, maxCommitSize, ignore = [], useCache = true } = opts;
  const head = resolveRev(root, 'HEAD');
  if (!head) return { head: null, commits: 0, counts: new Map(), pairs: new Map() };

  const cacheKey = JSON.stringify({ v: CACHE_VERSION, head, lookback, maxCommitSize, ignore });
  const cacheFile = gitPath(root, 'lockstep-cache.json');
  if (useCache) {
    try {
      const cached = JSON.parse(readFileSync(cacheFile, 'utf8'));
      if (cached.key === cacheKey) {
        return { head, commits: cached.commits, counts: new Map(cached.counts), pairs: new Map(cached.pairs) };
      }
    } catch {
      /* no cache yet */
    }
  }

  const alive = new Set(listFiles(root, { kind: 'rev', rev: head }));
  const log = out(['log', '--no-merges', '--name-only', '--no-renames', '--format=%x1e%H', `-n${lookback}`, head], { cwd: root });
  const counts = new Map();
  const pairs = new Map();
  let commits = 0;
  for (const rec of log.split('\x1e')) {
    if (!rec.trim()) continue;
    const [, ...rest] = rec.split('\n');
    const files = [...new Set(rest.map((l) => l.trim()).filter(Boolean))].filter((f) => alive.has(f) && !matchesAny(ignore, f));
    if (files.length === 0 || files.length > maxCommitSize) continue;
    commits++;
    files.sort();
    for (const f of files) counts.set(f, (counts.get(f) || 0) + 1);
    for (let i = 0; i < files.length; i++) {
      for (let j = i + 1; j < files.length; j++) {
        const k = files[i] + '\0' + files[j];
        pairs.set(k, (pairs.get(k) || 0) + 1);
      }
    }
  }
  // Drop pairs that co-occurred once; they're noise and bloat the cache.
  for (const [k, v] of pairs) if (v < 2) pairs.delete(k);

  if (useCache) {
    try {
      writeFileSync(cacheFile, JSON.stringify({ key: cacheKey, commits, counts: [...counts], pairs: [...pairs] }));
    } catch {
      /* read-only .git is fine */
    }
  }
  return { head, commits, counts, pairs };
}

/** Directed couplings above thresholds, strongest first. */
export function couplings(mined, { minSupport, minConfidence }) {
  const res = [];
  for (const [k, together] of mined.pairs) {
    if (together < minSupport) continue;
    const [a, b] = k.split('\0');
    const ca = mined.counts.get(a);
    const cb = mined.counts.get(b);
    const confAB = together / ca;
    const confBA = together / cb;
    if (confAB >= minConfidence) res.push({ from: a, to: b, together, total: ca, confidence: confAB, reverse: confBA });
    if (confBA >= minConfidence) res.push({ from: b, to: a, together, total: cb, confidence: confBA, reverse: confAB });
  }
  res.sort((x, y) => y.confidence - x.confidence || y.together - x.together || x.from.localeCompare(y.from));
  return res;
}

/** Collapse a→b and b→a into one undirected pair entry. */
export function pairsView(directed) {
  const map = new Map();
  for (const c of directed) {
    const [a, b] = [c.from, c.to].sort();
    const k = a + '\0' + b;
    if (!map.has(k)) map.set(k, { a, b, together: c.together, directions: [] });
    map.get(k).directions.push(c);
  }
  const list = [...map.values()];
  for (const p of list) p.strength = Math.max(...p.directions.map((d) => d.confidence));
  list.sort((x, y) => y.strength - x.strength || y.together - x.together);
  return list;
}

export function partnersOf(mined, file, thresholds) {
  return couplings(mined, thresholds).filter((c) => c.from === file);
}
