// ============================================================================
//  城市（city）：遊戲狀態中「一座城市」自己的那一份資料，以及存取它的小工具
// ============================================================================
//  資源有兩種範圍（寫在 config.js 的 OUTPUTS 裡，欄位 scope）：
//    'city'    每座城市各自一份、不互通：糧食 / 存糧 / 存糧上限 / 人口 / 人口上限 / 可用工人
//    'empire'  整個帝國共用一份：金幣 / 科技點 / 文化點 / 信仰點 / 分數
//
//  每個棋盤格用 cell.cityId 指出它屬於哪座城市；null 代表尚未納入任何城市。
//
//  城市物件（state.cities 陣列中的一筆）：
//    id, name, isCapital
//    storedFood, currentPopulation, production, constructionQueue         ← 會隨遊戲改變的「存量」
//    bonusPopulation, lostPopulation
//    maxPopulation, maxStoredFood, population(未分配人口), usedPop/assignedPopulation(工作槽占用人口),
//    assignedWorkers(工作槽數), unassignedWorkers, projectedGrowth, perTurn ← 由 calculate() 重算，不要手動寫
//
//  這個模組只讀寫 state，不 import game.js（避免循環相依）。
// ============================================================================
import { state } from './state.js';

export const CAPITAL_ID = 1;
export const TOWN_CENTER_ID = 'town_center';
export const TOWN_CENTER_RADIUS = 3;
export const townCenterRadius = level => Math.max(1, Math.min(TOWN_CENTER_RADIUS, Math.floor(Number(level) || 1)));

export function createCity(id, props = {}) {
  return {
    id,
    name: id === CAPITAL_ID ? '首都' : `城市 ${id}`,
    isCapital: id === CAPITAL_ID,
    // 存量（開局值與舊版單一城市相同）
    storedFood: 5, currentPopulation: 2, bonusPopulation: 0, lostPopulation: 0,
    production: 0, constructionQueue: [], unitQueue: [], productionOrder: [], nextUnitId: 1,
    // 以下由 calculate() 重算
    maxPopulation: 0, maxStoredFood: 25, population: 0, usedPop: 0, assignedPopulation: 0, assignedWorkers: 0, unassignedWorkers: 0, reservedPop: 0, projectedGrowth: 0, perTurn: { food: 0, production: 1 },
    ...props
  };
}

export const getCities = () => state.cities;
export const getCity = id => (state.cities || []).find(c => c.id === id) || null;
export const capitalCity = () => state.cities[0];

// 沒有 cityId 的格子尚未納入任何城市；舊資料仍回退至首都。
export const cityOfCell = cell => cell && Object.hasOwn(cell, 'cityId') ? getCity(cell.cityId) : capitalCity();

// 介面目前選中的城市（頂部的糧食 / 人口、糧食交易都看這座）
export const activeCity = () => getCity(state.activeCityId) || capitalCity();
export function setActiveCity(id) { if (getCity(id)) state.activeCityId = id; }

// 把某個欄位在所有城市上加總（人口分數、成就等「全帝國」數字用）
export const sumCities = key => (state.cities || []).reduce((total, city) => total + (Number(city[key]) || 0), 0);

// 訊息 / 日誌用的城市標籤：只有一座城市時不顯示（文字與舊版完全相同）
export const cityLabel = city => (state.cities && state.cities.length > 1) ? `【${city.name}】` : '';

// 舊版地圖相容工具：把整張地圖的格子都交給同一座城市。
export function claimAllCells(board, cityId = CAPITAL_ID) {
  for (const cell of board) cell.cityId = cityId;
  return board;
}

// 城鎮中心只接管半徑內尚未分配的格子，既有城市的領地不會被新城市覆蓋。
export function claimCityRange(board, cityId, center, radius = townCenterRadius(center.level)) {
  for (const cell of board) {
    if (Math.max(Math.abs(cell.x - center.x), Math.abs(cell.y - center.y)) > radius) continue;
    if (cell.cityId === undefined || cell.cityId === null || cell === center) cell.cityId = cityId;
  }
  return board;
}

export function nextCityId() {
  return Math.max(CAPITAL_ID, ...(state.cities || []).map(city => city.id)) + 1;
}

// 隨機事件落在哪座城市：只有一座城市時直接回傳，完全不消耗亂數（保持舊版的亂數順序）
export function pickEventCity(pick) {
  const list = state.cities;
  return list.length === 1 ? list[0] : pick(list);
}
