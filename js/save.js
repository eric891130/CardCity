// 存檔讀寫。
// 存檔格式：{ gameVersion, state, techTree, cultureTree }
//   gameVersion → 寫入存檔當下的遊戲版本（VERSION）。
// 【存檔不跨版本】只有「同一個遊戲版本」寫的存檔才讀得進來；版本不同一律不讀、也不遷移，
// 請玩家開新的一局。這樣改規則、改數值、改資料結構時都不必再顧慮舊存檔。
import { state, setState } from './state.js';
import { TECH_TREE, CULTURE_TREE, SHOP_ITEMS, SIZE, VERSION, SAVE_KEY, CARDS, LANDFORM_NAMES, BIOME_NAMES, updateDynamicTreeCosts } from './config.js';
import { getRandomMissions } from './game.js';
import { seedLegacyWorkers, normalizeWorkerAssignments } from './workers.js';

export function writeSave() {
  const saveData = { gameVersion: VERSION, state, techTree: {}, cultureTree: {} };
  for(const id in TECH_TREE) saveData.techTree[id] = TECH_TREE[id].unlocked;
  for(const id in CULTURE_TREE) saveData.cultureTree[id] = CULTURE_TREE[id].unlocked;
  localStorage.setItem(SAVE_KEY, JSON.stringify(saveData));
}

// 回傳 { data } 或 { error }，不會丟出例外
export function readSave() {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    if(!raw) return { error: '找不到任何存檔。' };

    let data;
    try { data = JSON.parse(raw); }
    catch(e) { return { error: '存檔已損毀，無法讀取。' }; }

    // 版本不同一律不讀（不遷移）。先檢查版本，這樣舊存檔會得到清楚的說明，而不是「格式不正確」。
    if(!data || typeof data !== 'object' || data.gameVersion !== VERSION) {
      const from = data && typeof data === 'object' && data.gameVersion ? `v${data.gameVersion}` : '舊版';
      return { error: `此存檔來自 ${from}，與目前的 v${VERSION} 不相容，無法讀取。請開始新的一局。` };
    }
    if(!data.state || !Array.isArray(data.state.board) || data.state.board.length !== SIZE * SIZE) {
      return { error: '存檔格式不正確，無法讀取。' };
    }
    // 開發中（版本號還沒更新）留下的舊格式存檔：人口、糧食還在最上層，沒有城市資料
    if(!Array.isArray(data.state.cities)) {
      return { error: '此存檔是舊的資料格式（沒有城市資料），無法讀取。請開始新的一局。' };
    }
    const validationError = validateSaveData(data);
    if(validationError) return { error: validationError };
    return { data };
  } catch(e) {
    return { error: '讀取存檔失敗，資料可能已損毀或瀏覽器儲存空間無法使用。' };
  }
}

function validateSaveData(data) {
  const s = data.state;
  const requiredNumbers = ['turn', 'gold', 'faith'];
  if(requiredNumbers.some(key => !Number.isFinite(s[key]))) return '存檔格式不正確：資源或回合資料缺失。';
  // 城市：至少一座，id 不重複；人口、糧食與生產力存量必須有效。
  const cityNumbers = ['currentPopulation', 'storedFood'];
  if(s.cities.length < 1 || s.cities.some(city => !city || !Number.isInteger(city.id) || cityNumbers.some(key => !Number.isFinite(city[key])))) {
    return '存檔格式不正確：城市資料缺失或無效。';
  }
  if(s.cities.some(city => (city.production !== undefined && (!Number.isFinite(city.production) || city.production < 0)) ||
    (city.constructionQueue !== undefined && (!Array.isArray(city.constructionQueue) || city.constructionQueue.some(project =>
      !project || typeof project.id !== 'string' || project.cityId !== city.id || !Object.hasOwn(CARDS, project.buildingId) ||
      CARDS[project.buildingId].rarity === 'wonder' || CARDS[project.buildingId].isTownCenter ||
      !Number.isInteger(project.x) || !Number.isInteger(project.y) || project.x < 0 || project.y < 0 || project.x >= SIZE || project.y >= SIZE ||
      ['productionCost','goldCost','populationCost','turnsTotal','turnsRemaining'].some(key => !Number.isFinite(project[key]) || project[key] < 0) ||
      (project.productionSpent !== undefined && (!Number.isFinite(project.productionSpent) || project.productionSpent < 0 || project.productionSpent > project.productionCost)) ||
      project.productionCost < 1 || !Number.isInteger(project.turnsTotal) || project.turnsTotal < 1 || !Number.isInteger(project.turnsRemaining) || project.turnsRemaining > project.turnsTotal
    ))))) return '存檔格式不正確：城市生產力或建設佇列資料無效。';
  if(new Set(s.cities.map(city => city.id)).size !== s.cities.length) return '存檔格式不正確：城市編號重複。';
  if(s.activeCityId !== undefined && !s.cities.some(city => city.id === s.activeCityId)) return '存檔格式不正確：目前選中的城市不存在。';
  // 每個棋盤格若有 cityId，必須指向存在的城市
  if(s.board.some(cell => cell.cityId !== undefined && cell.cityId !== null && !s.cities.some(city => city.id === cell.cityId))) return '存檔格式不正確：棋盤格指向不存在的城市。';
  if(!s.board.every((cell, index) => {
    const x = index % SIZE, y = Math.floor(index / SIZE);
    return cell && typeof cell === 'object' && cell.x === x && cell.y === y &&
      Object.hasOwn(LANDFORM_NAMES, cell.landform) && Object.hasOwn(BIOME_NAMES, cell.biome) &&
      (cell.workers === undefined || (Number.isInteger(cell.workers) && cell.workers >= 0)) &&
      (cell.building == null || Object.hasOwn(CARDS, cell.building)) &&
      (cell.construction === undefined || (cell.building == null && (cell.construction.kind === 'production'
        ? typeof cell.construction.projectId === 'string' && Object.hasOwn(CARDS, cell.construction.buildingId) && CARDS[cell.construction.buildingId].rarity !== 'wonder' && !CARDS[cell.construction.buildingId].isTownCenter && Number.isInteger(cell.construction.turnsRemaining) && cell.construction.turnsRemaining >= 0
        : Object.hasOwn(CARDS, cell.construction.wonderId) && CARDS[cell.construction.wonderId].rarity === 'wonder' && Number.isInteger(cell.construction.turnsRemaining) && cell.construction.turnsRemaining > 0))) &&
      (cell.riverEdges === undefined || (Array.isArray(cell.riverEdges) && cell.riverEdges.every(dir => ['N', 'E', 'S', 'W'].includes(dir))));
  })) return '存檔格式不正確：棋盤資料包含無效地形或建築。';
  const projects = s.cities.flatMap(city => city.constructionQueue || []);
  if(new Set(projects.map(project => project.id)).size !== projects.length || projects.some(project => {
    const cell = s.board[project.y * SIZE + project.x];
    return cell?.cityId !== project.cityId || cell.construction?.kind !== 'production' || cell.construction.projectId !== project.id || cell.construction.cityId !== project.cityId || cell.construction.buildingId !== project.buildingId;
  }) || s.board.some(cell => cell.construction?.kind === 'production' && !projects.some(project => project.id === cell.construction.projectId))) {
    return '存檔格式不正確：施工佇列與棋盤施工格不一致。';
  }
  if(s.hand !== undefined && (!Array.isArray(s.hand) || s.hand.some(card => !card || !Object.hasOwn(CARDS, card.type)))) {
    return '存檔格式不正確：手牌資料無效。';
  }
  if(s.shop !== undefined && (!Array.isArray(s.shop) || s.shop.some(item => !item || !SHOP_ITEMS.some(shopItem => shopItem.id === item.id)))) {
    return '存檔格式不正確：商店資料無效。';
  }
  if(s.tradePrices?.cardOffers !== undefined && (!Array.isArray(s.tradePrices.cardOffers) || s.tradePrices.cardOffers.length !== 5 || s.tradePrices.cardOffers.some(id => id !== null && (!Object.hasOwn(CARDS, id) || CARDS[id].rarity === 'wonder')))) {
    return '存檔格式不正確：卡牌商店商品無效。';
  }
  if(s.tradePrices?.cardRefreshCost !== undefined && (!Number.isFinite(s.tradePrices.cardRefreshCost) || s.tradePrices.cardRefreshCost < 5)) {
    return '存檔格式不正確：卡牌商店刷新費用無效。';
  }
  return null;
}

// 把（已通過 readSave 驗證的）存檔套用到遊戲
export function applySave(data) {
  seedLegacyWorkers(data.state.cities, data.state.board);
  normalizeWorkerAssignments(data.state.cities, data.state.board);
  for(const city of data.state.cities){
    city.production = Number.isFinite(city.production) && city.production >= 0 ? city.production : 0;
    city.constructionQueue = Array.isArray(city.constructionQueue) ? city.constructionQueue : [];
    for(const project of city.constructionQueue){
      if(!Number.isFinite(project.productionSpent)){
        const progress = Math.max(0, Math.min(1, (project.turnsTotal - project.turnsRemaining) / project.turnsTotal));
        project.productionSpent = project.productionCost * progress;
        city.production += project.productionCost - project.productionSpent;
      }
    }
    city.nextConstructionId = Number.isInteger(city.nextConstructionId) && city.nextConstructionId > 0
      ? city.nextConstructionId
      : city.constructionQueue.length + 1;
  }
  setState(data.state);
  // 先全部重置，避免殘留上一局的解鎖狀態
  for(const id in TECH_TREE) TECH_TREE[id].unlocked = !!(data.techTree && data.techTree[id]);
  for(const id in CULTURE_TREE) CULTURE_TREE[id].unlocked = !!(data.cultureTree && data.cultureTree[id]);
  state.unlockedTechs = Object.keys(TECH_TREE).filter(id => TECH_TREE[id].unlocked);
  state.unlockedCultures = Object.keys(CULTURE_TREE).filter(id => CULTURE_TREE[id].unlocked);
  updateDynamicTreeCosts(TECH_TREE, state.unlockedTechs || []);
  updateDynamicTreeCosts(CULTURE_TREE, state.unlockedCultures || []);
  if(!state.activeMissions) state.activeMissions = getRandomMissions(3);
  state.selected = null;
  state.selectedWonder = null;
}
