import { state, playSound, message } from './state.js';
import { RARITY_CONFIG , CARDS, LANDFORM_NAMES, BIOME_NAMES, TERRAIN_NAMES, SHOP_ITEMS, MISSION_POOL, cardPool, MAX_TURNS, SIZE, OUTPUTS, BASE_PER_TURN, BASE_CITY_PER_TURN, TECH_TREE , CULTURE_TREE } from './config.js';
import { CAPITAL_ID, TOWN_CENTER_ID, townCenterRadius, createCity, cityOfCell, activeCity, capitalCity, sumCities, cityLabel, claimCityRange, nextCityId } from './cities.js';
import { countBuilding, uniqueBuildingTypes, hasRiver } from './board.js';
import { computeCellStats, computeOnBuild, unlockedBuildingIds, activeTreeEffects } from './effects.js';
import { checkVictories } from './victory.js';
import { generateMap, generateMapAsync, randomSeed } from './mapgen.js';
import { enqueueConstruction, reorderProductionProject } from './production.js';
import { assignedWorkers, assignedPopulation, assignWorkers, maxAssignableWorkers, normalizeWorkerAssignments, seedLegacyWorkers } from './workers.js';
import { UNIT_TYPES, enqueueUnitProduction, advanceUnitMovement, orderUnitMovement, canFoundCityWithSettler } from './units.js';

export function rand(a){return a[Math.floor(Math.random()*a.length)]}
export function shuffle(a){let b=[...a];for(let i=b.length-1;i>0;i--){let j=Math.floor(Math.random()*(i+1));[b[i],b[j]]=[b[j],b[i]]}return b}
export function newCard(id){return {id:crypto.randomUUID?crypto.randomUUID():String(Date.now()+Math.random()),type:id}}

// ===== 地圖生成 =====
// 實際的流程在 mapgen.js：種子 → 高度場與地形 → 河流 → 濕度 / 溫度 → 地貌 → 起始位置 → 品質檢查。
// terrainMap(seed)：同一個種子永遠生出同一張地圖；沒給種子就隨機挑一個。
// 回傳棋盤陣列；種子、重試次數與品質檢查結果可用 getLastMapInfo() 取得。
let lastMapInfo = null;
export function terrainMap(seed){
  const result = generateMap(seed === undefined ? randomSeed() : seed);
  lastMapInfo = { seed: result.seed, attempts: result.attempts, ok: result.ok, checks: result.checks };
  return result.map;
}
// 與 terrainMap 相同，但會回報進度（供載入進度條使用）
export async function terrainMapAsync(seed, onProgress){
  const result = await generateMapAsync(seed === undefined ? randomSeed() : seed, onProgress);
  lastMapInfo = { seed: result.seed, attempts: result.attempts, ok: result.ok, checks: result.checks };
  return result.map;
}
export function getLastMapInfo(){ return lastMapInfo; }

// 建築放置限制：地形與地貌分開判斷；未設定的欄位代表不限。
export function matchesLand(cell, card){
  const landformOK = !card.landforms || card.landforms.includes(cell.landform);
  const biomeOK = !card.biomes || card.biomes.includes(cell.biome);
  const riverOK = !card.requiresRiver || hasRiver(cell);
  return landformOK && biomeOK && riverOK;
}
export function landDescription(cell){
  return `${LANDFORM_NAMES[cell.landform] || cell.landform}・${BIOME_NAMES[cell.biome] || cell.biome}`;
}


// 各種「依 OUTPUTS 建立的空記錄」：scores / bonusScore 的 key 就是 OUTPUTS 裡 group:'score' 的 id
// ===== 開局狀態 =====
// 一局遊戲的完整初始狀態都在這裡建立（主程式、模擬器、測試共用同一份，之後新增欄位只要改這一處）。
//   board               已生成好的棋盤（terrainMap 的結果）；這裡會把整張地圖劃給首都
//   mapSeed             地圖種子
//   unlockedTechs/Cultures  起始已解鎖的節點 id
export function createGameState({ board, mapSeed, unlockedTechs, unlockedCultures }){
  const startingBuildings = board.filter(cell => cell.building);
  const startCenter = board.find(cell => cell.building === TOWN_CENTER_ID);
  for (const cell of board) cell.cityId = null;
  if (startCenter) {
    startCenter.level = 2;
    claimCityRange(board, CAPITAL_ID, startCenter);
  }
  const cities = [createCity(CAPITAL_ID)];
  seedLegacyWorkers(cities, board);
  return {
    turn: 1, gold: 5, faith: 10,
    cities,     // 目前只有首都一座城市
    units: [], selectedUnitId: null,
    activeCityId: CAPITAL_ID,
    bonusScore: zeroScores(), scores: zeroScores(),
    unlockedAchievements: [], achievementScore: 0,
    achievementStartingBuildingCount: startingBuildings.length,
    achievementStartingBuildingTypes: [...new Set(startingBuildings.map(cell => cell.building))],
    perTurn: {},
	techPoints: 0, unlockedTechs,
    culturePoints: 0, unlockedCultures,
    activeMissions: [], board, hand: [], deck: [], shop: [],
    tradePrices: { foodBuy: 7, foodSell: 4, stockPrice: 12, stockHistory: [12], shares: { city: 0 }, cardRefreshCost: 5, cardOffers: [] },
    mapSeed, mapSize: SIZE,
    selected: null, log: [],
    gameOver: false
  };
}

export function zeroScores(){
  const s = {};
  for(const id in OUTPUTS) if(OUTPUTS[id].group === 'score') s[id] = 0;
  return s;
}

// 目前可抽到的卡池 = 基礎卡池 + 已研發科技/文化解鎖的建築（由解鎖旗標即時推導，不修改 cardPool）
export function availableCardPool(){
  let pool = cardPool.filter(id => CARDS[id]?.rarity !== 'wonder');
  const treeEffects = activeTreeEffects();

  // 收集所有被取代的舊建築 ID
  const replacedSet = new Set();
  treeEffects.forEach(e => {
    if (e.type === 'unlockBuilding' && e.mode === 'replacePool' && e.replaces) {
      replacedSet.add(e.replaces);
    }
  });

  treeEffects.forEach(e => {
    if (e.type === 'unlockBuilding') {
      const mode = e.mode || 'addPool';

      if (mode === 'addPool' || mode === 'replacePool') {
        if (!pool.includes(e.target)) pool.push(e.target);
      } else if (mode === 'upgradeOnly') {
        pool = pool.filter(id => id !== e.target);
      }
    }
  });

  // 最終過濾掉所有被取代的舊建築
  return pool.filter(id => !replacedSet.has(id));
}

export function availableWonders(){
  return [...new Set(activeTreeEffects()
    .filter(effect => effect.type === 'unlockWonder' && CARDS[effect.target]?.rarity === 'wonder')
    .map(effect => effect.target))];
}

export function isWonderUnlocked(wonderId){
  return availableWonders().includes(wonderId);
}

export function wonderAlreadyStarted(wonderId){
  return state.board.some(cell => cell.building === wonderId || cell.construction?.wonderId === wonderId || cell.construction?.buildingId === wonderId);
}

// 判斷某個建築目前是否「已解鎖」（可用於升級檢核或抽卡）
export function isBuildingUnlocked(buildingId) {
  // 1. 如果在初始基礎卡池中，預設已解鎖[cite: 7]
  if (cardPool.includes(buildingId)) return true;

  // 2. 檢查這個建築是否被科技樹或文化樹所控制（也就是說，它需要透過研發解鎖）
  let isControlledByTech = false;
  const allTrees = [TECH_TREE, CULTURE_TREE];
  
  for (const tree of allTrees) {
    for (const techId in tree) {
      const node = tree[techId];
      if (node.effects && node.effects.some(e => e.type === 'unlockBuilding' && e.target === buildingId)) {
        isControlledByTech = true;
        break;
      }
    }
    if (isControlledByTech) break;
  }

  // 💡 關鍵修正：
  // 如果該建築受科技/文化樹控制，必須嚴格檢查玩家是否已經研發了該科技（activeTreeEffects 是否包含它）
  if (isControlledByTech) {
    const activeEffects = activeTreeEffects();
    return activeEffects.some(e => e.type === 'unlockBuilding' && e.target === buildingId);
  }

  // 3. 如果該建築「沒有」被任何科技/文化樹控制，但它是透過其他建築的「升級」取得的目標，則視為解鎖
  for (const id in CARDS) {
    const card = CARDS[id];
    if (card.upgradesTo) {
      const targets = Array.isArray(card.upgradesTo) ? card.upgradesTo : [card.upgradesTo];
      if (targets.includes(buildingId)) {
        return true;
      }
    }
  }

  return false;
}

// 依稀有度權重從目前已解鎖的卡池 (availableCardPool) 中隨機抽出一張卡片
export function drawFromDeck() {
  const pool = availableCardPool(); // 取得目前已解鎖且合法的卡片 ID 陣列
  if (!pool || pool.length === 0) return newCard('house'); // 預防空卡池

  // 將卡池依稀有度分類
  const poolByRarity = { common: [], rare: [], epic: [], legendary: [] };
  pool.forEach(id => {
    const rarity = CARDS[id]?.rarity || 'common';
    if (poolByRarity[rarity]) poolByRarity[rarity].push(id);
    else poolByRarity.common.push(id);
  });

  // 計算目前卡池中「有卡可抽」的稀有度總權重
  let totalWeight = 0;
  const availableRarities = [];

  for (const rarity in RARITY_CONFIG) {
    if (poolByRarity[rarity] && poolByRarity[rarity].length > 0) {
      const w = RARITY_CONFIG[rarity].weight || 10;
      totalWeight += w;
      availableRarities.push({ rarity, weight: w });
    }
  }

  // 隨機決定本次抽卡獲得的稀有度
  let roll = Math.random() * totalWeight;
  let chosenRarity = availableRarities[0].rarity;

  for (const item of availableRarities) {
    roll -= item.weight;
    if (roll <= 0) {
      chosenRarity = item.rarity;
      break;
    }
  }

  // 從該稀有度的候選卡片中等機率隨機抽取一張
  const candidates = poolByRarity[chosenRarity];
  const chosenType = candidates[Math.floor(Math.random() * candidates.length)];

  return newCard(chosenType);
}

export function makeCardOffers(){
  return Array.from({ length: 5 }, () => drawFromDeck().type);
}

export function refreshCardShop(){
  if(state.gameOver) return false;
  const prices = state.tradePrices;
  prices.cardRefreshCost ??= 5;
  if(state.gold < prices.cardRefreshCost){
    message(`金幣不足！刷新卡牌商店需要 ${prices.cardRefreshCost} ◈。`, true);
    return false;
  }
  const paid = prices.cardRefreshCost;
  state.gold -= paid;
  prices.cardRefreshCost += 5;
  prices.cardOffers = makeCardOffers();
  playSound('page');
  addLog(`刷新卡牌商店（-${paid} ◈；下次刷新費用 ${prices.cardRefreshCost} ◈）。`);
  return true;
}

// 商店只存 {id, locked}，不存函式（函式無法 JSON 存檔），顯示/購買時再從 SHOP_ITEMS 查表
export function makeShop(){return shuffle(SHOP_ITEMS).slice(0, 3).map(item => ({ id: item.id, locked: false }));}
// 重新整理商店：保留鎖定的商品，其餘重抽補滿 3 格（回合開始與手動刷新共用）
export function rebuildShop(){
  const locked = (state.shop || []).filter(i => i.locked);
  const lockedIds = new Set(locked.map(i => i.id));
  const fresh = makeShop().filter(i => !lockedIds.has(i.id));
  const next = [...locked];
  while(next.length < 3 && fresh.length) next.push(fresh.pop());
  state.shop = next;
}
export function addLog(msg){state.log.unshift({turn:state.turn,msg});state.log=state.log.slice(0,12)}

export function getRandomMissions(count, excludeIds = []) {
  let available = MISSION_POOL.filter(m => !excludeIds.includes(m.id));
  if (available.length < count) available = [...MISSION_POOL];
  let shuffled = shuffle(available);
  return shuffled.slice(0, count).map(m => ({ 
    ...m, 
    instanceId: crypto.randomUUID ? crypto.randomUUID() : String(Math.random()),
    baseline: (state && state.board) ? (m.building === '__variety__' ? uniqueBuildingTypes() : countBuilding(m.building)) : 0
  }));
}

// ===== 重新計算整個帝國 =====
// 每格的產出（cell.stats）由 effects.js 算出；這裡負責把它們加總到「正確的那一層」：
//   帝國層級（OUTPUTS 的 scope:'empire'）→ state.perTurn / state.scores（所有城市共用）
//   城市層級（scope:'city'）            → 該格所屬城市的 city.perTurn、人口容量、存糧上限、可用工人…
// 每格屬於哪座城市由 cell.cityId 決定（見 cities.js）。
export function calculate(){
  normalizeWorkerAssignments(state.cities, state.board);
  computeCellStats(state.board);

  const rows = new Map();     // 城市 id → 該城市的累計
  for(const city of state.cities) rows.set(city.id, {
    perTurn: {}, popBonus: 0, usedPop: 0, workerCount: 0, maxFoodBonus: 0,
    reservedPop: 0
  });
  const empire = {}, scores = {};
  for(const id in OUTPUTS){
    const o = OUTPUTS[id];
    if(o.group === 'resource'){
      if(o.scope === 'city') for(const row of rows.values()) row.perTurn[id] = BASE_CITY_PER_TURN[id] || 0;
      else empire[id] = BASE_PER_TURN[id] || 0;
    }
    if(o.group === 'score') scores[id] = (state.bonusScore && state.bonusScore[id]) || 0;
  }
  let totalUpkeep = 0; // 累計全帝國建築維護費

  for(const c of state.board){
    if(!c.building) continue;
    const city = cityOfCell(c);
    const row = city && rows.get(city.id);
    if(!row) continue;
    for(const id in OUTPUTS){
      if(OUTPUTS[id].group !== 'resource') continue;
      (OUTPUTS[id].scope === 'city' ? row.perTurn : empire)[id] += c.stats[id];
    }
    for(const id in scores) scores[id] += c.stats[id];
    row.popBonus += c.stats.population;
    row.maxFoodBonus += (c.stats.maxFood || 0);
    row.usedPop += assignedPopulation(c);
    row.workerCount += assignedWorkers(c);

    // 計算該建築的維護費（隨等級倍增）
    const cardDef = CARDS[c.building];
    if(cardDef && cardDef.upkeep) totalUpkeep += cardDef.upkeep * (c.level || 1);
  }

  // 將總維護費從每回合金幣產出中扣除;每一點實際人口（所有城市加總）提供 1 點金幣收入
  if(empire.gold !== undefined){
    empire.gold -= totalUpkeep;
    empire.gold += state.cities.reduce((total, city) => total + (city.currentPopulation || 0), 0);
  }

  for(const city of state.cities){
    const row = rows.get(city.id);
    city.maxStoredFood = Math.max(10, 25 + row.maxFoodBonus);

    // 人口容量由建築效果與永久加成決定；糧食短缺只影響實際人口，不再永久扣減容量。
    city.maxPopulation = Math.max(0, row.popBonus + (Number(city.bonusPopulation) || 0));
    // 舊存檔若沒有 currentPopulation，先以舊人口容量推定實際人口。
    if(!Number.isFinite(city.currentPopulation)) city.currentPopulation = city.maxPopulation;
    city.currentPopulation = Math.max(0, city.currentPopulation);
    // 人口容量只限制自然成長，不會刪除已存在的居民；超額居民仍可工作並消耗糧食。
    city.usedPop = row.usedPop;
    city.assignedPopulation = row.usedPop;
    city.assignedWorkers = row.workerCount;
    city.reservedPop = row.reservedPop;
    city.population = Math.max(0, city.currentPopulation - row.usedPop);
    city.unassignedWorkers = city.population;
    city.perTurn = row.perTurn;

    // 計算本回合預計增長的人口數（供 UI 顯示用）
    const foodProduction = row.perTurn.food || 0;
    const netFood = foodProduction - city.currentPopulation;
    const foodAfterBalance = city.storedFood + netFood;
    if (foodAfterBalance < 0 || city.currentPopulation >= city.maxPopulation) {
      city.projectedGrowth = 0;
    } else {
      const foodStockGrowth = Math.floor(foodAfterBalance / 10);
      const netFoodGrowth = Math.max(0, Math.floor(netFood));
      const capacityGrowth = Math.max(0, city.maxPopulation - city.currentPopulation);
      city.projectedGrowth = Math.min(foodStockGrowth, netFoodGrowth, capacityGrowth);
    }
  }
  // 帝國每累積 10 位實際人口，每回合各獲得 1 科技點與 1 文化點。
  const populationKnowledge = Math.floor(sumCities('currentPopulation') / 10);
  empire.techPoints = (empire.techPoints || 0) + populationKnowledge;
  empire.culturePoints = (empire.culturePoints || 0) + populationKnowledge;
  state.perTurn = empire;
  state.scores = scores;
}

// ===== 計分（集中管理）=====
// 最終分數 = 所有 group:'score' 的產出加總。想新增分數種類：在 config.js 的 OUTPUTS 加一筆 group:'score' 即可。
export function getScoreBreakdown(){
  let buildingEffectScore = (state.scores && state.scores.buildingScore) || 0;
  
  let rarityScore = 0;
  if (state && state.board) {
    state.board.forEach(cell => {
      if (cell.building) {
        let cardDef = CARDS[cell.building];
        const rConfig = RARITY_CONFIG[cardDef?.rarity] || RARITY_CONFIG.common;
        rarityScore += (rConfig?.score ?? 2) * (cell.level || 1);
      }
    });
  }

  let maxPop = sumCities('maxPopulation') || 1;   // 所有城市的人口上限相加（分城計算會懲罰分散的城市）
  let populationScore = Math.floor(maxPop / 10) * 30;

  let techCultureScore = (getUnlockedTechAndCultureCount() - 2) * 10;
  let achievementScore = state.achievementScore || 0;

  return [
    { key: 'buildingEffect', label: '建築效果分', value: buildingEffectScore },
    { key: 'rarity', label: '建築稀有度分', value: rarityScore },
    { key: 'population', label: '人口規模里程碑', value: populationScore },
    { key: 'techCulture', label: '科技與文化解鎖', value: techCultureScore },
    { key: 'achievement', label: '成就得分', value: achievementScore }
  ];
}

// 計算目前已解鎖的科技與文化節點總數
export function getUnlockedTechAndCultureCount() {
  let count = 0;
  // 假設你的 tech 和 culture 解鎖狀態記錄在 state 裡面 (例如 state.unlockedTechs 與 state.unlockedCultures)
  if (state.unlockedTechs) count += Object.keys(state.unlockedTechs).length;
  if (state.unlockedCultures) count += Object.keys(state.unlockedCultures).length;
  return count;
}

// 綜合計分函式
export function calculateTotalScore(){
  return getScoreBreakdown().reduce((total, item) => total + item.value, 0);
}

// ===== 計分（集中管理）結束=====//

// 工人（可用人口）是城市層級的資源：只問某座城市有沒有；不指定城市時看介面目前選中的城市。
export function canAfford(type, city = activeCity()){
  const d=CARDS[type];
  return !!d && state.gold >= d.cost.gold;
}

// 手牌可用狀態看帝國是否至少有一座城市能支付人口；實際放置仍檢查目標格所屬城市。
export function canAffordAnywhere(type){
  const d = CARDS[type];
  return !!d && state.gold >= d.cost.gold;
}

export function canPlace(card,cell){
  const d=CARDS[card.type];
  if(!d) return false;
  if(cell.construction || d?.rarity === 'wonder') return false;
  if(d.isTownCenter && cell.building) return false;
  if(cell.building){
    if(cell.building !== card.type) return false;
    if(!cityOfCell(cell)) return false;
    const level = cell.level || 1;
    return !state.gameOver && level < 3 && state.gold >= d.cost.gold * (level + 1);
  }
  if(!matchesLand(cell, d)) return false;
  if(d.isTownCenter) return !cityOfCell(cell) && !state.gameOver && state.gold >= d.cost.gold;
  if(!cityOfCell(cell)) return false;
  return canAfford(card.type, cityOfCell(cell));
}

export function queueBuildingConstruction(buildingId, cell){
  const card = CARDS[buildingId];
  const isWonder = card?.rarity === 'wonder';
  if(state.gameOver){ message('遊戲已結束，無法開始施工。', true); return false; }
  if(!card || card.isTownCenter || (isWonder ? !isWonderUnlocked(buildingId) : !availableCardPool().includes(buildingId))){
    message(isWonder ? `尚未解鎖 ${card?.name || '這座奇觀'}，請先完成對應科技或文化節點。` : '此建築尚未解鎖為可建造項目。', true); return false;
  }
  if(isWonder && wonderAlreadyStarted(buildingId)){ message(`${card.name} 已經開始建造或已完成；每局只能建造一座。`, true); return false; }
  if(!cell || cell.building || cell.construction){ message('建設佇列只能指定未占用的空格。', true); return false; }
  const city = cityOfCell(cell);
  if(!city){ message(isWonder ? '奇觀必須建在城鎮中心的建造範圍內。' : '建築必須指定在城鎮中心領地內。', true); return false; }
  if(!matchesLand(cell, card)){
    message(card.requiresRiver && !hasRiver(cell) ? `${card.name} 必須建在有河流流經邊界的格子旁。` : `${card.name} 不能建在${landDescription(cell)}。`, true);
    return false;
  }
  const result = enqueueConstruction(city, cell, buildingId);
  if(result.error){ message(result.error, true); return false; }
  calculate();
  state.inspectedCell = { x:cell.x, y:cell.y };
  playSound('place');
  addLog(`將 ${card.name} 的${isWonder ? '奇觀工地' : '地基'}排入${city.name}建設佇列（需求 ${result.project.productionCost} ⚙️，預估 ${result.project.turnsTotal} 回合；不需金幣）。`);
  message(`${card.name} ${isWonder ? '工地' : '地基'}已排入${city.name}的建設佇列，之後每回合會自動投入生產力。`, false, true);
  return true;
}

export function queueCityUnit(unitType = 'settler', city = activeCity()){
  if(state.gameOver){ message('遊戲已結束，無法生產單位。', true); return false; }
  if(!city || !state.cities?.some(item => item.id === city.id) || !UNIT_TYPES[unitType]) return false;
  const result = enqueueUnitProduction(city, unitType);
  if(result.error){ message(result.error, true); return false; }
  addLog(`將 ${UNIT_TYPES[unitType].name} 排入${city.name}生產佇列（需求 ${result.project.productionCost} ⚙️）。`);
  message(`${UNIT_TYPES[unitType].name} 已排入${city.name}生產佇列；建築佇列完成後會投入剩餘生產力。`, false, true);
  return true;
}

export function moveSelectedUnitTo(unitId, destination){
  if(state.gameOver) return { error:'遊戲已結束，單位無法移動。' };
  const result = orderUnitMovement(unitId, destination, state.board);
  if(result.error) return result;
  const unit = result.unit;
  const type = UNIT_TYPES[unit.type];
  if(result.events?.length){
    for(const text of result.events) addLog(text);
    message(result.events[result.events.length - 1], false, true);
    return result;
  }
  message(result.arrived
    ? `${type.name}已抵達 (${unit.x}, ${unit.y})，剩餘移動力 ${unit.movesLeft}。`
    : `${type.name}移動 ${result.moved} 格，目前位於 (${unit.x}, ${unit.y})；目的地 (${unit.destination.x}, ${unit.destination.y}) 會在後續回合繼續前往。`, false, true);
  return result;
}

export function reorderCityConstruction(city, sourceId, targetId, after = false){
  if(state.gameOver || !city || !state.cities?.some(item => item.id === city.id)) return false;
  const changed = reorderProductionProject(city, sourceId, targetId, after);
  if(changed){
    calculate();
    message('建設佇列順序已更新。', false, true);
  }
  return changed;
}

export function reorderCityProduction(city, sourceId, targetId, after = false){
  if(state.gameOver || !city || !state.cities?.some(item => item.id === city.id)) return false;
  const changed = reorderProductionProject(city, sourceId, targetId, after);
  if(changed){ calculate(); message('生產佇列順序已更新。', false, true); }
  return changed;
}

function completeProductionProject(project, city, cell){
  if(!cell || cell.construction?.projectId !== project.id || cell.building || cityOfCell(cell)?.id !== city.id) return false;
  const card = CARDS[project.buildingId];
  if(!card || card.isTownCenter || !matchesLand(cell, card)) return false;

  calculate(); // 從佇列移除本項目後重算，確認保留中的人口與本項目可如期接手。
  delete cell.construction;
  cell.building = project.buildingId;
  cell.level = 1;
  cell.workers = 0;
  if(cell.biome === 'forest' && !card.preserveForest) cell.biome = 'grassland';
  const gains = computeOnBuild(project.buildingId, cell);
  if(Object.keys(gains).length){
    applyGains(gains, city);
    addLog(`${card.name}建設完成：獲得 ${describeGains(gains)}。`);
  }
  calculate();
  playSound('place');
  addLog(`${city.name}完成建設：${card.name}（${project.x},${project.y}）。`);
  if(card.rarity === 'wonder'){ playSound('win'); addLog(`奇觀 ${card.name} 已完工！`); }
  return true;
}

function advanceCityProductionQueues(cities){
  for(const city of cities){
    city.constructionQueue ||= []; city.unitQueue ||= [];
    city.productionOrder ||= [...city.constructionQueue, ...city.unitQueue].map(project => project.id);
    const buildings = new Map(city.constructionQueue.map(project => [project.id, project]));
    const units = new Map(city.unitQueue.map(project => [project.id, project]));
    for(const project of [...city.constructionQueue, ...city.unitQueue]) if(!city.productionOrder.includes(project.id)) city.productionOrder.push(project.id);
    city.production = Math.max(0, (Number(city.production) || 0) + (Number(city.perTurn?.production) || 0));

    while(city.productionOrder.length){
      const id = city.productionOrder[0], building = buildings.get(id), unitProject = units.get(id);
      const project = building || unitProject;
      if(!project){ city.productionOrder.shift(); continue; }
      const center = unitProject && state.board.find(cell => cell.building === TOWN_CENTER_ID && cityOfCell(cell)?.id === city.id);
      if(unitProject && !center) break;
      const remaining = Math.max(0, project.productionCost - (Number(project.productionSpent) || 0));
      const invested = Math.min(city.production, remaining);
      project.productionSpent = (Number(project.productionSpent) || 0) + invested;
      city.production -= invested;
      if(project.productionSpent + 1e-9 < project.productionCost) break;

      if(building){
        const index = city.constructionQueue.indexOf(project);
        city.constructionQueue.splice(index, 1); city.productionOrder.shift();
        const cell = state.board.find(item => item.x === project.x && item.y === project.y);
        if(!completeProductionProject(project, city, cell)){
          city.constructionQueue.splice(index, 0, project); city.productionOrder.unshift(id);
          city.production += project.productionCost - project.productionSpent;
          if(cell?.construction?.projectId === id) cell.construction.waitingForPlacement = true;
          break;
        }
      } else {
        city.unitQueue.splice(city.unitQueue.indexOf(project), 1); city.productionOrder.shift();
        const type = UNIT_TYPES[project.unitType];
        state.units.push({ id:project.id, type:project.unitType, cityId:city.id, x:center.x, y:center.y, movesLeft:type.movement, destination:null });
        addLog(`訓練完成：${type.name}，已部署至 (${center.x}, ${center.y})。`);
      }
    }

    let workAhead = 0;
    for(const id of city.productionOrder){
      const project = buildings.get(id) || units.get(id); if(!project) continue;
      const remaining = Math.max(0, project.productionCost - (Number(project.productionSpent) || 0));
      project.turnsRemaining = remaining ? Math.max(1, Math.ceil(Math.max(0, workAhead + remaining - city.production) / Math.max(1, Number(city.perTurn?.production) || 1))) : 0;
      const cell = buildings.has(id) ? state.board.find(item => item.x === project.x && item.y === project.y) : null;
      if(cell?.construction?.projectId === id){
        cell.construction.queued = id !== city.productionOrder[0];
        cell.construction.turnsRemaining = project.turnsRemaining;
      }
      workAhead += remaining;
    }
  }
}

function snapshotTotals(city){
  const t = {
    foodNet: city.perTurn.food - city.currentPopulation, // 該城市的糧食淨值 = 產出 − 實際人口消耗
    freePop: city.population,                           // 該城市的可用人口（已扣除建築與佇列預留）
    production: city.perTurn.production || 0
  };
  for(const id in state.perTurn) if(id !== 'food') t[id] = state.perTurn[id];
  for(const id in state.scores) t[id] = state.scores[id];
  return t;
}

// 預覽「把這張卡放在這格」的結果，不會改動遊戲狀態：
//   reason → 無法建造的原因（null 代表可以建造；資源不足時仍會附上 delta 供規劃）
//   delta  → 放置後「整個城市」的變化：每回合資源（含對鄰近建築的加成 / 人口消耗）與最終分數
//   once   → 建造當下的一次性獲得 { output: 數量 }，沒有就是 null
// 作法：暫時放上建築 → calculate() 取得放置後的總量 → 還原並再算一次，與放置前相減。
export function previewPlacement(card, cell){
  const d = CARDS[card.type];
  const result = { reason:null, delta:null, once:null, upgrade:null };
  if(cell.construction){ result.reason = '這格正在建造奇觀，暫時不能放置其他建築。'; return result; }
  if(d.rarity === 'wonder'){ result.reason = '奇觀請從奇觀分頁選擇後開始建造。'; return result; }
  if(d.isTownCenter){
    if(cell.building || cell.construction) result.reason = '城鎮中心只能建在空地上。';
    else if(cityOfCell(cell)) result.reason = '此地已屬於其他城市的領地，城鎮中心需建在未劃分土地上。';
    else if(!matchesLand(cell, d)) result.reason = `城鎮中心不能建在${landDescription(cell)}。`;
    else if(state.gameOver) result.reason = '遊戲已結束。';
    else if(state.gold < d.cost.gold) result.reason = `金幣不足（需要 ${d.cost.gold} ◈，目前 ${state.gold} ◈）。`;
    else { result.cityFounding = true; result.cityRadius = townCenterRadius(1); }
    return result;
  }
  const city = cityOfCell(cell);   // 這格屬於哪座城市：工人、糧食都看它
  if(!city){ result.reason = '此格不在任何城鎮中心的範圍內。'; return result; }
  const isLevelUpgrade = cell.building === card.type;
  if(isLevelUpgrade){
    const level = cell.level || 1;
    result.upgrade = { cardCost:d.cost.gold, extraCost:d.cost.gold * level, totalCost:d.cost.gold * (level + 1), nextLevel:level + 1 };
  }

  if(cell.building && !isLevelUpgrade){ result.reason = '這格已有不同類型的建築；只能用相同建築卡升級。'; return result; }
  if(isLevelUpgrade && (cell.level || 1) >= 3){ result.reason = '建築已達 Lv.3，無法再升級。'; return result; }
  if(!cell.building && !matchesLand(cell, d)){ result.reason = d.requiresRiver && !hasRiver(cell) ? `${d.name}必須建在有河流流經邊界的格子旁。` : `${d.name}不能建在${landDescription(cell)}。`; return result; }
  if(state.gameOver) result.reason = '遊戲已結束。';
  else if(isLevelUpgrade && state.gold < d.cost.gold * ((cell.level || 1) + 1)) result.reason = `金幣不足（卡牌費 ${d.cost.gold} ◈，升級費 ${d.cost.gold * (cell.level || 1)} ◈，合計 ${d.cost.gold * ((cell.level || 1) + 1)} ◈）。`;
  else if(!isLevelUpgrade && state.gold < d.cost.gold) result.reason = `金幣不足（需要 ${d.cost.gold} ◈，目前 ${state.gold} ◈）。`;

  calculate();
  const before = snapshotTotals(city);
  const prevBuilding = cell.building, prevLevel = cell.level, prevBiome = cell.biome, prevWorkers = cell.workers;
  try{
    cell.building = card.type;
    cell.level = isLevelUpgrade ? (cell.level || 1) + 1 : 1;
    if(!isLevelUpgrade) cell.workers = 0;
    if(!isLevelUpgrade && cell.biome === 'forest' && !d.preserveForest ) cell.biome = 'grassland'; // 開發森林後保留地形，只把地貌改為草原
    calculate();
    const after = snapshotTotals(city);
    result.delta = {};
    for(const k in before) result.delta[k] = after[k] - before[k];
  } finally {
    cell.building = prevBuilding;
    cell.level = prevLevel;
    cell.biome = prevBiome;
    cell.workers = prevWorkers;
    calculate();
  }

  if(!isLevelUpgrade){   // 同卡升級不會觸發一次性效果
    const gains = computeOnBuild(card.type, cell);
    if(Object.keys(gains).length) result.once = gains;
  }
  return result;
}

// ===== 建造時的一次性獲得 =====
// 資源類直接加進對應的欄位：帝國層級（金幣 / 點數）加在 state，城市層級（存糧）加在 city；分數類永久記在 state.bonusScore。
function applyGains(gains, city){
  for(const id in gains){
    const o = OUTPUTS[id];
    if(!o) continue;
    if(o.group === 'resource') (o.scope === 'city' ? city : state)[o.stateKey] += gains[id];
    else if(o.group === 'score') state.bonusScore[id] = (state.bonusScore[id] || 0) + gains[id];
  }
}
function describeGains(gains){
  return Object.keys(gains).map(id => {
    const o = OUTPUTS[id];
    return o.group === 'score' ? `最終${o.label} +${gains[id]}` : `${gains[id]} ${o.label}`;
  }).join('、');
}

export function foundCity(cell, unitId = state.selectedUnitId){
  const center = CARDS[TOWN_CENTER_ID];
  if(state.gameOver){ message('遊戲已結束，無法建立城市。', true); return false; }
  const unit = state.units?.find(item => item.id === unitId);
  if(!unit || unit.type !== 'settler'){ message('必須選取一名開拓者才能建立城市。', true); return false; }
  if(unit.destination){ message('開拓者尚未抵達指定地點。', true); return false; }
  if(!canFoundCityWithSettler(unitId, cell)){
    if(!cell || cell.building || cell.construction) message('城鎮中心只能建在空格上。', true);
    else if(cityOfCell(cell)) message('開拓者必須位於尚未劃分的土地上才能建立城市。', true);
    else if(!matchesLand(cell, center)) message(`城鎮中心不能建在${landDescription(cell)}。`, true);
    else message('開拓者必須先移動到選定格子，才能建立城市。', true);
    return false;
  }

  const id = nextCityId(), city = createCity(id, { name:`城市 ${id}`, currentPopulation:1 });
  state.cities.push(city);
  state.units = state.units.filter(item => item.id !== unit.id);
  state.selectedUnitId = null;
  cell.building = TOWN_CENTER_ID; cell.level = 1; cell.cityId = id;
  claimCityRange(state.board, id, cell);
  state.activeCityId = id;
  state.selected = null;
  calculate();
  playSound('place');
  addLog(`建造了 Lv.1 城鎮中心，建立${city.name}，取得周圍 ${townCenterRadius(cell.level)} 格內尚未劃分的土地。`);
  message(`新城市「${city.name}」成立！`, false, true);
  return true;
}

export function upgradeTownCenter(){
  const inspected = state.inspectedCell;
  const cell = inspected && state.board.find(item => item.x === inspected.x && item.y === inspected.y);
  if(!cell || cell.building !== TOWN_CENTER_ID){ message('未選取有效的城鎮中心。', true); return false; }
  if(state.gameOver){ message('遊戲已結束，無法升級城鎮中心。', true); return false; }
  const level = Math.max(1, Math.min(3, Math.floor(cell.level || 1)));
  if(level >= 3){ message('城鎮中心已達最高等級 Lv.3。', true); return false; }
  // 沿用一般建築升級的總費用：卡牌費 + 等級升級費；城鎮中心沒有手牌卡，直接支付總額。
  const cost = CARDS[TOWN_CENTER_ID].cost.gold * (level + 1);
  if(state.gold < cost){ message(`金幣不足！城鎮中心升級至 Lv.${level + 1} 需要 ${cost} ◈。`, true); return false; }
  state.gold -= cost;
  cell.level = level + 1;
  claimCityRange(state.board, cell.cityId, cell);
  calculate();
  playSound('upgrade');
  message(`城鎮中心升級至 Lv.${cell.level}，城市領地擴大至半徑 ${townCenterRadius(cell.level)} 格。`, false, true);
  addLog(`城鎮中心（${cityOfCell(cell)?.name || '城市'}）升級至 Lv.${cell.level}（-${cost} ◈），領地半徑擴大至 ${townCenterRadius(cell.level)} 格。`);
  return true;
}

export function placeCard(card,cell){
  if(state.gameOver)return false;
  let d=CARDS[card.type];
  if(cell.construction){ message('這格正在建造奇觀，暫時不能放置其他建築。', true); return false; }
  if(d.rarity === 'wonder'){ message('奇觀請從奇觀分頁選擇後開始建造。', true); return false; }
  if(d.isTownCenter){
    if(!foundCity(cell, state.selectedUnitId)) return false;
    state.hand = state.hand.filter(c => c.id !== card.id);
    return true;
  }
  if(cell.building){
    if(cell.building === card.type) return upgradeBuildingWithCard(card, cell);
    message('這格已經有不同類型的建築；選擇相同類型的卡牌才能升級。',true);
    return false;
  }
  if(!cityOfCell(cell)){message('此格不在任何城鎮中心的建造範圍內。',true);return false;}
  if(!matchesLand(cell, d)){message(d.requiresRiver && !hasRiver(cell) ? `${d.name}必須建在有河流流經邊界的格子旁。` : `${d.name}不能建在${landDescription(cell)}。`,true);return false;}
  if(state.gold < d.cost.gold){message('金幣不足！',true);return false;}
  const city = cityOfCell(cell);

  state.gold -= d.cost.gold;
  cell.building=card.type;
  cell.level=1;
  cell.workers=0;
  if(cell.biome==='forest' && !d.preserveForest ) cell.biome='grassland';
  const gains = computeOnBuild(card.type, cell);
  if(Object.keys(gains).length){
    applyGains(gains, city);
    addLog(`${d.name} 建造完成：獲得 ${describeGains(gains)}。`);
  }
  state.hand=state.hand.filter(c=>c.id!==card.id);
  state.selected=null;
  playSound('place');
  calculate();
  addLog(`建造了 ${d.name}（-${d.cost.gold} ◈）。`);
  message(`成功建造 ${d.name}！`,false,true);
  return true;
}

export function upgradeBuildingWithCard(card, cell){
  if(state.gameOver) return false;
  if(!cell?.building || cell.building !== card.type){ message('只能用相同類型的建築卡升級。', true); return false; }
  const d = CARDS[cell.building];
  if(d.isTownCenter){ message('城鎮中心不能升級。', true); return false; }
  if(d.rarity === 'wonder'){ message(`${d.name} 是奇觀，不能升級。`, true); return false; }
  if(!cityOfCell(cell)){ message('建築升級必須位於城市領地內。', true); return false; }
  const level = cell.level || 1;
  if(level >= 3){ message(`${d.name} 已達最高等級 Lv.3。`, true); return false; }

  const cardCost = d.cost.gold;
  const upgradeCost = cardCost * level;
  const totalCost = cardCost + upgradeCost;
  if(state.gold < totalCost){
    message(`金幣不足！卡牌費 ${cardCost} ◈，Lv.${level} 升級費 ${upgradeCost} ◈，合計需要 ${totalCost} ◈。`, true);
    return false;
  }
  state.gold -= totalCost;
  cell.level = level + 1;
  // 「建造時一次性獲得」只在『新蓋』與『改造成該建築』時觸發；同卡升級等級不會再領一次。
  cell.stats = {};
  state.hand = state.hand.filter(handCard => handCard.id !== card.id);
  state.selected = null;
  playSound('upgrade');
  calculate();
  message(`使用 ${d.name} 卡牌升級至 Lv.${cell.level}，卡牌費 ${cardCost} ◈ + 升級費 ${upgradeCost} ◈。`, false, true);
  addLog(`${d.name} 升級至 Lv.${cell.level}（卡牌費 ${cardCost} ◈ + 升級費 ${upgradeCost} ◈）。`);
  return true;
}

export function demolishCell(cell) {
  if(state.gameOver) return false;
  if(!cell.building) { message('這格沒有建築可以拆除。', true); return false; }
  let d = CARDS[cell.building];
  if(d?.isTownCenter){ message('城鎮中心不能拆除。', true); return false; }
  if(d?.rarity === 'wonder'){ message(`${d.name} 是奇觀，不能拆除。`, true); return false; }
  cell.building = null;
  cell.level = 1;
  cell.workers = 0;
  playSound('place');
  calculate();
  playSound('demolish');
  message(`已拆除 ${d.name}（拆除不會退還金錢）。`, false, true);
  addLog(`拆除了 ${d.name}。`);
  return true;
}

export function changeBuildingWorkers(cell, delta){
  const city = cityOfCell(cell);
  if(!city || !cell?.building || state.gameOver) return false;
  const next = delta === 'all' ? 0 : (Number(cell.workers) || 0) + Number(delta);
  if(!assignWorkers(city, cell, next, state.board)){
    message('無法調整：請確認城市未分配人口與建築工作人口容量。', true);
    return false;
  }
  calculate();
  message(next === 0 ? '已撤回此建築的工作人口。' : `已指派 ${next} 位工作者至此建築。`, false, true);
  return true;
}

export function upgradeInspectedBuilding(targetChoiceId = null) {
  if(!state.inspectedCell) return false;
  let c = state.board.find(cell => cell.x === state.inspectedCell.x && cell.y === state.inspectedCell.y);
  if(!c || !c.building) { message('未選取有效建築。', true); return false; }
  if(state.gameOver) { message('遊戲已結束，無法升級或改造建築。', true); return false; }

  let d = CARDS[c.building];
  if(d?.isTownCenter){ message('城鎮中心不能升級或改造。', true); return false; }
  if(d?.rarity === 'wonder'){ message(`${d.name} 是奇觀，不能升級或改造。`, true); return false; }
  const city = cityOfCell(c);
  if(!city){ message('建築改造必須位於城市領地內。', true); return false; }
  const level = Math.max(1, Math.min(3, Math.floor(c.level || 1)));
  if(targetChoiceId === null){ message('請打出相同類型的建築卡並放到原建築格進行升級。', true); return false; }
  
  // 1. 檢查是否有填寫升級目標
  if(!d.upgradesTo || (Array.isArray(d.upgradesTo) && d.upgradesTo.length === 0)) {
    message(`${d.name} 已達最終形態，無法繼續升級。`, true);
    return false;
  }

  // 2. 確定升級目標 ID
  let targetCardId = Array.isArray(d.upgradesTo) ? (targetChoiceId || d.upgradesTo[0]) : d.upgradesTo;
  let targetCard = CARDS[targetCardId];
  
  if(!targetCard) {
    message('找不到指定的升級目標建築設定。', true);
    return false;
  }

  // 3. 🔍 【新增升級解鎖檢測】檢測玩家是否已經解鎖該目標建築
  if (!isBuildingUnlocked(targetCardId)) {
    message(`尚未解鎖 ${targetCard.emoji} ${targetCard.name}！請先在科技或文化樹研發對應技術。`, true);
    return false;
  }

  // 💡 注意：這裡故意「不檢查」 targetCard 的 landforms 與 biomes 限制，
  // 保持玩家可以無視地形限制將舊建築原地改造升級的趣味性！
  // 但河流需求是核心條件，必須保留。
  if(targetCard.requiresRiver && !hasRiver(c)){
    message(`${targetCard.name}必須建在有河流流經邊界的格子旁，這座建築無法在此升級。`, true);
    return false;
  }

  // 4. 計算升級花費與人口勞動力差值
  let upgradeCost = d.upgradeCost ? d.upgradeCost.gold : targetCard.cost.gold;
  if(state.gold < upgradeCost) {
    message(`金幣不足！升級為 ${targetCard.name} 需要 ${upgradeCost} ◈（目前擁有 ${state.gold} ◈）。`, true);
    return false;
  }

  // 5. 執行升級轉職
  state.gold -= upgradeCost;
  const targetAtLevelOne = { ...c, building:targetCardId, level:1 };
  const retainedWorkers = Math.min(Number(c.workers) || 0, maxAssignableWorkers(city, targetAtLevelOne, state.board, c));
  c.building = targetCardId;
  c.level = 1;
  c.workers = retainedWorkers;
  c.stats = {};

  // 改造等同「蓋出」新建築：觸發目標建築的「建造時一次性獲得」（鄰居數以改造當下的棋盤計算）。
  const gains = computeOnBuild(targetCardId, c);
  if(Object.keys(gains).length){
    applyGains(gains, city);
    addLog(`${targetCard.name} 改造完成：獲得 ${describeGains(gains)}。`);
  }

  playSound('upgrade');
  calculate();
  message(`成功將 ${d.name} 升級改造為 ${targetCard.emoji} ${targetCard.name}！`, false, true);
  addLog(`將 ${d.name}（Lv.${level}，(${c.x},${c.y})）改造為 ${targetCard.name} Lv.1（-${upgradeCost} ◈）。`);
  return true;
}


function advanceWonderConstructions(){
  for(const cell of state.board){
    if(!cell.construction?.wonderId) continue;
    const construction = cell.construction;
    construction.turnsRemaining = Math.max(0, construction.turnsRemaining - 1);
    const wonder = CARDS[construction.wonderId];
    if(construction.turnsRemaining > 0){
      addLog(`${wonder.name}施工中，還需 ${construction.turnsRemaining} 回合。`);
      continue;
    }

    delete cell.construction;
    cell.building = construction.wonderId;
    cell.level = 1;
    if(cell.biome === 'forest' && !wonder.preserveForest) cell.biome = 'grassland';
    const gains = computeOnBuild(construction.wonderId, cell);
    if(Object.keys(gains).length){
      applyGains(gains, cityOfCell(cell));
      addLog(`${wonder.name}完工：獲得 ${describeGains(gains)}。`);
    }
    playSound('win');
    addLog(`奇觀 ${wonder.name} 已完工！`);
  }
}

// 一座城市本回合的糧食結算與人口成長（邏輯與舊版單一城市完全相同，只是改成作用在 city 上）
function settleCityFood(city){
  const label = cityLabel(city);   // 只有一座城市時為空字串，日誌文字與舊版相同

  // 糧食先供應目前實際人口；工作人口仍是居民，因此同樣消耗糧食。
  const foodProduction = city.perTurn.food || 0;
  const netFood = foodProduction - city.currentPopulation;
  const foodAfterBalance = city.storedFood + netFood;

  if(foodAfterBalance < 0){
    // 存糧與當回合產量仍不足的數量，就是本回合糧食短缺量。
    const shortage = Math.ceil(-foodAfterBalance);
    const lost = Math.min(city.currentPopulation, shortage);
    city.currentPopulation -= lost;
    city.storedFood = 0;
    addLog(`⚠️ ${label}糧食短缺 ${shortage} 點，人口流失 ${lost} 人。`);
  } else {
    if (foodAfterBalance > city.maxStoredFood) {
      const spoiled = Math.floor(foodAfterBalance - city.maxStoredFood);
      city.storedFood = city.maxStoredFood;
      addLog(`🌾 ${label}糧食倉儲已滿 (${city.maxStoredFood})，${spoiled} 點糧食腐敗浪費了。`);
    } else {
      city.storedFood = foodAfterBalance;
    }

    // 人口成長同時受糧食存量、糧食淨值與剩餘人口容量限制；超過容量時不成長，但不會自動流失。
    // 每累積 10 點存糧提供 1 個成長名額；淨糧食盈餘限制成長速度。
    const foodStockGrowth = Math.floor(city.storedFood / 10);
    const netFoodGrowth = Math.max(0, Math.floor(netFood));
    const capacityGrowth = Math.max(0, city.maxPopulation - city.currentPopulation);
    const growth = Math.min(foodStockGrowth, netFoodGrowth, capacityGrowth);
    if(growth > 0){
      city.currentPopulation += growth;
      addLog(`👥 ${label}糧食充足，人口增加 ${growth} 人。`);
    }
  }
}

export function endTurn(){
  if(state.gameOver) return;
  if(state.tradePrices){
    const change = Math.floor(Math.random() * 11) - 5;
    state.tradePrices.stockPrice = Math.max(1, state.tradePrices.stockPrice + change);
    state.tradePrices.stockHistory.push(state.tradePrices.stockPrice);
    state.tradePrices.stockHistory = state.tradePrices.stockHistory.slice(-30);
  }
  const populationAtSettlementStart = sumCities('currentPopulation');   // 金幣收入用「所有城市」結算前後的人口差調整

  // 糧食、人口：每座城市各自結算（糧食不互通）
  for(const city of state.cities) settleCityFood(city);
  normalizeWorkerAssignments(state.cities, state.board);

  // 其餘資源產出結算...（帝國層級：金幣、科技、文化、信仰）
  for(const id in state.perTurn){
    const amount = id === 'gold'
      ? state.perTurn[id] - populationAtSettlementStart + sumCities('currentPopulation')
      : state.perTurn[id];
    const key = OUTPUTS[id].stateKey;
    // 負面鄰接可能讓科技 / 文化 / 信仰的產出變成負數：這些點數最低扣到 0；金幣沿用原本規則（可為負）。
    state[key] = id === 'gold' ? state[key] + amount : Math.max(0, state[key] + amount);
  }
  playSound('coin');

  state.turn++;
  state.selected = null;
  advanceWonderConstructions();
  advanceCityProductionQueues(state.cities);
  for(const result of advanceUnitMovement(state.units, state.board)){
    for(const text of result.events || []) addLog(text);
    if(!result.moved) continue;
    addLog(`${UNIT_TYPES[result.unit.type]?.name || '單位'}依移動指令前往 (${result.unit.x}, ${result.unit.y})。`);
  }
  calculate();

  if(!checkVictories()){
    state.hand = state.hand.filter(c => c.locked);
    while(state.hand.length < 5) {
      state.hand.push(drawFromDeck());
    }
    rebuildShop();
    state.tradePrices.cardRefreshCost = 5;
    state.tradePrices.cardOffers = makeCardOffers();
  }
}
