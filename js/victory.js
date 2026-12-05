// ============================================================================
//  勝利條件：分數 / 科技 / 文化（沒有失敗）
// ============================================================================
//  state.gameOver = true 且 state.victory = 'score' | 'tech' | 'culture' 代表遊戲已經結束。
//  這個模組只讀寫 state 與設定，不 import game.js（避免循環相依）。
// ============================================================================
import { state } from './state.js';
import { CARDS, TECH_TREE, CULTURE_TREE, MAX_TURNS, VICTORY_TYPES, TECH_VICTORY, CULTURE_VICTORY } from './config.js';

const wonderIds = () => Object.keys(CARDS).filter(id => CARDS[id].rarity === 'wonder');
const isBuilt = id => state.board.some(cell => cell.building === id);

export function techVictoryStatus(){
  const { techId, launchBuildingId } = TECH_VICTORY;
  const available = !!techId && !!TECH_TREE[techId] && (!launchBuildingId || !!CARDS[launchBuildingId]);
  if(!available) return { available: false, steps: [] };
  const steps = [{ label: `解鎖科技「${TECH_TREE[techId].name}」`, done: !!TECH_TREE[techId].unlocked }];
  if(launchBuildingId) steps.push({ label: `建成「${CARDS[launchBuildingId].name}」並發射`, done: isBuilt(launchBuildingId) });
  return { available: true, steps, ready: steps.every(step => step.done) };
}

export function cultureVictoryStatus(){
  const node = CULTURE_TREE[CULTURE_VICTORY.finalNodeId];
  const wonders = wonderIds();
  const builtWonders = wonders.filter(isBuilt);
  const steps = [
    { label: `解鎖文化「${node?.name || CULTURE_VICTORY.finalNodeId}」`, done: !!node?.unlocked },
    { label: `建成全部奇觀（${builtWonders.length} / ${wonders.length}）`, done: builtWonders.length === wonders.length }
  ];
  const requirementsMet = steps.every(step => step.done);
  return { available: true, steps, requirementsMet, festivalCost: CULTURE_VICTORY.festivalCost, canHold: requirementsMet && state.culturePoints >= CULTURE_VICTORY.festivalCost && !state.gameOver };
}

export function declareVictory(type){
  if(state.gameOver) return false;
  state.gameOver = true;
  state.victory = type;
  return true;
}

// 每回合結算後呼叫：回合數到了（分數勝利）、科技路線準備完成（科技勝利）
export function checkVictories(){
  if(state.gameOver) return false;
  if(techVictoryStatus().ready) return declareVictory('tech');
  if(state.turn > MAX_TURNS) return declareVictory('score');
  return false;
}

// 文化勝利：花費文化點舉辦世界文化盛典
export function holdCultureFestival(){
  const status = cultureVictoryStatus();
  if(!status.canHold) return false;
  state.culturePoints -= status.festivalCost;
  return declareVictory('culture');
}

export function victoryTitle(type){ return `${VICTORY_TYPES[type]?.icon || '🎉'} ${VICTORY_TYPES[type]?.name || '勝利'}`; }
export function victoryText(type){
  if(type === 'tech') return '宇宙飛船成功升空，你的文明邁向了星辰大海！';
  if(type === 'culture') return '世界文化盛典萬邦來朝，你的城市成為人類文化的燈塔！';
  return `你成功帶領城市走完了 ${MAX_TURNS} 回合！`;
}

// ===== 「勝利目標」分頁 =====
const stepList = steps => `<ul class="victory-steps">${steps.map(step => `<li class="${step.done ? 'done' : ''}">${step.done ? '✅' : '⬜'} ${step.label}</li>`).join('')}</ul>`;
export function renderVictoryTab(){
  const box = document.getElementById('victoryContainer');
  if(!box) return;
  const left = Math.max(0, MAX_TURNS - state.turn + 1);
  const tech = techVictoryStatus(), culture = cultureVictoryStatus();
  const done = state.victory;
  const card = (type, body, extra = '') => `<article class="victory-card${done === type ? ' won' : ''}"><h3>${VICTORY_TYPES[type].icon} ${VICTORY_TYPES[type].name}</h3>${body}${extra}</article>`;
  box.innerHTML =
    card('score', `<p>玩到第 ${MAX_TURNS} 回合結束時自動勝利。</p><div class="victory-progress"><i style="width:${Math.min(100, (state.turn - 1) / MAX_TURNS * 100)}%"></i></div><small>目前第 ${Math.min(state.turn, MAX_TURNS)} 回合，還剩 ${left} 回合</small>`) +
    card('tech', tech.available
      ? `<p>完成下列步驟即可發射宇宙飛船並獲勝。</p>${stepList(tech.steps)}`
      : `<p>解鎖科技樹後段的節點、建造並發射宇宙飛船即可獲勝。</p><small class="victory-locked">🔒 科技樹尚未開放到這一步</small>`) +
    card('culture', `<p>集齊文化與奇觀，再舉辦世界文化盛典即可獲勝。</p>${stepList(culture.steps)}<p class="victory-festival">🎆 世界文化盛典：花費 <b>${culture.festivalCost}</b> 文化點（目前 ${state.culturePoints}）</p>`,
      `<button id="cultureFestivalBtn" class="primary" ${culture.canHold ? '' : 'disabled'}>舉辦世界文化盛典</button>`);
}
