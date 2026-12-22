'use strict';
// File names come from other people's downloads, so text is only ever set as text, never as HTML.
const { ask, onChanged } = window.cubbyfold;
const $ = (id) => document.getElementById(id);
const main = $('main');
let state = { folders: [] }, current = null, tab = 'preview', plan = null, draft = null, turn = 0;

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'on') for (const [type, fn] of Object.entries(v)) node.addEventListener(type, fn);
    else if (k.includes('-') || k === 'role') node.setAttribute(k, v);
    else node[k] = v;
  }
  node.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}
const files = (n) => `${n.toLocaleString()} ${n === 1 ? 'file' : 'files'}`;
const midSentence = (s) => s.replace(/^(?!Windows)./, (c) => c.toLowerCase());
let noteTimer;
function say(text) { $('note').textContent = text; $('note').hidden = false; clearTimeout(noteTimer); noteTimer = setTimeout(() => { $('note').hidden = true; }, 7000); }
const button = (label, fn, kind = '') => {
  const b = el('button', { type: 'button', className: `btn ${kind}`, textContent: label });
  b.addEventListener('click', async () => {
    b.disabled = true;
    try { await fn(); } catch (e) { say(e.message); } finally { b.disabled = false; }
  });
  return b;
};
const folder = () => state.folders.find((f) => f.id === current);

async function refresh() {
  state = await ask('state');
  if (!folder()) { current = state.folders[0]?.id ?? null; plan = null; draft = null; }
  $('paused').checked = state.paused;
  $('login').checked = state.login;
  $('login-row').hidden = !state.packaged;
  $('folders').replaceChildren(...state.folders.map((f) => {
    const b = el('button', { type: 'button', on: { click: () => pick(f.id) } }, el('span', { textContent: f.name, title: f.path }), el('small', { textContent: f.missing ? 'Not available' : f.auto ? (state.paused ? 'Paused' : 'Sorts automatically') : 'Sorts when you ask' }));
    if (f.id === current) b.setAttribute('aria-current', 'true');
    return el('li', {}, b);
  }));
}
const leaveDraft = () => !draft?.dirty || confirm('Leave without saving these rules?');
async function pick(id) {
  if (!leaveDraft()) return;
  current = id; tab = 'preview'; plan = null; draft = null;
  await refresh();
  await show();
}
async function add(how) { const id = await ask(how); if (id) await pick(id); }

async function show() {
  const mine = ++turn;
  const f = folder();
  if (!f) return main.replaceChildren(welcome());
  let body;
  try {
    if (f.missing) body = el('div', { className: 'quiet' }, el('p', { textContent: 'This folder is not available. It may have been moved, renamed or be on a drive that is unplugged.' }));
    else if (tab === 'preview') { if (!plan) { main.setAttribute('aria-busy', 'true'); plan = await ask('preview', f.id); } body = previewTab(f); }
    else if (tab === 'rules') body = rulesTab(f);
    else body = historyTab(await ask('history', f.id));
  } catch (e) { body = el('p', { className: 'quiet error', textContent: e.message }); }
  if (mine !== turn) return; // something newer is already on its way
  main.removeAttribute('aria-busy');
  const count = tab === 'preview' && !f.missing ? plan?.moves.length : 0;
  const names = { preview: 'Preview', rules: 'Rules', history: 'History' };
  const tabs = Object.entries(names).map(([key, label]) => el('button', { type: 'button', role: 'tab', id: `tab-${key}`, 'aria-selected': String(key === tab), 'aria-controls': 'panel', tabIndex: key === tab ? 0 : -1, textContent: label, on: { click: () => go(key) } }));
  main.replaceChildren(
    el('header', { className: 'head' },
      el('div', {}, el('h1', { textContent: f.name }), el('p', { className: 'path', textContent: f.path })),
      el('div', { className: 'actions' },
        tab === 'preview' && !f.missing && button('Check again', async () => { plan = null; await show(); }),
        count > 0 && button(`Sort ${files(count)}`, sort, 'btn--primary'))),
    el('div', { className: 'tabs', role: 'tablist', 'aria-label': 'Folder', on: { keydown: arrows } }, tabs),
    el('section', { id: 'panel', role: 'tabpanel', 'aria-labelledby': `tab-${tab}` }, body),
  );
}
async function go(key) {
  if (key === tab || !leaveDraft()) return;
  draft = null; tab = key;
  if (key === 'preview') plan = null;
  await show();
  $(`tab-${key}`)?.focus();
}
function arrows(e) {
  const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
  if (!step) return;
  const keys = ['preview', 'rules', 'history'];
  go(keys[(keys.indexOf(tab) + step + 3) % 3]);
}

function welcome() {
  return el('div', { className: 'empty' }, el('h1', { textContent: 'Pick a folder to put away' }),
    el('p', { textContent: 'Cubbyfold looks at it and shows every move first. Nothing happens until you press Sort.' }),
    el('div', { className: 'actions' }, button('Use my Downloads folder', () => add('addDownloads'), 'btn--primary'), button('Choose another folder', () => add('chooseFolder'))),
    el('ul', {}, ...['It never deletes a file.', 'It never overwrites a file.', 'It can undo any sort.'].map((t) => el('li', { textContent: t }))));
}

function previewTab(f) {
  const groups = new Map();
  for (const m of plan.moves) groups.set(m.folder, [...(groups.get(m.folder) ?? []), m]);
  const cubbies = [...groups].map(([name, list]) => el('section', { className: 'cubby' },
    el('h3', {}, name.split('/').join(' / '), el('span', { textContent: list.length.toLocaleString() })),
    el('ul', { tabIndex: 0, 'aria-label': `Files going to ${name}` }, ...list.map((m) => el('li', { title: `${m.rule} rule` }, m.from, m.renamed && el('small', { textContent: `becomes ${m.to.split('/').pop()}, because that name is taken` }))))));
  const auto = el('input', { type: 'checkbox', checked: f.auto });
  auto.addEventListener('change', async () => {
    try { await ask('setAuto', f.id, auto.checked, plan.id); say(auto.checked ? 'On. New files are sorted about a minute after they arrive.' : 'Off. Files wait until you press Sort.'); await refresh(); } catch (e) { auto.checked = !auto.checked; say(e.message); }
  });
  return el('div', {},
    cubbies.length ? el('div', { className: 'cubbies' }, ...cubbies) : el('div', { className: 'quiet' }, el('p', { textContent: plan.left.length ? 'Nothing to move. The files here are listed below with the reason each one stays.' : 'This folder has no loose files. Nothing to do.' })),
    el('div', { className: 'auto' },
      el('p', { textContent: 'When this is on, new files follow the rules you see above without asking. Cubbyfold keeps running beside the clock after you close this window. Files you put back are left for you.' }),
      el('label', {}, auto, 'Sort automatically')),
    plan.left.length > 0 && el('details', { className: 'block', open: plan.left.length <= 12 }, el('summary', { textContent: `Staying put: ${files(plan.left.length)}` }), el('ul', { className: 'rows' }, ...plan.left.map((l) => el('li', {}, el('span', { textContent: l.file }), el('span', { className: 'muted', textContent: l.reason }))))));
}

async function sort() {
  const result = await ask('sort', current, plan.id);
  plan = null;
  await refresh();
  await show();
  say(result.failed.length ? `${files(result.done.length)} moved. ${files(result.failed.length)} stayed: ${result.failed[0].from}, ${midSentence(result.failed[0].reason)}${result.failed.length > 1 ? ', and others in History' : ''}.` : `${files(result.done.length)} moved. You can undo this in History.`);
}

function rulesTab(f) {
  draft ??= { dirty: false, rules: f.rules.map((r) => ({ ...r, ext: (r.ext ?? []).join(', ') })) };
  const touch = () => { draft.dirty = true; };
  const redraw = () => { touch(); show(); };
  const input = (r, key, label, className, extra = {}) => el('label', { className }, label, el('input', { value: r[key] ?? '', ...extra, on: { input: (e) => { r[key] = e.target.value; touch(); } } }));
  const swap = (i, j) => { [draft.rules[i], draft.rules[j]] = [draft.rules[j], draft.rules[i]]; redraw(); };
  return el('div', {},
    el('p', { className: 'muted', textContent: 'The first rule that fits a file wins. A file must meet every box you fill in.' }),
    el('ol', {}, ...draft.rules.map((r, i) => el('li', { className: 'rule', role: 'group', 'aria-label': `Rule ${i + 1}` },
      input(r, 'name', 'Rule name', 'third'),
      input(r, 'ext', 'File types, such as pdf, docx', 'third'),
      input(r, 'to', 'Goes to this folder', 'third', { placeholder: 'Photos/{year}' }),
      input(r, 'contains', 'Name contains', 'third'),
      input(r, 'olderThanDays', 'Older than, days', 'fifth', { type: 'number', min: 0 }),
      input(r, 'largerThanMB', 'Larger than, MB', 'fifth', { type: 'number', min: 0 }),
      el('div', { className: 'rule__tools' },
        el('button', { type: 'button', className: 'btn btn--small', textContent: 'Up', disabled: i === 0, 'aria-label': `Move rule ${i + 1} up`, on: { click: () => swap(i, i - 1) } }),
        el('button', { type: 'button', className: 'btn btn--small', textContent: 'Down', disabled: i === draft.rules.length - 1, 'aria-label': `Move rule ${i + 1} down`, on: { click: () => swap(i, i + 1) } }),
        el('button', { type: 'button', className: 'btn btn--small', textContent: 'Remove', 'aria-label': `Remove rule ${i + 1}`, on: { click: () => { draft.rules.splice(i, 1); redraw(); } } }))))),
    el('div', { className: 'actions block' },
      button('Save and preview', async () => {
        const wasAuto = f.auto;
        await ask('saveRules', f.id, draft.rules);
        draft = null; plan = null; tab = 'preview';
        await refresh();
        await show();
        if (wasAuto && !folder().auto) say('Automatic sorting is off until you look at this preview and turn it on again.');
      }, 'btn--primary'),
      button('Add a rule', () => { draft.rules.push({ name: '', ext: '', to: '' }); redraw(); })),
    el('details', { className: 'block' }, el('summary', { textContent: 'More for this folder' }), el('div', { className: 'actions' },
      button('Open in File Explorer', () => ask('openFolder', f.id)),
      button('Stop using this folder', async () => { if (!confirm(`Take ${f.name} off the list? Your files stay exactly where they are.`)) return; draft = null; plan = null; tab = 'preview'; await ask('removeFolder', f.id); await refresh(); await show(); }))));
}

function historyTab(batches) {
  if (!batches.length) return el('p', { className: 'quiet', textContent: 'Nothing sorted here yet. Every sort will be listed with a button to undo it.' });
  return el('ul', {}, ...batches.map((b) => {
    const waiting = b.moves.filter((m) => !m.undone).length;
    return el('li', { className: 'batch' },
      el('details', {}, el('summary', { textContent: `${new Date(b.time).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}: ${files(b.moves.length)}${b.by === 'auto' ? ', sorted automatically' : ''}` }),
        el('ul', { className: 'rows' }, ...b.moves.map((m) => el('li', {}, el('span', { textContent: m.from }), el('span', { className: 'muted', textContent: m.undone ? 'Put back' : m.to.split('/').join(' / ') }))), ...b.failed.map((m) => el('li', {}, el('span', { textContent: m.from }), el('span', { className: 'muted', textContent: `Stayed. ${m.reason}` }))))),
      waiting ? button('Undo', async () => {
        const r = await ask('undo', b.id);
        await show();
        say(`${files(r.done.length)} put back.${r.failed.length ? ` ${files(r.failed.length)} could not be: ${midSentence(r.failed[0].reason)}.` : ''}`);
      }, 'btn--small') : el('span', { className: 'muted', textContent: 'Undone' }));
  }));
}

$('add').addEventListener('click', () => { if (leaveDraft()) add('chooseFolder').catch((e) => say(e.message)); });
for (const [id, action] of [['paused', 'setPaused'], ['login', 'setLogin']]) $(id).addEventListener('change', async (e) => { try { await ask(action, e.target.checked); } catch (x) { say(x.message); } await refresh(); });
onChanged(async () => { await refresh(); if (tab !== 'rules') { plan = null; await show(); } });
refresh().then(show).then(() => { if (state.notice) say(state.notice); });
