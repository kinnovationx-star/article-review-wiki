'use strict';

const endpoint = 'https://script.google.com/macros/s/AKfycbxDfG5_NEbTBy8hxAaWQ7a9j94mprWQ02XJkupCkdDENsEQmIvjikofIpH1btfCTm-T/exec';
const byId = id => document.getElementById(id);
const article = document.querySelector('article');
const panel = byId('panel');
const form = byId('form');
const message = byId('message');
const status = byId('status');
const quote = byId('quote');
let key;
let notes = [];
let notesRevision = 0;
const deleting = new Set();
let target;
let lastControl;
let pending;
const anchors = new Map();
let sharedEditsReady;
let references = {};
let wikiLinks = [];
let supersededEdits = [];
let isolatedNotes = false;
let anchorAliases = {};
const toStorage = anchor => anchorAliases[anchor] ?? anchor;
function fromStorage(item) {
  if (!item || !item.anchor) return item;
  const display = Object.keys(anchorAliases).find(name => anchorAliases[name] === item.anchor);
  if (display) return {...item, anchor: display};
  return item.anchor in anchorAliases ? null : item;
}
const cited = new Map();
let leadAnchor;

function element(tag, text) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}

function register(node, id, runs, label) {
  node.classList.add('anchor');
  node.id = id;
  node.tabIndex = 0;
  node.setAttribute('aria-description', 'クリックまたは Enter キーでコメントを入力');
  anchors.set(id, { node, runs, originalRuns:runs, label, text: runs.map(run => run.text).join(''), revision:null });
}

function applySharedEdit(edit) {
  const entry = anchors.get(edit.anchor);
  if (!entry) return;
  if (supersededEdits.includes(edit.id)) { entry.revision = edit.id; return; }
  const name = entry.originalRuns[0]?.bold ? edit.text.match(/^山本[ 　]?大平(?=（)/)?.[0] : undefined;
  const url = edit.anchor === 'profile-website' ? edit.url : undefined;
  entry.text = edit.text;
  entry.runs = name ? [{text:name,bold:true}, {text:edit.text.slice(name.length)}] : [{text:edit.text,url}];
  entry.revision = edit.id;
  entry.node.style.whiteSpace = 'pre-wrap';
}

async function loadSharedEdits() {
  const edits = await request('article_edits');
  edits.forEach(applySharedEdit);
  if (edits.length) decorate();
}

function linkRanges(text, seen) {
  const found = [];
  for (const [term, page] of wikiLinks) {
    if (seen.has(page)) continue;
    const start = text.indexOf(term);
    if (start < 0) continue;
    const end = start + term.length;
    if (found.some(range => start < range.end && end > range.start)) continue;
    seen.add(page);
    found.push({start, end, url:'https://ja.wikipedia.org/wiki/' + encodeURIComponent(page.replaceAll(' ', '_'))});
  }
  return found;
}

function decorate() {
  const seen = new Set();
  for (const [id, {node, runs, text}] of anchors) {
    const ranges = notes.filter(note => note.anchor === id && text.slice(note.start, note.end) === note.quote);
    const links = id.startsWith('profile-name') || id === 'profile-reading' ? [] : linkRanges(text, seen);
    const listed = id === 'profile-occupation' || id === 'profile-position' || id === 'profile-education';
    node.classList.toggle('has-note', ranges.length > 0);
    node.classList.toggle('active', target?.anchor === id && !panel.hidden);
    node.replaceChildren();
    let offset = 0;
    for (const run of runs) {
      const end = offset + run.text.length;
      const cuts = [...ranges.flatMap(n => [n.start, n.end]), ...(run.url ? [] : links.flatMap(l => [l.start, l.end]))];
      const limits = [...new Set([offset, end, ...cuts.filter(x => x > offset && x < end)])].sort((a,b) => a-b);
      const parent = run.url ? element('a') : run.bold ? element('strong') : node;
      if (run.url) {
        parent.href = run.url;
        parent.target = '_blank';
        parent.rel = 'noopener noreferrer';
      }
      if (parent !== node) node.append(parent);
      for (let i = 1; i < limits.length; i++) {
        const from = limits[i-1], to = limits[i];
        const part = listed ? text.slice(from, to).replaceAll('、', '\n') : text.slice(from, to);
        const content = ranges.some(n => n.start <= from && n.end >= to) ? element('mark', part) : document.createTextNode(part);
        const link = run.url ? undefined : links.find(l => l.start <= from && l.end >= to);
        if (link) {
          const wiki = element('a');
          wiki.href = link.url;
          wiki.target = '_blank';
          wiki.rel = 'noopener noreferrer';
          wiki.className = 'wikilink';
          wiki.append(content);
          parent.append(wiki);
        } else parent.append(content);
      }
      offset = end;
    }
    if (id === 'profile-birth') addFlag(node);
    if (id.startsWith('profile-') && node.tagName === 'TD') node.parentElement.hidden = ['', '消去', '削除'].includes(text.trim());
  }
}

function addFlag(node) {
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  let previous = '\n';
  for (let text = walker.nextNode(); text; text = walker.nextNode()) {
    const value = text.nodeValue;
    const at = previous.endsWith('\n') && value.startsWith('日本') ? 0 : value.indexOf('\n日本') + 1;
    if (at > 0 || (at === 0 && value.startsWith('日本') && previous.endsWith('\n'))) {
      const flag = element('span');
      flag.className = 'flag-jp';
      flag.setAttribute('role', 'img');
      flag.setAttribute('aria-label', '日本の旗');
      const target = at ? text.splitText(at) : text;
      target.parentNode.insertBefore(flag, target);
      return;
    }
    previous = value;
  }
}

function citation(name) {
  if (!references[name]) return document.createTextNode('');
  if (!cited.has(name)) cited.set(name, {number:cited.size + 1, uses:0});
  const entry = cited.get(name);
  const mark = element('sup');
  mark.className = 'reference';
  mark.id = 'cite-ref-' + entry.number + '-' + entry.uses++;
  const link = element('a', '[' + entry.number + ']');
  link.href = '#cite-note-' + entry.number;
  mark.append(link);
  return mark;
}

function attachPart(parent, part, title, tag = 'span') {
  const node = element(tag);
  const lead = !leadAnchor && (leadAnchor = part.id);
  const name = lead ? part.text.match(/^山本[ 　]?大平(?=（)/)?.[0] : undefined;
  const runs = name ? [{text:name, bold:true}, {text:part.text.slice(name.length)}] : [{text:part.text}];
  register(node, part.id, runs, title);
  parent.append(node);
  for (const name of part.refs ?? []) parent.append(citation(name));
}

function attachParagraph(entry, title) {
  const paragraph = element('p');
  for (const part of entry.parts ?? [entry]) attachPart(paragraph, part, title);
  article.append(paragraph);
}

function attachEntries(entries, title) {
  const list = element('ul');
  list.className = 'article-entries';
  for (const entry of entries) {
    const item = element('li');
    for (const part of entry.parts ?? [entry]) attachPart(item, part, title);
    list.append(item);
  }
  article.append(list);
}

function renderReferences() {
  const box = element('div');
  box.className = 'reflist';
  const list = element('ol');
  list.className = 'references';
  for (const [name, entry] of cited) {
    const source = references[name];
    const item = element('li');
    item.id = 'cite-note-' + entry.number;
    const back = element('span');
    back.className = 'cite-backlink';
    if (entry.uses === 1) {
      const up = element('a', '^');
      up.href = '#cite-ref-' + entry.number + '-0';
      up.setAttribute('aria-label', '本文へ戻る');
      back.append(up);
    } else {
      back.append('^ ');
      for (let i = 0; i < entry.uses; i++) {
        const up = element('a', String.fromCharCode(97 + i % 26));
        up.href = '#cite-ref-' + entry.number + '-' + i;
        const wrap = element('sup');
        wrap.append(up);
        back.append(wrap, ' ');
      }
    }
    const text = element('span');
    text.className = 'reference-text';
    if (source.url) {
      const link = element('a', source.title);
      link.href = source.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.className = 'external';
      text.append(link);
    } else text.append(source.title);
    if (source.note) text.append(' ' + source.note);
    item.append(back, ' ', text);
    list.append(item);
  }
  box.append(list);
  article.append(box);
}

function render(data) {
  function renderSection(group, depth = 2) {
    if (group.id !== 'intro') {
      const heading = element('h' + depth, group.title);
      heading.id = group.id;
      const first = group.paragraphs?.[0] ?? group.entries?.[0] ?? group.subsections?.[0]?.entries?.[0];
      const firstId = first?.parts?.[0]?.id ?? first?.id;
      if (firstId) {
        const action = element('span');
        action.className = 'section-edit';
        const button = element('button', '編集');
        button.type = 'button';
        button.setAttribute('aria-label', group.title + 'を編集');
        button.addEventListener('click', () => openEdit(firstId, button));
        action.append('[', button, ']');
        heading.append(action);
      }
      article.append(heading);
    }
    for (const entry of group.paragraphs ?? []) attachParagraph(entry, group.title);
    if (group.entries?.length) attachEntries(group.entries, group.title);
    if (group.references) renderReferences();
    if (group.links?.length) {
      const list = element('ul');
      for (const external of group.links) {
        const item = element('li');
        const link = element('a', external.label);
        link.href = external.url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.className = 'external';
        item.append(link);
        if (external.note) item.append(' ' + external.note);
        list.append(item);
      }
      article.append(list);
    }
    for (const child of group.subsections ?? []) renderSection(child, depth + 1);
  }

  references = data.references ?? {};
  supersededEdits = data.supersededEdits ?? [];
  isolatedNotes = data.isolatedNotes === true;
  anchorAliases = data.anchorAliases ?? {};
  wikiLinks = Object.entries(data.wikiLinks ?? {}).sort((a, b) => b[0].length - a[0].length);
  if (data.profile) renderProfile(data.profile);
  for (const group of data.sections) renderSection(group);
  decorate();
}

function renderProfile(profile) {
  const fields = ['birth', 'education', 'occupation', 'position', 'website'];
  const table = element('table');
  table.className = 'profile-summary';
  const rows = table.createTBody();
  const [, name] = profile[0];
  const [fullName, reading] = name.split('（');
  const heading = element('th');
  heading.colSpan = 2;
  heading.className = 'profile-name';
  const readingNode = element('span');
  const nameNode = element('strong');
  register(readingNode, 'profile-reading', [{text:reading?.replace('）','') ?? ''}], 'プロフィール・ふりがな');
  register(nameNode, 'profile-name', [{text:fullName}], 'プロフィール・氏名');
  heading.append(readingNode, nameNode);
  rows.insertRow().append(heading);
  for (const [index, [label, value, url]] of profile.slice(1).entries()) {
    const row = rows.insertRow();
    const labelCell = element('th', label);
    labelCell.scope = 'row';
    row.append(labelCell);
    const cell = row.insertCell();
    register(cell, 'profile-' + fields[index], [{text:value,url}], 'プロフィール・' + label);
  }
  const actions = rows.insertRow().insertCell();
  actions.colSpan = 2;
  actions.className = 'profile-actions';
  const edit = element('button', '編集');
  edit.type = 'button';
  edit.setAttribute('aria-label', 'プロフィールを編集');
  edit.addEventListener('click', () => openEdit('profile-name', edit));
  actions.append('[', edit, ']');
  article.append(table);
}

function capture(anchor) {
  const {node, text} = anchors.get(anchor);
  const selection = window.getSelection();
  let start = 0, end = text.length;
  if (selection?.rangeCount && !selection.isCollapsed) {
    const selected = selection.getRangeAt(0);
    if (!node.contains(selected.startContainer) || !node.contains(selected.endContainer)) return null;
    const prefix = document.createRange();
    prefix.selectNodeContents(node);
    prefix.setEnd(selected.startContainer, selected.startOffset);
    start = prefix.toString().length;
    end = start + selected.toString().length;
  }
  return {anchor, start, end, quote:text.slice(start,end)};
}

function refreshPanel() {
  byId('comments').replaceChildren();
  const pool = isolatedNotes ? notes.filter(n => anchors.has(n.anchor)) : notes;
  const relevant = target ? pool.filter(n => n.anchor === target.anchor) : pool;
  for (const note of relevant) {
    const item = element('section');
    const entry = anchors.get(note.anchor);
    const matches = entry?.text.slice(note.start, note.end) === note.quote;
    const jump = element('button', matches ? entry.label + 'の該当箇所へ' : '以前の原稿へのコメント');
    jump.disabled = !anchors.has(note.anchor);
    jump.type = 'button';
    jump.addEventListener('click', () => {
      if (!anchors.has(note.anchor)) return;
      show(note, jump);
      anchors.get(note.anchor).node.scrollIntoView({block:'center',behavior:'smooth'});
    });
    const when = element('time', new Date(note.created).toLocaleString('ja-JP'));
    when.dateTime = note.created;
    const remove = element('button', '削除');
    remove.type = 'button';
    remove.className = 'delete-comment';
    remove.disabled = deleting.has(note.id);
    remove.addEventListener('click', () => void deleteComment(note, remove));
    item.append(jump, element('p', '「' + note.quote + '」'), element('p', note.message), when, remove);
    byId('comments').append(item);
  }
  if (!relevant.length) byId('comments').append(element('p','コメントはまだありません。'));
}

function show(next, control) {
  if (next?.anchor !== target?.anchor || next?.start !== target?.start || next?.end !== target?.end) {
    pending = undefined;
    message.value = '';
  }
  target = next;
  if (panel.hidden) lastControl = control;
  panel.hidden = false;
  document.body.classList.add('panel-open');
  quote.hidden = !target;
  byId('edit-target').hidden = !target || !anchors.has(target.anchor);
  form.hidden = !target;
  quote.textContent = target?.quote ?? '';
  byId('panel-title').textContent = target ? '修正コメント' : 'コメント一覧';
  status.textContent = '';
  decorate();
  refreshPanel();
  (target ? message : byId('close')).focus({preventScroll:true});
}

function closePanel() {
  panel.hidden = true;
  document.body.classList.remove('panel-open');
  decorate();
  lastControl?.focus({preventScroll:true});
}

async function request(action, fields = {}) {
  if (fields.comment) fields = {...fields, comment: {...fields.comment, anchor: toStorage(fields.comment.anchor)}};
  if (fields.edit) {
    const edit = {...fields.edit, anchor: toStorage(fields.edit.anchor)};
    if (edit.anchor !== fields.edit.anchor) delete edit.url;
    fields = {...fields, edit};
  }
  const response = await fetch(endpoint, {
    method: 'POST',
    credentials: 'omit',
    signal: AbortSignal.timeout(25000),
    headers: {'Content-Type': 'text/plain;charset=UTF-8'},
    body: JSON.stringify({key, action, ...fields})
  });
  if (!response.ok) throw new Error('通信に失敗しました。');
  const result = await response.json();
  if (result.error) throw new Error(result.error);
  const data = result.data;
  if (Array.isArray(data)) return data.map(fromStorage).filter(Boolean);
  if (data && typeof data === 'object') {
    const mapped = {...data};
    for (const name of ['saved', 'conflict']) if (mapped[name]) mapped[name] = fromStorage(mapped[name]);
    if (data.anchor) return fromStorage(data);
    return mapped;
  }
  return data;
}

async function sync() {
  const revision = notesRevision;
  try {
    const latest = await request('list');
    if (revision !== notesRevision) return;
    notes = latest;
    byId('sync').textContent = '';
    if (window.getSelection()?.isCollapsed !== false) decorate();
    if (!panel.hidden) refreshPanel();
  } catch {
    byId('sync').textContent = 'コメントを読み込めませんでした。ページを再読み込みしてください。';
  }
}

async function deleteComment(note, button) {
  if (deleting.has(note.id) || !window.confirm('このコメントを削除しますか？\n\n' + note.message)) return;
  deleting.add(note.id);
  button.disabled = true;
  status.textContent = '削除しています…';
  try {
    await request('delete', {id: note.id});
    notesRevision++;
    notes = notes.filter(item => item.id !== note.id);
    decorate();
    refreshPanel();
    status.textContent = 'コメントを削除しました。';
    (target ? message : byId('close')).focus({preventScroll:true});
  } catch {
    status.textContent = '削除できませんでした。もう一度お試しください。';
  } finally {
    deleting.delete(note.id);
    if (button.isConnected) button.disabled = false;
    else if (notes.some(item => item.id === note.id)) refreshPanel();
  }
}

for (const id of ['all','discuss','review-history']) byId(id).addEventListener('click', e => {show(null,e.currentTarget);void sync();});
byId('home').addEventListener('click', e => {e.preventDefault();window.scrollTo({top:0,behavior:'smooth'});});
async function copyShareLink(event) {
  const url = new URL(location.href);
  const button = event.currentTarget;
  url.hash = new URLSearchParams({review: key}).toString();
  try {
    await navigator.clipboard.writeText(url.href);
    if (button.id === 'share') button.textContent = 'コピーしました';
    else {
      button.classList.add('copied');
      byId('sync').textContent = '共有リンクをコピーしました。';
      setTimeout(() => {
        button.classList.remove('copied');
        if (byId('sync').textContent === '共有リンクをコピーしました。') byId('sync').textContent = '';
      }, 2000);
    }
  } catch {
    window.prompt('このURLをコピーしてください。', url.href);
  }
}
byId('share').addEventListener('click', copyShareLink);
byId('review-bookmark').addEventListener('click', copyShareLink);
byId('close').addEventListener('click', closePanel);
document.addEventListener('keydown', e => {if(e.key === 'Escape' && !panel.hidden) closePanel();});
article.addEventListener('click', e => {
  const node = e.target.closest('.anchor');
  if (!node || e.target.closest('a')) return;
  const selected = capture(node.id);
  if (selected) show(selected, node);
});
article.addEventListener('keydown', e => {
  if (e.key === 'Enter' && e.target.matches('.anchor')) {
    const selected = capture(e.target.id);
    if (selected) show(selected,e.target);
  }
});
let selectionTimer;
document.addEventListener('selectionchange', () => {
  clearTimeout(selectionTimer);
  selectionTimer = setTimeout(() => {
    const selection = window.getSelection();
    if (!selection?.rangeCount || selection.isCollapsed) return;
    const node = selection.anchorNode?.parentElement?.closest('.anchor');
    if (!node || !article.contains(node)) return;
    const selected = capture(node.id);
    if (selected) show(selected,node);
  }, 650);
});

form.addEventListener('submit', async e => {
  e.preventDefault();
  if (!target || !message.value.trim()) return;
  const submit = form.querySelector('button');
  if (submit.disabled) return;
  const value = message.value.trim();
  if (!pending || pending.message !== value) pending = {...target,id:crypto.randomUUID(),message:value};
  const sending = pending;
  submit.disabled = true;
  status.textContent = '保存しています…';
  try {
    const saved = await request('save', {comment: sending});
    notesRevision++;
    if (!notes.some(n => n.id === saved.id)) notes.push(saved);
    if (pending === sending) {
      pending = undefined;
      message.value = '';
      status.textContent = 'コメントを保存しました。';
    }
    decorate();
    refreshPanel();
  } catch (error) {
    if (pending === sending) status.textContent = error.message === 'too_long'
      ? 'コメントが長すぎます。内容を分けて保存してください。'
      : '保存できませんでした。入力内容を残しました。もう一度お試しください。';
  } finally {
    submit.disabled = false;
  }
});

const decode64 = text => Uint8Array.from(atob(text.replaceAll('-','+').replaceAll('_','/')), c => c.charCodeAt(0));
(async function init() {
  const params = new URLSearchParams(location.hash.slice(1));
  const candidate = params.get('review');
  if (candidate) sessionStorage.setItem('review-key',candidate);
  key = candidate || sessionStorage.getItem('review-key');
  if (candidate) history.replaceState(null,'',location.pathname+location.search);
  try {
    if (!key || !/^[A-Za-z0-9_-]{43}$/.test(key)) throw new Error();
    const res = await fetch(document.querySelector('meta[name="article-file"]')?.content || 'article-v8.json', {cache:'no-cache'});
    if (!res.ok) throw new Error();
    const file = await res.json();
    const cipherKey = await crypto.subtle.importKey('raw',decode64(key),'AES-GCM',false,['decrypt']);
    const raw = await crypto.subtle.decrypt({name:'AES-GCM',iv:decode64(file.iv)},cipherKey,decode64(file.data));
    render(JSON.parse(new TextDecoder().decode(raw)));
    sharedEditsReady = loadSharedEdits().then(() => true, () => false);
    void sharedEditsReady.then(ok => {
      if (!ok) byId('article-status').textContent = '保存済みの本文を読み込めませんでした。';
    });
    byId('access').hidden = true;
    byId('layout').hidden = false;
    byId('all').hidden = false;
    byId('share').hidden = false;
    void sync();
  } catch {
    byId('access').textContent = '確認用の共有リンクから開いてください。';
  }
})();

function bindToggle(buttonId, contentId) {
  const button = byId(buttonId);
  const content = byId(contentId);
  button.addEventListener('click', () => {
    content.hidden = !content.hidden;
    button.setAttribute('aria-expanded', String(!content.hidden));
    if (buttonId !== 'menu') button.textContent = content.hidden ? '表示' : '非表示';
  });
}

bindToggle('menu', 'menu-items');
bindToggle('toc-toggle', 'toc-links');
bindToggle('appearance-toggle', 'appearance-options');
function setExpanded(button, content, open) {
  button.setAttribute('aria-expanded', String(open));
  content.classList.toggle('compact-open', open);
}
const compactToc = byId('compact-toc');
const compactAppearance = byId('compact-appearance');
compactToc.addEventListener('click', () => setExpanded(compactToc, byId('toc'), compactToc.getAttribute('aria-expanded') === 'false'));
compactAppearance.addEventListener('click', () => {
  setExpanded(compactAppearance, byId('appearance'), compactAppearance.getAttribute('aria-expanded') === 'false');
  byId('tools-toggle').click();
});
const toolsButton = byId('tools-toggle');
const toolsMenu = byId('page-tools');
toolsButton.addEventListener('click', () => {
  toolsMenu.hidden = !toolsMenu.hidden;
  toolsButton.setAttribute('aria-expanded', String(!toolsMenu.hidden));
});
byId('print-page').addEventListener('click', () => {
  toolsButton.click();
  window.print();
});
for (const button of document.querySelectorAll('.toc-chevron')) {
  button.addEventListener('click', () => {
    const list = byId(button.getAttribute('aria-controls'));
    list.hidden = !list.hidden;
    button.setAttribute('aria-expanded', String(!list.hidden));
  });
}
byId('menu-items').addEventListener('click', event => {
  if (event.target.closest('a')) byId('menu').click();
});
byId('toc-links').addEventListener('click', event => {
  const link = event.target.closest('a');
  if (!link) return;
  byId('toc-links').querySelector('.current')?.classList.remove('current');
  link.classList.add('current');
  setExpanded(compactToc, byId('toc'), false);
});

byId('appearance-options').addEventListener('change', event => {
  const {name, value} = event.target;
  if (['text', 'width', 'theme'].includes(name)) document.documentElement.dataset[name] = value;
});

const editDialog = byId('edit-dialog');
const editSelect = byId('edit-anchor');
const editText = byId('edit-text');
const editUrl = byId('edit-url');
const editStatus = byId('edit-status');
const editSave = byId('edit-save');
const editConflict = byId('edit-conflict');
let editing;
let attemptedEdit;

function selectEdit(anchor) {
  const entry = anchors.get(anchor);
  const profile = anchor.startsWith('profile-');
  const website = anchor === 'profile-website';
  editing = {anchor, base:entry.revision, text:entry.text, url:website ? entry.runs[0].url ?? '' : ''};
  editSelect.value = anchor;
  editText.value = entry.text;
  editText.rows = profile ? 3 : 9;
  byId('edit-title').textContent = profile ? 'プロフィールを編集' : '本文を編集';
  byId('edit-text-label').textContent = website ? '公式サイトの表示名' : profile ? entry.label.slice('プロフィール・'.length) : '本文';
  byId('edit-url-field').hidden = !website;
  editUrl.value = editing.url;
  editUrl.required = website;
  editUrl.disabled = !website;
  editStatus.textContent = '';
  editConflict.hidden = true;
  attemptedEdit = null;
}

async function openEdit(anchor, control) {
  if (!anchors.has(anchor) || editDialog.open) return;
  control.disabled = true;
  try {
    const ready = await sharedEditsReady;
    if (!ready) {
      await loadSharedEdits();
      sharedEditsReady = Promise.resolve(true);
      byId('article-status').textContent = '';
    }
    if (editDialog.open) return;
    const options = Array.from(anchors, ([id, entry]) => {
      const excerpt = entry.text.replace(/\s+/g,' ').slice(0,44);
      const option = element('option', entry.label + ' — ' + excerpt);
      option.value = id;
      return option;
    });
    editSelect.replaceChildren(...options);
    selectEdit(anchor);
    editDialog.showModal();
    editText.focus();
  } catch {
    byId(panel.hidden ? 'article-status' : 'status').textContent = '本文を読み込めませんでした。もう一度お試しください。';
  } finally {
    control.disabled = false;
  }
}
byId('review-edit').addEventListener('click', event => openEdit(leadAnchor, event.currentTarget));
byId('edit-target').addEventListener('click', event => openEdit(target?.anchor, event.currentTarget));

editSelect.addEventListener('change', () => {
  if ((editText.value !== editing.text || editUrl.value !== editing.url) && !window.confirm('この箇所の未保存の変更を破棄しますか？')) {
    editSelect.value = editing.anchor;
    return;
  }
  selectEdit(editSelect.value);
});
for (const id of ['edit-close','edit-cancel']) byId(id).addEventListener('click', () => editDialog.close());
editDialog.addEventListener('cancel', event => {
  if (editSave.disabled) event.preventDefault();
});

byId('edit-rebase').addEventListener('click', () => {
  const entry = anchors.get(editing.anchor);
  editing.base = entry.revision;
  editing.text = entry.text;
  editing.url = editing.anchor === 'profile-website' ? entry.runs[0].url ?? '' : '';
  editConflict.hidden = true;
  editStatus.textContent = '編集内容は残しています。確認してから保存してください。';
  editText.focus();
});

byId('edit-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (editSave.disabled || !editConflict.hidden) return;
  const value = editText.value;
  const website = editing.anchor === 'profile-website';
  const url = editUrl.value.trim();
  if (value === editing.text && url === editing.url) {
    editDialog.close();
    return;
  }
  if (!value.trim()) {
    editStatus.textContent = '本文を入力してください。';
    return;
  }
  if (website && !/^https?:\/\/[^\s\\]+$/i.test(url)) {
    editStatus.textContent = 'http:// または https:// で始まるURLを入力してください。';
    return;
  }
  if (attemptedEdit?.text !== value || attemptedEdit.base !== editing.base || (attemptedEdit.url ?? '') !== url) {
    attemptedEdit = {anchor:editing.anchor,base:editing.base,id:crypto.randomUUID(),text:value};
    if (website) attemptedEdit.url = url;
  }
  const controls = [editSave,editText,editSelect,byId('edit-close'),byId('edit-cancel')];
  if (website) controls.push(editUrl);
  controls.forEach(control => { control.disabled = true; });
  editStatus.textContent = '保存しています…';
  try {
    const result = await request('article_edit', {edit:attemptedEdit});
    if ('conflict' in result) {
      if (result.conflict) applySharedEdit(result.conflict);
      decorate();
      const latest = anchors.get(editing.anchor);
      byId('edit-current').textContent = website ? latest.text + '\n' + (latest.runs[0].url ?? '') : latest.text;
      editConflict.hidden = false;
      editStatus.textContent = '別の編集が保存されました。最新版を確認してください。';
      return;
    }
    applySharedEdit(result.saved);
    decorate();
    if (!panel.hidden) refreshPanel();
    editDialog.close();
    byId(panel.hidden ? 'article-status' : 'status').textContent = editing.anchor.startsWith('profile-') ? 'プロフィールを保存しました。' : '本文を保存しました。';
  } catch (error) {
    editStatus.textContent = error.message === 'too_long'
      ? '文章が長すぎます。短くしてから保存してください。'
      : '本文を保存できませんでした。入力内容を残しています。';
  } finally {
    controls.forEach(control => { control.disabled = false; });
  }
});

byId('article-search').addEventListener('submit', event => {
  event.preventDefault();
  const results = byId('search-results');
  const query = byId('search-input').value.trim().toLocaleLowerCase('ja');
  results.replaceChildren();
  if (!query) return;
  const hits = [...anchors].filter(([,entry]) => entry.text.toLocaleLowerCase('ja').includes(query)).slice(0, 12);
  for (const [id, entry] of hits) {
    const link = element('a', entry.label + ' — ' + entry.text.slice(0, 58));
    link.href = '#' + id;
    link.addEventListener('click', () => { results.hidden = true; });
    results.append(link);
  }
  if (!hits.length) results.append(element('p', '一致する項目はありません。'));
  results.hidden = false;
});
