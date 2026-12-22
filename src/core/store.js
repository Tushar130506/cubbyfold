// Folders, rules and preferences, in one JSON file that is replaced in a single step.
import { openSync, writeSync, fsyncSync, closeSync, renameSync, readFileSync, mkdirSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { validateRule } from '../engine/rules.js';

export const STARTER_RULES = [
  { name: 'Invoices', contains: 'invoice', to: 'Invoices' },
  { name: 'Pictures', ext: ['jpg', 'jpeg', 'png', 'gif', 'heic', 'webp'], to: 'Pictures' },
  { name: 'Documents', ext: ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt'], to: 'Documents' },
  { name: 'Music and video', ext: ['mp3', 'wav', 'm4a', 'mp4', 'mkv', 'mov'], to: 'Media' },
  { name: 'Archives', ext: ['zip', 'rar', '7z'], to: 'Archives' },
  { name: 'Installers', ext: ['exe', 'msi'], to: 'Installers' },
];

export const rulesKey = (rules) => createHash('sha256').update(JSON.stringify(rules)).digest('hex');

// Keeps only the fields the engine knows, tidied. Throws a readable message if the rule cannot work.
export function cleanRule(input) {
  const rule = { name: String(input?.name ?? '').trim().slice(0, 60), to: String(input?.to ?? '').trim().replaceAll('\\', '/').split('/').map((s) => s.trim()).filter(Boolean).join('/') };
  const ext = (Array.isArray(input?.ext) ? input.ext : String(input?.ext ?? '').split(/[\s,;]+/)).map((e) => String(e).trim().replace(/^[*.]+/, '').toLowerCase()).filter(Boolean);
  if (ext.length) rule.ext = [...new Set(ext)];
  if (String(input?.contains ?? '').trim()) rule.contains = String(input.contains).trim().slice(0, 100);
  for (const key of ['olderThanDays', 'largerThanMB']) if (input?.[key] !== undefined && input[key] !== null && input[key] !== '') rule[key] = Number(input[key]);
  const problem = validateRule(rule);
  if (problem) throw new Error(problem);
  return rule;
}

export class Store {
  constructor(path) {
    this.path = path;
    this.notice = null;
    this.data = { version: 1, folders: [], paused: false };
    mkdirSync(dirname(path), { recursive: true });
    let text = null;
    try { text = readFileSync(path, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (text === null) return;
    try {
      const data = JSON.parse(text);
      if (data.version !== 1 || !Array.isArray(data.folders)) throw new Error('unknown layout');
      const folders = data.folders.map((f) => ({ id: String(f.id), path: String(f.path), rules: f.rules.map(cleanRule), auto: f.auto === true, approved: f.approved ?? null }));
      this.data = { version: 1, folders, paused: data.paused === true };
    } catch {
      // Keep the damaged file for a person to look at, and start fresh with automatic sorting off.
      renameSync(path, `${path}.damaged-${Date.now()}`);
      this.notice = 'The settings file was damaged, so your folders and rules need adding again. Your files were not touched, and a copy of the settings was kept.';
    }
  }

  save() {
    const spare = `${this.path}.new`;
    const fd = openSync(spare, 'w');
    writeSync(fd, JSON.stringify(this.data, null, 2));
    fsyncSync(fd);
    closeSync(fd);
    renameSync(spare, this.path);
  }

  folder(id) {
    const f = this.data.folders.find((x) => x.id === id);
    if (!f) throw new Error('That folder is not in the list.');
    return f;
  }

  add(path) {
    if (this.data.folders.some((f) => f.path.toLowerCase() === path.toLowerCase())) throw new Error('That folder is already in the list.');
    const folder = { id: randomUUID(), path, rules: STARTER_RULES.map(cleanRule), auto: false, approved: null };
    this.data.folders.push(folder);
    this.save();
    return folder;
  }

  remove(id) { this.folder(id); this.data.folders = this.data.folders.filter((f) => f.id !== id); this.save(); }

  // New rules have not been previewed, so automatic sorting stops until they are.
  setRules(id, rules) {
    const f = this.folder(id);
    const clean = rules.map(cleanRule);
    if (rulesKey(clean) !== rulesKey(f.rules)) f.auto = false;
    f.rules = clean;
    this.save();
  }

  setAuto(id, on, previewedKey) {
    const f = this.folder(id);
    if (on) {
      if (previewedKey !== rulesKey(f.rules)) throw new Error('Look at the preview first, then turn this on.');
      f.approved = previewedKey;
    }
    f.auto = on;
    this.save();
  }

  mayRunAlone(f) { return f.auto && !this.data.paused && f.approved === rulesKey(f.rules); }
}
