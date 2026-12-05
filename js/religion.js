// ============================================================================
//  宗教系統：四種虛構宗教，對應 生產 / 金幣 / 科技 / 文化，用信仰點升級（目前最高 Lv.3）
// ============================================================================
//  state.religion = { chosen: 選定的宗教 id 或 null, levels: { id: 等級 }, names: { id: 玩家自訂名稱 } }
//  只能選擇一種宗教（選定後不能更換）；沒選之前所有加成都是 0。舊存檔沒有這份資料時視為尚未選擇。
//  每個等級的效果寫在 levels[i].effect：
//    cityProduction  每座城市的生產力加成（數字）或 (city) => 數字
//    gold / techPoints / culturePoints  帝國每回合加成（數字或 () => 數字）
//    upkeepDiscount  建築維護費減免比例（0.2 = -20%）
//  這個模組只讀 state，不 import game.js（避免循環相依）；升級的動作在 main.js。
// ============================================================================
import { state } from './state.js';
import { getCities } from './cities.js';

const popOf = () => getCities().reduce((t, c) => t + (Number(c.currentPopulation) || 0), 0);
const buildingTypes = () => new Set(state.board.filter(c => c.building).map(c => c.building)).size;

export const RELIGIONS = [
  {
    id: 'forge', name: '熔心會', emoji: '🔥', focus: '生產', color: '#fb923c',
    lore: '信徒相信勞動時的汗水會化為火種，城市因此永不熄火。',
    levels: [
      { title: '初燃之火', cost: 15, desc: '每座城市每回合 +1 ⚙️ 生產力。', effect: { cityProduction: 1 } },
      { title: '共鳴爐聲', cost: 40, desc: '每座城市再依人口獲得生產力：每 5 位人口 +1 ⚙️。', effect: { cityProduction: city => Math.floor((Number(city.currentPopulation) || 0) / 5) } },
      { title: '不滅熔心', cost: 80, desc: '每座城市每回合再 +2 ⚙️ 生產力。', effect: { cityProduction: 2 } }
    ]
  },
  {
    id: 'plume', name: '金羽盟', emoji: '🪙', focus: '金幣', color: '#f4c86a',
    lore: '相信流動的財富像候鳥，善待它們就會帶著更多同伴回來。',
    levels: [
      { title: '羽幣初啼', cost: 15, desc: '每回合 +3 ◈ 金幣。', effect: { gold: 3 } },
      { title: '候鳥商道', cost: 40, desc: '每 10 位人口，每回合 +1 ◈ 金幣。', effect: { gold: () => Math.floor(popOf() / 10) } },
      { title: '豐羽之庫', cost: 80, desc: '每回合再 +5 ◈ 金幣，且建築維護費 -20%。', effect: { gold: 5, upkeepDiscount: 0.2 } }
    ]
  },
  {
    id: 'star', name: '星瞳社', emoji: '🔭', focus: '科技', color: '#86c8f4',
    lore: '相信夜空是一本尚未讀完的書，凝視它的人終會得到答案。',
    levels: [
      { title: '凝望之眼', cost: 15, desc: '每回合 +2 🔬 科技點。', effect: { techPoints: 2 } },
      { title: '眾城觀星', cost: 40, desc: '每擁有一座城市，每回合 +1 🔬 科技點。', effect: { techPoints: () => getCities().length } },
      { title: '星圖大成', cost: 80, desc: '每回合再 +4 🔬 科技點。', effect: { techPoints: 4 } }
    ]
  },
  {
    id: 'tide', name: '靜潮團', emoji: '🌊', focus: '文化', color: '#c084fc',
    lore: '相信故事像潮水，退去之後仍會留下形狀，因此他們終日吟唱與記錄。',
    levels: [
      { title: '潮聲低吟', cost: 15, desc: '每回合 +2 🎭 文化點。', effect: { culturePoints: 2 } },
      { title: '百藝之岸', cost: 40, desc: '每 4 種不同類型的建築，每回合 +1 🎭 文化點。', effect: { culturePoints: () => Math.floor(buildingTypes() / 4) } },
      { title: '永潮傳頌', cost: 80, desc: '每回合再 +4 🎭 文化點。', effect: { culturePoints: 4 } }
    ]
  }
];

// ----- 副詞條：所有宗教共用；宗教每升 1 級多 1 個裝備欄（Lv.1 = 1 格 … Lv.3 = 3 格），可隨時裝備 / 卸下 -----
//  cost：裝備時要花的信仰點（卸下不退費，重新裝備要再付一次）
//  effect 可用的欄位：cityProduction / cityFood / cityPop(人口上限) / cityMaxFood(存糧上限)（每座城市，數字或 (city)=>數字）
//                    gold / techPoints / culturePoints / faithPoints（帝國每回合）、upkeepDiscount（維護費減免比例）
export const AFFIXES = [
  { id: 'harvest', cost: 10, emoji: '🌾', name: '豐收祝福', desc: '每座城市每回合 +2 糧食。', effect: { cityFood: 2 } },
  { id: 'craft', cost: 12, emoji: '🔨', name: '匠心', desc: '每座城市每回合 +1 ⚙️ 生產力。', effect: { cityProduction: 1 } },
  { id: 'caravan', cost: 10, emoji: '🐪', name: '商旅庇護', desc: '每回合 +2 ◈ 金幣。', effect: { gold: 2 } },
  { id: 'insight', cost: 15, emoji: '💡', name: '啟蒙之光', desc: '每回合 +1 🔬 科技點與 +1 🎭 文化點。', effect: { techPoints: 1, culturePoints: 1 } },
  { id: 'hearth', cost: 12, emoji: '🏠', name: '安居樂業', desc: '每座城市人口上限 +2。', effect: { cityPop: 2 } },
  { id: 'thrift', cost: 8, emoji: '🧺', name: '節儉戒律', desc: '建築維護費 -10%。', effect: { upkeepDiscount: 0.1 } },
  { id: 'pilgrim', cost: 10, emoji: '🕯️', name: '朝聖之路', desc: '每回合 +2 ⛪ 信仰點。', effect: { faithPoints: 2 } },
  { id: 'granary', cost: 8, emoji: '🏺', name: '豐倉禱詞', desc: '每座城市存糧上限 +10。', effect: { cityMaxFood: 10 } },
  { id: 'chorus', cost: 12, emoji: '🎶', name: '眾聲合唱', desc: '每 15 位人口，每回合 +1 🎭 文化點。', effect: { culturePoints: () => Math.floor(popOf() / 15) } }
];
export const getAffix = id => AFFIXES.find(a => a.id === id) || null;

export const MAX_RELIGION_LEVEL = 3;
const ensure = () => (state.religion = state.religion && typeof state.religion === 'object' ? state.religion : { chosen: null, levels: {}, names: {} });
export const chosenReligion = () => getReligion(ensure().chosen)?.id || null;
export function chooseReligion(id) {
  if (!getReligion(id) || chosenReligion()) return false;
  const r = ensure(); r.chosen = id; r.levels = r.levels || {}; r.levels[id] = 0; return true;
}
export const getReligion = id => RELIGIONS.find(r => r.id === id) || null;
export const religionLevel = id => chosenReligion() !== id ? 0 : Math.max(0, Math.min(MAX_RELIGION_LEVEL, Number(ensure().levels?.[id]) || 0));
export const religionName = id => (ensure().names?.[id]) || getReligion(id)?.name || id;
export const affixSlots = () => { const id = chosenReligion(); return id ? religionLevel(id) : 0; };
export const equippedAffixes = () => (Array.isArray(ensure().affixes) ? ensure().affixes : []).filter(id => getAffix(id)).slice(0, affixSlots());
export function equipAffix(id) {
  const list = equippedAffixes();
  const affix = getAffix(id);
  if (!affix || list.includes(id) || list.length >= affixSlots() || state.faith < affix.cost) return false;
  state.faith -= affix.cost;
  ensure().affixes = [...list, id]; return true;
}
export function unequipAffix(id) {
  const list = equippedAffixes();
  if (!list.includes(id)) return false;
  ensure().affixes = list.filter(x => x !== id); return true;
}
export const religionUpgradeCost = id => { const lv = religionLevel(id); return lv >= MAX_RELIGION_LEVEL ? null : getReligion(id).levels[lv].cost; };

// 名稱會放進 innerHTML，先移除 HTML 特殊字元
export function renameReligion(id, raw) {
  const clean = String(raw ?? '').replace(/[<>&"'`]/g, '').trim().slice(0, 10);
  if (!getReligion(id) || !clean) return false;
  const r = ensure(); r.names = r.names || {}; r.names[id] = clean; return true;
}

// 回傳 true 表示升級成功
export function upgradeReligion(id) {
  const cost = chosenReligion() === id ? religionUpgradeCost(id) : null;
  if (cost === null || state.faith < cost) return false;
  state.faith -= cost;
  const r = ensure(); r.levels = r.levels || {}; r.levels[id] = religionLevel(id) + 1;
  return true;
}

const num = (v, arg) => typeof v === 'function' ? (Number(v(arg)) || 0) : (Number(v) || 0);

// 目前所有已達成等級的加成總和；calculate() 會呼叫
export function religionBonuses() {
  const total = { gold: 0, techPoints: 0, culturePoints: 0, faithPoints: 0, upkeepDiscount: 0 };
  const cityKeys = ['cityProduction', 'cityFood', 'cityPop', 'cityMaxFood'];
  const cityFns = Object.fromEntries(cityKeys.map(k => [k, []]));
  const effects = [];
  for (const rel of RELIGIONS) for (let i = 0; i < religionLevel(rel.id); i++) effects.push(rel.levels[i].effect);
  for (const id of equippedAffixes()) effects.push(getAffix(id).effect);
  for (const e of effects) {
    for (const key of ['gold', 'techPoints', 'culturePoints', 'faithPoints']) if (e[key] !== undefined) total[key] += num(e[key]);
    if (e.upkeepDiscount) total.upkeepDiscount += e.upkeepDiscount;
    for (const key of cityKeys) if (e[key] !== undefined) cityFns[key].push(e[key]);
  }
  for (const key of cityKeys) total[key] = city => cityFns[key].reduce((t, f) => t + num(f, city), 0);
  return total;
}

// ----- 介面 -----
let choosing = false;

function affixSection(rel) {
  const slots = affixSlots(), equipped = equippedAffixes();
  const chips = [1, 2, 3].map(n => {
    const id = n <= slots ? equipped[n - 1] : null, a = id && getAffix(id);
    return `<div style="flex:1;padding:8px;border-radius:10px;text-align:center;border:1px ${n <= slots ? 'solid' : 'dashed'} ${a ? rel.color : 'var(--line)'};opacity:${n <= slots ? 1 : .5}" class="small">${n > slots ? `🔒 宗教 Lv.${n} 解鎖` : a ? `${a.emoji} <b>${a.name}</b>` : '空欄位'}</div>`;
  }).join('');
  const list = AFFIXES.map(a => {
    const on = equipped.includes(a.id), full = !on && (equipped.length >= slots || state.faith < a.cost);
    return `<div style="display:flex;align-items:center;gap:8px;padding:6px 8px;margin:4px 0;border-radius:8px;border:1px solid ${on ? rel.color : 'var(--line)'};background:${on ? '#22323e' : 'transparent'}"><span style="flex:1"><b>${a.emoji} ${a.name}</b><br><span class="small">${a.desc}</span></span><button class="religion-affix-btn" data-affix="${a.id}" data-action="${on ? 'off' : 'on'}" style="padding:3px 10px;font-size:12px" ${full || (slots === 0 && !on) ? 'disabled' : ''}>${on ? '卸下' : `裝備（${a.cost} ⛪）`}</button></div>`;
  }).join('');
  return `<h4 style="margin:0 0 6px;text-align:center">✨ 副詞條（所有宗教通用　${equipped.length} / ${slots}）</h4>
    <p class="small" style="text-align:center;margin:0 0 6px">宗教每升 1 級多 1 個裝備欄；裝備要花信仰點，卸下不退費。</p>
    <div style="display:flex;gap:8px">${chips}</div>${list}`;
}

function detailCard(rel) {
  const lv = religionLevel(rel.id), cost = religionUpgradeCost(rel.id);
  const rows = rel.levels.map((l, i) => `<div style="padding:6px 8px;margin:4px 0;border-radius:8px;border:1px solid ${i < lv ? rel.color : 'var(--line)'};opacity:${i < lv ? 1 : .7};background:${i < lv ? '#22323e' : 'transparent'}"><b>Lv.${i + 1} ${l.title}</b>${i < lv ? ' ✅' : `（${l.cost} ⛪）`}<br><span class="small">${l.desc}</span></div>`).join('');
  const can = cost !== null && state.faith >= cost && !state.gameOver;
  // 兩個窗格：左＝宗教本體（主能力與升級），右＝副詞條
  return `<div class="religion-detail" data-religion="${rel.id}" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(340px,1fr));gap:14px;align-items:start">
    <div class="mission" style="border-color:${rel.color};padding:16px;margin:0">
      <div style="text-align:center;font-size:44px;line-height:1.1">${rel.emoji}</div>
      <div class="mission-title" style="justify-content:center;gap:10px;font-size:17px"><span><span class="religion-name-text">${religionName(rel.id)}</span> <button class="religion-rename-btn" data-religion="${rel.id}" title="幫宗教改名" style="padding:0 5px;font-size:11px;border-radius:6px">✏️</button> <small style="color:${rel.color}">｜${rel.focus}</small></span><span>Lv.${lv} / ${MAX_RELIGION_LEVEL}</span></div>
      <p class="small" style="text-align:center">${rel.lore}</p>${rows}
      <div style="display:flex;justify-content:center;margin-top:10px"><button class="religion-upgrade-btn ${can ? 'primary' : ''}" data-religion="${rel.id}" style="padding:6px 16px;font-size:13px" ${can ? '' : 'disabled'}>${cost === null ? '已達目前最高等級' : `升級（${cost} ⛪）`}</button></div>
    </div>
    <div class="mission" style="padding:16px;margin:0">${affixSection(rel)}</div>
  </div>`;
}

// onChanged：選擇宗教動畫結束後呼叫（通常是整個畫面重繪）
export function renderReligionTab(onChanged) {
  const el = document.getElementById('religionContainer');
  if (!el || choosing) return;
  const chosen = chosenReligion();
  const header = `<p class="small" style="margin:0 0 10px">目前信仰點：<b style="color:var(--gold)">⛪ ${state.faith}</b>（每回合 +${state.perTurn?.faithPoints ?? 0}）。`;
  if (chosen) {
    el.innerHTML = header + `只能信奉一種宗教，點名稱旁的 ✏️ 可以改名。</p>` + detailCard(getReligion(chosen));
    return;
  }
  el.innerHTML = header + `請選擇你的城市要信奉的宗教，<b>選定後不能更換</b>。</p>
    <div class="religion-choices" style="display:grid;grid-template-columns:1fr 1fr;gap:14px;position:relative">${RELIGIONS.map(rel => `
      <button class="religion-choice" data-religion="${rel.id}" style="min-height:190px;padding:16px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;text-align:center;border:2px solid ${rel.color}88;border-radius:16px;background:#1d2d37;transition:opacity .6s ease, transform .9s cubic-bezier(.4,0,.2,1), box-shadow .6s">
        <span style="font-size:46px;line-height:1">${rel.emoji}</span>
        <b style="font-size:18px">${religionName(rel.id)}</b>
        <span style="color:${rel.color};font-weight:700">${rel.focus}</span>
        <span class="small">${rel.lore}</span>
        <span class="small">${rel.levels.map((l, i) => `Lv.${i + 1} ${l.title}`).join('　')}</span>
      </button>`).join('')}</div>`;
  // 點按鈕 → 先跳出介紹與確認；按「確定信奉」才開始選擇動畫
  el.querySelectorAll('.religion-choice').forEach(btn => btn.addEventListener('click', () => {
    if (choosing || el.querySelector('.religion-confirm')) return;
    const rel = getReligion(btn.dataset.religion);
    const box = el.querySelector('.religion-choices');
    const overlay = document.createElement('div');
    overlay.className = 'religion-confirm';
    overlay.style.cssText = 'position:absolute;inset:0;z-index:5;display:flex;align-items:center;justify-content:center;background:#101820ee;border-radius:16px';
    overlay.innerHTML = `<div style="max-width:520px;width:100%;padding:18px;border:2px solid ${rel.color};border-radius:16px;background:#1d2d37;text-align:center">
      <div style="font-size:44px;line-height:1.1">${rel.emoji}</div>
      <h3 style="margin:6px 0 2px">信奉「${religionName(rel.id)}」？</h3>
      <div style="color:${rel.color};font-weight:700">${rel.focus}方向</div>
      <p class="small">${rel.lore}</p>
      <div style="text-align:left">${rel.levels.map((l, i) => `<div style="padding:6px 8px;margin:4px 0;border-radius:8px;border:1px solid var(--line)"><b>Lv.${i + 1} ${l.title}</b>（${l.cost} ⛪）<br><span class="small">${l.desc}</span></div>`).join('')}</div>
      <p class="small" style="color:var(--red)">選定後不能更換，其餘三種宗教將無法再選擇。</p>
      <div style="display:flex;gap:10px;justify-content:center"><button class="religion-confirm-no">再想想</button><button class="religion-confirm-yes primary">確定信奉</button></div>
    </div>`;
    box.appendChild(overlay);
    overlay.querySelector('.religion-confirm-no').addEventListener('click', () => overlay.remove());
    overlay.querySelector('.religion-confirm-yes').addEventListener('click', () => { overlay.remove(); startChoosing(btn); });
  }));

  function startChoosing(btn) {
    if (choosing) return;
    choosing = true;
    const box = el.querySelector('.religion-choices').getBoundingClientRect();
    const me = btn.getBoundingClientRect();
    const dx = (box.left + box.width / 2) - (me.left + me.width / 2);
    const dy = (box.top + box.height / 2) - (me.top + me.height / 2);
    const rel = getReligion(btn.dataset.religion);
    el.querySelectorAll('.religion-choice').forEach(other => {
      other.disabled = true;
      if (other === btn) return;
      other.style.opacity = '0'; other.style.transform = 'scale(.85)';
    });
    btn.style.zIndex = 2;
    btn.style.boxShadow = `0 0 32px ${rel.color}aa`;
    btn.style.transform = `translate(${dx}px, ${dy}px) scale(1.08)`;
    setTimeout(() => {
      choosing = false;
      chooseReligion(rel.id);
      if (onChanged) onChanged();
      document.querySelector('.religion-detail')?.animate([{ opacity: 0, transform: 'scale(.92)' }, { opacity: 1, transform: 'scale(1)' }], { duration: 450, easing: 'ease-out' });
    }, 1100);
  }
}
