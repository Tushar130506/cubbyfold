// Preview, sort, undo and recovery. Decisions come from the shared engine; this file carries them out.
import { randomUUID } from 'node:crypto';
import { readdir, rmdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { planSort, numbered } from '../engine/rules.js';
import { scan, walk, look, hiddenNames, moveWithoutReplacing, reasonFor, folderProblem } from './files.js';

const LONGEST_PATH = 259; // File Explorer struggles beyond this

export class Sorter {
  // `now` only decides which files have settled. `hook` is called at each step, so tests can pull the plug at the worst moments.
  constructor(journal, { now = Date.now, hook = () => {} } = {}) { Object.assign(this, { journal, now, hook }); }

  async preview(root, rules, { skip = new Set() } = {}) {
    const problem = folderProblem(root);
    if (problem) throw new Error(problem);
    const files = await scan(root);
    const seen = new Map(files.map((f) => [f.name, f]));
    const ask = (existing) => planSort(files, rules, { now: this.now(), existing, local: true });
    let plan = ask([]);
    const blocked = new Map();
    if (plan.moves.length) {
      const hidden = await hiddenNames(root);
      for (const f of files) f.hidden = hidden.has(f.name.toLowerCase());
      const existing = [];
      for (const folder of new Set(plan.moves.map((m) => m.folder))) {
        try {
          const path = await walk(root, folder);
          if (path) for (const name of await readdir(path)) existing.push(`${folder}/${name}`);
        } catch (e) { blocked.set(folder, reasonFor(e)); }
      }
      plan = ask(existing);
    }
    const moves = [];
    for (const m of plan.moves) {
      const why = blocked.get(m.folder) ?? (skip.has(m.from.toLowerCase()) ? 'You put this back' : join(root, m.to).length > LONGEST_PATH ? 'The new path would be too long' : null);
      if (why) plan.left.push({ file: m.from, reason: why }); else moves.push({ ...m, ...pick(seen.get(m.from)) });
    }
    return { id: randomUUID(), root, moves, left: plan.left };
  }

  async sort(plan, { by = 'you' } = {}) {
    return this.#run({ root: plan.root, by, wanted: plan.moves.map((m) => ({ from: m.from, to: m.to, size: m.size, modified: m.modified, changed: m.changed, rule: m.rule })) });
  }

  async undo(batchId) {
    const batch = this.journal.batches.get(batchId);
    if (!batch || batch.undoOf) throw new Error('There is nothing to undo here.');
    const wanted = [];
    const failed = [];
    for (const m of batch.moves.filter((x) => x.state === 'done' && !x.undone).reverse()) {
      const s = await look(join(batch.root, m.to));
      if (s?.isFile()) wanted.push({ from: m.to, to: m.from, size: s.size, modified: s.mtimeMs, ref: m.id });
      else failed.push({ from: m.to, reason: 'No longer there' });
    }
    const result = await this.#run({ root: batch.root, by: 'you', wanted, undoOf: batchId });
    result.failed.unshift(...failed);
    // Tidy away folders this sort created, if they are empty. rmdir refuses any folder with something in it.
    for (const folder of [...batch.made].sort((a, b) => b.length - a.length)) {
      const path = await walk(batch.root, folder).catch(() => null);
      if (path) await rmdir(path).catch(() => {});
    }
    return result;
  }

  async #run({ root, by, wanted, undoOf }) {
    const done = [], failed = [];
    if (!wanted.length) return { batch: null, done, failed };
    if (!(await look(root))?.isDirectory()) throw new Error('That folder is not available.');
    const batch = randomUUID();
    const moves = wanted.map((w) => ({ ...w, id: randomUUID() }));
    this.journal.write([
      { t: 'batch', id: batch, root, time: Date.now(), by, undoOf },
      ...moves.map(({ id, from, to, size, modified, rule, ref }) => ({ t: 'move', id, batch, from, to, size, modified, rule, ref })),
    ]);
    this.hook('written');
    for (const m of moves) {
      try {
        const to = await this.#one(root, batch, m);
        this.journal.write([{ t: 'end', id: m.id, ok: true }], { flush: false });
        done.push({ from: m.from, to });
      } catch (e) {
        const reason = e.plain ? e.message : reasonFor(e);
        this.journal.write([{ t: 'end', id: m.id, ok: false, reason }], { flush: false });
        failed.push({ from: m.from, reason });
      }
      this.hook('ended');
    }
    this.journal.write([{ t: 'finish', batch }]);
    return { batch, done, failed };
  }

  async #one(root, batch, m) {
    const source = join(root, m.from);
    const s = await look(source);
    if (!s?.isFile()) throw plain('No longer there');
    const moved = Math.max(s.mtimeMs, s.ctimeMs, s.birthtimeMs);
    if (s.size !== m.size || s.mtimeMs !== m.modified || (m.changed && moved !== m.changed)) throw plain('Changed since the preview');
    const cut = m.to.lastIndexOf('/');
    const folder = cut < 0 ? '' : m.to.slice(0, cut), name = m.to.slice(cut + 1);
    await walk(root, m.from.slice(0, Math.max(0, m.from.lastIndexOf('/')))); // refuses a link on the way to the file
    const target = await walk(root, folder, { create: true, onCreate: (path) => this.journal.write([{ t: 'mkdir', batch, path }]) });
    this.hook('folder');
    let to = m.to;
    for (let n = 2; ; n++) {
      try {
        await moveWithoutReplacing(source, join(root, to), () => this.hook('reserved'));
        this.hook('moved');
        return to;
      } catch (e) {
        if (e.code !== 'EEXIST' || n > 9999) throw e;
        // Someone took the name after the preview. Choose the next one, and write that down first.
        const next = numbered(name, n);
        if (join(target, next).length > LONGEST_PATH) throw plain('The new path would be too long');
        to = folder ? `${folder}/${next}` : next;
        this.journal.write([{ t: 'to', id: m.id, to }]);
      }
    }
  }

  // After a crash or power cut, look at the disk to learn how each unfinished move ended.
  async recover() {
    let settled = 0;
    for (const m of this.journal.open()) {
      const { root, time } = this.journal.batches.get(m.batch) ?? {};
      if (!root || !(await look(root).catch(() => null))?.isDirectory()) continue; // an unplugged drive: ask again next time
      const from = await look(join(root, m.from)), to = await look(join(root, m.to));
      const arrived = !from && to?.isFile() && to.size === m.size && to.mtimeMs === m.modified;
      // Cut off between reserving the name and moving: remove our empty file. The real one never left.
      if (from?.isFile() && to?.isFile() && to.size === 0 && to.birthtimeMs >= time - 2000) await unlink(join(root, m.to));
      this.journal.write([{ t: 'end', id: m.id, ok: arrived, reason: arrived ? undefined : 'Interrupted before it moved' }]);
      settled++;
    }
    return settled;
  }

  history(root) {
    return [...this.journal.batches.values()].filter((b) => !b.undoOf && b.root.toLowerCase() === root.toLowerCase())
      .map((b) => ({ id: b.id, time: b.time, by: b.by, moves: b.moves.filter((m) => m.state === 'done').map(({ from, to, undone }) => ({ from, to, undone: Boolean(undone) })), failed: b.moves.filter((m) => m.state === 'failed').map(({ from, reason }) => ({ from, reason })) }))
      .filter((b) => b.moves.length).reverse();
  }
}

const plain = (message) => Object.assign(new Error(message), { plain: true });
const pick = ({ size, modified, changed }) => ({ size, modified, changed });
