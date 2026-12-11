import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, writeFileSync, mkdtempSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { repo, m, group, states, BIN } from './helpers.js';

function rolesRepo() {
  const r = repo();
  r.write('src/roles.ts', ['export enum Role {', m('begin', 'roles'), "  Admin = 'admin',", m('end', 'roles'), '}', '', 'export const other = 1;']);
  r.write('web/roles.py', ['ROLES = [', m('begin', 'roles', '#'), '    "admin",', m('end', 'roles', '#'), ']']);
  r.write('docs/roles.md', ['# Roles', '', m('begin', 'roles', '<!--', '-->'), '- admin', m('end', 'roles', '<!--', '-->')]);
  return r.commit('init');
}

test('changing one block flags the others', () => {
  const r = rolesRepo();
  r.write('src/roles.ts', readFileSync(path.join(r.dir, 'src/roles.ts'), 'utf8').replace("  Admin = 'admin',", "  Admin = 'admin',\n  Viewer = 'viewer',")).stage();
  const { code, report } = r.json('check', '--no-hints');
  assert.equal(code, 1);
  assert.equal(report.mode, 'staged');
  assert.deepEqual(states(group(report, 'roles')), { 'docs/roles.md': 'untouched', 'src/roles.ts': 'changed', 'web/roles.py': 'untouched' });
  r.cleanup();
});

test('changing all blocks passes; changes outside blocks are ignored', () => {
  const r = rolesRepo();
  r.write('src/roles.ts', readFileSync(path.join(r.dir, 'src/roles.ts'), 'utf8').replace('other = 1', 'other = 2')).stage();
  let res = r.json('check', '--no-hints');
  assert.equal(res.code, 0);
  assert.equal(res.report.groups.length, 0);

  r.write('src/roles.ts', readFileSync(path.join(r.dir, 'src/roles.ts'), 'utf8').replace("'admin'", "'administrator'"));
  r.write('web/roles.py', readFileSync(path.join(r.dir, 'web/roles.py'), 'utf8').replace('"admin"', '"administrator"'));
  r.write('docs/roles.md', readFileSync(path.join(r.dir, 'docs/roles.md'), 'utf8').replace('- admin', '- administrator'));
  r.stage();
  res = r.json('check', '--no-hints');
  assert.equal(res.code, 0);
  assert.equal(group(res.report, 'roles').status, 'in-sync');
  r.cleanup();
});

test('deleting lines inside a block counts as a change', () => {
  const r = rolesRepo();
  r.write('web/roles.py', ['ROLES = [', m('begin', 'roles', '#'), m('end', 'roles', '#'), ']']).stage();
  const { code, report } = r.json('check', '--no-hints');
  assert.equal(code, 1);
  assert.equal(states(group(report, 'roles'))['web/roles.py'], 'changed');
  r.cleanup();
});

test('working-tree mode and untracked files', () => {
  const r = rolesRepo();
  r.write('src/roles.ts', readFileSync(path.join(r.dir, 'src/roles.ts'), 'utf8').replace("'admin'", "'root'"));
  r.write('mobile/roles.kt', ['val roles = listOf(', m('begin', 'roles'), '  "root"', m('end', 'roles'), ')']);
  const { code, report } = r.json('check');
  assert.equal(report.mode, 'working');
  assert.equal(code, 1);
  const st = states(group(report, 'roles'));
  assert.equal(st['mobile/roles.kt'], 'new', 'a new block satisfies itself but does not trigger');
  assert.equal(st['web/roles.py'], 'untouched');
  r.cleanup();
});

test('adding a new block to a group does not trigger the group', () => {
  const r = rolesRepo();
  r.write('mobile/roles.kt', ['val roles = listOf(', m('begin', 'roles'), '  "admin"', m('end', 'roles'), ')']).stage();
  const { code, report } = r.json('check', '--no-hints');
  assert.equal(code, 0);
  assert.equal(report.groups.length, 0);
  r.cleanup();
});

test('removing a block or deleting a file triggers the group', () => {
  const r = rolesRepo();
  r.rm('docs/roles.md').stage();
  const { code, report } = r.json('check', '--no-hints');
  assert.equal(code, 1);
  const g = group(report, 'roles');
  assert.equal(g.removed.length, 1);
  assert.equal(g.removed[0].deleted, true);
  r.cleanup();
});

test('moving a block to another file is not a change', () => {
  const r = rolesRepo();
  const content = readFileSync(path.join(r.dir, 'docs/roles.md'), 'utf8');
  r.rm('docs/roles.md').write('docs/access/roles.md', content).stage();
  const { code, report } = r.json('check', '--no-hints');
  assert.equal(code, 0, JSON.stringify(report, null, 2));
  r.cleanup();
});

test('whole-file markers', () => {
  const r = repo();
  r.write('schema.graphql', [m('file', 'schema', '#'), 'type User { id: ID }']);
  r.write('src/types.ts', ['// generated', m('begin', 'schema'), 'type User = { id: string }', m('end', 'schema')]);
  r.commit();
  r.write('schema.graphql', [m('file', 'schema', '#'), 'type User { id: ID, name: String }']).stage();
  const { code, report } = r.json('check', '--no-hints');
  assert.equal(code, 1);
  assert.deepEqual(states(group(report, 'schema')), { 'schema.graphql': 'changed', 'src/types.ts': 'untouched' });
  r.cleanup();
});

test('skips: commit message trailer, --skip, env, and [skip lockstep]', () => {
  const r = rolesRepo();
  r.write('src/roles.ts', readFileSync(path.join(r.dir, 'src/roles.ts'), 'utf8').replace("'admin'", "'root'")).stage();
  const msg = path.join(r.dir, '.git', 'MSG');
  writeFileSync(msg, 'Rename admin\n\nLockstep-Skip: roles\n# Lockstep-Skip: ignored-comment\n');
  let res = r.json('check', '--message-file', msg, '--no-hints');
  assert.equal(res.code, 0);
  assert.equal(group(res.report, 'roles').status, 'skipped');

  writeFileSync(msg, 'Rename admin [skip lockstep]\n');
  assert.equal(r.json('check', '--message-file', msg, '--no-hints').code, 0);
  assert.equal(r.json('check', '--skip', 'other,roles', '--no-hints').code, 0);
  assert.equal(r.json('check', '--skip', 'other', '--no-hints').code, 1);
  r.cleanup();
});

test('range mode (CI): merge-base diff and trailers from commits', () => {
  const r = rolesRepo();
  r.git('checkout', '-q', '-b', 'feature');
  r.write('web/roles.py', readFileSync(path.join(r.dir, 'web/roles.py'), 'utf8').replace('"admin"', '"root"')).commit('feature work');
  r.git('checkout', '-q', 'main');
  r.write('unrelated.txt', 'main moved on').commit('main work');
  r.git('checkout', '-q', 'feature');
  let res = r.json('check', '--base', 'main', '--no-hints');
  assert.equal(res.code, 1);
  assert.equal(res.report.mode, 'range');
  assert.deepEqual(res.report.changedFiles, ['web/roles.py'], 'only the branch diff, not main\'s changes');

  r.write('x.txt', 'x').commit('chore\n\nLockstep-Skip: roles');
  res = r.json('check', '--base', 'main', '--no-hints');
  assert.equal(res.code, 0);
  r.cleanup();
});

test('github format emits annotations', () => {
  const r = rolesRepo();
  r.write('src/roles.ts', readFileSync(path.join(r.dir, 'src/roles.ts'), 'utf8').replace("'admin'", "'root'")).stage();
  const { code, out } = r.run('check', '--format', 'github', '--no-hints');
  assert.equal(code, 1);
  assert.match(out, /::error file=web\/roles\.py,line=2,endLine=4,title=lockstep%3A roles out of sync::/);
  assert.match(out, /::error file=docs\/roles\.md,line=3,endLine=5/);
  r.cleanup();
});

test('pretty output tells you what to do', () => {
  const r = rolesRepo();
  r.write('src/roles.ts', readFileSync(path.join(r.dir, 'src/roles.ts'), 'utf8').replace("'admin'", "'root'")).stage();
  const { code, out } = r.run('check', '--no-hints');
  assert.equal(code, 1);
  assert.match(out, /roles {2}1 of 3 blocks changed, 2 left behind/);
  assert.match(out, /web\/roles\.py:2-4 +not updated/);
  assert.match(out, /Lockstep-Skip: roles/);
  r.cleanup();
});

test('path rules with captures', () => {
  const r = repo();
  r.write('lockstep.config.json', JSON.stringify({
    rules: [
      { name: 'component-tests', when: 'src/components/<name>/index.tsx', then: 'src/components/<name>/<name>.test.tsx' },
      { name: 'migrations', when: 'db/migrations/**', then: 'docs/schema.md', severity: 'warn' },
    ],
  }));
  r.write('src/components/Button/index.tsx', 'export {}').write('src/components/Button/Button.test.tsx', 'test').commit();
  r.write('src/components/Button/index.tsx', 'export const x = 1').write('db/migrations/2.sql', 'x').stage();
  let res = r.json('check', '--no-hints');
  assert.equal(res.code, 1);
  assert.deepEqual(res.report.rules.map((x) => [x.name, x.severity, x.expected]), [
    ['component-tests', 'error', 'src/components/Button/Button.test.tsx'],
    ['migrations', 'warn', 'docs/schema.md'],
  ]);
  r.write('src/components/Button/Button.test.tsx', 'test 2').stage();
  res = r.json('check', '--no-hints');
  assert.equal(res.code, 0, 'warn-only rules do not fail');
  r.cleanup();
});

test('marker problems in changed files fail the check', () => {
  const r = rolesRepo();
  r.write('web/roles.py', ['ROLES = [', m('begin', 'roles', '#'), '    "admin",', ']']).stage();
  const { code, report } = r.json('check', '--no-hints');
  assert.equal(code, 1);
  assert.match(report.problems[0].message, /never closed/);
  r.cleanup();
});

test('markers in markdown code fences are documentation, not links', () => {
  const r = rolesRepo();
  r.write('README.md', ['# Docs', '```js', m('begin', 'roles'), 'example', m('end', 'roles'), '```']).commit('docs');
  const { out } = r.run('list');
  assert.doesNotMatch(out, /README/);
  r.cleanup();
});

test('ignore globs from config', () => {
  const r = rolesRepo();
  r.write('lockstep.config.json', JSON.stringify({ ignore: ['docs/**'] })).commit('cfg');
  r.write('src/roles.ts', readFileSync(path.join(r.dir, 'src/roles.ts'), 'utf8').replace("'admin'", "'root'")).stage();
  const { report } = r.json('check', '--no-hints');
  assert.deepEqual(Object.keys(states(group(report, 'roles'))).sort(), ['src/roles.ts', 'web/roles.py']);
  r.cleanup();
});

test('history hints and mine', () => {
  const r = repo();
  r.write('a.txt', '0').write('b.txt', '0').write('c.txt', '0').commit();
  for (let i = 1; i <= 5; i++) r.write('a.txt', String(i)).write('b.txt', String(i)).commit(`pair ${i}`);
  r.write('c.txt', '1').commit('solo');
  r.write('a.txt', 'final').stage();
  const { code, report } = r.json('check');
  assert.equal(code, 0, 'hints never fail');
  assert.equal(report.hints.length, 1);
  assert.deepEqual([report.hints[0].from, report.hints[0].to, report.hints[0].together], ['a.txt', 'b.txt', 6]);

  const mined = JSON.parse(r.run('mine', '--json').out);
  assert.equal(mined.pairs.length, 1);
  assert.equal(mined.suggestions.length, 2);

  r.git('reset', '-q');
  r.git('checkout', '--', '.');
  const w = r.run('mine', '--write');
  assert.equal(w.code, 0);
  const cfg = JSON.parse(readFileSync(path.join(r.dir, 'lockstep.config.json'), 'utf8'));
  assert.equal(cfg.rules.length, 2);
  assert.equal(cfg.rules[0].severity, 'warn');
  const again = JSON.parse(r.run('mine', '--json').out);
  assert.equal(again.pairs.length, 0, 'covered pairs disappear from the list');
  r.cleanup();
});

test('related shows blocks, rules, and history', () => {
  const r = rolesRepo();
  r.write('lockstep.config.json', JSON.stringify({ rules: [{ name: 'roles-docs', when: 'src/roles.ts', then: 'CHANGELOG.md' }] })).commit('cfg');
  const res = JSON.parse(r.run('related', 'src/roles.ts', '--json').out);
  assert.deepEqual(res.groups[0].partners.sort(), ['docs/roles.md:3-5', 'web/roles.py:2-4']);
  assert.equal(res.rules[0].rule, 'roles-docs');
  const back = JSON.parse(r.run('related', 'CHANGELOG.md', '--json').out);
  assert.equal(back.requiredBy[0].rule, 'roles-docs');
  r.cleanup();
});

test('hook install / uninstall, and it blocks a real commit', () => {
  const r = rolesRepo();
  writeFileSync(path.join(r.dir, '.git/hooks/commit-msg'), '#!/bin/sh\necho existing hook\n', { mode: 0o755 });
  assert.equal(r.run('hook', 'install').code, 0);
  const hook = readFileSync(path.join(r.dir, '.git/hooks/commit-msg'), 'utf8');
  assert.match(hook, /git-lockstep/);
  assert.match(hook, /existing hook/);

  r.write('src/roles.ts', readFileSync(path.join(r.dir, 'src/roles.ts'), 'utf8').replace("'admin'", "'root'")).stage();
  const env = { ...process.env, LOCKSTEP_DISABLE: '', NO_COLOR: '1' };
  let c = spawnSync('git', ['commit', '-m', 'rename'], { cwd: r.dir, env, encoding: 'utf8' });
  assert.notEqual(c.status, 0, 'commit is blocked');
  assert.match(c.stderr, /out of lockstep/);
  c = spawnSync('git', ['commit', '-m', 'rename', '-m', 'Lockstep-Skip: roles'], { cwd: r.dir, env, encoding: 'utf8' });
  assert.equal(c.status, 0, c.stderr);

  assert.equal(r.run('hook', 'uninstall').code, 0);
  const after = readFileSync(path.join(r.dir, '.git/hooks/commit-msg'), 'utf8');
  assert.doesNotMatch(after, /git-lockstep/);
  assert.match(after, /existing hook/);
  r.cleanup();
});

test('init writes config and hook', () => {
  const r = rolesRepo();
  const res = r.run('init');
  assert.equal(res.code, 0, res.err);
  assert.ok(existsSync(path.join(r.dir, 'lockstep.config.json')));
  assert.ok(existsSync(path.join(r.dir, '.git/hooks/commit-msg')));
  r.cleanup();
});

test('lint and list', () => {
  const r = rolesRepo();
  r.write('lonely.js', [m('begin', 'rolse'), 'x', m('end', 'rolse')]);
  r.write('broken.js', [m('begin', 'b')]);
  const lint = r.run('lint');
  assert.equal(lint.code, 1);
  assert.match(lint.out, /lonely\.js:1 .*only one block/);
  assert.match(lint.out, /broken\.js:1 .*never closed/);
  const list = r.run('list');
  assert.match(list.out, /roles/);
  r.cleanup();
});

test('works in a repo with no commits and outside a repo errors cleanly', () => {
  const r = repo();
  r.write('a.js', [m('begin', 'g'), 'x', m('end', 'g')]).write('b.js', [m('begin', 'g'), 'y', m('end', 'g')]).stage();
  const res = r.json('check');
  assert.equal(res.code, 0);
  r.cleanup();

  const dir = mkdtempSync(path.join(tmpdir(), 'lockstep-norepo-'));
  const out = spawnSync(process.execPath, [BIN, 'check'], { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_CEILING_DIRECTORIES: tmpdir() } });
  assert.equal(out.status, 2);
  assert.match(out.stderr, /Not inside a git repository/);
});

test('node_modules is never scanned, even when it is not gitignored', () => {
  const r = repo();
  r.write('a.js', [m('begin', 'g'), 'x', m('end', 'g')]).write('b.js', [m('begin', 'g'), 'y', m('end', 'g')]).commit();
  r.write('node_modules/some-pkg/index.js', [m('begin', 'g'), 'vendored', m('end', 'g')]);
  r.write('node_modules/some-pkg/lonely.js', [m('begin', 'other'), 'z', m('end', 'other')]);
  const list = r.run('list', '--json');
  const groups = JSON.parse(list.out).groups;
  assert.deepEqual(Object.keys(groups), ['g']);
  assert.deepEqual(groups.g.map((b) => b.file).sort(), ['a.js', 'b.js']);
  r.write('a.js', [m('begin', 'g'), 'changed', m('end', 'g')]);
  const { report } = r.json('check', '--no-hints');
  assert.ok(!report.changedFiles.some((f) => f.startsWith('node_modules/')));
  r.cleanup();
});
