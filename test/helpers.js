import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'lockstep.js');

/** Build marker lines without writing them literally in this file. */
export const m = (kind, name, prefix = '//', suffix = '') => `${prefix} lockstep:${kind}${name ? ' ' + name : ''}${suffix ? ' ' + suffix : ''}`;

export function repo() {
  const dir = mkdtempSync(path.join(tmpdir(), 'lockstep-test-'));
  const g = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', env: { ...process.env, LOCKSTEP_DISABLE: '1' } });
  g('init', '-q', '-b', 'main');
  g('config', 'user.email', 'test@example.com');
  g('config', 'user.name', 'Test');
  g('config', 'commit.gpgsign', 'false');
  const api = {
    dir,
    git: g,
    write(file, content) {
      const p = path.join(dir, file);
      mkdirSync(path.dirname(p), { recursive: true });
      writeFileSync(p, Array.isArray(content) ? content.join('\n') + '\n' : content);
      return api;
    },
    rm(file) {
      rmSync(path.join(dir, file));
      return api;
    },
    commit(msg = 'commit') {
      g('add', '-A');
      g('commit', '-q', '--allow-empty', '-m', msg);
      return api;
    },
    stage() {
      g('add', '-A');
      return api;
    },
    run(...args) {
      const r = spawnSync(process.execPath, [BIN, ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '', GITHUB_ACTIONS: '', GITHUB_STEP_SUMMARY: '', LOCKSTEP_SKIP: '' } });
      return { code: r.status, out: r.stdout, err: r.stderr };
    },
    json(...args) {
      const r = api.run(...args, '--format', 'json');
      try {
        return { code: r.code, report: JSON.parse(r.out) };
      } catch {
        throw new Error(`Not JSON (exit ${r.code}):\n${r.out}\n${r.err}`);
      }
    },
    cleanup() {
      rmSync(dir, { recursive: true, force: true });
    },
  };
  return api;
}

export const group = (report, name) => report.groups.find((g) => g.name === name);
export const states = (g) => Object.fromEntries(g.blocks.map((b) => [b.file, b.state]));
