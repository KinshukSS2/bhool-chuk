import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { LockstepError } from './git.js';

export const CONFIG_FILES = ['lockstep.config.json', '.lockstep.json'];

export const SCHEMA_URL = 'https://unpkg.com/bhool-chuk/schema.json';

/** Files that change in almost every commit and say nothing about coupling. */
export const DEFAULT_MINE_IGNORE = [
  'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lockb', 'bun.lock',
  'Cargo.lock', 'go.sum', 'poetry.lock', 'uv.lock', 'Pipfile.lock', 'Gemfile.lock', 'composer.lock',
  'mix.lock', 'pubspec.lock', 'Podfile.lock', 'packages.lock.json', 'flake.lock',
  'CHANGELOG*', 'HISTORY*', '*.min.js', '*.min.css', '*.map', '*.snap', '__snapshots__/',
];

/** Never scanned: dependencies and build caches that aren't the project's own code. */
export const ALWAYS_IGNORE = ['**/node_modules/**', '**/bower_components/**', '**/.yarn/**', '**/.pnpm-store/**'];

export const DEFAULTS = {
  ignore: [],
  rules: [],
  mine: { lookback: 1000, minSupport: 3, minConfidence: 0.7, maxCommitSize: 25, ignore: [] },
  hints: { enabled: true, minSupport: 4, minConfidence: 0.8, max: 5 },
};

export function findConfig(root) {
  for (const name of CONFIG_FILES) {
    const p = path.join(root, name);
    if (existsSync(p)) return p;
  }
  const pkg = path.join(root, 'package.json');
  if (existsSync(pkg)) {
    try {
      if (JSON.parse(readFileSync(pkg, 'utf8')).lockstep) return pkg;
    } catch {
      /* ignore broken package.json */
    }
  }
  return null;
}

export function loadConfig(root) {
  const file = findConfig(root);
  let raw = {};
  if (file) {
    try {
      raw = JSON.parse(readFileSync(file, 'utf8'));
    } catch (e) {
      throw new LockstepError(`Could not parse ${path.relative(root, file)}: ${e.message}`);
    }
    if (path.basename(file) === 'package.json') raw = raw.lockstep;
  }
  return { file, ...normalize(raw, file ? path.relative(root, file) : 'config') };
}

function asList(v) {
  if (v == null) return [];
  return Array.isArray(v) ? v.map(String) : [String(v)];
}

export function normalize(raw, where = 'config') {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new LockstepError(`${where}: expected a JSON object.`);
  const cfg = {
    ignore: [...ALWAYS_IGNORE, ...asList(raw.ignore)],
    mine: { ...DEFAULTS.mine, ...(raw.mine || {}) },
    hints: { ...DEFAULTS.hints, ...(raw.hints === false ? { enabled: false } : raw.hints || {}) },
    rules: [],
  };
  cfg.mine.ignore = [...ALWAYS_IGNORE, ...DEFAULT_MINE_IGNORE, ...asList(raw.mine?.ignore)];
  const rules = raw.rules ?? [];
  if (!Array.isArray(rules)) throw new LockstepError(`${where}: "rules" must be an array.`);
  const seen = new Set();
  rules.forEach((r, i) => {
    if (typeof r !== 'object' || r === null) throw new LockstepError(`${where}: rules[${i}] must be an object.`);
    const when = asList(r.when);
    const then = asList(r.then);
    if (!when.length) throw new LockstepError(`${where}: rules[${i}] needs "when" (glob or list of globs).`);
    if (!then.length) throw new LockstepError(`${where}: rules[${i}] needs "then" (glob or list of globs).`);
    const severity = r.severity ?? 'error';
    if (!['error', 'warn'].includes(severity)) throw new LockstepError(`${where}: rules[${i}].severity must be "error" or "warn".`);
    let name = r.name ? String(r.name) : `${when.join(',')} -> ${then.join(',')}`;
    if (seen.has(name)) name = `${name}#${i + 1}`;
    seen.add(name);
    cfg.rules.push({
      name,
      when,
      then,
      unless: asList(r.unless),
      ifExists: Boolean(r.ifExists),
      severity,
      message: r.message ? String(r.message) : null,
    });
  });
  return cfg;
}

export function writeConfig(file, data) {
  writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
}

export function readRawConfig(file) {
  const data = JSON.parse(readFileSync(file, 'utf8'));
  return path.basename(file) === 'package.json' ? data.lockstep : data;
}
