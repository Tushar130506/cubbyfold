// Run by sorter.test.js. Sorts (or undoes) a folder and dies without warning at step N, like a power cut.
import { Journal } from '../src/core/journal.js';
import { Sorter } from '../src/core/sorter.js';
const [, , root, journalPath, action, at, rules] = process.argv;
let step = 0;
const journal = new Journal(journalPath);
const sorter = new Sorter(journal, { now: () => Date.now() + 600_000, hook: () => { if (step++ === Number(at)) process.kill(process.pid, 'SIGKILL'); } });
if (action === 'sort') await sorter.sort(await sorter.preview(root, JSON.parse(rules)));
else await sorter.undo([...journal.batches.values()].find((b) => !b.undoOf).id);
