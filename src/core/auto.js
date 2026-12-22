// Automatic sorting: look at each switched-on folder every so often. Looking on a timer is slower to react than
// asking Windows for change events, but it cannot miss a file, and files must settle for a minute anyway.
const RETRY_AFTER = 10 * 60_000;

export class Auto {
  #wait = new Map(); // file that could not be moved -> when to try again
  constructor({ store, journal, sorter, now = Date.now }) { Object.assign(this, { store, journal, sorter, now }); }

  async tick() {
    const sorted = [];
    for (const { id } of [...this.store.data.folders]) {
      try {
        const folder = this.store.data.folders.find((f) => f.id === id);
        if (!folder || !this.store.mayRunAlone(folder)) continue;
        const key = (name) => `${id}/${name.toLowerCase()}`;
        const skip = this.journal.putBack(folder.path);
        for (const [k, until] of this.#wait) if (until <= this.now()) this.#wait.delete(k); else if (k.startsWith(`${id}/`)) skip.add(k.slice(id.length + 1));
        const plan = await this.sorter.preview(folder.path, folder.rules, { skip });
        if (!plan.moves.length) continue;
        const result = await this.sorter.sort(plan, { by: 'auto' });
        for (const f of result.failed) this.#wait.set(key(f.from), this.now() + RETRY_AFTER);
        if (result.done.length) sorted.push({ id, count: result.done.length });
      } catch { /* a missing or unplugged folder: look again next time */ }
    }
    return sorted;
  }
}
