'use strict';

/* ================================================================
 * 挖空记单词 —— 全部逻辑
 * ================================================================ */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

function loadJSON(key, fallback) {
  try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : fallback; }
  catch (e) { return fallback; }
}
function saveJSON(key, value) { localStorage.setItem(key, JSON.stringify(value)); }
function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }

let toastTimer = null;
function toast(msg, kind = '') {
  const el = $('#toast');
  if (!el) return;
  el.textContent = msg;
  el.className = 'toast show ' + kind;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.classList.remove('show'); setTimeout(() => el.hidden = true, 250); }, 2600);
}

/* ---------- 数据 ---------- */
const WORDS_KEY = 'vw_words_v1';
const SETTINGS_KEY = 'vw_settings_v1';
const CATEGORIES_KEY = 'vw_categories_v1';
const GROUPS_KEY = 'vw_groups_v1';
const COLLAPSED_KEY = 'vw_collapsed_v1';

let words = loadJSON(WORDS_KEY, []);
let groups = loadJSON(GROUPS_KEY, []);
let categories = loadJSON(CATEGORIES_KEY, []);
let settings = Object.assign(
  { difficulty: 'none', autoRead: true, rate: 0.9, repeat: 1, voiceName: '', lenient: true },
  loadJSON(SETTINGS_KEY, {})
);
let selected = new Set();
let collapsedCats = new Set(loadJSON(COLLAPSED_KEY, []));
let dragGroupId = null;

const saveWords = () => { saveJSON(WORDS_KEY, words); scheduleFileSync(); scheduleGhPush(); };
const saveGroups = () => { saveJSON(GROUPS_KEY, groups); scheduleFileSync(); scheduleGhPush(); };
const saveCategories = () => { saveJSON(CATEGORIES_KEY, categories); scheduleFileSync(); scheduleGhPush(); };
const saveSettings = () => saveJSON(SETTINGS_KEY, settings);
const saveCollapsed = () => saveJSON(COLLAPSED_KEY, Array.from(collapsedCats));

function moveGroupToCat(gid, catId) {
  const g = getGroup(gid);
  if (!g || g.cat === catId) return;
  g.cat = catId; saveGroups(); refreshAll();
}

/* ---------- 迁移 ---------- */
function normalizeData(wds, grps, cats) {
  let nCategories = (Array.isArray(cats) ? cats : [])
    .map(c => typeof c === 'string' ? { id: uid(), name: c } : c).filter(c => c && c.id && c.name);
  let nGroups = (Array.isArray(grps) ? grps : [])
    .map(g => typeof g === 'string' ? { id: uid(), name: g, cat: '' } : g).filter(g => g && g.id && g.name);
  const nameToGid = {};
  nGroups.forEach(g => { if (!(g.name in nameToGid)) nameToGid[g.name] = g.id; });
  const nWords = (Array.isArray(wds) ? wds : []).map(w => {
    if (w.groupId !== undefined) return w;
    let gid = '';
    if (w.group && nameToGid[w.group]) gid = nameToGid[w.group];
    else if (w.group) {
      const g = { id: uid(), name: w.group, cat: '' };
      nGroups.push(g); nameToGid[g.name] = g.id; gid = g.id;
    }
    const { group, ...rest } = w;
    return Object.assign(rest, { groupId: gid });
  });
  return { words: nWords, groups: nGroups, categories: nCategories };
}

function dataSignature(wds, grps, cats) {
  const gById = {}; grps.forEach(g => { gById[g.id] = g; });
  const cById = {}; cats.forEach(c => { cById[c.id] = c; });
  return wds.map(w => {
    const g = gById[w.groupId];
    const cat = g && g.cat ? cById[g.cat] : null;
    return [w.word, w.phon || '', w.trans || '', cat ? cat.name : '', g ? g.name : ''].join('\u0001');
  }).sort().join('\u0002');
}

/* ================================================================
 * 朗读
 * ================================================================ */
let voices = [];
function refreshVoices() {
  if (!('speechSynthesis' in window)) return;
  voices = speechSynthesis.getVoices().filter(v => v.lang && v.lang.toLowerCase().startsWith('en'));
  fillVoiceSelect();
}
if ('speechSynthesis' in window) {
  speechSynthesis.onvoiceschanged = refreshVoices;
  refreshVoices();
}
function fillVoiceSelect() {
  const sel = $('#set-voice');
  if (!sel) return;
  sel.innerHTML = '';
  const def = document.createElement('option');
  def.value = ''; def.textContent = '自动选择';
  sel.appendChild(def);
  voices.forEach(v => {
    const o = document.createElement('option');
    o.value = v.name; o.textContent = `${v.name} (${v.lang})`;
    sel.appendChild(o);
  });
  if (Array.from(sel.options).some(o => o.value === settings.voiceName)) sel.value = settings.voiceName;
}
function pickVoice() {
  if (settings.voiceName) { const v = voices.find(x => x.name === settings.voiceName); if (v) return v; }
  return voices.find(v => v.lang.toLowerCase() === 'en-us') ||
         voices.find(v => v.lang.toLowerCase() === 'en-gb') || voices[0];
}
function speak(text) {
  if (!('speechSynthesis' in window)) return;
  speechSynthesis.cancel();
  const clean = String(text).replace(/[*＊]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean) return;
  const times = Math.max(1, Number(settings.repeat) || 1);
  let i = 0;
  const sayOnce = () => {
    const u = new SpeechSynthesisUtterance(clean);
    const v = pickVoice();
    if (v) u.voice = v;
    u.lang = 'en-US'; u.rate = settings.rate;
    u.onend = () => { i++; if (i < times) setTimeout(sayOnce, 250); };
    speechSynthesis.speak(u);
  };
  sayOnce();
}

/* ================================================================
 * 标签页
 * ================================================================ */
$$('.tab').forEach(btn => {
  btn.addEventListener('click', () => {
    $$('.tab').forEach(b => b.classList.toggle('active', b === btn));
    const name = btn.dataset.tab;
    $$('main > .view').forEach(v => v.classList.remove('active'));
    $('#tab-' + name).classList.add('active');
    if (name === 'practice') renderStart();
    if (name === 'library') renderWordList();
  });
});

/* ================================================================
 * 单词库
 * ================================================================ */
function getGroup(id) { return groups.find(g => g.id === id) || null; }
function getCategory(id) { return categories.find(c => c.id === id) || null; }
function groupLabel(g) {
  if (!g) return '';
  const cat = getCategory(g.cat);
  return cat ? cat.name + ' / ' + g.name : g.name;
}
function ensureGroupIn(name, catId) {
  name = (name || '').trim(); if (!name) return '';
  catId = catId || '';
  let g = groups.find(x => x.name === name && x.cat === catId);
  if (!g) { g = { id: uid(), name, cat: catId }; groups.push(g); saveGroups(); }
  return g.id;
}
function resolveGroupByName(name) {
  name = (name || '').trim(); if (!name) return '';
  const m = groups.find(x => x.name === name);
  if (m) return m.id;
  const g = { id: uid(), name, cat: '' }; groups.push(g); saveGroups(); return g.id;
}
function ensureCategory(name) {
  name = (name || '').trim(); if (!name) return '';
  let c = categories.find(x => x.name === name);
  if (!c) { c = { id: uid(), name }; categories.push(c); saveCategories(); }
  return c.id;
}

/* 辅助：为分类生成固定颜色的标识，让词表更好看 */
const badgeColors = ['#e0e7ff','#fce7f3','#d1fae5','#fef3c7','#e0f2fe','#f3e8ff'];
const badgeTextColors = ['#4f46e5','#db2777','#059669','#d97706','#0284c7','#9333ea'];
function applyBadgeColor(el, catName) {
  if (!catName) return;
  let hash = 0;
  for (let i=0; i<catName.length; i++) hash = catName.charCodeAt(i) + ((hash << 5) - hash);
  const idx = Math.abs(hash) % badgeColors.length;
  el.style.backgroundColor = badgeColors[idx];
  el.style.color = badgeTextColors[idx];
}

function renameGroup(id) {
  const g = getGroup(id); if (!g) return;
  const nn = prompt('分组新名称：', g.name); if (nn === null) return;
  const name = nn.trim();
  if (!name || name === g.name) return;
  if (groups.some(x => x.name === name && x.cat === g.cat)) { toast('该分类下已存在同名分组', 'err'); return; }
  g.name = name; saveGroups(); refreshAll();
}
function deleteGroup(id) {
  const g = getGroup(id); if (!g) return;
  const n = words.filter(w => w.groupId === id).length;
  if (!confirm(`删除分组「${groupLabel(g)}」？${n ? `组内 ${n} 个单词将变为未分组（单词本身不会删除）。` : ''}`)) return;
  groups = groups.filter(x => x.id !== id);
  words.forEach(w => { if (w.groupId === id) w.groupId = ''; });
  saveGroups(); saveWords(); refreshAll();
}
function addCategory(name) {
  name = (name || '').trim();
  if (!name) { toast('请输入分类名称', 'err'); return false; }
  if (categories.some(c => c.name === name)) { toast('该分类已存在', 'err'); return false; }
  categories.push({ id: uid(), name }); saveCategories(); return true;
}
function renameCategory(id) {
  const c = getCategory(id); if (!c) return;
  const nn = prompt('分类新名称：', c.name); if (nn === null) return;
  const name = nn.trim();
  if (!name || name === c.name) return;
  if (categories.some(x => x.name === name)) { toast('已存在同名分类', 'err'); return; }
  c.name = name; saveCategories(); refreshAll();
}
function deleteCategory(id) {
  const c = getCategory(id); if (!c) return;
  const gids = new Set(groups.filter(g => g.cat === id).map(g => g.id));
  const n = words.filter(w => gids.has(w.groupId)).length;
  if (!confirm(`删除分类「${c.name}」？\n它下面的 ${gids.size} 个分组会变成「未分类」，${n} 个单词不受影响。`)) return;
  groups.forEach(g => { if (g.cat === id) g.cat = ''; });
  categories = categories.filter(x => x.id !== id);
  saveCategories(); saveGroups(); refreshAll();
}

function renderGroupTree() {
  const box = $('#group-tree'); if (!box) return;
  fillNewGroupCat();
  box.innerHTML = '';
  if (!categories.length && !groups.length) {
    box.innerHTML = '<div class="empty-tip">还没有分类和分组。先新建一个分类。</div>';
    return;
  }
  const byName = (a, b) => a.name.localeCompare(b.name, 'zh');

  const makeMoveSel = (g) => {
    const sel = document.createElement('select');
    sel.className = 'inp small cat-assign'; sel.title = '移动到其他分类';
    const oNone = document.createElement('option'); oNone.value = ''; oNone.textContent = '未分类'; sel.appendChild(oNone);
    categories.forEach(c => { const o = document.createElement('option'); o.value = c.id; o.textContent = c.name; sel.appendChild(o); });
    sel.value = g.cat || '';
    sel.addEventListener('change', () => { g.cat = sel.value; saveGroups(); refreshAll(); });
    return sel;
  };
  const makeDropTarget = (row, catId) => {
    row.addEventListener('dragover', e => { if (!dragGroupId) return; e.preventDefault(); e.dataTransfer.dropEffect = 'move'; row.classList.add('drop-target'); });
    row.addEventListener('dragleave', () => row.classList.remove('drop-target'));
    row.addEventListener('drop', e => {
      e.preventDefault(); row.classList.remove('drop-target');
      const gid = dragGroupId || (e.dataTransfer ? e.dataTransfer.getData('text/plain') : '');
      dragGroupId = null;
      if (gid) moveGroupToCat(gid, catId);
    });
  };
  const makeToggle = (key) => {
    const t = document.createElement('button'); t.className = 'tree-toggle';
    const collapsed = collapsedCats.has(key);
    t.textContent = collapsed ? '▸' : '▾';
    t.title = collapsed ? '展开' : '折叠';
    t.addEventListener('click', () => { collapsedCats.has(key) ? collapsedCats.delete(key) : collapsedCats.add(key); saveCollapsed(); renderGroupTree(); });
    return t;
  };
  const makeGroupRow = (g) => {
    const count = words.filter(w => w.groupId === g.id).length;
    const row = document.createElement('div');
    row.className = 'group-row tree-sub'; row.draggable = true; row.title = '按住拖动到分类上可换分类';
    row.addEventListener('dragstart', e => {
      dragGroupId = g.id; row.classList.add('dragging');
      if (e.dataTransfer) { e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', g.id); } catch (err) {} }
    });
    row.addEventListener('dragend', () => { dragGroupId = null; row.classList.remove('dragging'); $$('.tree-cat').forEach(el => el.classList.remove('drop-target')); });
    const icon = document.createElement('span'); icon.textContent = '📁';
    const name = document.createElement('span'); name.className = 'g-name'; name.textContent = g.name;
    const cnt = document.createElement('span'); cnt.className = 'badge'; cnt.textContent = count + ' 词';
    const ops = document.createElement('span'); ops.className = 'ops';
    const rb = document.createElement('button'); rb.className = 'icon-btn'; rb.textContent = '✏️'; rb.title = '重命名'; rb.addEventListener('click', () => renameGroup(g.id));
    const db = document.createElement('button'); db.className = 'icon-btn'; db.textContent = '🗑️'; db.title = '删除分组'; db.addEventListener('click', () => deleteGroup(g.id));
    ops.append(makeMoveSel(g), rb, db);
    row.append(icon, name, cnt, ops);
    return row;
  };

  categories.forEach(c => {
    const gs = groups.filter(g => g.cat === c.id).sort(byName);
    const gids = new Set(gs.map(g => g.id));
    const wcount = words.filter(w => gids.has(w.groupId)).length;
    const isCollapsed = collapsedCats.has(c.id);
    const row = document.createElement('div'); row.className = 'group-row tree-cat';
    const toggle = makeToggle(c.id);
    const icon = document.createElement('span'); icon.textContent = '🗂️';
    const name = document.createElement('span'); name.className = 'g-name'; name.textContent = c.name;
    const cnt = document.createElement('span'); cnt.className = 'badge'; cnt.textContent = gs.length + ' 单元 · ' + wcount + ' 词';
    const ops = document.createElement('span'); ops.className = 'ops';
    const rb = document.createElement('button'); rb.className = 'icon-btn'; rb.textContent = '✏️'; rb.title = '重命名分类'; rb.addEventListener('click', () => renameCategory(c.id));
    const db = document.createElement('button'); db.className = 'icon-btn'; db.textContent = '🗑️'; db.title = '删除分类'; db.addEventListener('click', () => deleteCategory(c.id));
    ops.append(rb, db);
    row.append(toggle, icon, name, cnt, ops);
    makeDropTarget(row, c.id);
    box.appendChild(row);
    if (!isCollapsed) gs.forEach(g => box.appendChild(makeGroupRow(g)));
  });

  const orphan = groups.filter(g => !g.cat || !getCategory(g.cat)).sort(byName);
  if (orphan.length || !categories.length) {
    const owcount = words.filter(w => { const g = getGroup(w.groupId); return g && (!g.cat || !getCategory(g.cat)); }).length;
    const isCollapsed = collapsedCats.has('__orphan__');
    const row = document.createElement('div'); row.className = 'group-row tree-cat tree-orphan';
    const toggle = makeToggle('__orphan__');
    const icon = document.createElement('span'); icon.textContent = '📂';
    const name = document.createElement('span'); name.className = 'g-name'; name.textContent = '未分类';
    const cnt = document.createElement('span'); cnt.className = 'badge'; cnt.textContent = orphan.length + ' 分组 · ' + owcount + ' 词';
    row.append(toggle, icon, name, cnt);
    makeDropTarget(row, '');
    box.appendChild(row);
    if (!isCollapsed) orphan.forEach(g => box.appendChild(makeGroupRow(g)));
  }
}

function filterByGroup(list, val) {
  if (!val) return list;
  if (val === '__none__') return list.filter(w => !w.groupId);
  if (val.indexOf('cat:') === 0) {
    const catId = val.slice(4);
    const gids = new Set(groups.filter(g => g.cat === catId).map(g => g.id));
    return list.filter(w => w.groupId && gids.has(w.groupId));
  }
  if (val.indexOf('grp:') === 0) { const gid = val.slice(4); return list.filter(w => w.groupId === gid); }
  return list;
}

function fillGroupSelect(sel, withAll) {
  const cur = sel.value;
  sel.innerHTML = '';
  const addOpt = (parent, value, label) => { const o = document.createElement('option'); o.value = value; o.textContent = label; parent.appendChild(o); };
  if (withAll) { addOpt(sel, '', '全组'); addOpt(sel, '__none__', '未分组'); }
  const byName = (a, b) => a.name.localeCompare(b.name, 'zh');
  categories.forEach(c => {
    const gs = groups.filter(g => g.cat === c.id).sort(byName);
    if (!gs.length) return;
    const og = document.createElement('optgroup'); og.label = c.name;
    if (withAll) addOpt(og, 'cat:' + c.id, '全部（' + c.name + '）');
    gs.forEach(g => addOpt(og, 'grp:' + g.id, g.name));
    sel.appendChild(og);
  });
  const orphan = groups.filter(g => !g.cat || !getCategory(g.cat)).sort(byName);
  if (orphan.length) {
    const og = document.createElement('optgroup'); og.label = '未分类';
    orphan.forEach(g => addOpt(og, 'grp:' + g.id, g.name));
    sel.appendChild(og);
  }
  if (Array.from(sel.options).some(o => o.value === cur)) sel.value = cur;
}
function renderGroupSelects() {
  fillGroupSelect($('#group-filter'), true);
  fillGroupSelect($('#start-group'), true);
  fillSelTarget();
}
function fillSelTarget() {
  const sel = $('#sel-group-target'); const cur = sel.value; sel.innerHTML = '';
  const o0 = document.createElement('option'); o0.value = ''; o0.textContent = '目标分组…'; sel.appendChild(o0);
  const byName = (a, b) => a.name.localeCompare(b.name, 'zh');
  categories.forEach(c => {
    const gs = groups.filter(g => g.cat === c.id).sort(byName);
    if (!gs.length) return;
    const og = document.createElement('optgroup'); og.label = c.name;
    gs.forEach(g => { const o = document.createElement('option'); o.value = g.id; o.textContent = g.name; og.appendChild(o); });
    sel.appendChild(og);
  });
  const orphan = groups.filter(g => !g.cat || !getCategory(g.cat)).sort(byName);
  if (orphan.length) {
    const og = document.createElement('optgroup'); og.label = '未分类';
    orphan.forEach(g => { const o = document.createElement('option'); o.value = g.id; o.textContent = g.name; og.appendChild(o); });
    sel.appendChild(og);
  }
  if (Array.from(sel.options).some(o => o.value === cur)) sel.value = cur;
}
function fillNewGroupCat() {
  const sel = $('#new-group-cat'); if (!sel) return;
  const cur = sel.value; sel.innerHTML = '';
  const o0 = document.createElement('option'); o0.value = ''; o0.textContent = '未分类'; sel.appendChild(o0);
  categories.forEach(c => { const o = document.createElement('option'); o.value = c.id; o.textContent = c.name; sel.appendChild(o); });
  if (Array.from(sel.options).some(o => o.value === cur)) sel.value = cur;
}

function visibleWords() {
  const q = ($('#search-box').value || '').trim().toLowerCase();
  const g = $('#group-filter').value;
  return filterByGroup(words, g).filter(w =>
    !q || w.word.toLowerCase().includes(q) || (w.trans || '').toLowerCase().includes(q));
}

function renderWordList() {
  renderGroupSelects();
  const list = $('#word-list');
  $('#word-count').textContent = words.length;
  const shown = visibleWords();
  if (!shown.length) {
    list.innerHTML = '<div class="empty-tip">' + (words.length ? '没有匹配的单词' : '还没有单词，先在上方导入吧') + '</div>';
    return;
  }
  list.innerHTML = '';
  shown.forEach(w => {
    const row = document.createElement('div'); row.className = 'word-row';
    const cb = document.createElement('input'); cb.type = 'checkbox'; cb.className = 'sel-cb';
    cb.checked = selected.has(w.id);
    cb.addEventListener('change', () => { if (cb.checked) selected.add(w.id); else selected.delete(w.id); updateSelBar(); });
    const wd = document.createElement('span'); wd.className = 'w'; wd.textContent = w.word;
    let badgeEl = null;
    const wg = getGroup(w.groupId);
    if (wg) {
      badgeEl = document.createElement('span');
      badgeEl.className = 'badge';
      badgeEl.textContent = groupLabel(wg);
      // 动态应用颜色
      const cat = getCategory(wg.cat);
      applyBadgeColor(badgeEl, cat ? cat.name : '未分类');
    }
    const row2 = document.createElement('span');
    if (w.phon) { const ph = document.createElement('span'); ph.className = 'phon'; ph.textContent = w.phon; row2.appendChild(ph); }
    const tr = document.createElement('span'); tr.className = 't'; tr.textContent = w.trans;
    const ops = document.createElement('span'); ops.className = 'ops';
    const speakBtn = document.createElement('button'); speakBtn.className = 'icon-btn'; speakBtn.textContent = '🔊'; speakBtn.title = '朗读'; speakBtn.addEventListener('click', () => speak(w.word));
    const editBtn = document.createElement('button'); editBtn.className = 'icon-btn'; editBtn.textContent = '✏️'; editBtn.title = '编辑'; editBtn.addEventListener('click', () => editWord(w.id));
    const delBtn = document.createElement('button'); delBtn.className = 'icon-btn'; delBtn.textContent = '🗑️'; delBtn.title = '删除'; delBtn.addEventListener('click', () => deleteWord(w.id));
    ops.append(speakBtn, editBtn, delBtn);
    row.append(cb);
    if (badgeEl) row.append(wd, badgeEl); else row.append(wd);
    row.append(row2, tr, ops);
    list.appendChild(row);
  });
}

function editWord(id) {
  const w = words.find(x => x.id === id); if (!w) return;
  const mask = document.createElement('div');
  mask.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.4);backdrop-filter:blur(4px);z-index:1000;display:flex;align-items:center;justify-content:center;padding:16px';
  const box = document.createElement('div');
  box.className = 'card'; box.style.cssText = 'max-width:480px;width:100%;margin:0;padding:28px;box-shadow:0 20px 40px rgba(0,0,0,0.2)';
  box.innerHTML = `
    <h2 style="margin-bottom:20px">编辑单词</h2>
    <div class="row"><label style="width:60px;font-weight:500;font-size:0.9rem;">单词</label><input id="ew-word" class="inp" style="flex:1"></div>
    <div class="row"><label style="width:60px;font-weight:500;font-size:0.9rem;">音标</label><input id="ew-phon" class="inp" style="flex:1" placeholder="/.../（可选）"></div>
    <div class="row"><label style="width:60px;font-weight:500;font-size:0.9rem;">翻译</label><input id="ew-trans" class="inp" style="flex:1"></div>
    <div class="row"><label style="width:60px;font-weight:500;font-size:0.9rem;">分组</label><input id="ew-group" class="inp" style="flex:1" placeholder="留空为未分组"></div>
    <div class="row" style="justify-content:flex-end;margin-top:24px">
      <button id="ew-cancel" class="btn ghost">取消</button>
      <button id="ew-save" class="btn primary">保存</button>
    </div>`;
  mask.appendChild(box); document.body.appendChild(mask);
  const cur = getGroup(w.groupId);
  $('#ew-word', box).value = w.word;
  $('#ew-phon', box).value = w.phon || '';
  $('#ew-trans', box).value = w.trans || '';
  $('#ew-group', box).value = cur ? cur.name : '';
  $('#ew-word', box).focus();
  const close = () => mask.remove();
  $('#ew-cancel', box).addEventListener('click', close);
  mask.addEventListener('click', e => { if (e.target === mask) close(); });
  $('#ew-save', box).addEventListener('click', () => {
    const nw = $('#ew-word', box).value.trim();
    const nt = $('#ew-trans', box).value.trim();
    const nph = $('#ew-phon', box).value.trim();
    const ng = $('#ew-group', box).value.trim();
    if (!nw) { toast('单词不能为空', 'err'); return; }
    if (!nt) { toast('翻译不能为空', 'err'); return; }
    w.word = nw; w.trans = nt; w.phon = nph;
    w.groupId = ng ? resolveGroupByName(ng) : '';
    saveWords(); close(); refreshAll();
  });
}

function deleteWord(id) {
  if (!confirm('确定删除这个单词吗？')) return;
  words = words.filter(x => x.id !== id);
  saveWords(); refreshAll();
}

$('#btn-add').addEventListener('click', () => {
  const wordEl = $('#add-word'), transEl = $('#add-trans'), groupEl = $('#add-group');
  const word = wordEl.value.trim(), trans = transEl.value.trim();
  if (!word) { toast('请输入单词', 'err'); return; }
  if (!trans) { toast('请输入翻译', 'err'); return; }
  const grp = groupEl.value.trim();
  const gid = grp ? resolveGroupByName(grp) : '';
  if (words.some(w => w.word.toLowerCase() === word.toLowerCase() && w.groupId === gid)) {
    toast('该分组下已存在此单词', 'err'); return;
  }
  words.push({ id: uid(), word, trans, phon: '', groupId: gid });
  saveWords();
  wordEl.value = ''; transEl.value = ''; groupEl.value = '';
  wordEl.focus(); refreshAll();
});

/* ================================================================
 * 导入
 * ================================================================ */
function parseImportLine(t) {
  const csv5 = t.match(/^"([^"]*)"\s*,\s*"([^"]*)"\s*,\s*"([^"]*)"\s*,\s*"([^"]*)"\s*,\s*"([^"]*)"$/);
  if (csv5) { const word = csv5[1].trim(); return word ? { word, phon: csv5[2].trim(), trans: csv5[3].trim(), cat: csv5[4].trim(), group: csv5[5].trim() } : null; }
  const csv4 = t.match(/^"([^"]*)"\s*,\s*"([^"]*)"\s*,\s*"([^"]*)"\s*,\s*"([^"]*)"$/);
  if (csv4) { const word = csv4[1].trim(); return word ? { word, phon: csv4[2].trim(), trans: csv4[3].trim(), cat: '', group: csv4[4].trim() } : null; }
  const csv3 = t.match(/^"([^"]*)"\s*,\s*"([^"]*)"\s*,\s*"([^"]*)"$/);
  if (csv3) { const word = csv3[1].trim(); return word ? { word, phon: csv3[2].trim(), trans: csv3[3].trim(), cat: '', group: '' } : null; }
  t = t.replace(/^[*\uFF0A\s]+/, '');
  if (!t) return null;
  let phon = '';
  const m = t.match(/\/[^\/]+\//);
  if (m) { phon = m[0]; t = (t.slice(0, m.index) + ' ' + t.slice(m.index + m[0].length)).trim(); }
  const cjk = t.search(/[\u4e00-\u9fff\u3400-\u4dbf]/);
  if (cjk > 0) {
    const phrase = t.slice(0, cjk).replace(/[\s,，\t]+$/, '').trim();
    const transC = t.slice(cjk).trim();
    if (phrase && transC) return { word: phrase, phon, trans: transC, cat: '', group: '' };
  }
  let word, trans;
  if (/[,，\t]/.test(t)) {
    const parts = t.split(/[,，\t]/).map(s => s.trim()).filter(Boolean);
    word = parts[0]; trans = parts.slice(1).join(' ');
  } else {
    const parts = t.split(/\s+/); word = parts.shift(); trans = parts.join(' ');
  }
  if (!word || !trans) return null;
  return { word, phon, trans, cat: '', group: '' };
}

function parseImportText(text) {
  const out = []; const errors = [];
  let cat = '', group = '';
  text.split(/\r?\n/).forEach((line, idx) => {
    const t = line.trim(); if (!t) return;
    if (t.startsWith('##')) { cat = t.replace(/^##\s*/, '').trim(); group = ''; return; }
    if (t.startsWith('#')) {
      const body = t.replace(/^#\s*/, '').trim();
      const slash = body.indexOf('/');
      if (slash !== -1) { cat = body.slice(0, slash).trim(); group = body.slice(slash + 1).trim(); }
      else group = body;
      return;
    }
    const item = parseImportLine(t);
    if (item) { item.cat = cat; item.group = group; out.push(item); }
    else errors.push({ line: idx + 1, text: t });
  });
  return { items: out, errors };
}

function showImportErrors(errors, prefix) {
  const box = $('#import-errors');
  if (!box) return;
  if (!errors || !errors.length) { box.hidden = true; box.innerHTML = ''; return; }
  box.hidden = false;
  box.innerHTML = '<b>' + (prefix || '') + '无法识别 ' + errors.length + ' 行：</b>' +
    errors.slice(0, 50).map(e => `<div class="err-line">第 ${e.line} 行：${escapeHtml(e.text)}</div>`).join('') +
    (errors.length > 50 ? '<div class="err-line">…还有 ' + (errors.length - 50) + ' 行</div>' : '');
}
function escapeHtml(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

function doImport(items, errors) {
  let added = 0, dup = 0;
  const keyOf = (word, gid) => word.toLowerCase() + '|' + (gid || '');
  const seen = new Set(words.map(w => keyOf(w.word, w.groupId)));
  items.forEach(it => {
    if (!it.word) { dup++; return; }
    const catId = it.cat ? ensureCategory(it.cat) : '';
    const gid = it.group ? ensureGroupIn(it.group, catId) : '';
    const key = keyOf(it.word, gid);
    if (seen.has(key)) { dup++; return; }
    seen.add(key);
    words.push({ id: uid(), word: it.word, trans: it.trans, phon: it.phon || '', groupId: gid });
    added++;
  });
  saveWords(); refreshAll();
  const msg = $('#import-msg');
  msg.textContent = `导入完成：新增 ${added} 条` + (dup ? `，跳过重复/无效 ${dup} 条` : '');
  msg.className = 'msg ' + (added ? 'ok' : 'bad');
  if (errors && errors.length) showImportErrors(errors, '导入完成，但');
  else showImportErrors(null);
}

$('#btn-paste-import').addEventListener('click', () => {
  const text = $('#paste-area').value;
  const { items, errors } = parseImportText(text);
  if (!items.length) {
    const msg = $('#import-msg');
    msg.textContent = '没有解析到有效内容，请检查格式：每行「单词,翻译」';
    msg.className = 'msg bad';
    showImportErrors(errors, '');
    return;
  }
  doImport(items, errors);
  $('#paste-area').value = '';
});
$('#btn-file-import').addEventListener('click', () => $('#file-input').click());
$('#file-input').addEventListener('change', async e => {
  const file = e.target.files[0]; e.target.value = '';
  if (!file) return;
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  try {
    if (ext === 'xlsx' || ext === 'xls') {
      if (typeof XLSX === 'undefined') { toast('解析 Excel 需要联网加载组件（首次使用）', 'err'); return; }
      const buf = await file.arrayBuffer();
      const wb = XLSX.read(buf, { type: 'array' });
      const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: '' });
      const items = [];
      const errors = [];
      rows.forEach((r, idx) => {
        const cells = r.map(c => String(c ?? '').trim());
        while (cells.length && !cells[cells.length - 1]) cells.pop();
        let item = null;
        if (cells.length >= 5) item = { word: cells[0], phon: cells[1], trans: cells.slice(2, -2).join(' '), cat: cells[cells.length - 2], group: cells[cells.length - 1] };
        else if (cells.length === 4) item = { word: cells[0], phon: cells[1], trans: cells[2], cat: '', group: cells[3] };
        else if (cells.length === 3) item = { word: cells[0], phon: cells[1], trans: cells[2], cat: '', group: '' };
        else if (cells.length === 2) item = { word: cells[0], phon: '', trans: cells[1], cat: '', group: '' };
        if (item && item.word && item.trans) items.push(item);
        else if (cells.some(x => x)) errors.push({ line: idx + 1, text: cells.join(' | ') });
      });
      if (!items.length) { toast('Excel 中没有解析到有效数据', 'err'); showImportErrors(errors, ''); return; }
      doImport(items, errors);
    } else {
      const text = await file.text();
      const { items, errors } = parseImportText(text);
      if (!items.length) { toast('没有解析到有效内容', 'err'); showImportErrors(errors, ''); return; }
      doImport(items, errors);
    }
  } catch (err) { toast('读取文件失败：' + err.message, 'err'); }
});

const SAMPLE_WORDS = [
  ['*apple', '/ˈæp.əl/', '苹果', '食物'],
  ['*banana', '/bəˈnɑː.nə/', '香蕉', '食物'],
  ['*bread', '/bred/', '面包', '食物'],
  ['*mountain', '/ˈmaʊn.tən/', '山', '自然'],
  ['*environment', '/ɪnˈvaɪ.rən.mənt/', '环境', '自然'],
  ['*travel', '/ˈtræv.əl/', '旅行', '自然'],
  ['*computer', '/kəmˈpjuː.tər/', '电脑', '学习'],
  ['*dictionary', '/ˈdɪk.ʃən.er.i/', '词典', '学习'],
  ['*knowledge', '/ˈnɒl.ɪdʒ/', '知识', '学习'],
  ['*remember', '/rɪˈmem.bər/', '记得', '学习'],
  ['*important', '/ɪmˈpɔː.tənt/', '重要的', '常用'],
  ['*success', '/səkˈses/', '成功', '常用'],
  ['*beautiful', '/ˈbjuː.tɪ.fəl/', '美丽的', '常用']
];
$('#btn-sample').addEventListener('click', () => {
  doImport(SAMPLE_WORDS.map(([word, phon, trans, group]) => ({ word, phon, trans, group })), null);
});

$('#btn-export').addEventListener('click', () => {
  if (!words.length) { toast('词库是空的', 'err'); return; }
  const q = s => '"' + String(s || '').replace(/"/g, '""') + '"';
  const csv = '\ufeff' + words.map(w => {
    const g = getGroup(w.groupId);
    const cat = g ? getCategory(g.cat) : null;
    return [q(w.word), q(w.phon), q(w.trans), q(cat ? cat.name : ''), q(g ? g.name : '')].join(',');
  }).join('\r\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = '我的单词表.csv'; a.click();
  URL.revokeObjectURL(a.href);
});

$('#btn-clear').addEventListener('click', () => {
  if (!words.length) return;
  const backup = JSON.parse(JSON.stringify(words));
  const ans = prompt(`确定清空全部 ${words.length} 个单词吗？\n此操作可撤销（3 秒内）。\n输入「确认清空」继续：`);
  if (ans !== '确认清空') return;
  words = []; saveWords(); renderWordList(); renderStart();
  toast('已清空，3 秒内可点此撤销', 'ok');
  const t = setTimeout(() => { /* 到期 */ }, 3000);
  const undo = () => { clearTimeout(t); words = backup; saveWords(); refreshAll(); toast('已恢复', 'ok'); $('#toast').removeEventListener('click', undo); };
  $('#toast').addEventListener('click', undo, { once: true });
});

$('#search-box').addEventListener('input', renderWordList);
$('#group-filter').addEventListener('change', renderWordList);
$('#group-filter-search').addEventListener('input', e => {
  const q = e.target.value.trim().toLowerCase();
  const sel = $('#group-filter');
  const cur = sel.value;
  if (!q) { fillGroupSelect(sel, true); if (Array.from(sel.options).some(o => o.value === cur)) sel.value = cur; return; }
  Array.from(sel.options).forEach(o => {
    if (o.value.startsWith('grp:')) {
      const gid = o.value.slice(4); const g = getGroup(gid);
      o.hidden = !(g && (g.name.toLowerCase().includes(q) || (groupLabel(g)).toLowerCase().includes(q)));
    }
  });
});
$('#start-group').addEventListener('change', renderStart);

$('#btn-add-category').addEventListener('click', () => {
  const el = $('#new-category-name');
  if (addCategory(el.value)) { el.value = ''; refreshAll(); }
});
$('#new-category-name').addEventListener('keydown', e => { if (e.key === 'Enter') $('#btn-add-category').click(); });
$('#btn-add-group').addEventListener('click', () => {
  const nameEl = $('#new-group-name'), catEl = $('#new-group-cat');
  const name = nameEl.value.trim();
  if (!name) { toast('请输入分组名称', 'err'); return; }
  const catId = catEl.value;
  if (groups.some(g => g.name === name && g.cat === catId)) { toast('该分类下已存在同名分组', 'err'); return; }
  groups.push({ id: uid(), name, cat: catId }); saveGroups(); nameEl.value = ''; refreshAll();
});
$('#new-group-name').addEventListener('keydown', e => { if (e.key === 'Enter') $('#btn-add-group').click(); });

function pruneSelection() {
  const ids = new Set(words.map(w => w.id));
  selected = new Set(Array.from(selected).filter(id => ids.has(id)));
}
function updateSelBar() {
  $('#sel-count').textContent = `已选 ${selected.size} 个`;
  $('#btn-sel-add').disabled = selected.size === 0;
  $('#btn-sel-remove').disabled = selected.size === 0;
}
function refreshAll() { pruneSelection(); renderGroupTree(); renderWordList(); renderStart(); updateSelBar(); }

$('#btn-sel-all').addEventListener('click', () => { visibleWords().forEach(w => selected.add(w.id)); renderWordList(); updateSelBar(); });
$('#btn-sel-invert').addEventListener('click', () => {
  visibleWords().forEach(w => { if (selected.has(w.id)) selected.delete(w.id); else selected.add(w.id); });
  renderWordList(); updateSelBar();
});
$('#btn-sel-clear').addEventListener('click', () => { selected.clear(); renderWordList(); updateSelBar(); });
$('#btn-sel-add').addEventListener('click', () => {
  if (!selected.size) return;
  const target = $('#sel-group-target').value;
  if (!target) { toast('请先选择目标分组', 'err'); return; }
  words.forEach(w => { if (selected.has(w.id)) w.groupId = target; });
  saveWords(); selected.clear(); $('#group-filter').value = 'grp:' + target; refreshAll();
});
$('#btn-sel-remove').addEventListener('click', () => {
  if (!selected.size) return;
  words.forEach(w => { if (selected.has(w.id)) w.groupId = ''; });
  saveWords(); selected.clear(); refreshAll();
});

/* ================================================================
 * 练习流程
 * ================================================================ */
let session = null;

function showPracticeView(name) {
  ['start', 'question', 'result', 'end'].forEach(v => $('#view-' + v).classList.toggle('active', v === name));
}

function renderStart() {
  renderGroupSelects();
  const pool = filterByGroup(words, $('#start-group').value);
  $('#start-count').textContent = pool.length;
  $('#btn-start').disabled = pool.length === 0;
  $('#start-empty').hidden = pool.length > 0;
  $('#start-empty').textContent = words.length ? '该分组下没有单词，换个分组试试。' : '词库是空的，请先到「单词库」导入单词。';
  $('#start-difficulty').value = settings.difficulty;
  const sg = $('#start-group');
  const opt = sg.options[sg.selectedIndex];
  $('#start-group').title = opt ? opt.textContent : '';
}

function blankCount(len, difficulty) {
  if (difficulty === 'none') return 0;
  if (len <= 1) return 1;
  let n;
  switch (difficulty) {
    case 'easy': n = 1; break;
    case 'hard': n = Math.max(2, Math.round(len * 0.5)); break;
    case 'medium': n = Math.max(1, Math.round(len * 0.3)); break;
    default: n = Math.max(1, Math.round(len * 0.3));
  }
  return Math.min(n, Math.max(1, len - 1));
}

function startPractice(pool, opts) {
  opts = opts || {};
  let queue = opts.shuffle === false ? pool.slice() : shuffle(pool);
  if (!queue.length) return;
  const sg = $('#start-group');
  session = {
    queue, index: 0,
    correct: 0,
    wrong: 0,
    wrongWords: [],
    current: null,
    groupLabel: sg.options[sg.selectedIndex] ? sg.options[sg.selectedIndex].textContent : '',
    totalOriginal: queue.length,
    loop: !!opts.loop,
    difficulty: opts.difficulty || settings.difficulty,
    shuffle: opts.shuffle !== false
  };
  showPracticeView('question');
  renderQuestion();
}

const PROPER_NOUNS = new Set([
  'mike', 'wu binbin', 'chen jie', 'sarah', 'zhang peng', 'li ming', 'john', 'amy', 'oliver', 'peter', 'tom', 'jack', 'lily', 'kate', 'bob', 'jim', 'sam', 'ann', 'tim', 'ben',
  'china', 'chinese', 'canada', 'uk', 'usa', 'america', 'london', 'english', 'british', 'pep', 'abc'
]);

function renderQuestion() {
  const w = session.queue[session.index];
  const total = session.queue.length;
  $('#q-index').textContent = `${session.index + 1}/${total}`;
  $('#q-correct').textContent = session.correct;
  $('#q-wrong').textContent = session.wrong;
  $('#q-source').textContent = session.groupLabel || '';
  $('#progress-fill').style.width = (session.index / total * 100) + '%';
  $('#feedback').textContent = ''; $('#feedback').className = 'msg center';
  $('#q-phon').textContent = w.phon || '';
  $('#q-trans').textContent = w.trans;

  const card = $('#question-card');
  card.classList.remove('correct-flash', 'wrong-flash');
  void card.offsetWidth; // 强制重绘以重启动画

  const area = $('#blank-area'); area.innerHTML = '';
  const hint = $('#q-hint'); hint.hidden = true; hint.textContent = '';
  const isPhrase = /\s/.test(w.word);
  const diff = session.difficulty;

  if (isPhrase) {
    const tokens = w.word.split(/\s+/).filter(Boolean);
    const candidates = [];
    tokens.forEach((tok, i) => {
      const clean = tok.replace(/[^\w\s]/g, '').toLowerCase();
      if (!PROPER_NOUNS.has(clean)) candidates.push(i);
    });
    const blankIdx = candidates.length > 0 
      ? candidates[Math.floor(Math.random() * candidates.length)]
      : Math.floor(Math.random() * tokens.length);
      
    const targetWord = tokens[blankIdx];
    
    session.current = {
      word: w, mode: 'phrase', idxs: [blankIdx], targets: [targetWord],
      attempts: 0, inputs: [], done: false, hintLevel: 0, isPhrase: true
    };

    tokens.forEach((tok, i) => {
      if (i === blankIdx) {
        const inp = document.createElement('input');
        inp.className = 'blank word-blank';
        const cleanLen = tok.replace(/[^\w']/g, '').length;
        inp.style.width = Math.max(3, (cleanLen + 1) * 0.8) + 'em';
        inp.autocomplete = 'off'; inp.spellcheck = false;
        inp.addEventListener('input', () => { inp.classList.remove('wrong', 'right'); });
        inp.addEventListener('keydown', e => {
          if (e.key === 'Enter') { e.preventDefault(); checkAnswer(); }
        });
        session.current.inputs.push(inp);
        area.appendChild(inp);
      } else {
        const span = document.createElement('span');
        span.className = 'pword';
        if (PROPER_NOUNS.has(tok.replace(/[^\w\s]/g, '').toLowerCase())) {
          span.style.color = '#9ca3af';
        }
        span.textContent = tok;
        area.appendChild(span);
      }
    });
    hint.hidden = false;
    hint.textContent = '短语题：补全挖空的单词，按回车判定';

  } else if (diff === 'none') {
    const inp = document.createElement('input');
    inp.className = 'whole-input';
    inp.autocomplete = 'off'; inp.spellcheck = false;
    inp.placeholder = '输入单词';
    session.current = {
      word: w, mode: 'whole', idxs: [], targets: [w.word],
      attempts: 0, inputs: [inp], done: false, hintLevel: 0
    };
    inp.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); checkAnswer(); }
    });
    inp.addEventListener('input', () => { inp.classList.remove('wrong', 'right'); });
    area.appendChild(inp);

  } else {
    const letters = Array.from(w.word);
    const candidates = letters.map((c, i) => i).filter(i => letters[i].trim() !== '');
    const firstAlpha = letters.findIndex(c => /[a-zA-Z]/.test(c));
    const filtered = candidates.filter(i => i !== firstAlpha);
    const n = Math.min(blankCount(letters.length, diff), Math.max(1, filtered.length));
    const idxs = shuffle(filtered.length >= n ? filtered : candidates).slice(0, n).sort((a, b) => a - b);
    const blankSet = new Set(idxs);
    
    session.current = {
      word: w, mode: 'letters', idxs, targets: idxs.map(i => w.word[i]),
      attempts: 0, inputs: [], done: false, hintLevel: 0
    };

    letters.forEach((ch, i) => {
      if (blankSet.has(i)) {
        const inp = document.createElement('input');
        inp.className = 'blank'; inp.autocomplete = 'off'; inp.spellcheck = false;
        inp.addEventListener('input', () => { 
          inp.classList.remove('wrong'); 
          if (inp.value.length >= 1) { 
            const pos = session.current.inputs.indexOf(inp); 
            if (pos < session.current.inputs.length - 1) session.current.inputs[pos + 1].focus(); 
          } 
          if (session.current.inputs.every(x => x.value.length >= 1)) setTimeout(checkAnswer, 120); 
        });
        inp.addEventListener('keydown', e => {
          const pos = session.current.inputs.indexOf(e.target);
          if (e.key === 'Backspace' && e.target.value === '' && pos > 0) { e.preventDefault(); session.current.inputs[pos - 1].focus(); session.current.inputs[pos - 1].value = ''; }
          if (e.key === 'Enter') { e.preventDefault(); checkAnswer(); }
        });
        session.current.inputs.push(inp);
        area.appendChild(inp);
      } else {
        const span = document.createElement('span');
        span.className = 'letter' + (ch === ' ' ? ' space' : '');
        span.textContent = ch === ' ' ? '\u00A0' : ch;
        area.appendChild(span);
      }
    });
  }
  
  if (session.current.inputs.length) session.current.inputs[0].focus();
}

function normWord(s) { return String(s || '').toLowerCase().replace(/[^\w]/g, ''); }

function checkAnswer() {
  const cur = session.current; if (!cur || cur.done) return;
  let allOk = true;
  if (cur.mode === 'whole') {
    const ok = normWord(cur.inputs[0].value) === normWord(cur.word.word);
    cur.inputs[0].classList.toggle('wrong', !ok);
    cur.inputs[0].classList.toggle('right', ok);
    if (!ok) allOk = false;
  } else if (cur.mode === 'phrase') {
    const ok = normWord(cur.inputs[0].value) === normWord(cur.targets[0]);
    cur.inputs[0].classList.toggle('wrong', !ok);
    cur.inputs[0].classList.toggle('right', ok);
    if (!ok) allOk = false;
  } else {
    cur.inputs.forEach((inp, k) => {
      const ok = inp.value.toLowerCase() === cur.targets[k].toLowerCase();
      inp.classList.toggle('wrong', !ok);
      inp.classList.toggle('right', ok);
      if (!ok) allOk = false;
    });
  }
  
  const card = $('#question-card');
  if (allOk) {
    cur.done = true;
    card.classList.add('correct-flash');
    if (cur.attempts === 0) session.correct++;
    else {
      if (settings.lenient) { /* 改对算答对，不计错 */ }
      else { session.wrong++; session.wrongWords.push(cur.word); }
    }
    $('#feedback').textContent = cur.attempts === 0 ? '✔ 一次答对！' : '✔ 答对了';
    $('#feedback').className = 'msg center ok';
    $('#q-correct').textContent = session.correct;
    $('#q-wrong').textContent = session.wrong;
    setTimeout(() => showResult(cur.attempts === 0), 600);
  } else {
    cur.attempts++;
    card.classList.add('wrong-flash');
    setTimeout(() => card.classList.remove('wrong-flash'), 500);
    $('#feedback').textContent = '填错了，再试试（红色是错的）';
    $('#feedback').className = 'msg center bad';
  }
}

$('#btn-hint').addEventListener('click', () => {
  const cur = session.current; if (!cur || cur.done) return;
  
  if (cur.mode === 'whole' || cur.mode === 'phrase') {
    cur.hintLevel = Math.min((cur.hintLevel || 0) + 1, 2);
    const target = cur.mode === 'phrase' ? cur.targets[0] : cur.word.word;
    const cleanTarget = target.replace(/[^\w']/g, '');
    
    if (cur.hintLevel === 1) {
      cur.inputs[0].placeholder = cleanTarget[0] + '…（共 ' + cleanTarget.length + ' 个字母）';
    } else if (cur.hintLevel === 2) {
      cur.inputs[0].placeholder = cleanTarget.split('').map((c, i) => i === 0 ? c : '_').join('');
    }
  } else {
    const empty = cur.inputs.findIndex(inp => !inp.value);
    if (empty >= 0) {
      cur.inputs[empty].value = cur.targets[empty];
      cur.inputs[empty].classList.add('right');
      if (cur.inputs.every(x => x.value.length >= 1)) setTimeout(checkAnswer, 120);
    }
  }
  if (cur.hintLevel) $('#feedback').textContent = '已使用提示';
});

$('#btn-skip').addEventListener('click', () => {
  if (!session || !session.current) return;
  const cur = session.current;
  cur.done = true;
  const w = session.queue.splice(session.index, 1)[0];
  session.queue.push(w);
  if (session.index >= session.queue.length - 1) {
    session.wrong++; session.wrongWords.push(w);
    showResult(false);
  } else {
    renderQuestion();
  }
});

$('#btn-reveal').addEventListener('click', () => {
  const cur = session.current; if (!cur || cur.done) return;
  cur.done = true;
  session.wrong++; session.wrongWords.push(cur.word);
  $('#q-wrong').textContent = session.wrong;
  showResult(false);
});

function showResult(perfect) {
  const cur = session.current; const w = cur.word;
  const status = $('#result-status');
  if (perfect) { status.textContent = '🎉 一次答对！'; status.className = 'result-status good'; }
  else if (!cur.done) { status.textContent = '📖 正确答案'; status.className = 'result-status bad'; }
  else { status.textContent = '✔ 答对了（有修改过）'; status.className = 'result-status good'; }

  const wordEl = $('#result-word'); wordEl.innerHTML = '';
  
  if (cur.mode === 'phrase') {
    const tokens = w.word.split(/\s+/).filter(Boolean);
    const blankIdx = cur.idxs[0];
    tokens.forEach((tok, i) => {
      const span = document.createElement('span');
      if (i === blankIdx) span.className = 'hl';
      span.textContent = tok;
      wordEl.appendChild(span);
      if (i < tokens.length - 1) wordEl.appendChild(document.createTextNode(' '));
    });
  } else if (cur.mode === 'whole') {
    wordEl.textContent = w.word;
  } else {
    const blankSet = new Set(cur.idxs);
    Array.from(w.word).forEach((ch, i) => {
      const span = document.createElement('span');
      if (blankSet.has(i)) span.className = 'hl';
      span.textContent = ch === ' ' ? '\u00A0' : ch;
      wordEl.appendChild(span);
    });
  }

  $('#result-phon').textContent = w.phon || '';
  $('#result-trans').textContent = w.trans;
  const isLast = session.index >= session.queue.length - 1;
  $('#btn-next').textContent = isLast ? '完成 ✓' : '下一个 →';
  showPracticeView('result');
  if (settings.autoRead) speak(w.word);
}

$('#btn-speak').addEventListener('click', () => { if (session && session.current) speak(session.current.word.word); });
$('#btn-next').addEventListener('click', () => {
  session.index++;
  if (session.index >= session.queue.length) showEnd();
  else { showPracticeView('question'); renderQuestion(); }
});
$('#btn-quit').addEventListener('click', () => {
  if (confirm('退出本轮练习？进度不会保存。')) { session = null; showPracticeView('start'); renderStart(); }
});

function showEnd() {
  const total = session.queue.length;
  $('#end-perfect').textContent = session.correct;
  $('#end-total').textContent = total;
  $('#end-detail').textContent = `一次答对 ${session.correct} 个；错词 ${session.wrongWords.length} 个`;
  const box = $('#end-wrong'); box.innerHTML = '';
  if (session.wrongWords.length) {
    const h = document.createElement('h3'); h.textContent = `本轮错词（${session.wrongWords.length} 个）`; box.appendChild(h);
    session.wrongWords.forEach(w => {
      const row = document.createElement('div'); row.className = 'word-row';
      const wd = document.createElement('span'); wd.className = 'w'; wd.textContent = w.word;
      const tr = document.createElement('span'); tr.className = 't'; tr.textContent = w.trans;
      row.append(wd, tr); box.appendChild(row);
    });
    $('#btn-retry-wrong').hidden = false;
  } else { $('#btn-retry-wrong').hidden = true; }
  showPracticeView('end');
}

$('#btn-retry-wrong').addEventListener('click', () => {
  if (!session || !session.wrongWords.length) return;
  startPractice(session.wrongWords, { shuffle: true, loop: false, difficulty: session.difficulty });
});
$('#btn-back-start').addEventListener('click', () => { session = null; showPracticeView('start'); renderStart(); });
$('#btn-start').addEventListener('click', () => {
  settings.difficulty = $('#start-difficulty').value;
  saveSettings(); syncSettingsUI();
  const pool = filterByGroup(words, $('#start-group').value);
  startPractice(pool, {
    shuffle: $('#start-shuffle').checked,
    loop: $('#start-repeat').checked,
    difficulty: settings.difficulty
  });
});

/* ================================================================
 * 设置页
 * ================================================================ */
function syncSettingsUI() {
  $('#set-autoread').checked = settings.autoRead;
  $('#set-repeat').value = String(settings.repeat || 1);
  $('#set-rate').value = settings.rate;
  $('#rate-label').textContent = settings.rate;
  $('#set-difficulty').value = settings.difficulty;
  $('#set-lenient').checked = settings.lenient;
  fillVoiceSelect();
}
$('#set-autoread').addEventListener('change', e => { settings.autoRead = e.target.checked; saveSettings(); });
$('#set-repeat').addEventListener('change', e => { settings.repeat = Number(e.target.value); saveSettings(); });
$('#set-rate').addEventListener('input', e => { settings.rate = parseFloat(e.target.value); $('#rate-label').textContent = settings.rate; saveSettings(); });
$('#set-difficulty').addEventListener('change', e => { settings.difficulty = e.target.value; saveSettings(); });
$('#set-lenient').addEventListener('change', e => { settings.lenient = e.target.checked; saveSettings(); });
$('#set-voice').addEventListener('change', e => { settings.voiceName = e.target.value; saveSettings(); });
$('#btn-test-speak').addEventListener('click', () => speak('hello'));

/* ================================================================
 * 文件同步
 * ================================================================ */
const FILE_NAME = 'words.json';
let dirHandle = null, fsReady = false, saveTimer = null;

const idb = {
  _db: null,
  open() {
    if (this._db) return Promise.resolve(this._db);
    return new Promise((res, rej) => {
      const rq = indexedDB.open('vw_fs', 1);
      rq.onupgradeneeded = () => rq.result.createObjectStore('handles');
      rq.onsuccess = () => { this._db = rq.result; res(rq.result); };
      rq.onerror = () => rej(rq.error);
    });
  },
  async set(key, val) { const db = await this.open(); await new Promise((res, rej) => { const tx = db.transaction('handles', 'readwrite'); tx.objectStore('handles').put(val, key); tx.oncomplete = res; tx.onerror = () => rej(tx.error); }); },
  async get(key) { const db = await this.open(); return new Promise((res, rej) => { const tx = db.transaction('handles', 'readonly'); const rq = tx.objectStore('handles').get(key); rq.onsuccess = () => res(rq.result); rq.onerror = () => rej(rq.error); }); },
  async del(key) { const db = await this.open(); await new Promise((res, rej) => { const tx = db.transaction('handles', 'readwrite'); tx.objectStore('handles').delete(key); tx.oncomplete = res; tx.onerror = () => rej(tx.error); }); }
};

function setFileSyncStatus(state) {
  const el = $('#fs-status'); if (!el) return;
  el.className = 'fs-float';
  if (!dirHandle) { el.textContent = '⚪ 未连接'; return; }
  if (!fsReady) { el.textContent = '⏸ 等待授权'; el.classList.add('wait'); return; }
  if (state === 'saving') { el.textContent = '💾 保存中…'; el.classList.add('wait'); return; }
  if (state === 'error') { el.textContent = '⚠️ 保存失败'; el.classList.add('err'); return; }
  el.textContent = '✅ 已同步'; el.classList.add('ok');
}
function updateFileSyncUI() {
  $('#btn-fs-disconnect').hidden = !dirHandle;
  $('#btn-fs-connect').textContent = dirHandle ? '重新选择文件夹…' : '连接文件夹…';
  setFileSyncStatus();
}
function scheduleFileSync() { if (!fsReady) return; clearTimeout(saveTimer); saveTimer = setTimeout(writeFileSync, 600); }

async function readWordsFile() {
  try {
    const fh = await dirHandle.getFileHandle(FILE_NAME, { create: true });
    const file = await fh.getFile();
    const text = await file.text();
    if (!text.trim()) return null;
    const data = JSON.parse(text);
    if (data && Array.isArray(data.words)) {
      return { words: data.words, groups: Array.isArray(data.groups) ? data.groups : [], categories: Array.isArray(data.categories) ? data.categories : [], savedAt: data.savedAt };
    }
  } catch (e) {}
  return null;
}
async function writeFileSync() {
  if (!fsReady || !dirHandle) return;
  try {
    setFileSyncStatus('saving');
    const fh = await dirHandle.getFileHandle(FILE_NAME, { create: true });
    const w = await fh.createWritable();
    await w.write(JSON.stringify({ version: 2, savedAt: new Date().toISOString(), categories, groups, words }, null, 2));
    await w.close();
    setFileSyncStatus();
  } catch (e) {
    setFileSyncStatus('error');
    toast('保存到文件失败：' + (e.message || e) + '。请检查文件夹权限。', 'err');
  }
}

async function connectFlow() {
  fsReady = true;
  const data = await readWordsFile();
  if (data && data.words.length) {
    const norm = normalizeData(data.words, data.groups, data.categories);
    const same = dataSignature(norm.words, norm.groups, norm.categories) === dataSignature(words, groups, categories);
    if (!same && words.length) {
      const choice = prompt(
        `文件里有 ${data.words.length} 个词，本地有 ${words.length} 个。\n` +
        `文件保存时间：${data.savedAt ? new Date(data.savedAt).toLocaleString() : '未知'}\n\n` +
        `输入 1：用文件覆盖本地\n` +
        `输入 2：保留本地并写入文件\n` +
        `输入 3：合并两边（按词+分组去重）\n` +
        `直接回车：取消（保持现状）`, '2');
      if (choice === null) { updateFileSyncUI(); return; }
      if (choice.trim() === '1') {
        words = norm.words; groups = norm.groups; categories = norm.categories;
        saveWords(); saveGroups(); saveCategories();
      } else if (choice.trim() === '3') {
        const seen = new Set(words.map(w => (w.word || '').toLowerCase() + '|' + w.groupId));
        const gmap = {};
        norm.groups.forEach(g => { gmap[g.id] = g; });
        norm.categories.forEach(c => {
          let lc = categories.find(x => x.name === c.name);
          if (!lc) { lc = { id: uid(), name: c.name }; categories.push(lc); }
          gmap[c.id + '|cat'] = lc.id;
        });
        norm.groups.forEach(g => {
          const catId = g.cat ? gmap[g.cat + '|cat'] || '' : '';
          let lg = groups.find(x => x.name === g.name && x.cat === catId);
          if (!lg) { lg = { id: uid(), name: g.name, cat: catId }; groups.push(lg); }
          gmap[g.id + '|grp'] = lg.id;
        });
        norm.words.forEach(w => {
          const gid = w.groupId ? gmap[w.groupId + '|grp'] || '' : '';
          const key = (w.word || '').toLowerCase() + '|' + gid;
          if (!seen.has(key)) { seen.add(key); words.push({ id: uid(), word: w.word, trans: w.trans, phon: w.phon || '', groupId: gid }); }
        });
        saveWords(); saveGroups(); saveCategories();
      }
    }
  }
  await writeFileSync();
  updateFileSyncUI();
  refreshAll();
}

async function pickFolder() {
  const dir = await window.showDirectoryPicker({ mode: 'readwrite' });
  dirHandle = dir;
  try { await idb.set('dir', dir); } catch (e) {}
  await connectFlow();
}

async function initFs() {
  if (!('showDirectoryPicker' in window)) {
    $('#btn-fs-connect').disabled = true;
    $('#fs-hint').textContent = '当前浏览器不支持文件自动保存，请用 Chrome / Edge。单词仍保存在浏览器中，可用「导出 CSV」备份。';
    updateFileSyncUI(); return;
  }
  try {
    const dir = await idb.get('dir');
    if (!dir) { updateFileSyncUI(); return; }
    dirHandle = dir;
    let perm = await dir.queryPermission({ mode: 'readwrite' });
    if (perm === 'granted') { await connectFlow(); return; }
    try {
      const req = await dir.requestPermission({ mode: 'readwrite' });
      if (req === 'granted') { await connectFlow(); return; }
    } catch (e) {}
    $('#fs-banner').hidden = false;
    updateFileSyncUI();
  } catch (e) { dirHandle = null; updateFileSyncUI(); }
}

$('#btn-fs-connect').addEventListener('click', async () => {
  try { await pickFolder(); } catch (e) { if (e && e.name !== 'AbortError') toast('连接失败：' + (e.message || e), 'err'); }
});
$('#btn-fs-reconnect').addEventListener('click', async () => {
  try {
    const perm = await dirHandle.requestPermission({ mode: 'readwrite' });
    if (perm === 'granted') { $('#fs-banner').hidden = true; await connectFlow(); }
  } catch (e) { toast('授权失败：' + (e.message || e), 'err'); }
});
$('#btn-fs-disconnect').addEventListener('click', async () => {
  if (!confirm('断开后单词只保存在浏览器里（可用「导出 CSV」备份），确定断开吗？')) return;
  dirHandle = null; fsReady = false;
  try { await idb.del('dir'); } catch (e) {}
  updateFileSyncUI();
});

/* ================================================================
 * GitHub 云同步（跨设备共享词库）
 * ================================================================ */
const GH_KEY = 'vw_gh_sync_v1';
let ghCfg = Object.assign({ owner: '', repo: '', branch: 'main', token: '' }, loadJSON(GH_KEY, {}));
let ghBusy = false, ghTimer = null, ghLastPushSig = '';

function ghConfigured() { return !!(ghCfg.owner && ghCfg.repo); }
function ghBranch() { return ghCfg.branch || 'main'; }
function ghApiUrl() { return `https://api.github.com/repos/${encodeURIComponent(ghCfg.owner)}/${encodeURIComponent(ghCfg.repo)}/contents/words.json`; }
function ghHeaders(withBody) {
  const h = { 'Accept': 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
  if (ghCfg.token) h['Authorization'] = 'Bearer ' + ghCfg.token;
  if (withBody) h['Content-Type'] = 'application/json';
  return h;
}
function b64EncodeUtf8(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
  return btoa(bin);
}
function b64DecodeUtf8(b64) {
  const bin = atob(b64.replace(/\s/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder('utf-8').decode(bytes);
}

function setGhStatus(state, text) {
  const el = $('#gh-status'); if (!el) return;
  if (!ghConfigured()) { el.hidden = true; return; }
  el.hidden = false;
  el.className = 'fs-float gh-float';
  if (!ghCfg.token && state !== 'pushing' && state !== 'pulling') {
    el.textContent = '☁️ 只读（未填令牌）'; return;
  }
  if (state === 'pushing') { el.textContent = '☁️ 推送中…'; el.classList.add('wait'); return; }
  if (state === 'pulling') { el.textContent = '☁️ 拉取中…'; el.classList.add('wait'); return; }
  if (state === 'error') { el.textContent = '☁️ ' + (text || '同步失败'); el.classList.add('err'); return; }
  el.textContent = '☁️ 已同步'; el.classList.add('ok');
}
function ghMsg(text, kind) {
  const el = $('#gh-msg'); if (!el) return;
  el.textContent = text || '';
  el.className = 'msg' + (kind ? ' ' + kind : '');
}

/* 若部署在 GitHub Pages 上，从网址自动推断用户名和仓库名 */
function ghAutoDetect() {
  try {
    const h = location.hostname;
    if (h.endsWith('.github.io')) {
      const owner = h.slice(0, -'.github.io'.length);
      const seg = location.pathname.split('/').filter(Boolean);
      const repo = seg.length ? seg[0] : '';
      if (owner && repo && !ghCfg.owner) { ghCfg.owner = owner; ghCfg.repo = repo; }
    }
  } catch (e) {}
}

/* ---------- 拉取 ---------- */
async function ghFetchRemote() {
  const res = await fetch(`${ghApiUrl()}?ref=${encodeURIComponent(ghBranch())}&t=${Date.now()}`, { headers: ghHeaders(false) });
  if (res.status === 404) return null;
  if (!res.ok) {
    let extra = '';
    try { const j = await res.json(); extra = j.message ? '（' + j.message + '）' : ''; } catch (e) {}
    const tip = res.status === 401 ? '令牌无效或过期' : res.status === 403 ? '拒绝访问（检查令牌权限或稍后再试）' : res.status === 404 ? '仓库或文件不存在' : 'HTTP ' + res.status;
    throw new Error(tip + extra);
  }
  const meta = await res.json();
  if (!meta.content) return null;
  const data = JSON.parse(b64DecodeUtf8(meta.content));
  return { sha: meta.sha, data };
}

/* 把远端数据合并进本地（按 词+分组 去重），与文件夹同步的合并逻辑一致 */
function ghMergeRemote(norm) {
  const seen = new Set(words.map(w => (w.word || '').toLowerCase() + '|' + w.groupId));
  const gmap = {};
  norm.categories.forEach(c => {
    let lc = categories.find(x => x.name === c.name);
    if (!lc) { lc = { id: uid(), name: c.name }; categories.push(lc); }
    gmap[c.id + '|cat'] = lc.id;
  });
  norm.groups.forEach(g => {
    const catId = g.cat ? gmap[g.cat + '|cat'] || '' : '';
    let lg = groups.find(x => x.name === g.name && x.cat === catId);
    if (!lg) { lg = { id: uid(), name: g.name, cat: catId }; groups.push(lg); }
    gmap[g.id + '|grp'] = lg.id;
  });
  norm.words.forEach(w => {
    const gid = w.groupId ? gmap[w.groupId + '|grp'] || '' : '';
    const key = (w.word || '').toLowerCase() + '|' + gid;
    if (!seen.has(key)) { seen.add(key); words.push({ id: uid(), word: w.word, trans: w.trans, phon: w.phon || '', groupId: gid }); }
  });
  saveWords(); saveGroups(); saveCategories();
}

async function ghPull(silent) {
  if (!ghConfigured() || ghBusy) return;
  ghBusy = true; setGhStatus('pulling');
  try {
    const remote = await ghFetchRemote();
    if (!remote) {
      // 仓库里还没有 words.json：把本地数据推上去建立它
      if (words.length) { await ghPush(); } else { setGhStatus('ok'); }
      return;
    }
    const norm = normalizeData(remote.data.words || [], remote.data.groups || [], remote.data.categories || []);
    const remoteSig = dataSignature(norm.words, norm.groups, norm.categories);
    if (remoteSig === dataSignature(words, groups, categories) || remoteSig === ghLastPushSig) {
      setGhStatus('ok'); return; // 与本地一致，无需处理
    }
    if (!words.length) {
      // 本地是空的：直接用远端
      words = norm.words; groups = norm.groups; categories = norm.categories;
      saveWords(); saveGroups(); saveCategories(); refreshAll();
      setGhStatus('ok');
      if (!silent) toast('已从 GitHub 加载 ' + words.length + ' 个单词', 'ok');
      return;
    }
    // 两边都有数据且不一致：让用户选择
    const choice = prompt(
      `GitHub 上有 ${norm.words.length} 个单词，本地有 ${words.length} 个。\n` +
      `GitHub 文件保存时间：${remote.data.savedAt ? new Date(remote.data.savedAt).toLocaleString() : '未知'}\n\n` +
      `输入 1：用 GitHub 版本覆盖本地\n` +
      `输入 2：保留本地（并把本地推送到 GitHub）\n` +
      `输入 3：合并两边（按词+分组去重）\n` +
      `直接回车：取消`, '3');
    if (choice === null) { setGhStatus('ok'); return; }
    if (choice.trim() === '1') {
      words = norm.words; groups = norm.groups; categories = norm.categories;
      saveWords(); saveGroups(); saveCategories();
    } else if (choice.trim() === '3') {
      ghMergeRemote(norm);
    } else if (choice.trim() === '2') {
      scheduleGhPush(0);
    }
    refreshAll();
    setGhStatus('ok');
  } catch (e) {
    setGhStatus('error', e.message);
    if (!silent) toast('GitHub 拉取失败：' + e.message, 'err');
  } finally { ghBusy = false; }
}

/* ---------- 推送 ---------- */
async function ghPush() {
  if (!ghConfigured() || ghBusy) return;
  if (!ghCfg.token) { setGhStatus(); return; } // 未填令牌：只读模式，改动仅保存在本机
  ghBusy = true; setGhStatus('pushing');
  try {
    const body = JSON.stringify({ version: 2, savedAt: new Date().toISOString(), categories, groups, words }, null, 2);
    ghLastPushSig = dataSignature(words, groups, categories);
    let sha = null;
    try {
      const res = await fetch(`${ghApiUrl()}?ref=${encodeURIComponent(ghBranch())}&t=${Date.now()}`, { headers: ghHeaders(false) });
      if (res.ok) sha = (await res.json()).sha;
    } catch (e) {}
    const payload = { message: `更新词库（${words.length} 个单词）`, content: b64EncodeUtf8(body), branch: ghBranch() };
    if (sha) payload.sha = sha;
    let res = await fetch(ghApiUrl(), { method: 'PUT', headers: ghHeaders(true), body: JSON.stringify(payload) });
    if ((res.status === 409 || res.status === 422) && sha) {
      // 远端刚被别的设备更新过：取最新 SHA 重试一次（后保存者覆盖）
      const meta = await fetch(`${ghApiUrl()}?ref=${encodeURIComponent(ghBranch())}&t=${Date.now()}`, { headers: ghHeaders(false) }).then(r => r.ok ? r.json() : null);
      if (meta && meta.sha) {
        payload.sha = meta.sha;
        res = await fetch(ghApiUrl(), { method: 'PUT', headers: ghHeaders(true), body: JSON.stringify(payload) });
      }
    }
    if (!res.ok) {
      let extra = '';
      try { const j = await res.json(); extra = j.message ? '（' + j.message + '）' : ''; } catch (e) {}
      const tip = res.status === 401 ? '令牌无效或过期' : res.status === 403 ? '拒绝访问（检查令牌是否有 Contents: Read and write 权限）' : 'HTTP ' + res.status;
      throw new Error(tip + extra);
    }
    setGhStatus('ok');
  } catch (e) {
    setGhStatus('error', e.message);
    toast('GitHub 推送失败：' + e.message, 'err');
  } finally { ghBusy = false; }
}

const scheduleGhPush = (delay) => {
  if (!ghConfigured() || !ghCfg.token) return; // 未填令牌不推送，避免报错
  clearTimeout(ghTimer);
  ghTimer = setTimeout(ghPush, delay === 0 ? 0 : 3000);
};

/* ---------- 设置界面 ---------- */
function syncGhUI() {
  $('#gh-owner').value = ghCfg.owner || '';
  $('#gh-repo').value = ghCfg.repo || '';
  $('#gh-branch').value = ghCfg.branch || 'main';
  $('#gh-token').value = ghCfg.token || '';
  setGhStatus();
}
function ghReadForm() {
  ghCfg.owner = $('#gh-owner').value.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\/$/, '');
  ghCfg.repo = $('#gh-repo').value.trim().replace(/\.git$/i, '');
  ghCfg.branch = $('#gh-branch').value.trim() || 'main';
  ghCfg.token = $('#gh-token').value.trim();
  saveJSON(GH_KEY, ghCfg);
}

$('#btn-gh-save').addEventListener('click', async () => {
  ghReadForm();
  if (!ghConfigured()) { ghMsg('请填写 GitHub 用户名和仓库名', 'err'); setGhStatus(); return; }
  ghMsg('已保存，正在尝试拉取远端词库…');
  setGhStatus();
  await ghPull(true);
  ghMsg(ghConfigured() ? `已连接 ${ghCfg.owner}/${ghCfg.repo}（分支 ${ghBranch()}）` : '');
});
$('#btn-gh-test').addEventListener('click', async () => {
  ghReadForm();
  if (!ghConfigured()) { ghMsg('请填写 GitHub 用户名和仓库名', 'err'); return; }
  ghMsg('测试中…');
  try {
    const remote = await ghFetchRemote();
    ghMsg(remote ? `连接成功 ✔ 仓库里已有 words.json（${(remote.data.words || []).length} 个单词）` : '连接成功 ✔ 仓库可访问，但还没有 words.json（首次同步时会自动创建）', 'ok');
  } catch (e) {
    ghMsg('连接失败：' + e.message, 'err');
  }
});
$('#btn-gh-sync').addEventListener('click', async () => {
  ghReadForm();
  if (!ghConfigured()) { ghMsg('请填写 GitHub 用户名和仓库名', 'err'); return; }
  ghMsg('同步中…');
  await ghPull(false);
  ghMsg('');
});
$('#btn-gh-off').addEventListener('click', () => {
  if (!confirm('断开 GitHub 同步？单词仍保存在本机浏览器中。')) return;
  ghCfg = { owner: '', repo: '', branch: 'main', token: '' };
  saveJSON(GH_KEY, ghCfg);
  syncGhUI();
  ghMsg('已断开');
});

function initGh() {
  ghAutoDetect();
  syncGhUI();
  if (ghConfigured()) ghPull(true);
}

/* ================================================================
 * 初始化
 * ================================================================ */
(function () {
  const norm = normalizeData(words, groups, categories);
  words = norm.words; groups = norm.groups; categories = norm.categories;
})();

renderGroupTree();
renderWordList();
renderStart();
syncSettingsUI();
updateSelBar();
initFs();
initGh();

document.addEventListener('keydown', e => {
  if (!$('#tab-practice').classList.contains('active')) return;
  if ($('#view-result').classList.contains('active') && e.key === 'Enter') { $('#btn-next').click(); }
});/* ================================================================
 * 暗黑模式切换逻辑
 * ================================================================ */
(function initTheme() {
  const savedTheme = localStorage.getItem('vw_theme');
  const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  
  // 如果保存过，用保存的；否则跟随系统
  const currentTheme = savedTheme || (prefersDark ? 'dark' : 'light');
  
  if (currentTheme === 'dark') {
    document.documentElement.setAttribute('data-theme', 'dark');
    $('#btn-theme-toggle').textContent = '☀️';
  }

  $('#btn-theme-toggle').addEventListener('click', () => {
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    if (isDark) {
      document.documentElement.removeAttribute('data-theme');
      localStorage.setItem('vw_theme', 'light');
      $('#btn-theme-toggle').textContent = '🌙';
    } else {
      document.documentElement.setAttribute('data-theme', 'dark');
      localStorage.setItem('vw_theme', 'dark');
      $('#btn-theme-toggle').textContent = '☀️';
    }
  });
})();