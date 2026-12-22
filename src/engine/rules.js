// Cubbyfold's sorting decisions. Pure functions: nothing here touches a disk.
// The website demo runs this same file in the browser.

const PARTIAL = new Set(['crdownload', 'part', 'partial', 'download', 'tmp', 'opdownload']);
const SYSTEM = new Set(['desktop.ini', 'thumbs.db', 'ntuser.dat', '.ds_store']);
const RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\.|$)/i;
const SETTLE_MS = 60_000;
const DAY_MS = 86_400_000;

export function extensionOf(name) {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

// A name Windows will accept as one path segment, and that cannot climb out of its folder.
export function isSafeSegment(segment) {
  return typeof segment === 'string' && segment.length > 0 && segment.length <= 255 &&
    !/[<>:"/\\|?*\u0000-\u001f]/.test(segment) && !/[. ]$/.test(segment) && !RESERVED.test(segment);
}

export function validateRule(rule) {
  if (!rule || typeof rule !== 'object') return 'A rule must be an object.';
  if (typeof rule.name !== 'string' || !rule.name.trim()) return 'A rule needs a name.';
  if (typeof rule.to !== 'string') return 'A rule needs a folder to move files to.';
  const sample = rule.to.replaceAll('{year}', '2026').replaceAll('{month}', '01');
  if (!sample.split('/').every(isSafeSegment)) return 'The folder has a name Windows does not allow.';
  const has = (key) => rule[key] !== undefined;
  if (!['ext', 'contains', 'olderThanDays', 'largerThanMB'].some(has)) return 'A rule needs at least one condition.';
  if (has('ext') && !(Array.isArray(rule.ext) && rule.ext.length && rule.ext.every((e) => typeof e === 'string' && e))) return 'File types must be a list.';
  if (has('contains') && !(typeof rule.contains === 'string' && rule.contains)) return 'The text to look for is empty.';
  for (const key of ['olderThanDays', 'largerThanMB']) {
    if (has(key) && !(Number.isFinite(rule[key]) && rule[key] >= 0)) return 'Age and size must be zero or more.';
  }
  return null;
}

export function matches(rule, file, now) {
  if (rule.ext !== undefined && !rule.ext.some((e) => e.toLowerCase() === extensionOf(file.name))) return false;
  if (rule.contains !== undefined && !file.name.toLowerCase().includes(rule.contains.toLowerCase())) return false;
  if (rule.olderThanDays !== undefined && !(now - file.modified > rule.olderThanDays * DAY_MS)) return false;
  if (rule.largerThanMB !== undefined && !(file.size > rule.largerThanMB * 1_048_576)) return false;
  return true;
}

function reasonToSkip(file, now) {
  if (SYSTEM.has(file.name.toLowerCase()) || file.system || file.hidden) return 'System or hidden file';
  if (PARTIAL.has(extensionOf(file.name)) || file.name.startsWith('~$')) return 'Still downloading or open';
  if (!isSafeSegment(file.name)) return 'Unusual file name';
  if (!Number.isFinite(file.modified)) return 'Unknown date';
  // A copied file keeps its old date, so the app also passes the moment it last changed on this disk.
  const age = now - (file.changed ?? file.modified);
  if (age < -SETTLE_MS) return 'Its date is in the future';
  if (age < SETTLE_MS) return 'Changed in the last minute';
  return null;
}

export function numbered(name, n) {
  const ext = extensionOf(name);
  const stem = ext ? name.slice(0, -(ext.length + 1)) : name;
  const tail = ` (${n})${ext ? name.slice(-(ext.length + 1)) : ''}`;
  return stem.slice(0, 255 - tail.length) + tail;
}

// Works out every move without making any. `existing` lists paths already in the destination.
// `local` reads years and months in this computer's time zone; the website uses UTC so everyone sees the same demo.
export function planSort(files, rules, { now = Date.now(), existing = [], local = false } = {}) {
  for (const rule of rules) {
    const problem = validateRule(rule);
    if (problem) throw new TypeError(problem);
  }
  // Windows ignores case, so names are compared in lower case.
  // Loose files count as taken too: a rule's folder could share a loose file's name.
  const taken = new Set([...existing, ...files.map((f) => f.name)].map((p) => p.toLowerCase()));
  const loose = new Set(files.map((f) => f.name.toLowerCase()));
  const moves = [];
  const left = [];
  for (const file of files) {
    const skip = reasonToSkip(file, now);
    if (skip) { left.push({ file: file.name, reason: skip }); continue; }
    const rule = rules.find((r) => matches(r, file, now));
    if (!rule) { left.push({ file: file.name, reason: 'No rule matches' }); continue; }
    const date = new Date(file.modified);
    const folder = rule.to
      .replaceAll('{year}', String(local ? date.getFullYear() : date.getUTCFullYear()))
      .replaceAll('{month}', String((local ? date.getMonth() : date.getUTCMonth()) + 1).padStart(2, '0'));
    if (loose.has(folder.split('/')[0].toLowerCase())) {
      left.push({ file: file.name, reason: 'A file has the folder’s name' });
      continue;
    }
    let name = file.name;
    for (let n = 2; taken.has(`${folder}/${name}`.toLowerCase()); n++) name = numbered(file.name, n);
    const to = `${folder}/${name}`;
    taken.add(to.toLowerCase());
    moves.push({ from: file.name, to, folder, rule: rule.name, renamed: name !== file.name });
  }
  return { moves, left };
}

// The moves that put everything back, last one first.
export function planUndo(moves) {
  return moves.map(({ from, to }) => ({ from: to, to: from })).reverse();
}
