// 城市建築工作人口：容量與人口限制集中在此，避免核心與 UI 各自計算。
import { CARDS } from './config.js';
const ownerId = cell => Object.hasOwn(cell || {}, 'cityId') ? cell.cityId : 1;

export function workerCapacity(cell){
  const card = CARDS[cell?.building];
  if(!card || card.isTownCenter || card.rarity === 'wonder' || Number(card.cost?.pop) <= 0) return 0;
  return Math.max(1, Math.min(3, Math.floor(Number(cell.level) || 1)));
}

export const assignedWorkers = cell => Math.max(0, Math.floor(Number(cell?.workers) || 0));
export const populationPerWorker = cell => Math.max(0, Math.floor(Number(CARDS[cell?.building]?.cost?.pop) || 0));
export const assignedPopulation = cell => assignedWorkers(cell) * populationPerWorker(cell);

export function cityAssignedWorkers(city, board){
  return (board || []).reduce((sum, cell) => sum + (cell.building && ownerId(cell) === city?.id ? assignedWorkers(cell) : 0), 0);
}

export function cityAssignedPopulation(city, board){
  return (board || []).reduce((sum, cell) => sum + (cell.building && ownerId(cell) === city?.id ? assignedPopulation(cell) : 0), 0);
}

export function cityUnassignedWorkers(city, board){
  return Math.max(0, Math.floor(Number(city?.currentPopulation) || 0) - cityAssignedPopulation(city, board));
}

export function maxAssignableWorkers(city, cell, board, replacingCell = cell){
  const capacity = workerCapacity(cell);
  if(!city || !cell?.building || ownerId(cell) !== city.id || capacity === 0) return 0;
  const otherPopulation = (board || []).reduce((sum, item) =>
    sum + (item !== replacingCell && item.building && ownerId(item) === city.id ? assignedPopulation(item) : 0), 0);
  const available = Math.max(0, Math.floor(Number(city.currentPopulation) || 0) - otherPopulation);
  const perWorker = populationPerWorker(cell);
  return Math.min(capacity, perWorker > 0 ? Math.floor(available / perWorker) : capacity);
}

export function assignWorkers(city, cell, amount, board){
  if(!city || !cell?.building || ownerId(cell) !== city.id || workerCapacity(cell) === 0) return false;
  const next = Math.floor(Number(amount));
  if(!Number.isFinite(next) || next < 0 || next > workerCapacity(cell)) return false;
  if(next > maxAssignableWorkers(city, cell, board)) return false;
  cell.workers = next;
  return true;
}

// 人口流失或載入舊存檔時，先依容量截斷；超出城市人口時由棋盤順序末端優先撤回。
export function normalizeWorkerAssignments(cities, board){
  for(const cell of board || []){
    cell.workers = cell.building ? Math.min(workerCapacity(cell), assignedWorkers(cell)) : 0;
  }
  for(const city of cities || []){
    let excess = Math.max(0, cityAssignedPopulation(city, board) - Math.max(0, Math.floor(Number(city.currentPopulation) || 0)));
    if(!excess) continue;
    const owned = (board || []).filter(cell => cell.building && ownerId(cell) === city.id).reverse();
    for(const cell of owned){
      const perWorker = populationPerWorker(cell);
      if(perWorker <= 0) continue;
      const removed = Math.min(cell.workers || 0, Math.ceil(excess / perWorker));
      cell.workers -= removed;
      excess -= removed * perWorker;
      if(excess <= 0) break;
    }
  }
}

// 舊存檔與新局的預設：優先恢復舊版依等級運作的效果，再受新人口占用規則限制。
export function seedLegacyWorkers(cities, board){
  const remaining = new Map((cities || []).map(city => [city.id, Math.max(0, Math.floor(Number(city.currentPopulation) || 0))]));
  for(const cell of board || []){
    if(!cell.building) { cell.workers = 0; continue; }
    if(Number.isFinite(cell.workers)) continue;
    const city = (cities || []).find(item => item.id === ownerId(cell)), card = CARDS[cell.building];
    const capacity = workerCapacity(cell);
    const perWorker = Math.max(0, Math.floor(Number(card?.cost?.pop) || 0));
    const desired = Math.min(capacity, Math.floor(Number(cell.level) || 1));
    const assigned = perWorker === 0 ? 0 : Math.min(desired, Math.floor((remaining.get(city?.id) || 0) / perWorker));
    cell.workers = assigned;
    if(city && perWorker > 0) remaining.set(city.id, (remaining.get(city.id) || 0) - assigned * perWorker);
  }
  normalizeWorkerAssignments(cities, board);
}
