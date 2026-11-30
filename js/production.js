// 城市生產力與建設佇列。一般建築的地形、解鎖及城市限制由 game.js 驗證；
// 此模組只管理城市庫存、資源支付、位置預約與逐回合施工。
import { state } from './state.js';
import { CARDS } from './config.js';

export function constructionProductionCost(buildingId){
  const card = CARDS[buildingId];
  return Math.max(1, Math.ceil(Number(card?.productionCost ?? card?.cost?.gold) || 1));
}

export function constructionTurns(city, buildingId){
  const card = CARDS[buildingId];
  const output = Math.max(1, Number(city?.perTurn?.production) || 1);
  const queuedWork = (city?.constructionQueue || []).reduce((sum, project) =>
    sum + Math.max(0, project.productionCost - (Number(project.productionSpent) || 0)), 0);
  const unspent = Math.max(0, queuedWork + constructionProductionCost(buildingId) - (Number(city?.production) || 0));
  return Math.max(1, Number.isInteger(card?.productionTurns) ? card.productionTurns : 0, Math.ceil(unspent / output));
}

export function enqueueConstruction(city, cell, buildingId){
  const card = CARDS[buildingId];
  if(!city || !cell || !card || card.rarity === 'wonder' || card.isTownCenter) return { error:'此建築不能加入一般建設佇列。' };
  if(cell.building || cell.construction) return { error:'指定格已被建築或施工占用。' };
  city.constructionQueue ||= [];
  city.production = Number(city.production) || 0;

  const productionCost = constructionProductionCost(buildingId);
  const goldCost = Math.max(0, Number(card.cost?.gold) || 0);
  const populationCost = 0;
  if(state.gold < goldCost) return { error:`金幣不足：${card.name} 需要 ${goldCost} ◈。` };

  const id = `${city.id}-${state.turn}-${city.nextConstructionId || 1}`;
  city.nextConstructionId = (city.nextConstructionId || 1) + 1;
  const turnsTotal = constructionTurns(city, buildingId);
  const project = {
    id, cityId:city.id, buildingId, x:cell.x, y:cell.y,
    productionCost, productionSpent:0, goldCost, populationCost,
    turnsTotal, turnsRemaining:turnsTotal
  };
  state.gold -= goldCost;
  city.constructionQueue.push(project);
  cell.construction = { kind:'production', projectId:id, buildingId, cityId:city.id, turnsRemaining:turnsTotal, queued:city.constructionQueue.length > 1 };
  return { project };
}

// 將佇列項目移到目標項目前方；施工位置與已投入生產力都保留。
export function reorderConstructionProject(city, sourceId, targetId, after = false){
  if(!city || !sourceId || !targetId || sourceId === targetId) return false;
  const queue = city.constructionQueue || [];
  const sourceIndex = queue.findIndex(project => project.id === sourceId);
  if(sourceIndex < 0 || !queue.some(project => project.id === targetId)) return false;
  const [project] = queue.splice(sourceIndex, 1);
  const targetIndex = queue.findIndex(item => item.id === targetId);
  if(targetIndex < 0){
    queue.splice(sourceIndex, 0, project);
    return false;
  }
  queue.splice(targetIndex + (after ? 1 : 0), 0, project);
  syncConstructionMarkers(city);
  return true;
}

function syncConstructionMarkers(city){
  const output = Math.max(0, Number(city.perTurn?.production) || 0);
  let workAhead = 0;
  city.constructionQueue.forEach((project, index) => {
    const remainingWork = Math.max(0, project.productionCost - (Number(project.productionSpent) || 0));
    const turnsRemaining = remainingWork <= 0 ? 0 : output > 0
      ? Math.max(1, Math.ceil(Math.max(0, workAhead + remainingWork - city.production) / output))
      : Infinity;
    project.turnsRemaining = Number.isFinite(turnsRemaining) ? turnsRemaining : 0;
    const cell = state.board.find(item => item.x === project.x && item.y === project.y);
    if(cell?.construction?.projectId === project.id){
      cell.construction.queued = index > 0;
      cell.construction.turnsRemaining = project.turnsRemaining;
      if(index === 0 && project.productionSpent < project.productionCost) delete cell.construction.waitingForPlacement;
    }
    workAhead += remainingWork;
  });
}

// 每座城市只用自己的產出，依序投入佇列；完工後剩餘生產力會流入下一個項目。
export function advanceConstructionQueues(cities, onComplete){
  for(const city of cities){
    city.production = Math.max(0, (Number(city.production) || 0) + (Number(city.perTurn?.production) || 0));
    city.constructionQueue ||= [];
    let stalled = false;
    while(city.constructionQueue.length){
      const project = city.constructionQueue[0];
      const remainingWork = Math.max(0, project.productionCost - (Number(project.productionSpent) || 0));
      if(remainingWork > 0){
        if(city.production <= 0) break;
        const invested = Math.min(city.production, remainingWork);
        project.productionSpent = (Number(project.productionSpent) || 0) + invested;
        city.production -= invested;
      }
      if(project.productionSpent + 1e-9 < project.productionCost) break;

      const cell = state.board.find(item => item.x === project.x && item.y === project.y);
      // 移出佇列後交由完成處理器驗證並放置建築。
      city.constructionQueue.shift();
      if(!onComplete(project, city, cell)){
        city.constructionQueue.unshift(project);
        if(cell?.construction?.projectId) cell.construction.waitingForPlacement = true;
        stalled = true;
        break;
      }
    }
    syncConstructionMarkers(city);
    if(stalled) continue;
  }
}
