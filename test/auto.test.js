import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, rmSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Journal } from '../src/core/journal.js';
import { Sorter } from '../src/core/sorter.js';
import { Store, rulesKey } from '../src/core/store.js';
import { Auto } from '../src/core/auto.js';

const base = mkdtempSync(join(tmpdir(), 'cubbyfold-auto-'));
after(() => rmSync(base, { recursive: true, force: true }));
delete process.env.LOCALAPPDATA; // the temp folder sits in AppData, which the app rightly refuses
let count = 0;

function setUp() {
  const dir = join(base, `t${count++}`), root = join(dir, 'Folder');
  mkdirSync(root, { recursive: true });
  const clock = { ahead: 600_000 };
  const now = () => Date.now() + clock.ahead;
  const store = new Store(join(dir, 'settings.json'));
  const journal = new Journal(join(dir, 'journal.jsonl'));
  const sorter = new Sorter(journal, { now });
  const folder = store.add(root);
  store.setAuto(folder.id, true, rulesKey(folder.rules));
  return { root, clock, store, journal, sorter, id: folder.id, auto: new Auto({ store, journal, sorter, now }), loose: () => readdirSync(root).filter((n) => n.includes('.')) };
}

test('sorts new files once they settle, and marks the sort as automatic', async () => {
  const p = setUp();
  writeFileSync(join(p.root, 'a.pdf'), 'A');
  p.clock.ahead = 0;
  assert.deepEqual(await p.auto.tick(), []);
  p.clock.ahead = 61_000;
  assert.deepEqual(await p.auto.tick(), [{ id: p.id, count: 1 }]);
  assert.deepEqual(p.loose(), []);
  assert.equal(p.sorter.history(p.root)[0].by, 'auto');
  p.journal.close();
});

test('a file put back stays put, while other new files are still sorted', async () => {
  const p = setUp();
  writeFileSync(join(p.root, 'a.pdf'), 'A');
  await p.auto.tick();
  await p.sorter.undo(p.sorter.history(p.root)[0].id);
  writeFileSync(join(p.root, 'b.pdf'), 'B');
  assert.deepEqual(await p.auto.tick(), [{ id: p.id, count: 1 }]);
  assert.deepEqual(p.loose(), ['a.pdf']);
  p.journal.close();
});

test('does nothing when paused, switched off, or when the rules were never previewed', async () => {
  const p = setUp();
  writeFileSync(join(p.root, 'a.pdf'), 'A');
  p.store.data.paused = true;
  assert.deepEqual(await p.auto.tick(), []);
  p.store.data.paused = false;
  p.store.setRules(p.id, [{ name: 'New', ext: 'pdf', to: 'Elsewhere' }]);
  assert.deepEqual(await p.auto.tick(), []);
  p.store.folder(p.id).auto = true; // even if the switch were somehow on
  assert.deepEqual(await p.auto.tick(), []);
  assert.deepEqual(p.loose(), ['a.pdf']);
  p.journal.close();
});

test('a missing folder does not stop the others, and works again when it returns', async () => {
  const p = setUp();
  const other = join(p.root, '..', 'Other');
  mkdirSync(other);
  const second = p.store.add(other);
  p.store.setAuto(second.id, true, rulesKey(second.rules));
  writeFileSync(join(p.root, 'a.pdf'), 'A');
  writeFileSync(join(other, 'b.pdf'), 'B');
  renameSync(p.root, `${p.root}-away`);
  assert.deepEqual(await p.auto.tick(), [{ id: second.id, count: 1 }]);
  renameSync(`${p.root}-away`, p.root);
  assert.deepEqual(await p.auto.tick(), [{ id: p.id, count: 1 }]);
  p.journal.close();
});

test('a file that cannot be moved is retried later, not every half minute', async () => {
  const p = setUp();
  writeFileSync(join(p.root, 'a.pdf'), 'A');
  const real = p.sorter.sort.bind(p.sorter);
  let tries = 0;
  p.sorter.sort = async (plan) => { tries++; return { batch: 'x', done: [], failed: plan.moves.map((m) => ({ from: m.from, reason: 'busy' })) }; };
  await p.auto.tick(); await p.auto.tick();
  assert.equal(tries, 1);
  p.sorter.sort = real;
  p.clock.ahead += 11 * 60_000;
  assert.deepEqual(await p.auto.tick(), [{ id: p.id, count: 1 }]);
  p.journal.close();
});
