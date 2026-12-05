// 開發者測試模式（預設關閉）。
// 開啟方式：網址加 ?dev=1（會記住，?dev=0 關閉）；沒有快捷鍵。
// 只要在這個模式下改過任何東西，state.devUsed 會被設為 true：
//   - 這局的成就停止累計（achievements.js 有一行判斷）
//   - 存檔裡帶著 devUsed 標記，面板會顯示「此局已使用開發者功能」
// 開發者快照存在獨立的 localStorage 鍵（DEV_SNAP_KEY），不會碰到正常存檔。
// 本檔只由 main.js 呼叫 initDevMode({ render, showGameEnd })，其餘模組不需要知道它的存在。
import { state } from './state.js';
import { CARDS, TECH_TREE, CULTURE_TREE, EVENT_POOL, MAX_TURNS, VERSION, setMapSize, DEFAULT_MAP_SIZE, updateDynamicTreeCosts } from './config.js';
import { calculate, addLog, newCard } from './game.js';
import { getCities, activeCity, setActiveCity, cityOfCell } from './cities.js';
import { UNIT_TYPES } from './units.js';
import { RELIGIONS, MAX_RELIGION_LEVEL } from './religion.js';
import { declareVictory } from './victory.js';
import { MISSION_TEMPLATES } from './missions.js';
import { applySave } from './save.js';

const FLAG_KEY = 'cardCityDevMode';
const DEV_SNAP_KEY = 'cardCityDevSnapshots';
const SNAP_SLOTS = 3;
const TREES = {
  tech:    { tree: TECH_TREE,    key: 'unlockedTechs',    label: '科技' },
  culture: { tree: CULTURE_TREE, key: 'unlockedCultures', label: '文化' }
};

let ctx = null, panel = null, badge = null, infoEl = null, cityPick = null;
let initialUnlocked = null;

const el = (tag, props = {}, ...kids) => {
  const e = document.createElement(tag);
  Object.assign(e, props);
  for (const k of kids) e.append(k);
  return e;
};
const btn = (text, onClick, title = '') => el('button', { textContent: text, title, type: 'button', onclick: onClick });
const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };

// 所有會改動遊戲的操作都經過這裡：標記 devUsed、重算、重繪。
function act(fn, doneMsg) {
  if (!state) return;
  try {
    const r = fn();
    if (r === false) return;
    state.devUsed = true;
    calculate();
    ctx.render();
    refreshInfo();
    if (doneMsg) toast(doneMsg);
  } catch (e) {
    console.error('[devmode]', e);
    toast('⚠ 操作失敗：' + e.message);
  }
}
function toast(text) {
  const t = panel?.querySelector('.dev-toast');
  if (t) t.textContent = text;
}

// ---------- 動作 ----------
function unlockNode(kind, id, withPrereq = true) {
  const { tree, key } = TREES[kind];
  const node = tree[id];
  if (!node || node.unlocked) return;
  if (withPrereq) for (const r of node.requires || []) unlockNode(kind, r, true);
  node.unlocked = true;
  if (!state[key].includes(id)) state[key].push(id);
}
function refreshTreeCosts() {
  updateDynamicTreeCosts(TECH_TREE, state.unlockedTechs);
  updateDynamicTreeCosts(CULTURE_TREE, state.unlockedCultures);
}
function lockAllToInitial() {
  for (const kind in TREES) {
    const { tree, key } = TREES[kind];
    for (const id in tree) tree[id].unlocked = initialUnlocked[kind].includes(id);
    state[key] = Object.keys(tree).filter(id => tree[id].unlocked);
  }
}
function selectedCell() {
  const s = state.inspectedCell;
  return s && state.board.find(c => c.x === s.x && c.y === s.y);
}
function fillAllProduction() {
  for (const city of getCities()) {
    const queued = [...(city.constructionQueue || []), ...(city.unitQueue || [])]
      .reduce((t, p) => t + Math.max(0, p.productionCost - (Number(p.productionSpent) || 0)), 0);
    city.production = (Number(city.production) || 0) + queued;
  }
  for (const cell of state.board) if (cell.construction?.wonderId) cell.construction.turnsRemaining = 1;
}
function spawnUnit(type) {
  const city = activeCity();
  const center = state.board.find(c => c.building === 'town_center' && cityOfCell(c)?.id === city.id);
  if (!center) { toast('⚠ 這座城市沒有城鎮中心'); return false; }
  const id = 'dev-' + (crypto.randomUUID ? crypto.randomUUID() : Date.now() + '-' + Math.random());
  state.units.push({ id, type, cityId: city.id, x: center.x, y: center.y, movesLeft: UNIT_TYPES[type].movement, destination: null });
}
function addMission(templateId, done) {
  const t = MISSION_TEMPLATES.find(m => m.id === templateId);
  if (!t) return false;
  const m = { ...t, reward: { ...t.reward }, instanceId: crypto.randomUUID ? crypto.randomUUID() : String(Math.random()), startTurn: state.turn };
  if (m.kind === 'build') { m.baselines = {}; for (const c of getCities()) m.baselines[c.id] = 0; }
  else m.baseline = 0;
  if (done) { m.done = true; m.doneCityId = getCities()[0]?.id; }
  state.activeMissions.push(m);
}
function triggerEvent(i) {
  const ev = EVENT_POOL[i];
  ev.effect(state, activeCity());
  const q = id => document.getElementById(id);
  if (q('eventModalTitle')) {
    q('eventModalTitle').textContent = `🏛️ 城市事件：${ev.title}`;
    q('eventModalText').textContent = ev.desc;
    q('eventModalBackdrop').classList.add('show');
  }
  addLog(`（開發者）觸發事件：${ev.title}`);
}
function forceVictory(type) {
  if (declareVictory(type)) ctx.showGameEnd?.();
}

// ---------- 快照 ----------
const readSnaps = () => { try { return JSON.parse(localStorage.getItem(DEV_SNAP_KEY)) || {}; } catch { return {}; } };
function saveSnap(slot) {
  const data = { gameVersion: VERSION, state, techTree: {}, cultureTree: {} };
  for (const id in TECH_TREE) data.techTree[id] = TECH_TREE[id].unlocked;
  for (const id in CULTURE_TREE) data.cultureTree[id] = CULTURE_TREE[id].unlocked;
  state.devUsed = true;
  const snaps = readSnaps();
  snaps[slot] = { savedAt: new Date().toLocaleString(), turn: state.turn, data: JSON.stringify(data) };
  try { localStorage.setItem(DEV_SNAP_KEY, JSON.stringify(snaps)); toast(`💾 已存入快照 ${slot + 1}（第 ${state.turn} 回合）`); }
  catch { toast('⚠ 瀏覽器儲存空間不足，快照存不下（可先清掉其他快照）'); }
  renderSnapRows();
}
function loadSnap(slot) {
  const s = readSnaps()[slot];
  if (!s) return;
  const data = JSON.parse(s.data);
  setMapSize(data.state?.mapSize ?? DEFAULT_MAP_SIZE);
  applySave(data);
  state.devUsed = true;
  ctx.render();
  refreshInfo();
  toast(`📂 已讀取快照 ${slot + 1}`);
}
function renderSnapRows() {
  const box = panel?.querySelector('.dev-snaps');
  if (!box) return;
  const snaps = readSnaps();
  box.replaceChildren();
  for (let i = 0; i < SNAP_SLOTS; i++) {
    const s = snaps[i];
    box.append(el('div', { className: 'dev-row' },
      el('span', { className: 'dev-lbl', textContent: `快照 ${i + 1}` }),
      el('small', { textContent: s ? `第 ${s.turn} 回合 · ${s.savedAt}` : '（空）', style: 'flex:1;opacity:.7' }),
      btn('存', () => saveSnap(i)),
      btn('讀', () => loadSnap(i)),
      btn('✕', () => { const x = readSnaps(); delete x[i]; localStorage.setItem(DEV_SNAP_KEY, JSON.stringify(x)); renderSnapRows(); })));
  }
}

// ---------- 面板 UI ----------
function section(title, ...rows) {
  const d = el('details', { open: false }, el('summary', { textContent: title }));
  d.append(...rows);
  return d;
}
function numRow(label, getter, setter, steps = [10, 100, 1000]) {
  const input = el('input', { type: 'number', value: 0, style: 'width:80px' });
  input.dataset.get = '1';
  input._sync = () => { input.value = Math.round(num(getter())); };
  const row = el('div', { className: 'dev-row' }, el('span', { className: 'dev-lbl', textContent: label }), input,
    btn('設定', () => act(() => setter(num(input.value)))));
  for (const s of steps) row.append(btn('+' + s, () => act(() => setter(num(getter()) + s))));
  row.append(btn('-' + steps[0], () => act(() => setter(num(getter()) - steps[0]))));
  return row;
}
function pickRow(label, options, onGo, goText = '執行') {
  const sel = el('select', { style: 'flex:1;min-width:0' });
  for (const [v, t] of options) sel.append(el('option', { value: v, textContent: t }));
  return el('div', { className: 'dev-row' }, el('span', { className: 'dev-lbl', textContent: label }), sel,
    btn(goText, () => onGo(sel.value, sel)));
}

function buildPanel() {
  const style = el('style', { textContent: `
    #devPanel{position:fixed;top:8px;right:8px;width:340px;max-height:92vh;overflow:auto;z-index:99999;background:#10151ff2;color:#e6edf6;border:1px solid #f59e0b;border-radius:10px;font:12px/1.4 system-ui,sans-serif;padding:8px;box-shadow:0 6px 24px #000a}
    #devPanel[hidden]{display:none}
    #devPanel h3{margin:0 0 4px;font-size:14px;color:#f59e0b;display:flex;justify-content:space-between;align-items:center}
    #devPanel details{border-top:1px solid #2a3547;padding:4px 0}
    #devPanel summary{cursor:pointer;font-weight:700;padding:3px 0}
    #devPanel .dev-row{display:flex;gap:4px;align-items:center;margin:3px 0;flex-wrap:wrap}
    #devPanel .dev-lbl{width:64px;opacity:.85}
    #devPanel button{background:#243247;color:#e6edf6;border:1px solid #3a4a63;border-radius:5px;padding:2px 7px;cursor:pointer;font-size:12px}
    #devPanel button:hover{background:#34496a}
    #devPanel input,#devPanel select{background:#0b0f16;color:#e6edf6;border:1px solid #3a4a63;border-radius:5px;padding:2px 4px;font-size:12px}
    #devPanel .dev-info{background:#0b0f16;border-radius:6px;padding:4px 6px;margin:4px 0;white-space:pre-line}
    #devPanel .dev-toast{min-height:16px;color:#7dd3fc}
    #devBadge{position:fixed;left:8px;bottom:8px;z-index:99998;background:#f59e0b;color:#111;border:0;border-radius:16px;padding:4px 10px;font:700 12px system-ui;cursor:pointer;opacity:.9}
  ` });
  badge = el('button', { id: 'devBadge', textContent: '🛠 DEV', title: '開發者面板', onclick: () => togglePanel() });
  panel = el('div', { id: 'devPanel', hidden: true });

  const close = btn('✕', () => togglePanel(false));
  const off = btn('關閉開發者模式', () => { localStorage.removeItem(FLAG_KEY); badge.remove(); panel.remove(); style.remove(); toast(''); });
  panel.append(el('h3', {}, el('span', { textContent: '🛠 開發者模式' }), el('span', {}, off, ' ', close)));
  infoEl = el('div', { className: 'dev-info' });
  panel.append(infoEl, el('div', { className: 'dev-toast' }));

  // 城市選擇（改這座城市的糧食 / 生產 / 人口、生成單位）
  cityPick = el('select', { style: 'flex:1', onchange: () => { setActiveCity(Number(cityPick.value)); ctx.render(); refreshInfo(); } });
  panel.append(el('div', { className: 'dev-row' }, el('span', { className: 'dev-lbl', textContent: '作用城市' }), cityPick));

  panel.append(section('💰 資源',
    numRow('金幣', () => state.gold, v => { state.gold = v; }),
    numRow('科技點', () => state.techPoints, v => { state.techPoints = Math.max(0, v); }),
    numRow('文化點', () => state.culturePoints, v => { state.culturePoints = Math.max(0, v); }),
    numRow('信仰點', () => state.faith, v => { state.faith = Math.max(0, v); }),
    numRow('糧食存量', () => activeCity().storedFood, v => { activeCity().storedFood = Math.max(0, v); }),
    numRow('生產力', () => activeCity().production, v => { activeCity().production = Math.max(0, v); }),
    el('div', { className: 'dev-row' }, btn('全部資源 +9999', () => act(() => {
      state.gold += 9999; state.techPoints += 9999; state.culturePoints += 9999; state.faith += 9999;
      const c = activeCity(); c.storedFood += 9999; c.production = (Number(c.production) || 0) + 9999;
    })))));

  panel.append(section('👥 人口 / 回合',
    numRow('目前人口', () => activeCity().currentPopulation, v => { activeCity().currentPopulation = Math.max(0, v); }, [1, 5, 20]),
    numRow('回合數', () => state.turn, v => { state.turn = Math.max(1, Math.floor(v)); }, [1, 10, 50]),
    el('div', { className: 'dev-row' },
      btn(`跳到最後一回合（${MAX_TURNS}）`, () => act(() => { state.turn = MAX_TURNS; }, '再按「結束回合」即可觸發分數勝利')),
      btn('完成所有施工並結算回合', () => act(() => { fillAllProduction(); document.getElementById('endTurnBtn')?.click(); }, '已補滿生產力並結算'), '補滿生產力、奇觀工期設為 1，然後替你按結束回合'))));

  const techBox = (kind) => {
    const { tree, label } = TREES[kind];
    const opts = Object.keys(tree).map(id => [id, `${tree[id].name || id}（${id}）`]);
    return [
      pickRow(`${label}節點`, opts, id => act(() => { unlockNode(kind, id, true); refreshTreeCosts(); }, `已解鎖${label}：${tree[id].name}（含前置）`), '解鎖'),
      el('div', { className: 'dev-row' },
        btn(`解鎖全部${label}`, () => act(() => { for (const id in tree) unlockNode(kind, id, false); refreshTreeCosts(); }, `已解鎖全部${label}`)))
    ];
  };
  panel.append(section('🔬 科技 / 文化', ...techBox('tech'), ...techBox('culture'),
    el('div', { className: 'dev-row' }, btn('全部鎖回初始狀態', () => act(() => { lockAllToInitial(); refreshTreeCosts(); }, '科技與文化已重置（已蓋好的建築不受影響）')))));

  const buildable = Object.keys(CARDS).filter(id => CARDS[id].rarity !== 'wonder').map(id => [id, `${CARDS[id].emoji || ''} ${CARDS[id].name}（${id}）`]);
  const wonders = Object.keys(CARDS).filter(id => CARDS[id].rarity === 'wonder').map(id => [id, `${CARDS[id].emoji || ''} ${CARDS[id].name}（${id}）`]);
  panel.append(section('🃏 手牌 / 建築',
    pickRow('加入手牌', buildable, id => act(() => { state.hand.push(newCard(id)); }, '已加入手牌（可超過手牌上限）'), '加入'),
    el('div', { className: 'dev-row' }, btn('手牌填滿 10 張隨機牌', () => act(() => {
      const ids = buildable.map(b => b[0]).filter(id => !CARDS[id].isTownCenter);
      while (state.hand.length < 10) state.hand.push(newCard(ids[Math.floor(Math.random() * ids.length)]));
    }))),
    pickRow('瞬間蓋在選取格', [...buildable, ...wonders], id => act(() => {
      const cell = selectedCell();
      if (!cell) { toast('⚠ 請先在棋盤點一個空格'); return false; }
      if (cell.building && !confirm(`該格已有 ${CARDS[cell.building]?.name}，要覆蓋嗎？`)) return false;
      if (cell.cityId == null) cell.cityId = activeCity().id;
      delete cell.construction;
      cell.building = id; cell.level = 1; cell.workers = 0;
      return true;
    }, '已直接放置（略過地形限制、費用與一次性獎勵）'), '放置')));

  panel.append(section('🧭 單位',
    pickRow('生成單位', Object.keys(UNIT_TYPES).map(id => [id, `${UNIT_TYPES[id].emoji} ${UNIT_TYPES[id].name}`]),
      id => act(() => spawnUnit(id), '已在作用城市的城鎮中心生成'), '生成'),
    el('div', { className: 'dev-row' }, btn('清除全部單位', () => act(() => { state.units = []; state.selectedUnitId = null; })),
      small('（本遊戲沒有戰爭迷霧，所以沒有「揭開地圖」功能）'))));

  panel.append(section('📜 事件 / 任務',
    pickRow('觸發事件', EVENT_POOL.map((e, i) => [i, e.title]), i => act(() => triggerEvent(Number(i))), '觸發'),
    pickRow('加入任務', MISSION_TEMPLATES.map(m => [m.id, m.title]), (id) => act(() => addMission(id, false), '已加入任務'), '加入'),
    el('div', { className: 'dev-row' },
      btn('完成所有進行中任務', () => act(() => { for (const m of state.activeMissions) { m.done = true; m.doneCityId ??= getCities()[0]?.id; } }, '任務已達成，可到任務頁領獎')),
      btn('重抽任務', () => act(() => { state.activeMissions = []; }, '任務已清空（下次結算補新任務）')))));

  {
    const relSel = el('select', { style: 'flex:1;min-width:0' });
    for (const r of RELIGIONS) relSel.append(el('option', { value: r.id, textContent: `${r.emoji} ${r.name}` }));
    const lvSel = el('select', {});
    for (let i = 0; i <= MAX_RELIGION_LEVEL; i++) lvSel.append(el('option', { value: i, textContent: `Lv.${i}` }));
    panel.append(section('⛪ 宗教（只能信奉一種）',
      el('div', { className: 'dev-row' }, el('span', { className: 'dev-lbl', textContent: '宗教' }), relSel, lvSel,
        btn('設定', () => act(() => {
          state.religion = state.religion || { chosen: null, levels: {}, names: {} };
          state.religion.levels = state.religion.levels || {};
          state.religion.chosen = relSel.value;
          state.religion.levels[relSel.value] = Number(lvSel.value);
        }, '已選定宗教並設定等級（可覆蓋原本的選擇）'))),
      el('div', { className: 'dev-row' }, btn('重置宗教選擇', () => act(() => {
        if (state.religion) { state.religion.chosen = null; state.religion.levels = {}; }
      }, '已清除所選宗教，可重新選擇')))));
  }

  panel.append(section('🏁 勝利條件',
    el('div', { className: 'dev-row' },
      btn('分數勝利', () => act(() => forceVictory('score'))),
      btn('科技勝利', () => act(() => forceVictory('tech'))),
      btn('文化勝利', () => act(() => forceVictory('culture')))),
    small('直接宣告勝利並顯示結算畫面；要測正常流程請用「解鎖科技/文化」+「回合數」。'),
    el('div', { className: 'dev-row' }, btn('取消勝利（繼續遊玩）', () => act(() => { state.gameOver = false; delete state.victory; })))));

  const snapBox = el('div', { className: 'dev-snaps' });
  panel.append(section('💾 快照 / 種子', snapBox,
    el('div', { className: 'dev-row' }, btn('複製地圖種子', async () => { try { await navigator.clipboard.writeText(String(state.mapSeed)); toast('已複製種子 ' + state.mapSeed); } catch { toast('種子：' + state.mapSeed); } }),
      btn('複製同種子連結', async () => { const u = new URL(location.href); u.searchParams.set('seed', state.mapSeed); u.searchParams.set('dev', '1'); try { await navigator.clipboard.writeText(u.href); toast('已複製連結'); } catch { toast(u.href); } }))));

  document.head.append(style);
  document.body.append(badge, panel);
  renderSnapRows();
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !panel.hidden && e.target.closest?.('#devPanel')) togglePanel(false); });
}
const small = text => el('small', { textContent: text, style: 'opacity:.65;flex:1' });

function refreshInfo() {
  if (!panel || !state) return;
  const c = activeCity();
  infoEl.textContent = `v${VERSION} · 地圖種子 ${state.mapSeed} · 第 ${state.turn} 回合\n` +
    `金幣 ${Math.round(state.gold)} · 科技 ${Math.round(state.techPoints)} · 文化 ${Math.round(state.culturePoints)} · 信仰 ${Math.round(state.faith)}\n` +
    `${c.name}：人口 ${c.currentPopulation} · 糧 ${Math.round(c.storedFood)} · 產 ${Math.round(c.production)}` +
    (state.devUsed ? '\n⚠ 此局已使用開發者功能（成就停止累計，存檔帶有標記）' : '');
  const cur = state.activeCityId;
  cityPick.replaceChildren(...getCities().map(ci => el('option', { value: ci.id, textContent: ci.name, selected: ci.id === cur })));
  panel.querySelectorAll('input[data-get]').forEach(i => i._sync?.());
}
function togglePanel(force) {
  if (!panel) return;
  panel.hidden = force === undefined ? !panel.hidden : !force;
  if (!panel.hidden) refreshInfo();
}

// 開發者模式目前是否開啟（面板存在於畫面上）。其他模組要「只在開發者模式顯示」的功能用這個判斷。
export function isDevMode() { return !!panel && panel.isConnected; }

export function initDevMode(context) {
  ctx = context;
  const q = new URLSearchParams(location.search).get('dev');
  if (q === '1') localStorage.setItem(FLAG_KEY, '1');
  if (q === '0') localStorage.removeItem(FLAG_KEY);
  initialUnlocked = {
    tech: Object.keys(TECH_TREE).filter(id => TECH_TREE[id].unlocked),
    culture: Object.keys(CULTURE_TREE).filter(id => CULTURE_TREE[id].unlocked)
  };
  const start = () => { if (!panel) { buildPanel(); } };
  if (localStorage.getItem(FLAG_KEY) === '1') start();
  window.cardCityDev = { act, unlockNode, get state() { return state; } };   // 方便在主控台直接下指令
}
