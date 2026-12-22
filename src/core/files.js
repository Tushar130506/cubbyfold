// The only file in the app that changes anything in a person's folders.
import { lstat, open, rename, unlink, mkdir, readdir } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { join, parse, resolve, sep } from 'node:path';

export const look = (path) => lstat(path).catch((e) => { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null; throw e; });

// Folders where moving files could break Windows or other programs.
export function folderProblem(path, env = process.env) {
  if (typeof path !== 'string' || !path) return 'Choose a folder.';
  if (path.startsWith('\\\\')) return 'Network folders are not supported yet.';
  const full = resolve(path), low = full.toLowerCase();
  if (parse(full).root.toLowerCase() === low) return 'Choose a folder, not a whole drive.';
  const inside = (p) => p && (low === resolve(p).toLowerCase() || low.startsWith(resolve(p).toLowerCase() + sep));
  if ([env.SystemRoot, env.ProgramFiles, env['ProgramFiles(x86)'], env.ProgramData, env.APPDATA, env.LOCALAPPDATA].some(inside)) return 'Windows and other programs rely on files in this folder.';
  if (env.USERPROFILE && low === resolve(env.USERPROFILE).toLowerCase()) return 'Choose a folder inside your user folder, such as Downloads.';
  return null;
}

// Node cannot read the hidden and system flags, so ask Windows. The folder is passed as the working
// directory, never as part of the command, so no folder name can be read as a command.
export function hiddenNames(root) {
  const cmd = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe');
  const list = (flag) => new Promise((done, fail) => {
    execFile(cmd, ['/u', '/d', '/c', 'dir', '/b', `/a:${flag}`], { cwd: root, encoding: 'buffer', windowsHide: true, timeout: 15_000, maxBuffer: 64 * 1024 * 1024 }, (error, out) => {
      // dir answers 1 when nothing matches.
      if (error && error.code !== 1) return fail(new Error('Windows did not say which files are hidden'));
      done(out.toString('utf16le').split(/\r?\n/).filter(Boolean));
    });
  });
  return Promise.all([list('h'), list('s')]).then((all) => new Set(all.flat().map((n) => n.toLowerCase())));
}

export async function scan(root) {
  const files = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isFile()) continue; // folders, and links that lead somewhere else
    const s = await look(join(root, entry.name));
    if (s?.isFile()) files.push({ name: entry.name, size: s.size, modified: s.mtimeMs, changed: Math.max(s.mtimeMs, s.ctimeMs, s.birthtimeMs) });
  }
  return files;
}

// Walks down from root to a rule's folder. Every step must be a real folder, because a link could lead anywhere.
export async function walk(root, folder, { create = false, onCreate } = {}) {
  let path = root;
  const steps = folder ? folder.split('/') : [];
  for (let i = 0; i < steps.length; i++) {
    path = join(path, steps[i]);
    let s = await look(path);
    if (!s) {
      if (!create) return null;
      await mkdir(path);
      onCreate?.(steps.slice(0, i + 1).join('/'));
      s = await lstat(path);
    }
    if (s.isSymbolicLink()) throw Object.assign(new Error('That folder is a link to another place'), { code: 'LINK' });
    if (!s.isDirectory()) throw Object.assign(new Error('A file has the folder’s name'), { code: 'NOTFOLDER' });
  }
  return path;
}

// Moves a file and never replaces another.
// Windows' own rename silently overwrites, so the new name is reserved first: 'wx' creates an empty file
// only if the name is free, in one step. The rename then replaces nothing but our own empty file.
export async function moveWithoutReplacing(from, to, reserved = () => {}) {
  const handle = await open(to, 'wx');
  const mine = await handle.stat({ bigint: true });
  await handle.close();
  reserved();
  const stillMine = async () => { const s = await lstat(to, { bigint: true }).catch(() => null); return s && s.ino === mine.ino && s.size === 0n; };
  try {
    if (!await stillMine()) throw Object.assign(new Error('Another program took the name'), { code: 'EEXIST' });
    await rename(from, to);
  } catch (error) {
    if (await look(from) && await stillMine()) await unlink(to); // our own empty file, nothing else
    throw error;
  }
}

export function reasonFor(error) {
  if (['EBUSY', 'EPERM', 'EACCES'].includes(error.code)) return 'Open in another program, or Windows refused';
  if (error.code === 'ENOENT') return 'No longer there';
  if (error.code === 'ENOSPC') return 'The disk is full';
  if (error.code === 'LINK' || error.code === 'NOTFOLDER') return error.message;
  return `Windows reported a problem (${error.code ?? error.message})`;
}
