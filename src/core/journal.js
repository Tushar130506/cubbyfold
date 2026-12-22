// The record of every move, one JSON object a line, only ever added to.
// A move is written and flushed to disk before it is made, so a crash can always be worked out afterwards.
//
//   batch  { t:'batch', id, root, time, by, undoOf? }      by: 'you' | 'auto'
//   move   { t:'move', id, batch, from, to, size, modified, rule, ref? }   ref: the move this one reverses
//   to     { t:'to', id, to }                              the name was taken, so a new one was chosen
//   end    { t:'end', id, ok, reason? }
//   mkdir  { t:'mkdir', batch, path }
import { openSync, writeSync, fsyncSync, closeSync, readFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export class Journal {
  #fd;
  batches = new Map();
  moves = new Map();

  constructor(path) {
    mkdirSync(dirname(path), { recursive: true });
    let text = '';
    try { text = readFileSync(path, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    for (const line of text.split('\n')) {
      if (!line) continue;
      let entry;
      try { entry = JSON.parse(line); } catch { continue; } // a line cut short by a power cut
      this.#take(entry);
    }
    this.#fd = openSync(path, 'a');
    // Never glue a new entry onto a line that was cut short.
    if (text && !text.endsWith('\n')) writeSync(this.#fd, '\n');
  }

  #take(e) {
    if (e.t === 'batch') this.batches.set(e.id, { ...e, moves: [], made: [] });
    else if (e.t === 'move') {
      const move = { ...e, state: 'open' };
      this.moves.set(e.id, move);
      this.batches.get(e.batch)?.moves.push(move);
    } else if (e.t === 'to') { const m = this.moves.get(e.id); if (m) m.to = e.to; }
    else if (e.t === 'mkdir') this.batches.get(e.batch)?.made.push(e.path);
    else if (e.t === 'end') {
      const m = this.moves.get(e.id);
      if (!m) return;
      m.state = e.ok ? 'done' : 'failed';
      m.reason = e.reason;
      if (e.ok && m.ref) { const original = this.moves.get(m.ref); if (original) original.undone = true; }
    }
  }

  write(entries, { flush = true } = {}) {
    if (!entries.length) return;
    writeSync(this.#fd, entries.map((e) => JSON.stringify(e) + '\n').join(''));
    if (flush) fsyncSync(this.#fd);
    entries.forEach((e) => this.#take(e));
  }

  open() { return [...this.moves.values()].filter((m) => m.state === 'open'); }

  // Files the person put back. Automatic sorting must not fight them over these.
  putBack(root) {
    const names = new Set();
    for (const b of this.batches.values()) {
      if (b.root.toLowerCase() !== root.toLowerCase()) continue;
      for (const m of b.moves) {
        if (m.state !== 'done') continue;
        if (b.undoOf) names.add(m.to.toLowerCase()); else names.delete(m.from.toLowerCase());
      }
    }
    return names;
  }

  close() { fsyncSync(this.#fd); closeSync(this.#fd); }
}
