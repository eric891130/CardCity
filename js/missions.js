// ============================================================================
//  任務系統：任務範本、進度計算、抽任務、逾時處理、發獎勵
// ============================================================================
//  任務範本欄位：
//    id, title, desc
//    kind     'build' 建造（building 為建築 id 或 '__variety__'；以「城市」為單位計算，獎勵給完成的那座城市）
//             'tech' / 'culture' 解鎖新的科技 / 文化節點（只算接到任務之後才解鎖的）
//             'population' 全帝國人口增加量
//    target   目標數量
//    reward   { gold, food, production, techPoints, culturePoints }；food / production 給完成任務的城市
//    timeLimit（選填）挑戰任務的回合數；逾時只會換掉任務，沒有任何懲罰
//    chain    （只用於任務鏈）{ id, name, index, total }
// ============================================================================
import { state } from './state.js';
import { getCities, capitalCity, getCity, cityLabel } from './cities.js';

export const MISSION_TEMPLATES = [
  // --- 建造類 ---
  { id: 'farm3', title: '糧食保障', desc: '在同一座城市建造 3 座農田。', kind: 'build', building: 'farm', target: 3, reward: { gold: 5, food: 8 } },
  { id: 'lumber2', title: '木材供應', desc: '在同一座城市建造 2 座伐木場。', kind: 'build', building: 'lumbermill', target: 2, reward: { gold: 3, production: 4 } },
  { id: 'tent3', title: '安居樂業', desc: '在同一座城市建造 3 座營地。', kind: 'build', building: 'tent', target: 3, reward: { food: 6, production: 3 } },
  { id: 'pasture2', title: '牧草豐美', desc: '在同一座城市建造 2 座牧場。', kind: 'build', building: 'pasture', target: 2, reward: { food: 10 } },
  { id: 'warehouse1', title: '囤積物資', desc: '在同一座城市建造 1 座糧倉。', kind: 'build', building: 'warehouse', target: 1, reward: { gold: 4, production: 5 } },
  { id: 'variety4', title: '多元城市', desc: '在同一座城市建造至少 4 種不同類型的建築。', kind: 'build', building: '__variety__', target: 4, reward: { gold: 10, production: 5 } },
  // --- 科技 / 文化類 ---
  { id: 'tech1', title: '求知若渴', desc: '解鎖 1 個新的科技節點。', kind: 'tech', target: 1, reward: { gold: 6, culturePoints: 4 } },
  { id: 'culture1', title: '文化萌芽', desc: '解鎖 1 個新的文化節點。', kind: 'culture', target: 1, reward: { gold: 6, techPoints: 4 } },
  // --- 挑戰類（有時限，失敗不懲罰）---
  { id: 'rush_farm', title: '搶收挑戰', desc: '6 回合內，在同一座城市建造 2 座農田。', kind: 'build', building: 'farm', target: 2, timeLimit: 6, reward: { gold: 12, food: 12 } },
  { id: 'pop_boom', title: '人口成長挑戰', desc: '10 回合內，全國人口增加 4 人。', kind: 'population', target: 4, timeLimit: 10, reward: { gold: 15, food: 10 } }
];

// 任務鏈：一條鏈中的任務會依序出現，而且比一般任務優先
export const MISSION_CHAINS = [
  {
    id: 'foundation', name: '城市奠基',
    steps: [
      { title: '第一片農田', desc: '在同一座城市建造 2 座農田。', kind: 'build', building: 'farm', target: 2, reward: { gold: 5, food: 5 } },
      { title: '人們聚居', desc: '在同一座城市建造 2 座營地。', kind: 'build', building: 'tent', target: 2, reward: { gold: 5, production: 3 } },
      { title: '伐木開路', desc: '在同一座城市建造 1 座伐木場。', kind: 'build', building: 'lumbermill', target: 1, reward: { gold: 6, production: 4 } },
      { title: '智慧的火花', desc: '解鎖 1 個新的科技節點。', kind: 'tech', target: 1, reward: { gold: 8, culturePoints: 4 } },
      { title: '城市成形', desc: '在同一座城市建造至少 4 種不同類型的建築。', kind: 'build', building: '__variety__', target: 4, reward: { gold: 20, food: 10, production: 8, techPoints: 5, culturePoints: 5 } }
    ]
  }
];

const chainStepTemplate = (chain, index) => {
  const step = chain.steps[index];
  return { ...step, id: `chain_${chain.id}_${index}`, title: `【${chain.name} ${index + 1}/${chain.steps.length}】${step.title}`, chain: { id: chain.id, name: chain.name, index, total: chain.steps.length } };
};

export function findMissionTemplate(id) {
  const plain = MISSION_TEMPLATES.find(m => m.id === id);
  if (plain) return plain;
  for (const chain of MISSION_CHAINS) {
    for (let i = 0; i < chain.steps.length; i++) if (`chain_${chain.id}_${i}` === id) return chainStepTemplate(chain, i);
  }
  return null;
}

// ----- 進度 -----
function cityBuildingCount(cityId, building) {
  const cells = state.board.filter(c => c.cityId === cityId && c.building);
  if (building === '__variety__') return new Set(cells.map(c => c.building)).size;
  return cells.reduce((total, c) => total + (c.building === building ? (c.level || 1) : 0), 0);
}

const metric = m => m.kind === 'tech' ? (state.unlockedTechs || []).length
  : m.kind === 'culture' ? (state.unlockedCultures || []).length
  : m.kind === 'population' ? getCities().reduce((t, c) => t + (Number(c.currentPopulation) || 0), 0)
  : 0;

function createMission(template) {
  const mission = { ...template, reward: { ...template.reward }, instanceId: globalThis.crypto?.randomUUID ? crypto.randomUUID() : String(Math.random()), startTurn: state.turn };
  if (mission.kind === 'build') {
    mission.baselines = {};
    for (const city of getCities()) mission.baselines[city.id] = cityBuildingCount(city.id, mission.building);
  } else {
    mission.baseline = metric(mission);
  }
  return mission;
}

// 回傳 { progress, cityId }；cityId 是「完成任務的城市」（獎勵給它）
export function missionProgress(m) {
  if (m.done) return { progress: m.target, cityId: m.doneCityId ?? capitalCity()?.id };
  let progress = 0, cityId = capitalCity()?.id;
  if (m.kind === 'build') {
    for (const city of getCities()) {
      const gained = cityBuildingCount(city.id, m.building) - (m.baselines?.[city.id] || 0);
      if (gained > progress) { progress = gained; cityId = city.id; }
    }
  } else {
    progress = Math.max(0, metric(m) - (m.baseline || 0));
  }
  if (progress >= m.target) { m.done = true; m.doneCityId = cityId; }
  return { progress, cityId };
}

export const missionFinished = m => missionProgress(m).progress >= m.target;
export const missionTurnsLeft = m => m.timeLimit ? Math.max(0, m.startTurn + m.timeLimit - state.turn) : null;

// ----- 抽任務 -----
const shuffled = list => { const a = [...list]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const templateKey = m => m.chain ? `${m.chain.id}` : m.id;

// 下一個尚未出現的任務鏈任務；沒有就回 null
function nextChainTemplate(active) {
  state.missionChains = state.missionChains || {};
  for (const chain of MISSION_CHAINS) {
    const index = state.missionChains[chain.id] || 0;
    if (index >= chain.steps.length) continue;
    if (active.some(m => m.chain?.id === chain.id)) continue;
    return chainStepTemplate(chain, index);
  }
  return null;
}

function pickMissionTemplate(active, avoidKey = null) {
  const chain = nextChainTemplate(active);
  if (chain) return chain;
  const activeKeys = active.map(templateKey);
  const pool = MISSION_TEMPLATES.filter(t => !activeKeys.includes(t.id) && t.id !== avoidKey);
  return shuffled(pool.length ? pool : MISSION_TEMPLATES)[0] || null;
}

// 補滿任務到 count 個（任務鏈任務優先）
export function getRandomMissions(count) {
  const missions = [];
  while (missions.length < count) {
    const template = pickMissionTemplate(missions);
    if (!template) break;
    missions.push(createMission(template));
  }
  return missions;
}

// 領獎勵後換一個新任務
export function replaceMission(index) {
  const others = state.activeMissions.filter((_, i) => i !== index);
  const template = pickMissionTemplate(others, state.activeMissions[index].id);
  if (template) state.activeMissions[index] = createMission(template);
  else state.activeMissions.splice(index, 1);
}

export function rewardText(reward, toCity = false) {
  const parts = [];
  if (reward.gold) parts.push(`${reward.gold} ◈ 金幣`);
  if (reward.food) parts.push(`${reward.food} 糧食`);
  if (reward.production) parts.push(`${reward.production} 生產力`);
  if (reward.techPoints) parts.push(`${reward.techPoints} 科技點`);
  if (reward.culturePoints) parts.push(`${reward.culturePoints} 文化點`);
  return parts.join('、') + (toCity && (reward.food || reward.production) ? '（糧食與生產力給完成任務的城市）' : '');
}

// 領取獎勵；回傳 { text } 或 null（尚未達成）
export function claimMissionReward(instanceId) {
  const index = state.activeMissions.findIndex(m => m.instanceId === instanceId);
  if (index === -1) return null;
  const m = state.activeMissions[index];
  const { progress, cityId } = missionProgress(m);
  if (progress < m.target) return null;
  const city = getCity(cityId) || capitalCity();
  const r = m.reward || {};
  state.gold += r.gold || 0;
  state.techPoints += r.techPoints || 0;
  state.culturePoints += r.culturePoints || 0;
  if (city) {
    if (r.food) city.storedFood = Math.max(city.storedFood, Math.min(city.maxStoredFood || Infinity, city.storedFood + r.food));
    if (r.production) city.production = (Number(city.production) || 0) + r.production;
  }
  if (m.chain) { state.missionChains = state.missionChains || {}; state.missionChains[m.chain.id] = m.chain.index + 1; }
  replaceMission(index);
  return { title: m.title, text: rewardText(r), cityText: city && (r.food || r.production) ? `${cityLabel(city) || ''}` : '', city };
}

// 每回合結算後呼叫：逾時的挑戰任務直接換新（沒有懲罰）；回傳被換掉的任務名稱
export function expireMissions() {
  const expired = [];
  for (let i = 0; i < state.activeMissions.length; i++) {
    const m = state.activeMissions[i];
    if (!m.timeLimit || missionProgress(m).progress >= m.target) continue;
    if (state.turn > m.startTurn + m.timeLimit) { expired.push(m.title); replaceMission(i); }
  }
  return expired;
}
