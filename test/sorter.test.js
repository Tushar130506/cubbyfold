import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, utimesSync, symlinkSync, existsSync, rmSync, appendFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Journal } from '../src/core/journal.js';
import { Sorter } from '../src/core/sorter.js';
import { folderProblem, moveWithoutReplacing } from '../src/core/files.js';
import { Store, STARTER_RULES, cleanRule, rulesKey } from '../src/core/store.js';

const base = mkdtempSync(join(tmpdir(), 'cubbyfold-test-'));
after(() => rmSync(base, { recursive: true, force: true }));
// The temp folder sits in AppData, which the app rightly refuses, so these tests look away from that rule.
delete process.env.LOCALAPPDATA;
let count = 0;
const LATER = () => Date.now() + 10 * 60_000; // ten minutes on, so new test files count as settled

function place(files) {
  const dir = join(base, `t${count++}`), root = join(dir, 'Folder');
  mkdirSync(root, { recursive: true });
  for (const [name, text] of Object.entries(files)) { mkdirSync(dirname(join(root, name)), { recursive: true }); writeFileSync(join(root, name), text); }
  const journalPath = join(dir, 'journal.jsonl');
  const open = (options) => { const journal = new Journal(journalPath); return { journal, sorter: new Sorter(journal, { now: LATER, ...options }) }; };
  return { dir, root, journalPath, open, ...open() };
}
function tree(root, at = '') {
  return Object.fromEntries(readdirSync(join(root, at), { withFileTypes: true }).flatMap((e) => {
    const path = at ? `${at}/${e.name}` : e.name;
    return e.isDirectory() ? Object.entries(tree(root, path)) : [[path, readFileSync(join(root, path), 'utf8')]];
  }).sort(([a], [b]) => (a < b ? -1 : 1)));
}
const contents = (t) => Object.values(t).sort();

test('sorts, records, and undo puts everything back and removes only its own empty folders', async () => {
  const p = place({ 'a.pdf': 'A', 'b.jpg': 'B', 'c.xyz': 'C', 'Pictures/b.jpg': 'older B' });
  const start = tree(p.root);
  const plan = await p.sorter.preview(p.root, STARTER_RULES);
  assert.deepEqual(tree(p.root), start, 'a preview changes nothing');
  const result = await p.sorter.sort(plan);
  assert.deepEqual(tree(p.root), { 'Documents/a.pdf': 'A', 'Pictures/b (2).jpg': 'B', 'Pictures/b.jpg': 'older B', 'c.xyz': 'C' });
  p.journal.close();
  const again = p.open(); // undo still works after a restart
  const undone = await again.sorter.undo(result.batch);
  assert.equal(undone.failed.length, 0);
  assert.deepEqual(tree(p.root), start);
  assert.ok(!existsSync(join(p.root, 'Documents')) && existsSync(join(p.root, 'Pictures')));
  assert.equal((await again.sorter.undo(result.batch)).done.length, 0, 'a second undo has nothing left to do');
  assert.deepEqual([...again.journal.putBack(p.root)].sort(), ['a.pdf', 'b.jpg']);
  again.journal.close();
});

test('names taken after the preview are never replaced, in either direction', async () => {
  const p = place({ 'a.pdf': 'mine' });
  const plan = await p.sorter.preview(p.root, STARTER_RULES);
  mkdirSync(join(p.root, 'Documents'));
  writeFileSync(join(p.root, 'Documents/a.pdf'), 'late arrival');
  const { batch } = await p.sorter.sort(plan);
  assert.deepEqual(tree(p.root), { 'Documents/a (2).pdf': 'mine', 'Documents/a.pdf': 'late arrival' });
  writeFileSync(join(p.root, 'a.pdf'), 'new download');
  await p.sorter.undo(batch);
  assert.deepEqual(tree(p.root), { 'Documents/a.pdf': 'late arrival', 'a (2).pdf': 'mine', 'a.pdf': 'new download' });
  await assert.rejects(moveWithoutReplacing(join(p.root, 'a.pdf'), join(p.root, 'a (2).pdf')), { code: 'EEXIST' });
  assert.equal(readFileSync(join(p.root, 'a (2).pdf'), 'utf8'), 'mine');
  p.journal.close();
});

test('leaves alone: hidden, system, new, half-finished, changed and vanished files', async () => {
  const p = place({ 'hidden.pdf': '1', 'system.pdf': '2', 'film.mp4.crdownload': '3', 'edited.pdf': '4', 'gone.pdf': '5', 'fine & 100% (ok) ünï 文.pdf': '6' });
  execFileSync('attrib', ['+h', join(p.root, 'hidden.pdf')]);
  execFileSync('attrib', ['+s', join(p.root, 'system.pdf')]);
  assert.equal((await new Sorter(p.journal).preview(p.root, STARTER_RULES)).moves.length, 0, 'just-created files wait a minute');
  const old = new Date(Date.now() - 86_400_000 * 400);
  utimesSync(join(p.root, 'edited.pdf'), old, old);
  assert.equal((await new Sorter(p.journal).preview(p.root, STARTER_RULES)).moves.length, 0, 'even when the date on the file is old');
  const plan = await p.sorter.preview(p.root, STARTER_RULES);
  assert.deepEqual(plan.moves.map((m) => m.from).sort(), ['edited.pdf', 'fine & 100% (ok) ünï 文.pdf', 'gone.pdf']);
  appendFileSync(join(p.root, 'edited.pdf'), '!');
  rmSync(join(p.root, 'gone.pdf'));
  const result = await p.sorter.sort(plan);
  assert.deepEqual(result.done.map((d) => d.from), ['fine & 100% (ok) ünï 文.pdf']);
  assert.deepEqual(Object.fromEntries(result.failed.map((f) => [f.from, f.reason])), { 'edited.pdf': 'Changed since the preview', 'gone.pdf': 'No longer there' });
  p.journal.close();
});

test('never follows a link out of the chosen folder', async () => {
  const p = place({ 'a.pdf': 'A', 'b.jpg': 'B' });
  const outside = join(p.dir, 'Outside');
  mkdirSync(outside);
  symlinkSync(outside, join(p.root, 'Documents'), 'junction');
  const plan = await p.sorter.preview(p.root, STARTER_RULES);
  assert.deepEqual(plan.left, [{ file: 'a.pdf', reason: 'That folder is a link to another place' }]);
  symlinkSync(outside, join(p.root, 'Pictures'), 'junction'); // swapped in after the preview
  const result = await p.sorter.sort(plan);
  assert.equal(result.failed[0].reason, 'That folder is a link to another place');
  assert.deepEqual(readdirSync(outside), []);
  assert.equal(readFileSync(join(p.root, 'b.jpg'), 'utf8'), 'B');
  p.journal.close();
});

test('a file locked by another program stays put and leaves no empty copy behind', async () => {
  const p = place({ 'locked.pdf': 'L', 'free.pdf': 'F' });
  const ps = spawn('powershell', ['-NoProfile', '-Command', "$f=[IO.File]::Open($env:LOCKME,'Open','Read','None'); 'ready'; [Console]::In.ReadLine() | Out-Null; $f.Close()"], { env: { ...process.env, LOCKME: join(p.root, 'locked.pdf') } });
  await new Promise((r) => ps.stdout.once('data', r));
  const result = await p.sorter.sort(await p.sorter.preview(p.root, STARTER_RULES));
  ps.stdin.end('\n');
  await new Promise((r) => ps.once('exit', r));
  assert.deepEqual(result.failed, [{ from: 'locked.pdf', reason: 'Open in another program, or Windows refused' }]);
  assert.deepEqual(tree(p.root), { 'Documents/free.pdf': 'F', 'locked.pdf': 'L' });
  p.journal.close();
});

test('cut off at any step, sorting or undoing, no file is lost and undo still works', async () => {
  const child = fileURLToPath(new URL('./crash-child.js', import.meta.url));
  const files = { 'a.zzz': 'A', 'b.jpg': 'B', 'empty.jpg': '', 'Pictures/b.jpg': 'older' };
  const rules = [{ name: 'Z', ext: ['zzz'], to: 'Deep/Er' }, { name: 'P', ext: ['jpg'], to: 'Pictures' }];
  for (const action of ['sort', 'undo']) {
    let cut = true;
    for (let at = 0; cut; at++) {
      assert.ok(at < 60);
      const p = place(files);
      if (action === 'undo') await p.sorter.sort(await p.sorter.preview(p.root, rules));
      p.journal.close();
      const run = spawnSync(process.execPath, [child, p.root, p.journalPath, action, String(at), JSON.stringify(rules)], { encoding: 'utf8' });
      cut = run.signal !== null || run.status !== 0;
      assert.ok(!run.stderr, run.stderr);
      const later = p.open();
      await later.sorter.recover();
      assert.equal(later.journal.open().length, 0);
      assert.deepEqual(contents(tree(p.root)), contents(files), `${action} cut at step ${at}`);
      for (const b of later.sorter.history(p.root)) await later.sorter.undo(b.id);
      assert.deepEqual(tree(p.root), Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1))), `undo after ${action} cut at step ${at}`);
      later.journal.close();
    }
  }
});

test('forty random folders: contents survive, nothing leaves, undo restores all of it', async () => {
  let seed = 11;
  const rand = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return Math.floor((seed / 2 ** 32) * n); };
  const stems = ['report', 'Report', 'IMG 1', 'invoice', 'a.b', '.env', 'x'.repeat(120), 'naïve', '#1 & co'];
  const exts = ['.pdf', '.PDF', '.jpg', '.zip', '.exe', '', '.odd'];
  for (let round = 0; round < 40; round++) {
    const files = {};
    const used = new Set();
    for (let i = 0; i < 14; i++) {
      const name = `${['', '', 'Documents/', 'Pictures/'][rand(4)]}${stems[rand(stems.length)]}${exts[rand(exts.length)]}`;
      if (!used.has(name.toLowerCase())) { used.add(name.toLowerCase()); files[name] = `${round}-${i}`; }
    }
    const p = place(files);
    const start = tree(p.root);
    const plan = await p.sorter.preview(p.root, STARTER_RULES);
    const result = await p.sorter.sort(plan);
    assert.equal(result.failed.length, 0);
    assert.deepEqual(result.done.map((d) => d.to), plan.moves.map((m) => m.to), 'the preview told the truth');
    assert.deepEqual(contents(tree(p.root)), contents(start));
    if (result.batch) await p.sorter.undo(result.batch);
    assert.deepEqual(tree(p.root), start);
    p.journal.close();
  }
});

test('a journal with a torn last line still opens', () => {
  const p = place({});
  p.journal.write([{ t: 'batch', id: 'b', root: p.root, time: 1, by: 'you' }]);
  p.journal.close();
  appendFileSync(p.journalPath, '{"t":"move","id":"x');
  const next = p.open();
  next.journal.write([{ t: 'batch', id: 'c', root: p.root, time: 2, by: 'you' }]);
  next.journal.close();
  const last = p.open();
  assert.deepEqual([...last.journal.batches.keys()], ['b', 'c']);
  last.journal.close();
});

test('refuses drives, Windows, programs, network folders and the whole user folder', () => {
  const env = { SystemRoot: 'C:\\Windows', ProgramFiles: 'C:\\Program Files', APPDATA: 'C:\\Users\\sam\\AppData\\Roaming', USERPROFILE: 'C:\\Users\\sam' };
  for (const bad of ['', null, 'C:\\', 'c:\\windows', 'C:\\Windows\\System32', 'C:\\Program Files\\App', '\\\\nas\\share', 'C:\\Users\\sam', 'C:\\Users\\sam\\Downloads\\..', 'C:\\Users\\sam\\AppData\\Roaming\\x']) assert.ok(folderProblem(bad, env), String(bad));
  for (const good of ['C:\\Users\\sam\\Downloads', 'D:\\Stuff', 'C:\\Windows old photos']) assert.equal(folderProblem(good, env), null, good);
});

test('settings: rules are cleaned, new rules stop automatic sorting, damage is survivable', () => {
  const path = join(base, 'settings', 'settings.json');
  const store = new Store(path);
  const f = store.add('D:\\Stuff');
  assert.throws(() => store.add('d:\\stuff'), /already/);
  assert.throws(() => store.setAuto(f.id, true, 'wrong'), /preview/);
  store.setAuto(f.id, true, rulesKey(f.rules));
  assert.ok(new Store(path).mayRunAlone(new Store(path).folder(f.id)));
  store.setRules(f.id, [{ name: ' Papers ', ext: '.PDF, *.docx', to: 'Work\\Papers ', junk: 1 }]);
  assert.deepEqual(store.folder(f.id).rules, [{ name: 'Papers', to: 'Work/Papers', ext: ['pdf', 'docx'] }]);
  assert.ok(!store.mayRunAlone(store.folder(f.id)));
  for (const to of ['..', '../x', 'C:/x', 'a/../../b', 'CON', 'a:b', '']) assert.throws(() => cleanRule({ name: 'x', ext: 'pdf', to }), String(to));
  assert.throws(() => cleanRule({ name: 'x', to: 'y' }), /condition/);
  writeFileSync(path, '{"version":1,"fol');
  const fresh = new Store(path);
  assert.ok(fresh.notice && fresh.data.folders.length === 0);
  assert.ok(readdirSync(dirname(path)).some((n) => n.includes('damaged')));
});

const website = existsSync(new URL('../../engine/rules.js', import.meta.url));
test('the app runs the same engine as the website', { skip: !website && 'the website is not next to this folder' }, () => {
  const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
  assert.equal(read('../src/engine/rules.js'), read('../../engine/rules.js'));
  assert.ok(statSync(new URL('../src/engine/rules.js', import.meta.url)).size > 1000);
});
