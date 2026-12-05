// 可生產單位與移動規則。單位資料存於 state.units；城市只保存自己的單位生產佇列。
import { state } from './state.js';
import { CARDS, TECH_TREE, CULTURE_TREE } from './config.js';
import { cityOfCell } from './cities.js';
import { unitsCanCrossWater, activeTreeEffects } from './effects.js';

export const UNIT_TYPES = {
  settler: {
    id: 'settler', name: '開拓者', emoji: '🧭', color: '#f59e0b',
    productionCost: 5, movement: 3,
    desc: '帶領居民前往新天地的先鋒。',
    details: ['抵達城鎮中心範圍外、可放置城鎮中心的空地後，可在單位資訊面板建立新城市（開拓者在建城時消耗）。']
  },
  // 商人：兩種模式，賺金幣或運糧食（規則見下方 settleArrival / loadFood）
  merchant: {
    id: 'merchant', name: '商人', emoji: '🧳', color: '#38bdf8',
    productionCost: 6, movement: 4,
    desc: '往來各城市之間的貿易使者，可選擇賺取金幣或運送糧食。',
    details: [
      '💰 賺金幣：在不同城市的城鎮中心之間往返，每抵達一座不是上一站的城市，獲得 8 + 2 × 兩城曼哈頓距離 的金幣。',
      '🌾 運糧食：從城鎮中心出發時自動裝載該城的多餘糧食（存糧 − 目前人口，最多 20），抵達另一座城市的城鎮中心時卸下；倉儲放不下的留在身上。載著糧食時不能切換模式。'
    ],
    requiresUnlock: true,   // 需要科技 / 文化樹的 unlockUnit 效果才能生產（開拓者沒有這個欄位 = 一開始就能生產）
    trade: { base: 8, perCell: 2, capacity: 20 }
  }
};

const WATER_COST = 2;   // 有 unitWaterCrossing 效果後，每格水域的移動力消耗

// 單位是否已解鎖：沒有 requiresUnlock 的單位一開始就能生產；其餘要由科技 / 文化樹的 unlockUnit 效果解鎖
export function isUnitUnlocked(unitType){
  const type = UNIT_TYPES[unitType];
  if(!type) return false;
  if(!type.requiresUnlock) return true;
  return activeTreeEffects().some(effect => effect.type === 'unlockUnit' && effect.target === unitType);
}
// 哪個科技 / 文化節點可以解鎖這個單位（顯示用）
export function unitUnlockText(unitType){
  for(const [kind, tree] of [['科技', TECH_TREE], ['文化', CULTURE_TREE]]){
    for(const id in tree){
      if((tree[id].effects || []).some(effect => effect.type === 'unlockUnit' && effect.target === unitType)) return `${kind}「${tree[id].name}」`;
    }
  }
  return '';
}

const DIRECTIONS = [[0,-1], [1,0], [0,1], [-1,0]];
const key = (x, y) => `${x},${y}`;
const samePosition = (a, b) => a?.x === b?.x && a?.y === b?.y;

export function movementCost(cell, canCrossWater = false){
  if(!cell) return Infinity;
  if(cell.landform === 'water' || cell.biome === 'water') return canCrossWater ? WATER_COST : Infinity;
  if(cell.landform === 'mountain') return 3;
  if(cell.landform === 'hill' || ['forest','desert','snow','wetland'].includes(cell.biome)) return 2;
  return 1;
}

export function unitProductionCost(unitType){
  return Math.max(1, Math.ceil(Number(UNIT_TYPES[unitType]?.productionCost) || 1));
}

export function unitProductionTurns(city, unitType = 'settler'){
  const output = Math.max(1, Number(city?.perTurn?.production) || 1);
  const projects = [...(city?.constructionQueue || []), ...(city?.unitQueue || [])];
  const remainingWork = projects.reduce((sum, project) => sum + Math.max(0, project.productionCost - (Number(project.productionSpent) || 0)), 0);
  const remaining = Math.max(0, remainingWork + unitProductionCost(unitType) - (Number(city?.production) || 0));
  return Math.max(1, Math.ceil(remaining / output));
}

export function enqueueUnitProduction(city, unitType = 'settler'){
  const type = UNIT_TYPES[unitType];
  if(!city || !type) return { error:'無法生產這種單位。' };
  if(!isUnitUnlocked(unitType)) return { error:`尚未解鎖${type.name}（需要${unitUnlockText(unitType)}）。` };
  city.unitQueue ||= [];
  city.constructionQueue ||= [];
  city.productionOrder = [...new Set([...(city.productionOrder || []), ...city.constructionQueue.map(project => project.id), ...city.unitQueue.map(project => project.id)])];
  city.nextUnitId = Number.isInteger(city.nextUnitId) && city.nextUnitId > 0 ? city.nextUnitId : 1;
  const id = `${city.id}-unit-${city.nextUnitId++}`;
  const project = {
    id, cityId:city.id, unitType,
    productionCost:unitProductionCost(unitType), productionSpent:0,
    turnsRemaining:unitProductionTurns(city, unitType)
  };
  city.unitQueue.push(project);
  city.productionOrder.push(id);
  return { project };
}

// 建築佇列優先消耗城市生產力；剩餘生產力接續投入單位佇列。
export function advanceUnitProduction(cities, units, board){
  const completed = [];
  for(const city of cities || []){
    city.unitQueue ||= [];
    while(city.unitQueue.length){
      const project = city.unitQueue[0];
      const unitType = UNIT_TYPES[project.unitType];
      const center = (board || []).find(cell => cell.building === 'town_center' && cityOfCell(cell)?.id === city.id);
      if(!unitType || !center) break;
      const remaining = Math.max(0, project.productionCost - (Number(project.productionSpent) || 0));
      const invested = Math.min(Math.max(0, Number(city.production) || 0), remaining);
      project.productionSpent = (Number(project.productionSpent) || 0) + invested;
      city.production = Math.max(0, (Number(city.production) || 0) - invested);
      if(project.productionSpent + 1e-9 < project.productionCost) break;

      const unit = {
        id:project.id, type:project.unitType, cityId:city.id,
        x:center.x, y:center.y, movesLeft:unitType.movement, destination:null
      };
      units.push(unit);
      completed.push(unit);
      city.unitQueue.shift();
    }
    let workAhead = (city.constructionQueue || []).reduce((sum, project) =>
      sum + Math.max(0, project.productionCost - (Number(project.productionSpent) || 0)), 0);
    for(const project of city.unitQueue){
      const remaining = Math.max(0, project.productionCost - (Number(project.productionSpent) || 0));
      project.turnsRemaining = Math.max(1, Math.ceil(Math.max(0, workAhead + remaining - (Number(city.production) || 0)) /
        Math.max(1, Number(city.perTurn?.production) || 1)));
      workAhead += remaining;
    }
  }
  return completed;
}

function findPath(unit, destination, board){
  const canCrossWater = unitsCanCrossWater();
  const cells = new Map((board || []).map(cell => [key(cell.x, cell.y), cell]));
  const start = key(unit.x, unit.y), goal = key(destination.x, destination.y);
  if(!cells.has(goal) || !Number.isFinite(movementCost(cells.get(goal), canCrossWater))) return null;
  const distances = new Map([[start, 0]]), previous = new Map(), pending = new Set([start]);
  while(pending.size){
    let current = null, best = Infinity;
    for(const position of pending){
      const distance = distances.get(position);
      if(distance < best){ best = distance; current = position; }
    }
    if(current === null || current === goal) break;
    pending.delete(current);
    const [x, y] = current.split(',').map(Number);
    for(const [dx, dy] of DIRECTIONS){
      const nextX = x + dx, nextY = y + dy, next = key(nextX, nextY);
      const cell = cells.get(next), cost = movementCost(cell, canCrossWater);
      if(!Number.isFinite(cost)) continue;
      const candidate = best + cost;
      if(candidate < (distances.get(next) ?? Infinity)){
        distances.set(next, candidate);
        previous.set(next, current);
        pending.add(next);
      }
    }
  }
  if(start !== goal && !previous.has(goal)) return null;
  const path = [];
  for(let at = goal; at !== start; at = previous.get(at)){
    if(!at) return null;
    path.push(cells.get(at));
  }
  return path.reverse();
}
// 取得單位到目的地的完整路徑（不含起點）
export function getUnitPath(unit, board = state.board){
  if(!unit?.destination) return null;
  return findPath(unit, unit.destination, board)?.map(c => ({ x:c.x, y:c.y })) || null;
}
// 取得單位依照實際尋路結果的下一個移動格
export function getUnitNextStep(unit, board = state.board){
  if(!unit?.destination) return null;
  const path = findPath(unit, unit.destination, board);
  return path?.[0] ? { x:path[0].x, y:path[0].y } : null;
}

// ----- 商人 -----
// 兩種模式（unit.mode）：'gold' 賺金幣（預設）；'food' 運糧食。
//   賺金幣：抵達另一座（不是上一站的）城市的城鎮中心，獲得 基本 + 兩城曼哈頓距離 × 每格 的金幣。
//   運糧食：從城鎮中心出發時，自動裝載該城的「多餘糧食」（存糧 − 目前人口，最多 capacity）；
//           抵達另一座城市的城鎮中心時卸下，存不下的（超過倉儲上限）留在商人身上。
// 這些函式回傳 events（事件文字陣列），由呼叫端寫進日誌 / 訊息。
export const MERCHANT_MODES = { gold: '💰 賺金幣', food: '🌾 運糧食' };
export const merchantMode = unit => unit?.mode === 'food' ? 'food' : 'gold';
export function setMerchantMode(unitId, mode){
  const unit = (state.units || []).find(item => item.id === unitId);
  if(!unit || !UNIT_TYPES[unit.type]?.trade || !MERCHANT_MODES[mode]) return { error:'只有商人可以切換模式。' };
  if((Number(unit.cargo) || 0) > 0) return { error:'商人還載著糧食，請先送達再切換模式。' };
  unit.mode = mode;
  return { unit };
}

const townCenterCityAt = (unit, board) => {
  const here = (board || []).find(cell => cell.x === unit.x && cell.y === unit.y);
  if(!here || here.building !== 'town_center') return null;
  const city = cityOfCell(here);
  return city ? { cell: here, city } : null;
};
const cityName = id => (state.cities || []).find(city => city.id === id)?.name || '出發城市';

// 出發前：運糧模式、空手、站在城鎮中心 → 裝載該城的多餘糧食
function loadFood(unit, board){
  const type = UNIT_TYPES[unit.type];
  if(!type?.trade || merchantMode(unit) !== 'food' || (Number(unit.cargo) || 0) > 0) return [];
  const here = townCenterCityAt(unit, board);
  if(!here) return [];
  const city = here.city;
  const surplus = Math.floor(Math.max(0, (Number(city.storedFood) || 0) - (Number(city.currentPopulation) || 0)));
  const amount = Math.min(type.trade.capacity, surplus);
  if(amount <= 0) return [`${city.name}沒有多餘糧食可以裝載（存糧需高於目前人口）。`];
  city.storedFood -= amount;
  unit.cargo = amount;
  unit.cargoFrom = city.id;
  return [`🧳 ${type.name}從${city.name}裝載了 ${amount} 糧食。`];
}

// 抵達目的地：結算金幣貿易或卸下糧食
function settleArrival(unit, board){
  const type = UNIT_TYPES[unit.type];
  const rule = type?.trade;
  if(!rule) return [];
  const here = townCenterCityAt(unit, board);
  if(!here) return [];
  const toCity = here.city;

  if(merchantMode(unit) === 'food'){
    const cargo = Number(unit.cargo) || 0;
    if(cargo <= 0 || toCity.id === unit.cargoFrom) return [];
    const room = Math.max(0, Math.floor((Number(toCity.maxStoredFood) || 0) - (Number(toCity.storedFood) || 0)));
    const delivered = Math.min(cargo, room);
    toCity.storedFood = (Number(toCity.storedFood) || 0) + delivered;
    unit.cargo = cargo - delivered;
    if(unit.cargo <= 0){ unit.cargo = 0; delete unit.cargoFrom; }
    const from = cityName(unit.cargoFrom ?? toCity.id);
    return [delivered > 0
      ? `🌾 ${type.name}將 ${delivered} 糧食送到${toCity.name}${unit.cargo > 0 ? `（倉儲放不下，還剩 ${unit.cargo} 在商人身上）` : ''}。`
      : `${toCity.name}的糧倉已滿，${type.name}還載著 ${unit.cargo} 糧食。`];
  }

  const fromId = unit.tradeFrom ?? unit.cityId;
  if(toCity.id === fromId) return [];
  const origin = (board || []).find(cell => cell.building === 'town_center' && cityOfCell(cell)?.id === fromId);
  const distance = origin ? Math.abs(origin.x - here.cell.x) + Math.abs(origin.y - here.cell.y) : 0;
  const gold = rule.base + rule.perCell * distance;
  state.gold += gold;
  unit.tradeFrom = toCity.id;
  return [`🧳 ${type.name}從${cityName(fromId)}抵達${toCity.name}，貿易獲得 ${gold} ◈。`];
}

function followUnitOrder(unit, board){
  if(!unit.destination) return { moved:0, arrived:true, events:[] };
  const path = findPath(unit, unit.destination, board);
  if(!path) return { moved:0, arrived:false, error:'目的地目前沒有可通行的四向路線。' };
  const movement = UNIT_TYPES[unit.type]?.movement || 0;
  unit.movesLeft = Math.max(0, Math.min(movement, Math.floor(Number(unit.movesLeft) || 0)));
  const events = loadFood(unit, board);
  let moved = 0;
  const canCrossWater = unitsCanCrossWater();
  for(const cell of path){
    const cost = movementCost(cell, canCrossWater);
    if(cost > unit.movesLeft) break;
    unit.x = cell.x; unit.y = cell.y;
    unit.movesLeft -= cost;
    moved++;
  }
  const arrived = samePosition(unit, unit.destination);
  if(arrived) unit.destination = null;
  if(arrived) events.push(...settleArrival(unit, board));
  return { moved, arrived, events };
}

export function orderUnitMovement(unitId, destination, board = state.board){
  const unit = (state.units || []).find(item => item.id === unitId);
  if(!unit || !destination || state.gameOver) return { error:'沒有可移動的單位。' };
  if(!Number.isInteger(destination.x) || !Number.isInteger(destination.y)) return { error:'目的地座標無效。' };
  if(samePosition(unit, destination)){
    unit.destination = null;
    return { moved:0, arrived:true, unit };
  }
  const path = findPath(unit, destination, board);
  if(!path) return { error:'目的地目前沒有可通行的四向路線。' };
  unit.destination = { x:destination.x, y:destination.y };
  const result = followUnitOrder(unit, board);
  return { ...result, unit };
}

export function advanceUnitMovement(units, board){
  const movedUnits = [];
  for(const unit of units || []){
    const type = UNIT_TYPES[unit.type];
    if(!type) continue;
    unit.movesLeft = type.movement;
    if(!unit.destination) continue;
    const result = followUnitOrder(unit, board);
    movedUnits.push({ unit, ...result });
  }
  return movedUnits;
}

export function canFoundCityWithSettler(unitId, cell){
  const unit = (state.units || []).find(item => item.id === unitId);
  const center = CARDS.town_center;
  return !!unit && unit.type === 'settler' && samePosition(unit, cell) && !unit.destination &&
    !state.gameOver && !!cell && !cell.building && !cell.construction && !cityOfCell(cell) &&
    (!center.landforms || center.landforms.includes(cell.landform)) &&
    (!center.biomes || center.biomes.includes(cell.biome));
}

export function getUnitForCell(cell){
  return (state.units || []).find(unit => samePosition(unit, cell)) || null;
}
