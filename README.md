# Cubbyfold

A Windows app that sorts a folder by your rules. It shows every move first and can undo any sort.

**Download:** the installer is under Releases on this page. It needs 64-bit Windows 10 or 11 and no account.
It is not signed yet, so Windows may warn about an unknown publisher. Each release lists the file's SHA-256 so you can check your copy.

## What it promises

1. It never deletes a file.
2. It never overwrites a file. A clash gets a numbered name.
3. It never moves a file outside the folders you chose.
4. It skips half-finished downloads, hidden and system files, and files changed in the last minute.
5. It shows a preview before a new rule runs for the first time.
6. It writes each move down before making it, so undo survives a crash or power cut.

## How it keeps them

- `src/engine/rules.js` decides where files go. It is pure code with no access to the disk.
- `src/core/files.js` is the only file that changes a person's folders. Windows' rename silently replaces files, so the app first
  reserves the new name with an empty file (which fails if the name exists), then renames over its own empty file.
- `src/core/journal.js` lists the moves and is flushed to disk before the first one is made. After a crash, the app compares the
  list with the disk to learn how each unfinished move ended.
- `src/core/auto.js` sorts new files every 30 seconds when it is switched on. It leaves files you put back.
- `src/ui/` is the window. It has no access to the disk and can only ask for a fixed list of actions.

The tests kill the program at every step of a sort and of an undo, and check that no file is lost and undo still works.

## Run it

Needs Windows and Node 24 or newer.

| Command | What it does |
| --- | --- |
| `npm install` | Fetches Electron and the packaging tool |
| `npm start` | Runs the app |
| `npm test` | Tests it, on temporary folders only |
| `npm run dist` | Builds the installer into `dist/` |

## Known limits

- The installer is not signed, and the app does not update itself.
- Only files directly inside a chosen folder are sorted, not files in its subfolders.
- Network folders, whole drives, and Windows and program folders are refused.

## Privacy

Cubbyfold does not send anything over the internet. Its rules and the list of moves it made stay on your PC, in `%APPDATA%\cubbyfold`.
Uninstalling leaves that folder in place; delete it yourself if you no longer want the history.

## Licence

Cubbyfold's own code is under the [MIT licence](LICENSE). The fonts are under the SIL Open Font License; the texts are in `src/ui/shared/fonts/`.
The installer also contains Electron and Chromium, whose licences are installed beside the app.
