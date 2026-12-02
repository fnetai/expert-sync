// queries: sync tests · how is the sources validation tested · run the sync tests
//
// `node --test src/sync.test.mjs` — no dependencies, no network. What is tested is the one property
// the sync must never lose again: a declared source is either READ as declared, or the run SAYS it is
// not — and a declaration it cannot read is never made worse than it was (see validateSources).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ExpertSync, validateSources } from './sync.js';

const make = (sources, root) =>
  new ExpertSync({
    config: { sources },
    configFile: path.join(root, '.justai', 'expert.yml'),
    url: 'http://memory.invalid',
    repo: 'justai-pro/fixture',
  });

function fixtureRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'expert-sync-'));
  const put = (rel, text = rel) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  };
  put('.justai/expert.yml', 'sources: []');
  put('.justai/expert.md');
  put('README.md');
  put('docs/guide.md');
  put('packages/core/src/xray.ts');
  put('packages/core/src/scroll.ts');
  put('packages/core/src/deep/inner.ts');
  put('packages/cuts/src/Toolbar.astro');
  put('node_modules/x/README.md');
  return root;
}
const titles = (sync) => sync.scanLocalFiles().map((f) => f.title).sort();

test('the {dir, patterns} form is read as written, with nothing to report', () => {
  const s = [{ dir: 'src', patterns: ['*.ts', '**/*.astro', 'README.md', '*'] }, { dir: '.' }];
  assert.deepEqual(validateSources(s), { sources: s, problems: [] });
});

test('no sources at all is fine — .justai/ syncs on its own (a docs-only repo needs nothing more)', () => {
  assert.deepEqual(validateSources(undefined), { sources: [], problems: [] });
  assert.deepEqual(validateSources([]), { sources: [], problems: [] });
});

test('a bare string is reported, with the line that would sync what it names', () => {
  const { problems } = validateSources(['packages/core/src/*.ts']);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /sources\[0\].*every \*\.md.*\{ dir: packages\/core\/src, patterns: \["\*\.ts"\] \}/);
});

test('{path: …} is reported — it has no dir', () => {
  const { problems } = validateSources([{ path: 'README.md' }]);
  assert.match(problems[0], /sources\[0\] has no `dir`.*\{ dir: \., patterns: \["README\.md"\] \}/);
});

test('a pattern with a folder in it is reported — matching is on the file name', () => {
  const { problems } = validateSources([{ dir: '.', patterns: ['src/lib/client.ts'] }]);
  assert.match(problems[0], /matches nothing.*\{ dir: src\/lib, patterns: \["client\.ts"\] \}/);
});

test('every problem is reported at once, not only the first', () => {
  const { problems } = validateSources(['a.md', { path: 'b.md' }, { dir: '.', patterns: ['c/d.md'] }]);
  assert.equal(problems.length, 3);
});

test('a bad declaration does not stop the sync — and reads exactly what it read before', () => {
  // The founder's ruling: the action must not fail over this. And it must not lose anything either:
  // a shapeless entry has always meant "every *.md", and the corpus holds those documents today, so a
  // sync that dropped them would DELETE them from memory. Same files as the old reading, plus a report.
  const root = fixtureRepo();
  const sync = make(['packages/core/src/*.ts'], root);
  assert.equal(sync.sourceProblems.length, 1);
  assert.deepEqual(titles(sync), ['.justai/expert.md', 'README.md', 'docs/guide.md']);
});

test('the corrected declaration reads exactly the code it names, at any depth, and skips dependencies', () => {
  const root = fixtureRepo();
  const sync = make(
    [
      { dir: '.', patterns: ['README.md'] },
      { dir: 'packages/core/src', patterns: ['*.ts'] },
      { dir: 'packages/cuts/src', patterns: ['*.astro'] },
    ],
    root,
  );
  assert.deepEqual(sync.sourceProblems, []);
  assert.deepEqual(titles(sync), [
    '.justai/expert.md',
    'README.md',
    'packages/core/src/deep/inner.ts',
    'packages/core/src/scroll.ts',
    'packages/core/src/xray.ts',
    'packages/cuts/src/Toolbar.astro',
  ]);
});

// fnetai's copy, not the original's: see the comment on `this.dataset` in sync.js.
test('with no dataset declared, an fnetai repo syncs into flownet', () => {
  const s = new ExpertSync({ config: {}, configFile: path.join(os.tmpdir(), 'expert.yml'), url: 'http://x', apiKey: 'k', repo: 'fnetai/yaml' });
  assert.equal(s.dataset, 'flownet');
  assert.match(s.scoped(), /^\/api\/v1\/datasets\/flownet\/repos\/fnetai__yaml\/documents$/);
});
