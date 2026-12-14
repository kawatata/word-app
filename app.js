'use strict';

/* ================================================================
 * 挖空记单词 —— 全部逻辑（含独立本地错题本 + 在线真人发音 + 默认小写）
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
const WRONG_BANK_KEY = 'vw_wrong_bank_v1'; // 独立本地错题本，不上传

let words = loadJSON(WORDS_KEY, []);
let groups = loadJSON(GROUPS_KEY, []);
let categories = loadJSON(CATEGORIES_KEY, []);
let wrongBank = loadJSON(WRONG_BANK_KEY, []); // [{id, word, phon, trans}]
let settings = Object.assign(
  { difficulty: 'none', autoRead: true, rate: 0.9, repeat: 1, voiceName: 'online', lenient: true },
  loadJSON(SETTINGS_KEY, {})
);
let selected = new Set();
let collapsedCats = new Set(loadJSON(COLLAPSED_KEY, []));
let dragGroupId = null;

const saveWords = () => { saveJSON(WORDS_KEY, words); scheduleGhPush(); };
const saveGroups = () => { saveJSON(GROUPS_KEY, groups); scheduleGhPush(); };
const saveCategories = () => { saveJSON(CATEGORIES_KEY, categories); scheduleGhPush(); };
const saveSettings = () => saveJSON(SETTINGS_KEY, settings);
const saveCollapsed = () => saveJSON(COLLAPSED_KEY, Array.from(collapsedCats));
const saveWrongBank = () => saveJSON(WRONG_BANK_KEY, wrongBank); // 绝不触发 GitHub 推送

function moveGroupToCat(gid, catId) {
  const g = getGroup(gid);
  if (!g || g.cat === catId) return;
  g.cat = catId; saveGroups(); refreshAll();
}

/* ---------- 错题本操作 ---------- */
function wrongKey(w) {
  return String(w.word || '').trim().toLowerCase() + '|' + String(w.trans || '').trim();
}
function addToWrongBank(w) {
  if (!w || !w.word) return;
  const key = wrongKey(w);
  if (wrongBank.some(x => wrongKey(x) === key)) return;
  wrongBank.push({ id: uid(), word: w.word, phon: w.phon || '', trans: w.trans || '' });
  saveWrongBank();
  renderWrongBankViews();
  renderStartGroupPicker();
  updateStartPool();
}
function removeFromWrongBank(id) {
  wrongBank = wrongBank.filter(x => x.id !== id);
  saveWrongBank();
  renderWrongBankViews();
  renderStartGroupPicker();
  updateStartPool();
}
function clearWrongBank() {
  if (!wrongBank.length) return;
  if (!confirm(`确定清空独立错题本中的全部 ${wrongBank.length} 个单词吗？（不影响主词库）`)) return;
  wrongBank = [];
  saveWrongBank();
  renderWrongBankViews();
  renderStartGroupPicker();
  updateStartPool();
  toast('已清空错题本', 'ok');
}
function renderWrongBankViews() {
  const renderInto = (boxSel, countSel) => {
    const box = $(boxSel); const countEl = $(countSel);
    if (countEl) countEl.textContent = wrongBank.length;
    if (!box) return;
    if (!wrongBank.length) {
      box.innerHTML = '<div class="empty-tip">暂无错题。练习时点「不会，看答案」或「跳过」会自动收录到这里。</div>';
      return;
    }
    box.innerHTML = '';
    wrongBank.forEach(w => {
      const row = document.createElement('div'); row.className = 'word-row';
      const wd = document.createElement('span'); wd.className = 'w'; wd.textContent = w.word;
      const tr = document.createElement('span'); tr.className = 't'; tr.textContent = w.trans;
      const ops = document.createElement('span'); ops.className = 'ops';
      const sp = document.createElement('button'); sp.className = 'icon-btn'; sp.textContent = '🔊'; sp.title = '朗读'; sp.addEventListener('click', () => speak(w.word));
      const del = document.createElement('button'); del.className = 'icon-btn'; del.textContent = '🗑️'; del.title = '移出错题本'; del.addEventListener('click', () => {
        if (confirm(`把「${w.word}」移出错题本？`)) removeFromWrongBank(w.id);
      });
      ops.append(sp, del);
      row.append(wd, tr, ops);
      box.appendChild(row);
    });
  };
  renderInto('#wrong-bank-list-lib', '#wrong-bank-count-lib');
  renderInto('#wrong-bank-list-pr', '#wrong-bank-count-pr');
}

/* ---------- 积分与宠物（仅本机保存，不参与 GitHub 同步） ---------- */
const PET_KEY = 'vw_pet_v1';
const PET_DEFS = [
  { id: 'cat', name: '小黑猫', emoji: '🐈‍⬛', price: 80, favorite: 'fish', desc: '安静又黏人，喜欢趴在旁边看你背单词。' },
  { id: 'rabbit', name: '小白兔', emoji: '🐰', price: 100, favorite: 'cake', desc: '蹦蹦跳跳，你答对时它会开心地竖起耳朵。' },
  { id: 'dog', name: '小柴犬', emoji: '🐶', price: 120, favorite: 'catfood', desc: '热情忠诚，最喜欢陪你完成一整轮练习。' },
  { id: 'panda', name: '胖达', emoji: '🐼', price: 200, favorite: 'cake', desc: '慢悠悠的学霸，适合长期陪伴和复习。' }
];
const PET_FOODS = [
  { id: 'fish', name: '小鱼干', emoji: '🐟', price: 10, fullness: 25, mood: 8, desc: '香脆可口，饱食度 +25，心情 +8。' },
  { id: 'catfood', name: '营养猫粮', emoji: '🥣', price: 15, fullness: 35, mood: 10, desc: '营养均衡，饱食度 +35，心情 +10。' },
  { id: 'cake', name: '草莓蛋糕', emoji: '🍰', price: 30, fullness: 20, mood: 25, desc: '甜甜的奖励，饱食度 +20，心情 +25。' }
];

/* 内置 16×16 像素宠物：无需外部图片，离线也能显示 */
const PET_PIXEL_ART = {
  cat: [
    '................',
    '..KK......KK....',
    '..KPK....KPK....',
    '..KKKKKKKKKK....',
    '.KKKKKKKKKKKK...',
    '.KKYKKKKKKYKK...',
    '.KKKKKWWKKKKK...',
    '.KKKKWWWWKKKK...',
    '..KKKWWWWKKKKK..',
    '..KKKKKKKKKK....',
    '.KKKKKWWKKKKK...',
    '.KKKKKWWKKKKK...',
    '..KKKKWWKKKK....',
    '..KKKKK..KKKK...',
    '...KKK....KKK...',
    '................'
  ],
  rabbit: [
    '...WW......WW...',
    '...WP......PW...',
    '...WW......WW...',
    '...WW......WW...',
    '..WWWWWWWWWWWW..',
    '.WWWWWWWWWWWWWW.',
    '.WWYWWWWWWYWWW..',
    '.WWWWWWWWWWWWW..',
    '..WWWPPWWPPWWW..',
    '..WWWWWWWWWWWW..',
    '.WWWWWWWWWWWWWW.',
    '.WWWWWNNWWWWWW..',
    '..WWWWNNWWWW....',
    '..WWWW..WWWW....',
    '...WWW..WWW.....',
    '................'
  ],
  dog: [
    '................',
    '.BB..........BB.',
    '.BBB........BBB.',
    '.BBBBBBBBBBBBBB.',
    '.BBYBBBBBBYBBB..',
    '.BBBBBBBBBBBBB..',
    '.BBBWWWWWWBBB...',
    '..BBWWNNWWBB....',
    '..BBBBBBBBBB....',
    '.BBBBBBBBBBBB...',
    '.BBBBWWWWBBBB...',
    '.BBBBWWWWBBBB...',
    '..BBBWWWWBBB....',
    '..BBBB..BBBB....',
    '...BB....BB.....',
    '................'
  ],
  panda: [
    '..KK........KK..',
    '.KKKK......KKKK.',
    '.KKKKKKKKKKKKKK.',
    '.KKKKKKKKKKKKKK.',
    '.KKWWKKKKKKWWKK.',
    '.KWWWKKKKKKWWWK.',
    '.KWWYKKKKKKYWWK.',
    '.KKWWKKKKKKWWKK.',
    '..KKKKKWWKKKK...',
    '..KKKKWWWWKKK...',
    '.KKKKKWWWWKKKK..',
    '.KKKKKWWWWKKKK..',
    '..KKKKWWWWKKK...',
    '..KKKKK..KKKK...',
    '...KKK....KKK...',
    '................'
  ]
};
const PET_PIXEL_COLORS = {
  K: '#20242e',
  W: '#f8fafc',
  P: '#f9a8d4',
  Y: '#fde047',
  B: '#d97706',
  N: '#fb7185'
};
function petArtHTML(id) {
  const rows = PET_PIXEL_ART[id] || PET_PIXEL_ART.cat;
  let rects = '';
  rows.forEach((row, y) => {
    Array.from(row).forEach((ch, x) => {
      const fill = PET_PIXEL_COLORS[ch];
      if (fill) rects += `<rect x="${x}" y="${y}" width="1" height="1" fill="${fill}"/>`;
    });
  });
  return `<svg class="pet-pixel" viewBox="0 0 16 16" shape-rendering="crispEdges" aria-hidden="true">${rects}</svg>`;
}
const PET_FULLNESS_DECAY_PER_HOUR = 4;
const PET_MOOD_DECAY_PER_HOUR = 2;
const PET_HUNGRY_MOOD_EXTRA = 3;
const PET_PET_GAIN = 3;
const PET_PET_COOLDOWN = 5000;
const PET_FEED_COOLDOWN = 800;
const PET_RECORD_LIMIT = 50;

let petState = Object.assign({
  points: 0,
  totalEarned: 0,
  level: 1,
  owned: {},
  ownedAt: {},
  active: null,
  happiness: {},
  fullness: {},
  inventory: {},
  records: [],
  selectedFood: 'fish',
  floatCollapsed: false,
  pendingLevelUp: false,
  lastTick: Date.now(),
  lastPet: 0,
  lastFeed: 0
}, loadJSON(PET_KEY, {}));

petState.owned = petState.owned || {};
petState.ownedAt = petState.ownedAt || {};
petState.happiness = petState.happiness || {};
petState.fullness = petState.fullness || {};
petState.inventory = petState.inventory || {};
petState.records = Array.isArray(petState.records) ? petState.records : [];
petState.level = Number(petState.level) || petLevel();
if (!PET_FOODS.some(f => f.id === petState.selectedFood)) petState.selectedFood = PET_FOODS[0].id;

function savePet() { saveJSON(PET_KEY, petState); }
function getPetDef(id) { return PET_DEFS.find(p => p.id === id) || null; }
function getFoodDef(id) { return PET_FOODS.find(f => f.id === id) || null; }
function petLevel() { return Math.floor((petState.totalEarned || 0) / 100) + 1; }
function petMoodText(fullness, happiness) {
  if (fullness < 20) return '肚子饿扁啦，快去背包喂它';
  if (happiness >= 80) return '开心得想蹭蹭你';
  if (happiness >= 55) return '心情不错，继续加油';
  if (happiness >= 30) return '有点想你，快来陪陪它';
  return '有点难过，摸摸它或喂点食物吧';
}
function addPetRecord(type, text) {
  petState.records.unshift({ id: uid(), time: Date.now(), type, text });
  petState.records = petState.records.slice(0, PET_RECORD_LIMIT);
  savePet();
}
function decayPetStats() {
  const now = Date.now();
  const hours = Math.max(0, (now - (petState.lastTick || now)) / 3600000);
  if (hours < 1) return;
  const steps = Math.floor(hours);
  Object.keys(petState.owned || {}).forEach(id => {
    const fullness = Math.max(0, Number(petState.fullness[id] ?? 80) - PET_FULLNESS_DECAY_PER_HOUR * steps);
    let moodLoss = PET_MOOD_DECAY_PER_HOUR * steps;
    if (fullness < 20) moodLoss += PET_HUNGRY_MOOD_EXTRA * steps;
    petState.fullness[id] = fullness;
    petState.happiness[id] = Math.max(0, Number(petState.happiness[id] ?? 80) - moodLoss);
  });
  petState.lastTick = now;
  savePet();
}
function addPoints(amount) {
  amount = Math.max(0, Math.round(Number(amount) || 0));
  if (!amount) return;
  const oldLevel = petLevel();
  petState.points += amount;
  petState.totalEarned += amount;
  const newLevel = petLevel();
  petState.level = newLevel;
  if (newLevel > oldLevel) {
    petState.pendingLevelUp = true;
    addPetRecord('level', `宠物升到 Lv.${newLevel}，继续答题赚积分吧！`);
    if ($('#tab-pet')?.classList.contains('active')) playPetLevelUp();
  }
  savePet();
  updatePetHud();
  spawnCoinFloat(amount);
}
function updatePetHud() {
  const top = $('#pet-points-top');
  const points = $('#pet-points');
  const total = $('#pet-total-earned');
  const level = $('#pet-level');
  const topEmoji = $('#pet-top-emoji');
  const floatEmoji = $('#pet-float-emoji');
  const activeDef = getPetDef(petState.active);
  if (top) top.textContent = petState.points;
  if (points) points.textContent = petState.points;
  if (total) total.textContent = petState.totalEarned;
  if (level) level.textContent = petLevel();
  if (topEmoji) topEmoji.innerHTML = activeDef ? petArtHTML(activeDef.id) : '⭐';
  if (floatEmoji) floatEmoji.innerHTML = activeDef ? petArtHTML(activeDef.id) : '🐾';
}
function spawnCoinFloat(amount) {
  const chip = $('#pet-points-chip');
  if (!chip) return;
  const coin = document.createElement('span');
  coin.className = 'coin-float';
  coin.textContent = `+${amount}`;
  chip.appendChild(coin);
  setTimeout(() => coin.remove(), 1100);
}
function spawnPetEmoji(emoji) {
  const box = $('#pet-hearts');
  if (!box) return;
  const el = document.createElement('span');
  el.className = 'pet-float-emoji';
  el.textContent = emoji;
  el.style.left = `${38 + Math.random() * 24}%`;
  box.appendChild(el);
  setTimeout(() => el.remove(), 1200);
}
function spawnPetHearts() {
  const box = $('#pet-hearts');
  if (!box) return;
  for (let i = 0; i < 4; i++) {
    const heart = document.createElement('span');
    heart.className = 'pet-heart';
    heart.textContent = i % 2 ? '💖' : '❤️';
    heart.style.left = `${35 + Math.random() * 30}%`;
    heart.style.animationDelay = `${i * 0.08}s`;
    box.appendChild(heart);
    setTimeout(() => heart.remove(), 1300);
  }
}
function playPetAnimation(kind) {
  const emoji = $('#pet-emoji');
  if (!emoji) return;
  emoji.classList.remove('happy', 'eat', 'level-up');
  void emoji.offsetWidth;
  emoji.classList.add(kind);
  clearTimeout(playPetAnimation._timer);
  playPetAnimation._timer = setTimeout(() => emoji.classList.remove('happy', 'eat', 'level-up'), 1000);
}
function playPetHappy() {
  playPetAnimation('happy');
  spawnPetHearts();
}
function playPetEat(foodEmoji) {
  playPetAnimation('eat');
  if (foodEmoji) spawnPetEmoji(foodEmoji);
}
function playPetLevelUp() {
  playPetAnimation('level-up');
  spawnPetEmoji('⭐');
  setTimeout(() => spawnPetEmoji('✨'), 180);
}
function spawnPetHearts() {
  const box = $('#pet-hearts');
  if (!box) return;
  for (let i = 0; i < 4; i++) {
    const heart = document.createElement('span');
    heart.className = 'pet-heart';
    heart.textContent = i % 2 ? '💖' : '❤️';
    heart.style.left = `${35 + Math.random() * 30}%`;
    heart.style.animationDelay = `${i * 0.08}s`;
    box.appendChild(heart);
    setTimeout(() => heart.remove(), 1300);
  }
}
function playPetHappy() {
  const emoji = $('#pet-emoji');
  if (!emoji) return;
  emoji.classList.remove('happy');
  void emoji.offsetWidth;
  emoji.classList.add('happy');
  spawnPetHearts();
}
function renderPetStage() {
  const def = getPetDef(petState.active);
  const emoji = $('#pet-emoji');
  const name = $('#pet-name');
  const mood = $('#pet-mood');
  const happyBar = $('#pet-happiness-bar');
  const happyText = $('#pet-happiness-text');
  const fullBar = $('#pet-fullness-bar');
  const fullText = $('#pet-fullness-text');
  const feedBtn = $('#btn-feed');
  const petBtn = $('#btn-pet');

  if (!def) {
    if (emoji) emoji.textContent = '❓';
    if (name) name.textContent = '还没有宠物';
    if (mood) mood.textContent = '去下面的宠物商店兑换一只吧';
    if (happyBar) happyBar.style.width = '0%';
    if (happyText) happyText.textContent = '--';
    if (fullBar) fullBar.style.width = '0%';
    if (fullText) fullText.textContent = '--';
    if (feedBtn) feedBtn.disabled = true;
    if (petBtn) petBtn.disabled = true;
    renderPetBackpack();
    return;
  }

  const happy = Math.max(0, Math.min(100, Number(petState.happiness[def.id] ?? 80)));
  const fullness = Math.max(0, Math.min(100, Number(petState.fullness[def.id] ?? 80)));
  const selectedFood = getFoodDef(petState.selectedFood) || PET_FOODS[0];
  const selectedCount = Number(petState.inventory[selectedFood.id] || 0);

  if (emoji) emoji.innerHTML = petArtHTML(def.id);
  if (name) name.textContent = `${def.name} · Lv.${petLevel()}`;
  if (mood) mood.textContent = petMoodText(fullness, happy);
  if (happyBar) happyBar.style.width = `${happy}%`;
  if (happyText) happyText.textContent = `${happy}/100`;
  if (fullBar) fullBar.style.width = `${fullness}%`;
  if (fullText) fullText.textContent = `${fullness}/100`;
  if (feedBtn) {
    feedBtn.disabled = selectedCount <= 0;
    feedBtn.textContent = selectedCount > 0
      ? `🍖 喂${selectedFood.name}（剩 ${selectedCount}）`
      : '🍖 背包没有食物';
  }
  if (petBtn) petBtn.disabled = false;
  renderPetBackpack();
}
function renderPetBackpack() {
  const box = $('#pet-backpack');
  if (!box) return;
  box.innerHTML = '';
  PET_FOODS.forEach(food => {
    const count = Number(petState.inventory[food.id] || 0);
    const item = document.createElement('div');
    item.className = 'backpack-item' + (petState.selectedFood === food.id ? ' selected' : '') + (count ? '' : ' empty');

    const icon = document.createElement('span');
    icon.className = 'backpack-icon';
    icon.textContent = food.emoji;

    const info = document.createElement('div');
    info.className = 'backpack-info';
    const title = document.createElement('b');
    title.textContent = food.name;
    const desc = document.createElement('small');
    desc.textContent = `×${count} · 饱食+${food.fullness} 心情+${food.mood}`;
    info.append(title, desc);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn small primary';
    btn.textContent = count ? '喂食' : '去购买';
    if (count) {
      btn.dataset.foodFeed = food.id;
    } else {
      btn.addEventListener('click', () => {
        $('#food-shop')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        toast('先在食物商店购买这个食物吧');
      });
    }

    item.append(icon, info, btn);
    box.appendChild(item);
  });
}
function renderPetShop() {
  const shop = $('#pet-shop');
  if (!shop) return;
  shop.innerHTML = '';
  PET_DEFS.forEach(def => {
    const owned = !!petState.owned[def.id];
    const active = petState.active === def.id;
    const affordable = petState.points >= def.price;
    const favorite = getFoodDef(def.favorite);

    const card = document.createElement('div');
    card.className = 'pet-card' + (active ? ' active' : '');

    const icon = document.createElement('div');
    icon.className = 'pet-card-emoji';
    icon.innerHTML = petArtHTML(def.id);

    const title = document.createElement('h3');
    title.textContent = def.name;

    const desc = document.createElement('p');
    desc.className = 'pet-card-desc';
    desc.textContent = def.desc;

    const meta = document.createElement('div');
    meta.className = 'pet-card-meta';
    const price = document.createElement('span');
    price.textContent = `兑换：${def.price} 积分`;
    const fav = document.createElement('span');
    fav.textContent = `最爱：${favorite ? favorite.emoji + favorite.name : '食物'}`;
    meta.append(price, fav);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn ' + (active ? '' : 'primary');
    if (active) {
      btn.textContent = '✅ 陪伴中';
      btn.disabled = true;
    } else if (owned) {
      btn.textContent = '选择陪伴';
      btn.dataset.petAction = 'select';
      btn.dataset.petId = def.id;
    } else if (affordable) {
      btn.textContent = `兑换（${def.price} 积分）`;
      btn.dataset.petAction = 'buy';
      btn.dataset.petId = def.id;
    } else {
      btn.textContent = `还差 ${def.price - petState.points} 积分`;
      btn.disabled = true;
    }

    card.append(icon, title, desc, meta, btn);
    shop.appendChild(card);
  });
}
function renderFoodShop() {
  const shop = $('#food-shop');
  if (!shop) return;
  shop.innerHTML = '';
  PET_FOODS.forEach(food => {
    const count = Number(petState.inventory[food.id] || 0);
    const affordable = petState.points >= food.price;
    const card = document.createElement('div');
    card.className = 'food-card';

    const icon = document.createElement('div');
    icon.className = 'food-icon';
    icon.textContent = food.emoji;

    const title = document.createElement('h3');
    title.textContent = food.name;

    const desc = document.createElement('p');
    desc.className = 'food-desc';
    desc.textContent = food.desc;

    const meta = document.createElement('div');
    meta.className = 'food-meta';
    const price = document.createElement('span');
    price.textContent = `${food.price} 积分`;
    const bag = document.createElement('span');
    bag.textContent = `背包 ×${count}`;
    meta.append(price, bag);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn primary';
    btn.textContent = affordable ? '购买一个' : `还差 ${food.price - petState.points} 积分`;
    btn.disabled = !affordable;
    btn.dataset.foodBuy = food.id;

    card.append(icon, title, desc, meta, btn);
    shop.appendChild(card);
  });
}
function renderPetRecords() {
  const box = $('#pet-records');
  if (!box) return;
  if (!petState.records.length) {
    box.innerHTML = '<div class="empty-tip">还没有成长记录。兑换宠物、购买食物、喂食或升级后会显示在这里。</div>';
    return;
  }
  box.innerHTML = '';
  const icons = { buy: '🎁', food: '🍱', feed: '🍖', level: '⭐', complete: '🎉', pet: '💗' };
  petState.records.forEach(r => {
    const row = document.createElement('div');
    row.className = 'record-row';
    const icon = document.createElement('span');
    icon.className = 'record-icon';
    icon.textContent = icons[r.type] || '📌';
    const text = document.createElement('span');
    text.className = 'record-text';
    text.textContent = r.text;
    const time = document.createElement('time');
    time.className = 'record-time';
    time.textContent = new Date(r.time).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
    row.append(icon, text, time);
    box.appendChild(row);
  });
}
function renderPetCodex() {
  const box = $('#pet-codex');
  if (!box) return;
  box.innerHTML = '';
  PET_DEFS.forEach(def => {
    const owned = !!petState.owned[def.id];
    const active = petState.active === def.id;
    const card = document.createElement('div');
    card.className = 'codex-card' + (owned ? ' owned' : ' locked') + (active ? ' active' : '');

    const emoji = document.createElement('div');
    emoji.className = 'codex-emoji';
    emoji.innerHTML = owned ? petArtHTML(def.id) : '❔';

    const name = document.createElement('b');
    name.textContent = owned ? def.name : '未解锁';

    const status = document.createElement('small');
    status.textContent = active ? '陪伴中' : owned ? '已拥有' : `${def.price} 积分兑换`;

    card.append(emoji, name, status);
    box.appendChild(card);
  });
}
function renderPetFloat() {
  const float = $('#pet-float');
  const emoji = $('#pet-float-emoji');
  const collapseBtn = $('#pet-float-collapse');
  const def = getPetDef(petState.active);
  if (!float) return;
  if (emoji) emoji.innerHTML = def ? petArtHTML(def.id) : '🐾';
  float.classList.toggle('collapsed', !!petState.floatCollapsed);
  if (collapseBtn) collapseBtn.textContent = petState.floatCollapsed ? '+' : '−';
  updatePetFloatVisibility();
}
function updatePetFloatVisibility() {
  const float = $('#pet-float');
  if (!float) return;
  const activeTab = document.querySelector('.tab.active')?.dataset.tab;
  const practiceStart = $('#view-start')?.classList.contains('active');
  const show = activeTab === 'library' || activeTab === 'settings' || (activeTab === 'practice' && practiceStart);
  float.hidden = !show;
}
function celebrateEndPet() {
  const box = $('#end-pet-celebrate');
  if (!box) return;
  const def = getPetDef(petState.active);
  if (!def || !session) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  $('#end-pet-emoji').innerHTML = petArtHTML(def.id);
  $('#end-pet-title').textContent = `${def.name}为你庆祝！`;
  const perfectAll = session.correct === session.totalOriginal;
  $('#end-pet-text').textContent = perfectAll
    ? '全部一次答对，太厉害啦！快去宠物乐园看看它吧。'
    : `本轮一次答对 ${session.correct} 个，继续练习会更棒！`;
  const emoji = $('#end-pet-emoji');
  emoji.classList.remove('celebrate');
  void emoji.offsetWidth;
  emoji.classList.add('celebrate');
}
function renderPet() {
  decayPetStats();
  updatePetHud();
  renderPetStage();
  renderPetShop();
  renderFoodShop();
  renderPetRecords();
  renderPetCodex();
  renderPetFloat();
  if (petState.pendingLevelUp && $('#tab-pet')?.classList.contains('active')) {
    petState.pendingLevelUp = false;
    savePet();
    setTimeout(playPetLevelUp, 120);
  }
}
function buyPet(id) {
  const def = getPetDef(id);
  if (!def || petState.owned[id]) return;
  if (petState.points < def.price) {
    toast('积分还不够，继续答题赚积分吧', 'bad');
    return;
  }
  petState.points -= def.price;
  petState.owned[id] = true;
  petState.ownedAt[id] = Date.now();
  petState.active = id;
  petState.happiness[id] = 80;
  petState.fullness[id] = 80;
  addPetRecord('buy', `成功兑换「${def.name}」，它开始陪伴你啦。`);
  savePet();
  renderPet();
  playPetHappy();
  toast(`成功兑换「${def.name}」！`, 'ok');
}
function selectPet(id) {
  if (!petState.owned[id]) return;
  petState.active = id;
  savePet();
  renderPet();
  playPetHappy();
}
function buyFood(id) {
  const food = getFoodDef(id);
  if (!food) return;
  if (petState.points < food.price) {
    toast('积分不足，先去答题赚积分吧', 'bad');
    return;
  }
  petState.points -= food.price;
  petState.inventory[id] = Number(petState.inventory[id] || 0) + 1;
  petState.selectedFood = id;
  addPetRecord('food', `购买了 1 个${food.name}，已放入背包。`);
  savePet();
  renderPet();
  toast(`已购买${food.name}`, 'ok');
}
function feedActivePet(foodId) {
  const def = getPetDef(petState.active);
  if (!def) { toast('请先兑换一只宠物', 'bad'); return; }
  const now = Date.now();
  if (now - (petState.lastFeed || 0) < PET_FEED_COOLDOWN) return;

  let food = foodId ? getFoodDef(foodId) : getFoodDef(petState.selectedFood);
  if (!food || Number(petState.inventory[food.id] || 0) <= 0) {
    food = PET_FOODS.find(f => Number(petState.inventory[f.id] || 0) > 0);
  }
  if (!food) {
    toast('背包里没有食物，先去食物商店购买吧', 'bad');
    $('#food-shop')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }

  petState.selectedFood = food.id;
  petState.inventory[food.id] = Math.max(0, Number(petState.inventory[food.id] || 0) - 1);
  const favoriteBonus = def.favorite === food.id ? 5 : 0;
  petState.fullness[def.id] = Math.min(100, Number(petState.fullness[def.id] ?? 80) + food.fullness);
  petState.happiness[def.id] = Math.min(100, Number(petState.happiness[def.id] ?? 80) + food.mood + favoriteBonus);
  petState.lastFeed = now;
  addPetRecord('feed', `喂了${food.name}，饱食度 +${food.fullness}，心情 +${food.mood + favoriteBonus}。`);
  savePet();
  updatePetHud();
  renderPetStage();
  renderFoodShop();
  playPetEat(food.emoji);
  toast(`${def.name}吃掉了${food.name}${favoriteBonus ? '，这是它的最爱！' : '，看起来很满足！'}`, 'ok');
}
function petActivePet() {
  const def = getPetDef(petState.active);
  if (!def) { toast('请先兑换一只宠物', 'bad'); return; }
  const now = Date.now();
  if (now - (petState.lastPet || 0) < PET_PET_COOLDOWN) {
    toast('它正在享受抚摸，稍等一下哦');
    return;
  }
  petState.lastPet = now;
  petState.happiness[def.id] = Math.min(100, Number(petState.happiness[def.id] ?? 80) + PET_PET_GAIN);
  savePet();
  renderPetStage();
  playPetHappy();
}

$('#pet-shop')?.addEventListener('click', e => {
  const btn = e.target.closest('button[data-pet-action]');
  if (!btn) return;
  const id = btn.dataset.petId;
  if (btn.dataset.petAction === 'buy') buyPet(id);
  if (btn.dataset.petAction === 'select') selectPet(id);
});
$('#food-shop')?.addEventListener('click', e => {
  const btn = e.target.closest('button[data-food-buy]');
  if (btn) buyFood(btn.dataset.foodBuy);
});
$('#pet-backpack')?.addEventListener('click', e => {
  const btn = e.target.closest('button[data-food-feed]');
  if (btn) feedActivePet(btn.dataset.foodFeed);
});
$('#btn-feed')?.addEventListener('click', () => feedActivePet());
$('#btn-pet')?.addEventListener('click', petActivePet);
$('#pet-points-chip')?.addEventListener('click', () => {
  document.querySelector('[data-tab="pet"]')?.click();
});
$('#pet-float-main')?.addEventListener('click', () => {
  document.querySelector('[data-tab="pet"]')?.click();
});
$('#pet-float-collapse')?.addEventListener('click', e => {
  e.stopPropagation();
  petState.floatCollapsed = !petState.floatCollapsed;
  savePet();
  renderPetFloat();
});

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
 * 朗读（在线真人 MP3）
 * ================================================================ */
let voices = [];
let audioPlayer = null;
let audioTimer = null;

function refreshVoices() { fillVoiceSelect(); }
if ('speechSynthesis' in window) {
  speechSynthesis.onvoiceschanged = refreshVoices;
}
function fillVoiceSelect() {
  const sel = $('#set-voice');
  if (!sel) return;
  sel.innerHTML = '';
  const o = document.createElement('option');
  o.value = 'online';
  o.textContent = '在线真人发音（有道美音）';
  sel.appendChild(o);
  sel.value = 'online';
}

function speak(text) {
  const clean = String(text).replace(/[*＊]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean) return;

  if (audioPlayer) {
    try { audioPlayer.pause(); } catch (e) {}
    audioPlayer = null;
  }
  clearTimeout(audioTimer);

  const url = 'https://dict.youdao.com/dictvoice?audio=' + encodeURIComponent(clean) + '&type=2';

  const times = Math.max(1, Number(settings.repeat) || 1);
  let i = 0;
  const run = () => {
    audioPlayer = new Audio(url);
    audioPlayer.playbackRate = settings.rate || 1.0;
    audioPlayer.volume = 1.0;
    audioPlayer.play().catch(err => {
      console.warn('音频播放失败:', err);
      if (err && err.name === 'NotAllowedError') toast('请先点击一下屏幕，然后再试听', 'err');
    });
    i++;
    if (i < times && audioPlayer) {
      audioPlayer.onended = () => {
        audioTimer = setTimeout(run, 250);
      };
    }
  };
  run();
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
    if (name === 'pet') renderPet();
    updatePetFloatVisibility();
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

const badgeColors = ['#e0e7ff','#fce7f3','#d1fae5','#fef3c7','#e0f2fe','#f3e8ff'];
const badgeTextColors = ['#4f46e5','#db2777','#059669','#d97706','#0284c7','#9333ea'];
function applyBadgeColor(el, catName) {
  if (!catName) return;
  let hash = 0;
  for (let i = 0; i < catName.length; i++) hash = catName.charCodeAt(i) + ((hash << 5) - hash);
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

function filterByGroupSelection(list, sel) {
  if (!sel || !sel.size) return list;
  const gids = new Set();
  let includeNone = false;
  sel.forEach(v => {
    if (v === '__none__') { includeNone = true; return; }
    if (v.indexOf('grp:') === 0) gids.add(v.slice(4));
    else if (v.indexOf('cat:') === 0) {
      const catId = v.slice(4);
      groups.filter(g => g.cat === catId).forEach(g => gids.add(g.id));
    }
  });
  return list.filter(w => (w.groupId && gids.has(w.groupId)) || (!w.groupId && includeNone));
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
  fillSelTarget();
  renderStartGroupPicker();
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

/* ---------- 练习分组多选（含独立错题本虚拟分组） ---------- */
let startGroupSel = new Set();

function renderStartGroupPicker() {
  const box = $('#start-group-picker');
  if (!box) return;
  box.innerHTML = '';
  const byName = (a, b) => a.name.localeCompare(b.name, 'zh');
  const makeChip = (value, label, count) => {
    const chip = document.createElement('label');
    chip.className = 'gp-chip' + (startGroupSel.has(value) ? ' active' : '');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = startGroupSel.has(value);
    cb.addEventListener('change', () => {
      if (cb.checked) startGroupSel.add(value); else startGroupSel.delete(value);
      chip.classList.toggle('active', cb.checked);
      updateStartPool();
    });
    const span = document.createElement('span');
    span.textContent = label + (count !== undefined ? '（' + count + '）' : '');
    chip.append(cb, span);
    return chip;
  };

  // 1. 置顶虚拟分组：独立错题本
  const wbWrap = document.createElement('div');
  wbWrap.className = 'gp-cat';
  const wbTitle = document.createElement('div');
  wbTitle.className = 'gp-cat-title';
  wbTitle.textContent = '独立本地错题本';
  wbWrap.appendChild(wbTitle);
  const wbRow = document.createElement('div');
  wbRow.className = 'gp-cat-head';
  wbRow.appendChild(makeChip('wrongbank', '🔥 错题本', wrongBank.length));
  wbWrap.appendChild(wbRow);
  box.appendChild(wbWrap);

  // 2. 未分组
  const noneCount = words.filter(w => !w.groupId).length;
  if (noneCount || !categories.length) {
    box.appendChild(makeChip('__none__', '未分组', noneCount));
  }

  // 3. 分类与分组
  categories.forEach(c => {
    const gs = groups.filter(g => g.cat === c.id).sort(byName);
    if (!gs.length) return;
    const group = document.createElement('div');
    group.className = 'gp-cat';
    const title = document.createElement('div');
    title.className = 'gp-cat-title';
    title.textContent = c.name;
    group.appendChild(title);

    const gids = new Set(gs.map(g => g.id));
    const catCount = words.filter(w => gids.has(w.groupId)).length;
    const catRow = document.createElement('div');
    catRow.className = 'gp-cat-head';
    catRow.appendChild(makeChip('cat:' + c.id, '全选本类', catCount));
    group.appendChild(catRow);

    const list = document.createElement('div');
    list.className = 'gp-list';
    gs.forEach(g => {
      const cnt = words.filter(w => w.groupId === g.id).length;
      list.appendChild(makeChip('grp:' + g.id, g.name, cnt));
    });
    group.appendChild(list);
    box.appendChild(group);
  });

  const orphan = groups.filter(g => !g.cat || !getCategory(g.cat)).sort(byName);
  if (orphan.length) {
    const group = document.createElement('div');
    group.className = 'gp-cat';
    const title = document.createElement('div');
    title.className = 'gp-cat-title';
    title.textContent = '未分类分组';
    group.appendChild(title);
    const list = document.createElement('div');
    list.className = 'gp-list';
    orphan.forEach(g => {
      const cnt = words.filter(w => w.groupId === g.id).length;
      list.appendChild(makeChip('grp:' + g.id, g.name, cnt));
    });
    group.appendChild(list);
    box.appendChild(group);
  }
}

function currentStartPool() {
  if (startGroupSel.size === 0) return [];
  const fromMain = filterByGroupSelection(words, startGroupSel);
  if (!startGroupSel.has('wrongbank')) return fromMain;

  const merged = [];
  const seen = new Set();
  const pushUnique = (w) => {
    const key = wrongKey(w);
    if (seen.has(key)) return;
    seen.add(key);
    merged.push(w);
  };
  fromMain.forEach(pushUnique);
  wrongBank.forEach(pushUnique);
  return merged;
}

function updateStartPool() {
  const pool = currentStartPool();
  const el = $('#start-count');
  if (el) el.textContent = pool.length;

  const btn = $('#btn-start');
  if (btn) btn.disabled = pool.length === 0;

  const empty = $('#start-empty');
  if (empty) {
    empty.hidden = pool.length > 0;
    if (startGroupSel.size === 0) {
      empty.textContent = '当前没有勾选任何分组，请在上面勾选后才能开始练习。';
    } else {
      empty.textContent = words.length ? '所选分组下没有单词，换一组试试。' : '词库是空的，请先到「单词库」导入单词。';
    }
  }

  const hintEl = $('#start-hint');
  if (hintEl) {
    if (startGroupSel.size === 0) {
      hintEl.textContent = '未选择分组';
    } else {
      hintEl.textContent = `已选择 ${startGroupSel.size} 个分组/来源`;
    }
  }
}

document.addEventListener('click', e => {
  if (e.target && e.target.id === 'btn-start-group-all') {
    startGroupSel.clear();
    if (wrongBank.length) startGroupSel.add('wrongbank');
    if (words.some(w => !w.groupId)) startGroupSel.add('__none__');
    categories.forEach(c => {
      if (groups.some(g => g.cat === c.id)) startGroupSel.add('cat:' + c.id);
    });
    groups.filter(g => !g.cat || !getCategory(g.cat)).forEach(g => startGroupSel.add('grp:' + g.id));
    renderStartGroupPicker();
    updateStartPool();
  }
  if (e.target && e.target.id === 'btn-start-group-none') {
    startGroupSel.clear();
    renderStartGroupPicker();
    updateStartPool();
  }
});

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
function refreshAll() { pruneSelection(); renderGroupTree(); renderWordList(); renderStart(); updateSelBar(); renderWrongBankViews(); }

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
  updatePetFloatVisibility();
}

function renderStart() {
  renderGroupSelects();
  renderWrongBankViews();
  updateStartPool();
  const sd = $('#start-difficulty');
  if (sd) sd.value = settings.difficulty;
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
  session = {
    queue, index: 0,
    correct: 0,
    wrong: 0,
    wrongWords: [],
    current: null,
    groupLabel: opts.label || '',
    totalOriginal: queue.length,
    loop: !!opts.loop,
    difficulty: opts.difficulty || settings.difficulty,
    shuffle: opts.shuffle !== false,
    bonusAwarded: false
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
  void card.offsetWidth;

  const area = $('#blank-area'); area.innerHTML = '';
  const isPhrase = /\s/.test(w.word);
  const diff = session.difficulty;

  const modeEl = $('#q-mode');
  const keyhintEl = $('#q-keyhint');
  if (isPhrase) {
    modeEl.textContent = '看中文 · 补全短语';
    keyhintEl.innerHTML = '输入后按 <kbd>Enter</kbd> 检查答案';
  } else if (diff === 'none') {
    modeEl.textContent = '看中文 · 拼写整词';
    keyhintEl.innerHTML = '输入后按 <kbd>Enter</kbd> 检查答案';
  } else {
    modeEl.textContent = '看中文 · 补全字母';
    keyhintEl.innerHTML = '填完所有空格会自动检查';
  }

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
      attempts: 0, inputs: [], done: false, isPhrase: true
    };

    tokens.forEach((tok, i) => {
      if (i === blankIdx) {
        const inp = document.createElement('input');
        inp.className = 'blank word-blank';
        inp.autocapitalize = 'none';
        inp.autocorrect = 'off';
        const cleanLen = tok.replace(/[^\w']/g, '').length;
        inp.style.width = Math.max(3, (cleanLen + 1) * 0.8) + 'em';
        inp.autocomplete = 'off'; inp.spellcheck = false;
        inp.addEventListener('input', () => {
          const lower = inp.value.toLowerCase();
          if (inp.value !== lower) inp.value = lower;
          inp.classList.remove('wrong', 'right');
        });
        inp.addEventListener('keydown', e => {
          if (e.key === 'Enter') { e.preventDefault(); checkAnswer(); }
        });
        session.current.inputs.push(inp);
        area.appendChild(inp);
      } else {
        const span = document.createElement('span');
        span.className = 'pword';
        if (PROPER_NOUNS.has(tok.replace(/[^\w\s]/g, '').toLowerCase())) span.style.color = '#9ca3af';
        span.textContent = tok;
        area.appendChild(span);
      }
    });

  } else if (diff === 'none') {
    const inp = document.createElement('input');
    inp.className = 'whole-input';
    inp.autocapitalize = 'none';
    inp.autocorrect = 'off';
    inp.autocomplete = 'off'; inp.spellcheck = false;
    inp.placeholder = '输入单词';
    session.current = {
      word: w, mode: 'whole', idxs: [], targets: [w.word],
      attempts: 0, inputs: [inp], done: false
    };
    inp.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); checkAnswer(); }
    });
    inp.addEventListener('input', () => {
      const lower = inp.value.toLowerCase();
      if (inp.value !== lower) inp.value = lower;
      inp.classList.remove('wrong', 'right');
    });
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
      attempts: 0, inputs: [], done: false
    };

    letters.forEach((ch, i) => {
      if (blankSet.has(i)) {
        const inp = document.createElement('input');
        inp.className = 'blank';
        inp.autocapitalize = 'none';
        inp.autocorrect = 'off';
        inp.autocomplete = 'off'; inp.spellcheck = false;
        inp.addEventListener('input', () => {
          let val = inp.value.toLowerCase();
          if (val.length > 1) val = val.slice(-1);
          if (inp.value !== val) inp.value = val;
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
    const firstTry = cur.attempts === 0;
    if (firstTry) {
      session.correct++;
      addPoints(10);
    } else {
      if (settings.lenient) { }
      else { session.wrong++; session.wrongWords.push(cur.word); }
      addPoints(5);
    }
    $('#feedback').textContent = firstTry ? '✔ 一次答对！+10 积分' : '✔ 答对了 +5 积分';
    $('#feedback').className = 'msg center ok';
    $('#q-correct').textContent = session.correct;
    $('#q-wrong').textContent = session.wrong;
    setTimeout(() => showResult(firstTry, firstTry ? 'perfect' : 'corrected'), 600);
  } else {
    cur.attempts++;
    card.classList.add('wrong-flash');
    setTimeout(() => card.classList.remove('wrong-flash'), 500);
    $('#feedback').textContent = '填错了，再试试（红色是错的）';
    $('#feedback').className = 'msg center bad';
  }
}

$('#btn-skip').addEventListener('click', () => {
  if (!session || !session.current) return;
  const cur = session.current;
  if (cur.done) return;
  cur.done = true;
  session.wrong++;
  session.wrongWords.push(cur.word);
  addToWrongBank(cur.word); // 跳过自动收纳进独立错题本
  $('#q-wrong').textContent = session.wrong;
  showResult(false, 'skipped');
});

$('#btn-reveal').addEventListener('click', () => {
  const cur = session.current; if (!cur || cur.done) return;
  cur.done = true;
  session.wrong++; session.wrongWords.push(cur.word);
  addToWrongBank(cur.word); // 看答案自动收纳进独立错题本
  $('#q-wrong').textContent = session.wrong;
  showResult(false, 'revealed');
});

function showResult(perfect, outcome = 'perfect') {
  const cur = session.current; const w = cur.word;
  const status = $('#result-status');
  const petTip = $('#result-pet-tip');
  const resultCard = $('#result-card');
  const corrected = outcome === 'corrected';
  const correct = perfect || corrected;
  resultCard.classList.remove('is-good', 'is-bad');
  resultCard.classList.add(correct ? 'is-good' : 'is-bad');

  if (perfect) {
    status.textContent = '🎉 一次答对！';
    status.className = 'result-status good';
    if (petTip) {
      petTip.hidden = false;
      petTip.textContent = '宠物很开心❤️';
      petTip.className = 'pet-result-tip good';
    }
  } else if (corrected) {
    status.textContent = '✔ 答对了（有修改过）';
    status.className = 'result-status good';
    if (petTip) {
      petTip.hidden = false;
      petTip.textContent = '宠物为你加油💪';
      petTip.className = 'pet-result-tip good';
    }
  } else {
    status.textContent = '📖 正确答案';
    status.className = 'result-status bad';
    if (petTip) {
      petTip.hidden = true;
      petTip.textContent = '';
      petTip.className = 'pet-result-tip';
    }
  }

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
  const willLoop = isLast && session.loop && session.wrongWords.length > 0;
  $('#btn-next').textContent = isLast ? (willLoop ? '继续巩固 →' : '完成 ✓') : '下一个 →';
  showPracticeView('result');
  if (perfect) burstConfetti(18);
  if (settings.autoRead) speak(w.word);
}

/* ================================================================
 * 轻量彩纸庆祝
 * ================================================================ */
const CONFETTI_COLORS = ['#3E5FE0', '#FF7A59', '#FFD166', '#1DB7A2', '#FF9FBE'];
function burstConfetti(count = 18) {
  const layer = $('#confetti-layer');
  if (!layer) return;
  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  if (layer.childElementCount > 80) layer.innerHTML = '';
  for (let i = 0; i < count; i++) {
    const piece = document.createElement('i');
    piece.className = 'confetti';
    piece.style.left = (18 + Math.random() * 64) + 'vw';
    piece.style.background = CONFETTI_COLORS[i % CONFETTI_COLORS.length];
    piece.style.setProperty('--dx', (Math.random() * 240 - 120) + 'px');
    piece.style.setProperty('--rot', (Math.random() * 720 - 360) + 'deg');
    piece.style.animationDelay = (Math.random() * 0.18) + 's';
    piece.style.animationDuration = (1.15 + Math.random() * 0.7) + 's';
    piece.style.borderRadius = Math.random() > 0.5 ? '50%' : '3px';
    layer.appendChild(piece);
    piece.addEventListener('animationend', () => piece.remove(), { once: true });
  }
}

$('#btn-speak').addEventListener('click', () => { if (session && session.current) speak(session.current.word.word); });
function uniqueWrongWords(list) {
  const seen = new Set();
  return list.filter(w => {
    const key = wrongKey(w);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
$('#btn-next').addEventListener('click', () => {
  session.index++;
  if (session.index >= session.queue.length) {
    if (session.loop && session.wrongWords.length) {
      const retry = uniqueWrongWords(session.wrongWords);
      toast(`还有 ${retry.length} 个词，再巩固一轮`, 'ok');
      startPractice(retry, {
        shuffle: true,
        difficulty: session.difficulty,
        label: '循环巩固',
        loop: true
      });
      return;
    }
    showEnd();
  } else {
    showPracticeView('question');
    renderQuestion();
  }
});
$('#btn-quit').addEventListener('click', () => {
  if (confirm('退出本轮练习？进度不会保存。')) { session = null; showPracticeView('start'); renderStart(); }
});

function showEnd() {
  const total = session.totalOriginal;
  if (!session.bonusAwarded) {
    session.bonusAwarded = true;
    addPoints(5);
  }
  $('#end-perfect').textContent = session.correct;
  $('#end-total').textContent = total;
  $('#end-detail').textContent = `一次答对 ${session.correct} 个；本轮错词 ${session.wrongWords.length} 个；完成奖励 +5 积分`;
  celebrateEndPet();
  if (session.correct === total) burstConfetti(34);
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
  } else {
    $('#btn-retry-wrong').hidden = true;
  }
  showPracticeView('end');
}

$('#btn-retry-wrong').addEventListener('click', () => {
  if (!session || !session.wrongWords.length) return;
  const wrongWords = session.wrongWords.slice();
  startPractice(wrongWords, { shuffle: true, difficulty: session.difficulty, label: '本轮错词' });
});
$('#btn-back-start').addEventListener('click', () => { session = null; showPracticeView('start'); renderStart(); });
$('#btn-start').addEventListener('click', () => {
  settings.difficulty = $('#start-difficulty').value;
  saveSettings(); syncSettingsUI();
  const pool = currentStartPool();
  if (!pool.length) return;
  startPractice(pool, {
    shuffle: $('#start-shuffle').checked,
    loop: $('#start-repeat').checked,
    difficulty: settings.difficulty,
    label: startGroupSel.size ? '已选分组' : '全部单词'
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
 * GitHub 云同步（仅同步主词库，不触碰错题本）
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
      if (words.length) { await ghPush(); } else { setGhStatus('ok'); }
      return;
    }
    const norm = normalizeData(remote.data.words || [], remote.data.groups || [], remote.data.categories || []);
    const remoteSig = dataSignature(norm.words, norm.groups, norm.categories);
    if (remoteSig === dataSignature(words, groups, categories) || remoteSig === ghLastPushSig) {
      setGhStatus('ok'); return;
    }
    if (!words.length) {
      words = norm.words; groups = norm.groups; categories = norm.categories;
      saveWords(); saveGroups(); saveCategories(); refreshAll();
      setGhStatus('ok');
      if (!silent) toast('已从 GitHub 加载 ' + words.length + ' 个单词', 'ok');
      return;
    }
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

async function ghPush() {
  if (!ghConfigured() || ghBusy) return;
  if (!ghCfg.token) { setGhStatus(); return; }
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
  if (!ghConfigured() || !ghCfg.token) return;
  clearTimeout(ghTimer);
  ghTimer = setTimeout(ghPush, delay === 0 ? 0 : 3000);
};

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
renderWrongBankViews();
renderPet();
initGh();

document.addEventListener('keydown', e => {
  if (!$('#tab-practice').classList.contains('active')) return;
  if (e.target.tagName === 'INPUT' && e.key === 'Enter') return;
  if ($('#view-result').classList.contains('active') && e.key === 'Enter') {
    e.preventDefault();
    $('#btn-next').click();
  }
});

/* ================================================================
 * 暗黑模式切换逻辑
 * ================================================================ */
(function initTheme() {
  const savedTheme = localStorage.getItem('vw_theme');
  const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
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