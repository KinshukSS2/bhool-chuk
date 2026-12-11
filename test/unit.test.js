import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compileGlob, matchGlob, substitute } from '../src/glob.js';
import { parseMarkerLine, parseFileMarkers, fencedLines } from '../src/markers.js';
import { parseDiff, touchesNew, isAddedLine, unquote } from '../src/diff.js';
import { evaluateRules } from '../src/rules.js';
import { normalize } from '../src/config.js';
import { m } from './helpers.js';

test('glob: basics', () => {
  assert.ok(matchGlob('src/**/*.ts', 'src/a/b/c.ts'));
  assert.ok(matchGlob('src/**/*.ts', 'src/c.ts'));
  assert.ok(!matchGlob('src/*.ts', 'src/a/c.ts'));
  assert.ok(matchGlob('*.sql', 'db/migrations/001.sql'), 'slash-less patterns match basenames anywhere');
  assert.ok(!matchGlob('/*.sql', 'db/001.sql'), 'leading slash anchors');
  assert.ok(matchGlob('docs/', 'docs/a/b.md'), 'trailing slash matches directory contents');
  assert.ok(matchGlob('src/{api,web}/**', 'src/web/x.js'));
  assert.ok(!matchGlob('src/{api,web}/**', 'src/cli/x.js'));
  assert.ok(matchGlob('file?.txt', 'file1.txt'));
  assert.ok(matchGlob('[ab].txt', 'b.txt'));
  assert.ok(matchGlob('a.b', 'a.b') && !matchGlob('a.b', 'axb'), 'dots are literal');
});

test('glob: named captures and substitution', () => {
  const caps = matchGlob('src/components/<name>/index.tsx', 'src/components/Button/index.tsx');
  assert.deepEqual(caps, { name: 'Button' });
  assert.equal(substitute('test/<name>.test.tsx', caps), 'test/Button.test.tsx');
  assert.deepEqual(matchGlob('src/models/<model>.ts', 'src/models/user.ts'), { model: 'user' });
  assert.equal(matchGlob('src/models/<model>.ts', 'src/models/a/user.ts'), null);
  assert.equal(compileGlob('src/<x>/<y>.go').captures.length, 2);
});

test('markers: comment styles', () => {
  const cases = [
    [m('begin', 'a'), 'begin', 'a'],
    [m('begin', 'a', '#'), 'begin', 'a'],
    [m('begin', 'a', '--'), 'begin', 'a'],
    [m('begin', 'a', ';;'), 'begin', 'a'],
    [m('begin', 'a', '%'), 'begin', 'a'],
    [m('begin', 'a', '/*', '*/'), 'begin', 'a'],
    [m('begin', 'a', '<!--', '-->'), 'begin', 'a'],
    [m('begin', 'a', '{/*', '*/}'), 'begin', 'a'],
    [m('begin', 'a', '(*', '*)'), 'begin', 'a'],
    [`   ${m('end', 'api/v2.users@x')}`, 'end', 'api/v2.users@x'],
    [m('end', null), 'end', null],
    [m('file', 'schema', '#'), 'file', 'schema'],
    [`  ${m('begin', 'x', '*')}`, 'begin', 'x'],
    [m('BEGIN', 'Upper'), 'begin', 'Upper'],
  ];
  for (const [line, kind, name] of cases) assert.deepEqual(parseMarkerLine(line), { kind, name }, line);
});

test('markers: prose and strings are not markers', () => {
  assert.equal(parseMarkerLine(`const s = "${m('begin', 'a')}";`), null);
  assert.equal(parseMarkerLine(`See ${m('begin', 'a')} for details`), null);
  assert.equal(parseMarkerLine(`  // to link code write lockstep:begin <name> then lockstep:end <name> later on`), null);
  assert.equal(parseMarkerLine('plain code'), null);
});

test('markers: small mistakes are reported', () => {
  assert.equal(parseMarkerLine(m('begin', 'user roles')).kind, 'malformed');
});

test('markers: pairing, nesting, and errors', () => {
  const lines = (arr) => arr.map((text, i) => ({ line: i + 1, text }));
  const ok = parseFileMarkers('f', lines([m('begin', 'a'), 'x', m('begin', 'b'), 'y', m('end', 'b'), m('end', 'a'), m('file', 'c')]));
  assert.deepEqual(ok.problems, []);
  assert.deepEqual(ok.blocks.map((b) => [b.group, b.start, b.end]).sort(), [['a', 1, 6], ['b', 3, 5], ['c', 1, Infinity]]);

  const anonEnd = parseFileMarkers('f', lines([m('begin', 'a'), m('end')]));
  assert.equal(anonEnd.blocks.length, 1);

  const crossing = parseFileMarkers('f', lines([m('begin', 'a'), m('begin', 'b'), m('end', 'a'), m('end', 'b')]));
  assert.equal(crossing.problems.length, 0, 'crossing blocks of different groups are allowed');
  assert.equal(crossing.blocks.length, 2);

  const bad = parseFileMarkers('f', lines([m('begin', 'a'), m('begin', 'a'), m('end', 'zzz'), m('begin'), m('file')]));
  const msgs = bad.problems.map((p) => p.message).join('\n');
  assert.match(msgs, /opened again/);
  assert.match(msgs, /no matching/);
  assert.match(msgs, /needs a group name/);
  assert.match(msgs, /never closed/);
});

test('markdown: fenced code blocks are ignored', () => {
  const doc = ['# T', '```js', 'code', '```', 'text', '~~~~', '```', 'still fenced', '~~~~', 'after'].join('\n');
  const f = fencedLines(doc);
  assert.deepEqual([...f].sort((a, b) => a - b), [2, 3, 4, 6, 7, 8, 9]);
});

test('diff: parsing hunks, statuses, and tricky content', () => {
  const text = [
    'diff --git a/src/a.ts b/src/a.ts',
    'index 1..2 100644',
    '--- a/src/a.ts',
    '+++ b/src/a.ts',
    '@@ -3 +3,2 @@',
    '-old',
    '+++ this is added content that looks like a header',
    '+new',
    '@@ -10,2 +10,0 @@',
    '-gone',
    '-gone',
    'diff --git a/new file.md b/new file.md',
    'new file mode 100644',
    '--- /dev/null',
    '+++ b/new file.md',
    '@@ -0,0 +1 @@',
    '+hi',
    'diff --git a/img.png b/img.png',
    'deleted file mode 100644',
    'Binary files a/img.png and /dev/null differ',
    'diff --git "a/sp\\303\\251cial.txt" "b/sp\\303\\251cial.txt"',
    '--- "a/sp\\303\\251cial.txt"',
    '+++ "b/sp\\303\\251cial.txt"',
    '@@ -1 +1 @@',
    '-a',
    '+b',
  ].join('\n');
  const d = parseDiff(text);
  assert.deepEqual([...d.keys()], ['src/a.ts', 'new file.md', 'img.png', 'spécial.txt']);
  const a = d.get('src/a.ts');
  assert.equal(a.status, 'M');
  assert.deepEqual(a.hunks, [
    { oldStart: 3, oldCount: 1, newStart: 3, newCount: 2 },
    { oldStart: 10, oldCount: 2, newStart: 10, newCount: 0 },
  ]);
  assert.equal(d.get('new file.md').status, 'A');
  assert.equal(d.get('img.png').status, 'D');
  assert.ok(touchesNew(a, 1, 3));
  assert.ok(!touchesNew(a, 5, 9));
  assert.ok(touchesNew(a, 9, 12), 'pure deletion inside a block');
  assert.ok(!touchesNew(a, 11, 20), 'pure deletion just before a block');
  assert.ok(isAddedLine(a, 4) && !isAddedLine(a, 5));
  assert.equal(unquote('"a\\tb"'), 'a\tb');
});

test('rules: captures, ifExists, unless', () => {
  const cfg = normalize({
    rules: [
      { name: 'tests', when: 'src/<name>.js', then: 'test/<name>.test.js', unless: 'src/index.js' },
      { name: 'docs', when: 'src/<name>.js', then: 'docs/<name>.md', ifExists: true },
    ],
  });
  const all = ['src/a.js', 'src/b.js', 'src/index.js', 'test/a.test.js', 'docs/b.md'];
  let r = evaluateRules(cfg.rules, ['src/a.js', 'src/index.js'], all);
  assert.deepEqual(r.violations.map((v) => [v.rule.name, v.expected, v.exists]), [['tests', 'test/a.test.js', true]]);
  r = evaluateRules(cfg.rules, ['src/b.js'], all);
  assert.deepEqual(r.violations.map((v) => [v.rule.name, v.expected, v.exists]), [
    ['tests', 'test/b.test.js', false],
    ['docs', 'docs/b.md', true],
  ]);
  r = evaluateRules(cfg.rules, ['src/b.js', 'test/b.test.js', 'docs/b.md'], all);
  assert.equal(r.violations.length, 0);
});

test('config: validation messages', () => {
  assert.throws(() => normalize({ rules: [{ then: 'x' }] }), /needs "when"/);
  assert.throws(() => normalize({ rules: [{ when: 'x' }] }), /needs "then"/);
  assert.throws(() => normalize({ rules: [{ when: 'x', then: 'y', severity: 'fatal' }] }), /severity/);
  assert.throws(() => normalize({ rules: {} }), /must be an array/);
  assert.equal(normalize({ hints: false }).hints.enabled, false);
});
