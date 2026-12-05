import { state, setState, soundEnabled, setSoundEnabled, playSound, message } from './state.js';
import { HAND_LIMIT, LANDFORM_NAMES, BIOME_NAMES, CARDS, OUTPUTS, BASE_PER_TURN, TECH_TREE, CULTURE_TREE, MISSION_POOL, EVENT_POOL, cardPool, MAX_TURNS, VERSION, RARITY_CONFIG, updateDynamicTreeCosts, setMapSize, DEFAULT_MAP_SIZE} from './config.js';
import { rand, calculate, terrainMap, terrainMapAsync, createGameState, availableCardPool, shuffle, drawFromDeck, makeCardOffers, refreshCardShop, calculateTotalScore, getScoreBreakdown, getRandomMissions, endTurn, placeCard, foundCity, demolishCell, previewPlacement, upgradeInspectedBuilding, upgradeTownCenter, queueBuildingConstruction, reorderCityProduction, queueCityUnit, moveSelectedUnitTo, changeBuildingWorkers, addLog } from './game.js';
import { countBuilding, uniqueBuildingTypes } from './board.js';
import { claimMissionReward } from './missions.js';
import { renderReligionTab, upgradeReligion, renameReligion, getReligion, religionName, religionLevel, equipAffix, unequipAffix } from './religion.js';
import { activeCity, getCities, getCity, pickEventCity, cityOfCell, setActiveCity } from './cities.js';
import { panView, zoomView, renderBoard, renderHand, renderMissions, focusProductionItem, updateAllTabNotifications, renderLog, renderBuildingInfo, renderProductionPanel, buildPlacementTip, setCellTip, moveCellTip, hideCellTip, renderEncyclopedia, resetEncyclopediaFilters, } from './render.js';
import { TREES, renderTree, openTreeModal, closeTreeModal, unlockSelectedNode } from './trees.js';
import { writeSave, readSave, applySave } from './save.js';
import { initKeyboard, SHORTCUT_LIST } from './keys.js';
import { validateCards } from './validate.js';
import { describeCard } from './effects.js';
import { randomSeed, parseSeed } from './mapgen.js';
import { UNIT_TYPES, setMerchantMode } from './units.js';
import { renderVictoryTab, holdCultureFestival, victoryTitle, victoryText } from './victory.js';
import { updateAchievements, renderAchievements } from './achievements.js';
import { setupUpgradeMap } from './upgradeMap.js';
import { initDevMode } from './devmode.js';

const $ = id => document.getElementById(id);
const configProblems = validateCards();
const initialTechs = Object.keys(TECH_TREE).filter(id => TECH_TREE[id].unlocked);
const initialCultures = Object.keys(CULTURE_TREE).filter(id => CULTURE_TREE[id].unlocked);
$('tutorialMaxTurns').textContent = MAX_TURNS;

// ===== 畫面更新 =====
// render() 只更新「頂部統計列」與「目前所在的分頁」；其他分頁在切換過去時才會繪製。
// 這樣在城市分頁操作時，不會白白重畫科技樹 / 文化樹 / 任務清單。
let currentTab = 'city';
let boardIndicatorMode = 'output';
const treeTabScrollPositions = {
  tech: { pageY: 0, treeX: 0 },
  culture: { pageY: 0, treeX: 0 }
};
let renderEpoch = 0;          // 每次 render 加 1：格子重建後，預覽提示需要重新計算
let tipKey = null;            // 目前預覽提示對應的 (render, 卡牌, 格子)，相同就只移動位置、不重算
let pendingDemolish = null;   // {x, y}：已按過一次「拆除」，等待第二次確認

function render(){
  renderEpoch++;
  const newlyUnlocked = updateAchievements();
  if(newlyUnlocked.length) document.querySelector('.tab-btn[data-tab="achievements"]')?.classList.add('has-reward');
  for(const achievement of newlyUnlocked){
    addLog(`🏆 解鎖成就「${achievement.title}」，獲得 ${achievement.points} 點成就得分！`);
    playSound('win');
  }
  calculate();
  renderStats();
  renderHand(onHandCardClick, render, onDiscardHandCard);
  $('drawBtn').disabled = state.gold < 3 || state.hand.length >= HAND_LIMIT || state.gameOver;
  const seedNote = $('mapSeedNote');
  if(seedNote) seedNote.textContent = state.mapSeed === undefined ? '' : `🗺️ 地圖種子：${state.mapSeed}`;
  updateAllTabNotifications();

  switch(currentTab){
    case 'city':    renderCityTab(); break;
    case 'tech':    renderTree('tech', id => openTreeModal('tech', id)); break;
    case 'culture': renderTree('culture', id => openTreeModal('culture', id)); break;
    case 'missions': renderMissions(claimMission); break;
    case 'religion': renderReligionTab(render); break;
	case 'trade': renderTradeTab(); break;
	case 'encyclopedia': renderEncyclopedia(); setupUpgradeMap(); break;
	case 'achievements': renderAchievements(); break;
	case 'victory': renderVictoryTab(); break;
  }
}

// 頂部統計列：每次 render 都更新（內容很小）。科技點 / 文化點也在這裡更新，
// 因此即使科技樹分頁沒有被繪製，頂部數字也一定是最新的。
function renderStats(){
  const tradeBtn = document.querySelector('.tab-btn[data-tab="trade"]');
  if(tradeBtn){
    const tier = tradeTier();
    const ico = tradeBtn.querySelector('.tab-ico');
    if(ico) ico.textContent = tier === 0 ? '🔒' : tier === 1 ? '🏪' : tier === 2 ? '🏢' : '📈';
  }
  $('turnStat').textContent = `${Math.min(state.turn, MAX_TURNS)} / ${MAX_TURNS}`;
  $('phaseStat').textContent = state.gameOver ? '遊戲結束' : '建設階段';
  $('goldStat').textContent = `${state.gold} (${state.perTurn.gold >= 0 ? '+' : ''}${state.perTurn.gold})`;

  const cities = getCities();
  const totalPopulation = cities.reduce((total, city) => total + city.currentPopulation, 0);
  const totalPopulationCapacity = cities.reduce((total, city) => total + city.maxPopulation, 0);
  const availableWorkers = cities.reduce((total, city) => total + city.population, 0);
  const storedFood = cities.reduce((total, city) => total + city.storedFood, 0);
  const maxStoredFood = cities.reduce((total, city) => total + city.maxStoredFood, 0);
  const foodProduction = cities.reduce((total, city) => total + (city.perTurn.food || 0), 0);
  const foodConsumption = totalPopulation;
  const foodNet = foodProduction - foodConsumption;
  $('populationStat').textContent = `${totalPopulation} / ${totalPopulationCapacity}`;
  const assignedPopulation = cities.reduce((total, city) => total + (city.assignedPopulation || 0), 0);
  $('populationHint').textContent = `占用人口 ${assignedPopulation} · 未分配人口 ${availableWorkers}`;
  $('foodStat').textContent = `${Math.floor(storedFood)} / ${maxStoredFood} (${foodNet >= 0 ? '+' : ''}${foodNet})`;
  $('foodHint').textContent = `產出 ${foodProduction} / 消耗 ${foodConsumption}`;
  
  $('faithStat').textContent = `${state.faith} (+${state.perTurn.faithPoints})`;
  $('techPointsHeaderStat').textContent = `${state.techPoints} (+${state.perTurn.techPoints})`;
  $('culturePointsHeaderStat').textContent = `${state.culturePoints} (+${state.perTurn.culturePoints})`;
  
  
  // 🌟 更新總積分與下一次目標門檻提示
  const totalScore = calculateTotalScore();
  $('scoreStat').textContent = totalScore;

  const hintEl = $('scoreTargetHint');
  if (hintEl) {
    hintEl.textContent = state.gameOver ? '遊戲已結束' : `分數勝利：還剩 ${Math.max(0, MAX_TURNS - state.turn + 1)} 回合`;
    hintEl.style.color = '';
  }
}


function renderCityTab(){
  const boardHint = $('cityBoardHint');
  if(boardHint) boardHint.textContent = state.selectedUnitId
      ? '已選取單位：點擊棋盤格設定目的地；開拓者抵達未劃分的合適空地後，可在右側建立新城市。'
      : '城鎮中心等級決定城市範圍：Lv.1／2／3 分別為半徑 1／2／3 格；訓練開拓者後可派往未劃分土地建立新城市。';
  renderBoard(onBoardCellClick, onCellPointer, onCellLeave, boardIndicatorMode, onBoardCellContextMenu);
  renderLog();
  renderBuildingInfo(onRenovationClick, onDemolishClick, isDemolishArmed(), onFoundCity, onTownCenterUpgradeClick, delta => {
    const cell = selectedBuildingCell();
    if(changeBuildingWorkers(cell, delta)) render();
  });
  // 生產力與建設佇列：只有選取了城市領地內的格子才顯示（和建築資訊類似），並顯示該格所屬城市的佇列
  const inspected = state.inspectedCell;
  const inspectedCell = inspected && state.board.find(cell => cell.x === inspected.x && cell.y === inspected.y);
  const productionCity = inspectedCell && cityOfCell(inspectedCell);
  $('productionSection').hidden = !productionCity;
  if(productionCity) renderProductionPanel(onQueueConstruction, onReorderConstruction, onQueueSettler, productionCity);

  $('endTurnBtn').disabled = state.gameOver;
  $('cancelBtn').disabled = !state.selected && !state.selectedUnitId && !state.inspectedCell;
}

function tradeTier(){
  if(countBuilding('mint') > 0 || countBuilding('guild_hall') > 0) return 3;
  if(countBuilding('business_center') > 0) return 2;
  if(countBuilding('market') > 0) return 1;
  return 0;
}

function renderTradeTab(){
  const tier = tradeTier();
  $('tradeTierLabel').textContent = tier === 0 ? '🔒 尚未開放' : tier === 1 ? '🏪 市場' : tier === 2 ? '🏢 商務中心' : '📈 商業投資';
  $('tradeTierHint').textContent = tier === 0 ? '建造市場以開啟交易。' : tier === 1 ? '市場可交易卡牌與糧食；商務中心開放點數兌換。' : tier === 2 ? '商務中心已開放科技／文化點兌換；建造鑄幣所或行會會館可開放股票交易。' : '可兌換點數，並進行股票買賣。';
  const content = $('tradeContent');
  if(tier === 0){ content.innerHTML = '<p>建造至少一座市場後，這裡會開放卡牌交易與糧食買賣。</p>'; return; }
  state.tradePrices ||= { foodBuy:7, foodSell:4, stockPrice:12, stockHistory:[12], shares:{ city:0 }, cardRefreshCost:5, cardOffers:makeCardOffers() };
  const prices = state.tradePrices;
  prices.stockHistory ||= [prices.stockPrice || 12];
  prices.shares ||= { city:0 };
  prices.cardRefreshCost ??= 5;
  if(!Array.isArray(prices.cardOffers) || prices.cardOffers.length !== 5) prices.cardOffers = makeCardOffers();
  const offers = prices.cardOffers.map((id, slot) => {
    if(!id) return `<article class="shop-item sold"><span class="emoji">✓</span><strong>已售出</strong><small>刷新商店後補貨</small><button disabled>本欄售罄</button></article>`;
    const card = CARDS[id];
    const price = card.cost.gold + 8;
    return `<article class="shop-item"><span class="emoji">${card.emoji}</span><strong>${card.name}</strong><small>建築卡 · 建造費 ${card.cost.gold} ◈ · 販售價 ${price} ◈</small><button data-buy-card="${slot}" ${state.hand.length >= HAND_LIMIT || state.gold < price ? 'disabled' : ''}>購買卡牌 · ${price} ◈</button></article>`;
  }).join('');
  content.innerHTML = `<div class="trade-section"><div class="card-market-heading"><div><h3>建築卡商店</h3><p>每回合隨機販售五張卡牌，稀有度機率與抽手牌相同；刷新費每次增加 5 ◈，回合結束重置為 5 ◈。</p></div><button data-refresh-card-shop ${state.gameOver || state.gold < prices.cardRefreshCost ? 'disabled' : ''}>刷新商品 · ${prices.cardRefreshCost} ◈</button></div><div class="card-market-grid">${offers}</div></div>
    <div class="trade-section"><h3>糧食交易</h3><p>存糧：${Math.floor(activeCity().storedFood)} / ${activeCity().maxStoredFood}。每筆交易 5 糧食；買價 ${prices.foodBuy} ◈、賣價 ${prices.foodSell} ◈。買糧會推高買價並壓低賣價，賣糧則相反。</p><div class="action-row"><button data-trade="sell" ${activeCity().storedFood < 5 ? 'disabled' : ''}>出售 5 糧食 · +${prices.foodSell} ◈</button><button data-trade="buyFood" ${state.gold < prices.foodBuy || activeCity().storedFood + 5 > activeCity().maxStoredFood ? 'disabled' : ''}>購買 5 糧食 · −${prices.foodBuy} ◈</button></div></div>
    ${tier >= 2 ? `<div class="trade-section"><h3>點數兌換</h3><div class="action-row"><button data-trade="tech" ${state.gold < 12 ? 'disabled' : ''}>購買 5 科技點 · −12 ◈</button><button data-trade="culture" ${state.gold < 12 ? 'disabled' : ''}>購買 5 文化點 · −12 ◈</button></div></div>` : '<div class="trade-section"><h3>進階交易</h3><p>升級市場為商務中心，即可用金幣購買科技點與文化點。</p></div>'}
    ${tier >= 3 ? `<div class="trade-section"><h3>城市股票</h3><p>目前股價：${prices.stockPrice} ◈／股；每回合隨機變動 −5 至 +5 ◈。買入與賣出使用同一價格。持有 ${prices.shares.city || 0} 股。</p>${renderStockChart(prices.stockHistory)}<div class="action-row"><button data-trade="buyStock" ${state.gold < prices.stockPrice ? 'disabled' : ''}>買入 1 股 · −${prices.stockPrice} ◈</button><button data-trade="sellStock" ${!(prices.shares.city > 0) ? 'disabled' : ''}>賣出 1 股 · +${prices.stockPrice} ◈</button></div></div>` : ''}`;
  content.querySelectorAll('[data-buy-card]').forEach(button => button.addEventListener('click', () => {
    if(state.hand.length >= HAND_LIMIT) return message('手牌已滿，無法購買卡牌。', true);
    const slot = Number(button.dataset.buyCard), id = prices.cardOffers[slot];
    if(!id) return;
    const price = CARDS[id].cost.gold + 8;
    if(state.gold < price) return message('金幣不足。', true);
    state.gold -= price; state.hand.push({ id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now() + Math.random()), type:id });
    prices.cardOffers[slot] = null;
    render(); message(`已購買 ${CARDS[id].name} 卡牌。`, false, true);
  }));
  content.querySelector('[data-refresh-card-shop]')?.addEventListener('click', () => {
    if(refreshCardShop()){
      render();
      message(`商店商品已刷新；下次刷新需要 ${prices.cardRefreshCost} ◈。`, false, true);
    }
  });
  content.querySelectorAll('[data-trade]').forEach(button => button.addEventListener('click', () => {
    const action = button.dataset.trade;
    if(action === 'sell'){ activeCity().storedFood -= 5; state.gold += prices.foodSell; prices.foodSell = Math.min(12, prices.foodSell + 1); prices.foodBuy = Math.max(prices.foodSell + 2, prices.foodBuy - 1); }
    if(action === 'buyFood'){ state.gold -= prices.foodBuy; activeCity().storedFood += 5; prices.foodBuy = Math.min(20, prices.foodBuy + 1); prices.foodSell = Math.max(1, prices.foodSell - 1); }
    if(action === 'tech'){ state.gold -= 12; state.techPoints += 5; }
    if(action === 'culture'){ state.gold -= 12; state.culturePoints += 5; }
    if(action === 'buyStock'){ state.gold -= prices.stockPrice; prices.shares.city = (prices.shares.city || 0) + 1; }
    if(action === 'sellStock' && prices.shares.city > 0){ state.gold += prices.stockPrice; prices.shares.city -= 1; }
    render();
  }));
}

function renderStockChart(history){
  const values = history.slice(-12), width=560, height=150, pad=20;
  const min=Math.min(...values), max=Math.max(...values), span=Math.max(1,max-min);
  const points=values.map((v,i)=>`${pad+i*(width-pad*2)/Math.max(1,values.length-1)},${height-pad-(v-min)*(height-pad*2)/span}`).join(' ');
  return `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="歷史股價走勢圖" style="width:100%;max-width:${width}px;height:auto;background:#101820;border:1px solid var(--line);border-radius:8px"><polyline points="${points}" fill="none" stroke="var(--gold)" stroke-width="3"/><text x="${pad}" y="15" fill="var(--muted)" font-size="11">${max} ◈</text><text x="${pad}" y="${height-4}" fill="var(--muted)" font-size="11">${min} ◈</text></svg>`;
}

function onBoardCellClick(c, event){
  clearPendingDemolish();

  const unitMarker = event?.target?.closest?.('.unit-marker');

  // 點擊單位：再次點擊同一個單位即可取消選取
  if(unitMarker){
    const unit = (state.units || []).find(item => item.id === unitMarker.dataset.unitId);
    if(unit){
      if(state.selectedUnitId === unit.id){
        state.selectedUnitId = null;
        state.inspectedCell = null;
        render();
        message('已取消選取單位。');
        return;
      }

      state.selectedUnitId = unit.id;
      state.selected = null;

      const city = getCities().find(item => item.id === unit.cityId);
      if(city) setActiveCity(city.id);

      state.inspectedCell = { x:unit.x, y:unit.y };
      render();
      message(`已選取${UNIT_TYPES[unit.type]?.name || '單位'}。點擊棋盤格設定目的地。`);
    }
    return;
  }

  if(state.selectedUnitId && !(state.units || []).some(item => item.id === state.selectedUnitId)){
    state.selectedUnitId = null;
  }

  // 點擊其他棋盤格時，解除單位選取
  if(state.selectedUnitId){
    state.selectedUnitId = null;
  }

  const owner = cityOfCell(c);
  if(owner) setActiveCity(owner.id);


  // 已選同類建築卡並點到原建築格，即使用該卡升級
  if(state.selected){
    let card = state.hand.find(h => h.id === state.selected);

    if(card && c.building === card.type){
      state.inspectedCell = {x:c.x, y:c.y};
      placeCard(card, c);
      render();
      return;
    }

    if(card && !c.building){
      if(placeCard(card, c)) render();
      return;
    }
  }

  // 再次點擊相同格子即可取消選取
  if(state.inspectedCell &&
    state.inspectedCell.x === c.x &&
    state.inspectedCell.y === c.y){

    state.inspectedCell = null;
    render();
    message('已取消選取格子。');
    return;
  }

  state.inspectedCell = {x:c.x, y:c.y};

  if(c.building){
    let d = CARDS[c.building];
    message(`已選取 ${d.emoji} ${d.name} (Lv.${c.level||1})。升級請打出同類建築卡至此格；任意等級可在右側選擇改造。`);
  } else if(c.construction){
    const buildingId = c.construction.wonderId || c.construction.buildingId;
    const structure = CARDS[buildingId];

    message(c.construction.kind === 'production'
      ? `${structure?.name || '建築'}${c.construction.queued ? '在建設佇列中等待' : '正在施工'}，還需 ${c.construction.turnsRemaining} 回合完成。`
      : `${structure.name}正在施工，還需 ${c.construction.turnsRemaining} 回合完成。`);
  } else {
    let terrainName = LANDFORM_NAMES[c.landform];
    let biomeName = BIOME_NAMES[c.biome];

    message(owner
      ? `已選取 ${terrainName}・${biomeName} (座標 ${c.x}, ${c.y}，${owner.name})｜選擇手牌後可在此建造。`
      : `已選取 ${terrainName}・${biomeName} (座標 ${c.x}, ${c.y})｜此地尚未納入城市，只有城鎮中心可在此建造。`);
  }

  render();
}

function onBoardCellContextMenu(cell, event){
  event.preventDefault();
  if(!state.selectedUnitId) return;
  const unit = (state.units || []).find(item => item.id === state.selectedUnitId);
  if(!unit) return;
  const result = moveSelectedUnitTo(unit.id, cell);
  state.inspectedCell = { x:unit.x, y:unit.y };
  render();
  if(result?.error) message(result.error, true);
  else if(result && !result.events?.length) message(result.arrived ? '單位已抵達目的地。' : `單位已移動 ${result.moved} 格；將在後續回合繼續前往。`);
}

function onQueueConstruction(buildingId, cell){
  if(queueBuildingConstruction(buildingId, cell)) render();
}

function onQueueSettler(unitType){
  if(queueCityUnit(unitType, activeCity())) render();
}

function onReorderConstruction(sourceId, targetId, after){
  if(reorderCityProduction(activeCity(), sourceId, targetId, after)) render();
}

function onHandCardClick(card){
  clearPendingDemolish();
  state.selectedUnitId = null;
  state.selected = state.selected === card.id ? null : card.id;
  render();
  let d = CARDS[card.type];
  message(state.selected ? `已選擇 ${d.name}，點擊空格建造；若棋盤已有同類建築，點擊原格可升級。` : '已取消選牌。');
}

function onDiscardHandCard(card){
  if(state.gameOver) return;
  const index = state.hand.findIndex(handCard => handCard === card || handCard.id === card.id);
  if(index < 0) return;
  state.hand.splice(index, 1);
  if(state.selected === card.id) state.selected = null;
  clearPendingDemolish();
  hideCellTip(); tipKey = null;
  render();
  message(`已丟棄 ${CARDS[card.type]?.name || '手牌'}，未消耗金幣。`, false, true);
}

// 追蹤目前點擊篩選的稀有度（null 代表顯示全部）
let selectedRarityFilter = null;

// ===== 牌庫與已解鎖卡池檢視與排序功能 =====
function openDeckModal() {
  const container = $('deckModalContent');
  if(!container) return;

  const currentPool = availableCardPool();
  
  // 計算總權重與各稀有度數量
  const poolByRarity = { common: [], rare: [], epic: [], legendary: [] };
  currentPool.forEach(id => {
    const card = CARDS[id];
    if (!card) return;
    const r = card.rarity || 'common';
    if (!poolByRarity[r]) poolByRarity[r] = [];
    poolByRarity[r].push({ id, card });
  });

  let totalWeight = 0;
  for (const r in RARITY_CONFIG) {
    if(r === 'wonder') continue;
    if (poolByRarity[r] && poolByRarity[r].length > 0) {
      totalWeight += RARITY_CONFIG[r].weight || 10;
    }
  }

  // 1. 頂部資訊與排序選單列
  let html = `<div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px;">
    <div style="font-size:13px; font-weight:bold; color:var(--text);">目前已解鎖卡池總數：<span style="color:var(--gold);">${currentPool.length} 種</span></div>
    <div style="display:flex; align-items:center; gap:6px;">
      <label style="font-size:11px; color:var(--muted);">排序：</label>
      <select id="deckSortSelect" style="background:#101820; color:var(--text); border:1px solid var(--line); padding:3px 6px; border-radius:4px; font-size:11px;">
        <option value="rarity">依稀有度</option>
        <option value="cost">依金幣消耗</option>
        <option value="name">依名稱</option>
      </select>
    </div>
  </div>`;
  
  // 2. 稀有度機率概覽列（加入可點擊的篩選效果，若被點擊則加上邊框高亮）
  html += `<div style="display:flex; gap:8px; margin-bottom:12px; font-size:11px;">`;
  for (const r in RARITY_CONFIG) {
    if(r === 'wonder') continue;
    const conf = RARITY_CONFIG[r];
    const count = poolByRarity[r] ? poolByRarity[r].length : 0;
    const pct = (count > 0 && totalWeight > 0) ? ((conf.weight / totalWeight) * 100).toFixed(1) : 0;
    const isSelected = selectedRarityFilter === r;
    const activeStyle = isSelected ? `border:2px solid ${conf.color}; background:#1a2634;` : `border-left:3px solid ${conf.color};`;
    
    html += `<div class="rarity-filter-card" data-rarity="${r}" style="flex:1; background:#101820; padding:6px; border-radius:6px; ${activeStyle} text-align:center; cursor:pointer; transition:all 0.2s;" title="點擊篩選 ${conf.name} 卡片">
      <div style="color:${conf.color}; font-weight:bold;">${conf.name}</div>
      <div>${pct}% (共${count}種)</div>
    </div>`;
  }
  html += `</div>`;

  // 如果目前有啟動篩選，顯示提示列與「顯示全部」按鈕
  if (selectedRarityFilter) {
    const filterName = RARITY_CONFIG[selectedRarityFilter]?.name || selectedRarityFilter;
    html += `<div style="display:flex; justify-content:space-between; align-items:center; background:rgba(255,255,255,0.05); padding:4px 8px; border-radius:4px; margin-bottom:10px; font-size:11px;">
      <span style="color:var(--gold);">目前篩選：${filterName} 卡片</span>
      <button id="clearFilterBtn" style="background:none; border:none; color:var(--muted); cursor:pointer; font-size:11px; text-decoration:underline;">顯示全部</button>
    </div>`;
  }

  // 3. 取得目前排序選擇器的值
  const sortSelect = $('deckSortSelect');
  const sortMode = sortSelect ? sortSelect.value : 'rarity';

  // 4. 過濾卡片（如果有選稀有度）
  let filteredPool = currentPool.filter(cardId => {
    const card = CARDS[cardId];
    if (!card) return false;
    if (selectedRarityFilter && (card.rarity || 'common') !== selectedRarityFilter) {
      return false;
    }
    return true;
  });

  // 5. 執行排序邏輯
  filteredPool.sort((a, b) => {
    const cardA = CARDS[a];
    const cardB = CARDS[b];
    if (!cardA || !cardB) return 0;

    if (sortMode === 'rarity') {
      // 稀有度排序權重 (legendary > epic > rare > common)
      const weights = { legendary: 4, epic: 3, rare: 2, common: 1 };
      const wA = weights[cardA.rarity || 'common'] || 1;
      const wB = weights[cardB.rarity || 'common'] || 1;
      if (wA !== wB) return wB - wA; // 高稀有度排前面
      return cardA.name.localeCompare(cardB.name, 'zh-Hant');
    } else if (sortMode === 'cost') {
      // 依金幣消耗排序（小的在前）
      const costA = cardA.cost?.gold || 0;
      const costB = cardB.cost?.gold || 0;
      if (costA !== costB) return costA - costB;
      return cardA.name.localeCompare(cardB.name, 'zh-Hant');
    } else if (sortMode === 'name') {
      // 依中文名稱筆畫/字首排序
      return cardA.name.localeCompare(cardB.name, 'zh-Hant');
    }
    return 0;
  });

  // 6. 渲染卡牌詳細清單
  html += '<div style="display:grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap:8px;">';
  if (filteredPool.length === 0) {
    html += `<div style="grid-column: 1 / -1; text-align:center; color:var(--muted); padding:20px; font-size:12px;">沒有符合此稀有度的卡片</div>`;
  } else {
    filteredPool.forEach(cardId => {
      const cardData = CARDS[cardId];
      if(!cardData) return;
      const rarityKey = cardData.rarity || 'common';
      const rarityInfo = RARITY_CONFIG[rarityKey] || RARITY_CONFIG.common;
      const descText = describeCard(cardData);

      html += `
        <div class="deck-card-item" style="border-left: 4px solid ${rarityInfo.color};">
          <div style="display:flex; align-items:center; gap:8px;">
            <span style="font-size:20px;">${cardData.emoji}</span>
            <div>
              <div style="font-size:13px; color:var(--text); font-weight:bold;">
                ${cardData.name} <span style="font-size:10px; color:${rarityInfo.color};">[${rarityInfo.name}]</span>
              </div>
              <div style="font-size:10px; color:var(--muted);">${cardData.type}建築 · 費用 ${cardData.cost.gold}◈${cardData.cost.pop > 0 ? ` · 每工作人口 ${cardData.cost.pop} 人口` : ''}</div>
            </div>
          </div>
          <div class="deck-card-desc">
            <div><b>效果：</b>${descText}</div>
          </div>
        </div>
      `;
    });
  }
  html += '</div>';

  container.innerHTML = html;

  // 保持原本的下拉選單選項記憶
  const newSortSelect = $('deckSortSelect');
  if (newSortSelect) newSortSelect.value = sortMode;

  // 繫結事件：點擊卡片展開說明
  container.querySelectorAll('.deck-card-item').forEach(el => {
    el.addEventListener('click', () => {
      const isExpanded = el.classList.toggle('expanded');
      const descBox = el.querySelector('.deck-card-desc');
      if (descBox) descBox.style.display = isExpanded ? 'block' : 'none';
    });
  });

  // 繫結事件：點擊機率表卡片進行篩選
  container.querySelectorAll('.rarity-filter-card').forEach(cardEl => {
    cardEl.addEventListener('click', () => {
      const targetRarity = cardEl.getAttribute('data-rarity');
      // 如果點擊目前已經選中的稀有度，則取消篩選；否則切換為該稀有度
      if (selectedRarityFilter === targetRarity) {
        selectedRarityFilter = null;
      } else {
        selectedRarityFilter = targetRarity;
      }
      openDeckModal(); // 重新整理 Modal 畫面
    });
  });

  // 繫結事件：點擊「顯示全部」按鈕
  const clearBtn = $('clearFilterBtn');
  if (clearBtn) {
    clearBtn.addEventListener('click', () => {
      selectedRarityFilter = null;
      openDeckModal();
    });
  }

  // 繫結事件：排序下拉選單切換
  const sortDropdown = $('deckSortSelect');
  if (sortDropdown) {
    sortDropdown.addEventListener('change', () => {
      openDeckModal();
    });
  }

  $('deckModalBackdrop').classList.add('show');
}

$('viewDeckBtn').addEventListener('click', () => {selectedRarityFilter = null;openDeckModal();});
$('deckModalClose').addEventListener('click', () => $('deckModalBackdrop').classList.remove('show'));
$('deckModalConfirmBtn').addEventListener('click', () => $('deckModalBackdrop').classList.remove('show'));

// ===== 格子預覽：選牌後滑過格子，顯示「放在這裡會有什麼變化」=====
function onCellPointer(c, ev){
  const card = state.selected ? state.hand.find(h => h.id === state.selected) : null;
  if(!card || (c.building && c.building !== card.type)){ hideCellTip(); tipKey = null; return; }
  const key = `${renderEpoch}|${card.id}|${c.x},${c.y}`;
  if(key !== tipKey){                                                 // 換了格子才重新計算
    tipKey = key;
    setCellTip(buildPlacementTip(card, c, previewPlacement(card, c)));
  }
  moveCellTip(ev);
}
function onCellLeave(){ hideCellTip(); tipKey = null; }

// ===== 升級 / 拆除（建築資訊面板）=====
function selectedBuildingCell(){
  const ic = state.inspectedCell;
  if(!ic) return null;
  const c = state.board.find(cell => cell.x === ic.x && cell.y === ic.y);
  return c && c.building ? c : null;
}
function isDemolishArmed(){
  const c = selectedBuildingCell();
  return !!(c && pendingDemolish && pendingDemolish.x === c.x && pendingDemolish.y === c.y);
}
function clearPendingDemolish(){ pendingDemolish = null; }

function onRenovationClick(targetChoiceId){
  clearPendingDemolish();
  upgradeInspectedBuilding(targetChoiceId);
  render();
}

function onFoundCity(){
  const inspected = state.inspectedCell;
  const cell = inspected && state.board.find(item => item.x === inspected.x && item.y === inspected.y);
  if(foundCity(cell, state.selectedUnitId)) render();
}

function onTownCenterUpgradeClick(){
  clearPendingDemolish();
  if(upgradeTownCenter()) render();
}

// 拆除需要連按兩次：第一次進入「確定拆除？」狀態，第二次才真正執行。
// 換選格子、選牌、升級、結束回合或按 Esc 都會取消確認，避免誤觸旁邊的升級 / 拆除按鈕。
function onDemolishClick(){
  const c = selectedBuildingCell();
  if(!c || state.gameOver) return;
  if(CARDS[c.building]?.rarity === 'wonder') return message(`${CARDS[c.building].name} 是奇觀，不能拆除。`, true);
  if(!isDemolishArmed()){
    pendingDemolish = { x: c.x, y: c.y };
    const d = CARDS[c.building];
    render();
    message(`再按一次「拆除」確認拆除 ${d.name}（不會退還金錢），按 Esc 取消。`, true);
    return;
  }
  clearPendingDemolish();
  demolishCell(c);
  render();
}


// 網址加上 ?seed=123456 可以重現同一張地圖（只對載入頁面後的第一局有效，之後重新開始會換新地圖）
let pendingUrlSeed = typeof location !== 'undefined' ? parseSeed(new URLSearchParams(location.search).get('seed')) : null;
// 載入進度條：地圖生成分段進行，每段之間讓畫面更新
function showLoading(title){ const o = $('loadingOverlay'); $('loadingTitle').textContent = title; setLoading(0, '準備中'); o.hidden = false; }
function setLoading(fraction, stage){
  const pct = Math.round(Math.max(0, Math.min(1, fraction)) * 100);
  $('loadingFill').style.width = pct + '%';
  $('loadingPct').textContent = pct + '%';
  if(stage) $('loadingStage').textContent = stage;
}
function hideLoading(){ $('loadingOverlay').hidden = true; }
const nextFrame = () => new Promise(resolve => setTimeout(resolve, 0));

let starting = false;
async function startGame(){
  if(starting) return;
  if(configProblems.length){
    console.error(`設定有 ${configProblems.length} 個問題：\n` + configProblems.join('\n'));
    message(`⚠ 設定有 ${configProblems.length} 個問題，已暫停開始遊戲；請按 F12 查看主控台。`, true);
    return;
  }
  starting = true;
  try {
    showLoading('正在生成地圖…');
    await nextFrame();
    const mapSeed = pendingUrlSeed ?? randomSeed();
    pendingUrlSeed = null;
    setMapSize(DEFAULT_MAP_SIZE);   // 目前每局固定同一種大小
    // 地圖生成占進度條前 90%，其餘是建立遊戲與繪製畫面
    const startingBoard = await terrainMapAsync(mapSeed, (f, stage) => setLoading(f * 0.9, `${stage}…`));
    setLoading(0.92, '建立城市與牌組…');
    await nextFrame();
    beginGame(startingBoard, mapSeed);
    setLoading(1, '完成');
    await nextFrame();
  } finally {
    hideLoading();
    starting = false;
  }
}
function beginGame(startingBoard, mapSeed){
  setState(createGameState({ board: startingBoard, mapSeed, unlockedTechs: initialTechs, unlockedCultures: initialCultures }));

  for(let id in TECH_TREE){ TECH_TREE[id].unlocked = initialTechs.includes(id);}
  for(let id in CULTURE_TREE){ CULTURE_TREE[id].unlocked = initialCultures.includes(id); }
  updateDynamicTreeCosts(TECH_TREE, initialTechs);
  updateDynamicTreeCosts(CULTURE_TREE, initialCultures);

  // 任務的 baseline 取自 state.board，必須在新 state 設定完成之後才產生
  state.activeMissions = getRandomMissions(3);
  state.tradePrices.cardOffers = makeCardOffers();
  
  for(let i=0;i<5;i++) state.hand.push(drawFromDeck());

  pendingDemolish = null;
  
  render();
  message('歡迎遊玩 Card City ！');
}

function claimMission(instanceId) {
  const result = claimMissionReward(instanceId);
  if(!result) return message('尚未達成任務目標！', true);
  playSound('coin');
  message(`成功領取任務獎勵：${result.title}（${result.text}）！`, false, true);
  render();
}

function checkRandomEvent() {
  // 設定為每過 5 回合觸發一次
  if (state.turn > 1 && state.turn % 5 === 0) {
    let randomEvent = EVENT_POOL[Math.floor(Math.random() * EVENT_POOL.length)];
    // 事件落在哪座城市：只有一座城市時直接是首都（不消耗亂數）；多座城市時隨機挑一座
    randomEvent.effect(state, pickEventCity(list => list[Math.floor(Math.random() * list.length)]));
	
    // 顯示內建的事件彈窗
    $('eventModalTitle').textContent = `🏛️ 城市事件：${randomEvent.title}`;
    $('eventModalText').textContent = randomEvent.desc;
    $('eventModalBackdrop').classList.add('show');

    addLog(`發生隨機事件：${randomEvent.title}`);
  }
}

function saveGame() {
  try {
    writeSave();
    message('遊戲已完整儲存。', false, true);
  } catch(e) {
    message('儲存失敗。', true);
  }
}

function loadGame() {
  const result = readSave();
  if(result.error) return message(result.error, true);
  applySave(result.data);
  render();
  message('已成功讀取存檔。', false, true);
}

// Event Bindings
// 遊戲結束（三種勝利之一）時顯示的結算視窗
function showGameEnd(){
    const totalScore = calculateTotalScore();
    const breakdown = getScoreBreakdown();
    
    // 組合每項分行的 HTML 結構
    let breakdownHtml = `<div style="text-align: left; margin: 15px auto; max-width: 320px; background: #101820; padding: 12px; border-radius: 8px; border: 1px solid var(--line);">`;
    breakdownHtml += `<div style="font-weight: bold; color: var(--gold); margin-bottom: 8px; border-bottom: 1px solid var(--line); padding-bottom: 4px;">📈 積分來源明細：</div>`;
    breakdown.forEach(item => {
      breakdownHtml += `<div style="display: flex; justify-content: space-between; font-size: 13px; margin-bottom: 4px;">`;
      breakdownHtml += `<span style="color: var(--muted);">${item.label}：</span>`;
      breakdownHtml += `<span style="color: var(--text); font-weight: bold;">+${item.value} 分</span>`;
      breakdownHtml += `</div>`;
    });
    breakdownHtml += `<div style="display: flex; justify-content: space-between; font-size: 14px; margin-top: 8px; border-top: 1px solid var(--line); paddingTop: 6px; font-weight: bold;">`;
    breakdownHtml += `<span style="color: var(--gold);">總積分合計：</span>`;
    breakdownHtml += `<span style="color: var(--gold);">${totalScore} ★</span>`;
    breakdownHtml += `</div>`;
    breakdownHtml += `</div>`;

    // 恢復 modal 的按鈕顯示
    $('modalRestart').style.display = 'inline-block';
    $('modalClose').textContent = '返回城市';

    $('modalTitle').textContent = victoryTitle(state.victory);
    $('modalText').innerHTML = `<p style="margin:0 0 10px 0;">${victoryText(state.victory)}</p>` + breakdownHtml;
    
    $('modalBackdrop').classList.add('show');
}

$('endTurnBtn').addEventListener('click', () => {
  clearPendingDemolish();
  endTurn();
  if(state.gameOver) showGameEnd();
  else checkRandomEvent(); // 檢查隨機事件
  render();
});

// 勝利目標分頁：文化勝利的「舉辦世界文化盛典」
$('victoryContainer').addEventListener('click', event => {
  if(!event.target.closest('#cultureFestivalBtn')) return;
  if(holdCultureFestival()){ playSound('win'); render(); showGameEnd(); }
});

// 商人：切換「賺金幣 / 運糧食」
$('buildingInfoContent').addEventListener('click', event => {
  const button = event.target.closest('[data-merchant-mode]');
  if(!button || !state.selectedUnitId) return;
  const result = setMerchantMode(state.selectedUnitId, button.dataset.merchantMode);
  if(result.error) message(result.error, true);
  else render();
});

$('drawBtn').addEventListener('click', () => {
  if(state.gold < 3 || state.hand.length >= HAND_LIMIT) return;
  state.gold -= 3;
  let c = drawFromDeck();
  state.hand.push(c);
  render();
  message(`抽到 ${CARDS[c.type].name}。`, false, true);
});

async function animateToolbarPieces(pieces, opening){
  if(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const hidden = { opacity:0, transform:'translateX(-24px)', clipPath:'inset(0 100% 0 0)' };
  const visible = { opacity:1, transform:'translateX(0)', clipPath:'inset(0 0 0 0)' };
  await Promise.all(pieces.map(piece => piece.animate(opening ? [hidden, visible] : [visible, hidden], {
    duration:260, easing:'cubic-bezier(.2,.75,.25,1)'
  }).finished.catch(() => {})));
}

$('toggleTopbarBtn').addEventListener('click', async event => {
  const button = event.currentTarget;
  if(button.dataset.animating === 'true') return;
  button.dataset.animating = 'true';
  const topbar = document.querySelector('.topbar');
  const stats = document.querySelector('.stats');
  const collapsed = !topbar.classList.contains('collapsed');
  const pieces = [topbar.querySelector('.brand'), topbar.querySelector('.topbar-seed-note'), topbar.querySelector('.top-actions')];
  if(collapsed){
    await animateToolbarPieces(pieces, false);
    stats.append(button);
    topbar.classList.add('collapsed');
    stats.classList.add('has-toolbar-toggle');
  } else {
    stats.classList.remove('has-toolbar-toggle');
    topbar.classList.remove('collapsed');
    topbar.querySelector('.brand').prepend(button);
    await animateToolbarPieces(pieces, true);
  }
  button.setAttribute('aria-expanded', String(!collapsed));
  button.title = collapsed ? '展開頂部工具列' : '收合頂部工具列';
  button.setAttribute('aria-label', button.title);
  delete button.dataset.animating;
});

$('toggleHandBtn').addEventListener('click', event => {
  const button = event.currentTarget;
  const handDock = button.closest('.hand-dock-shell');
  const collapsed = handDock.classList.toggle('collapsed');
  button.setAttribute('aria-expanded', String(!collapsed));
  button.title = collapsed ? '展開手牌區' : '收起手牌區';
  button.setAttribute('aria-label', button.title);
  button.textContent = collapsed ? '手牌>' : '<';
});


$('cancelBtn').addEventListener('click', () => {
  state.selected = null;
  state.selectedUnitId = null;
  state.inspectedCell = null;
  render();
  message('已取消目前選取。');
});

$('cycleBoardIndicatorBtn').addEventListener('click', event => {
  const button = event.currentTarget;
  const modes = ['off', 'output', 'population'];
  boardIndicatorMode = modes[(modes.indexOf(boardIndicatorMode) + 1) % modes.length];
  button.setAttribute('aria-pressed', String(boardIndicatorMode !== 'off'));
  button.textContent = `棋盤標示：${{ off:'關', output:'產出', population:'人口' }[boardIndicatorMode]}`;
  render();
});

$('saveBtn').addEventListener('click', saveGame);$('loadBtn').addEventListener('click', loadGame);

$('soundBtn').addEventListener('click', () => {
  setSoundEnabled(!soundEnabled);
  $('soundBtn').textContent = soundEnabled ? '🔊 音效: 開' : '🔇 音效: 關';
});

$('restartBtn').addEventListener('click', () => {
  if(confirm('重新開始？')) {
    $('modalBackdrop').classList.remove('show');
    startGame();
  }
});

$('modalRestart').addEventListener('click', () => {$('modalBackdrop').classList.remove('show');
  startGame();
});

$('modalClose').addEventListener('click', () =>$('modalBackdrop').classList.remove('show'));

function showResourceBreakdown(resourceId){
  if(resourceId === 'population' || resourceId === 'food'){
    const cities = getCities();
    const isPopulation = resourceId === 'population';
    const totalPopulation = cities.reduce((total, city) => total + city.currentPopulation, 0);
    const totalCapacity = cities.reduce((total, city) => total + city.maxPopulation, 0);
    const totalFood = cities.reduce((total, city) => total + city.storedFood, 0);
    const totalFoodCapacity = cities.reduce((total, city) => total + city.maxStoredFood, 0);
    const totalProduction = cities.reduce((total, city) => total + (city.perTurn.food || 0), 0);
    let html = `<p style="margin:0 0 10px;">全國${isPopulation ? '人口' : '存糧'}分布</p><div class="resource-breakdown">`;
    for(const city of cities){
      if(isPopulation){
        html += `<div class="resource-breakdown-row"><b>${city.name}</b><strong>${city.currentPopulation} / ${city.maxPopulation} 人</strong><small>可用工人 ${city.population} · 已佔用 ${city.usedPop}</small></div>`;
      } else {
        const net = city.perTurn.food - city.currentPopulation;
        html += `<div class="resource-breakdown-row"><b>${city.name}</b><strong>${Math.floor(city.storedFood)} / ${city.maxStoredFood} 🍞</strong><small>產出 ${city.perTurn.food} · 消耗 ${city.currentPopulation} · 淨值 ${net >= 0 ? '+' : ''}${net} / 回合</small></div>`;
      }
    }
    html += `</div><p class="resource-breakdown-total">全國合計：${isPopulation ? `${totalPopulation} / ${totalCapacity} 人` : `${Math.floor(totalFood)} / ${totalFoodCapacity} 🍞 · 產出 ${totalProduction} / 消耗 ${totalPopulation}`}</p>`;
    $('modalTitle').textContent = `📊 全國${isPopulation ? '人口' : '存糧'}明細`;
    $('modalText').innerHTML = html;
    $('modalRestart').style.display = 'none';
    $('modalClose').textContent = '關閉';
    $('modalBackdrop').classList.add('show');
    return;
  }
  const output = OUTPUTS[resourceId];
  if(!output || output.scope !== 'empire') return;
  const populationResource = ['techPoints', 'culturePoints'].includes(resourceId);
  let cumulativePopulation = 0;
  const rows = getCities().map(city => {
    const cells = state.board.filter(cell => cell.building && cityOfCell(cell)?.id === city.id);
    const buildingOutput = cells.reduce((sum, cell) => sum + (Number(cell.stats?.[resourceId]) || 0), 0);
    const populationOutput = populationResource
      ? Math.floor((cumulativePopulation + city.currentPopulation) / 10) - Math.floor(cumulativePopulation / 10)
      : resourceId === 'gold' ? city.currentPopulation : 0;
    cumulativePopulation += city.currentPopulation;
    const upkeep = resourceId === 'gold'
      ? cells.reduce((sum, cell) => sum + (CARDS[cell.building]?.upkeep || 0) * (cell.level || 1), 0)
      : 0;
    const net = buildingOutput + populationOutput - upkeep;
    const parts = [`建築 ${buildingOutput >= 0 ? '+' : ''}${buildingOutput}`];
    if(populationOutput) parts.push(populationResource ? `人口 +${populationOutput}` : `人口收入 +${populationOutput}`);
    if(upkeep) parts.push(`維護費 -${upkeep}`);
    return { city, net, detail:parts.join(' · ') };
  });
  const base = Number(BASE_PER_TURN[resourceId]) || 0;
  const total = Number(state.perTurn[resourceId]) || 0;
  let html = `<p style="margin:0 0 10px;">每回合 ${output.icon} ${output.label}收支來源</p><div class="resource-breakdown">`;
  for(const row of rows){
    const value = `${row.net > 0 ? '+' : ''}${row.net}`;
    html += `<div class="resource-breakdown-row"><b>${row.city.name}</b><strong>${value}</strong><small>${row.detail}</small></div>`;
  }
  html += `<div class="resource-breakdown-row empire"><b>帝國基礎產出</b><strong>+${base}</strong></div>`;
  html += `</div><p class="resource-breakdown-total">每回合合計：${total >= 0 ? '+' : ''}${total} ${output.icon}</p>`;
  if(populationResource) html += '<small class="resource-breakdown-note">人口來源依城市順序分配門檻貢獻，所有城市每滿 10 人共增加 1 點。</small>';
  $('modalTitle').textContent = `📊 ${output.label}來源明細`;
  $('modalText').innerHTML = html;
  $('modalRestart').style.display = 'none';
  $('modalClose').textContent = '關閉';
  $('modalBackdrop').classList.add('show');
}

// ===== 點擊頂部統計列的互動處理 ===== //
// 點擊總分：顯示詳細的分數統計表彈窗
$('statScoreStat').addEventListener('click', () => {
  const breakdown = getScoreBreakdown();
  const total = calculateTotalScore();
  
  let html = `<div style="font-size:13px; line-height:1.8;">`;
  html += `<p style="color:var(--gold); font-weight:bold; font-size:15px; margin-bottom:10px;">目前總積分：${total} ★</p>`;
  html += `<ul style="padding-left:20px; margin:0; color:var(--text);">`;
  breakdown.forEach(item => {
    html += `<li style="margin-bottom:6px;"><b>${item.label}</b>：<span style="color:var(--green);">${item.value} 分</span></li>`;
  });
  html += `</ul></div>`;

  $('modalTitle').textContent = '📊 詳細分數統計來源';
  $('modalText').innerHTML = html;
  // 隱藏「再玩一局」按鈕，只留返回城市
  $('modalRestart').style.display = 'none';
  $('modalClose').textContent = '了解';
  $('modalBackdrop').classList.add('show');
});

document.querySelectorAll('[data-resource-breakdown]').forEach(stat => {
  stat.addEventListener('click', () => showResourceBreakdown(stat.dataset.resourceBreakdown));
});

// 點擊回合：切換到城市分頁
$('statTurnStat').addEventListener('click', () => {
  switchTab('city');
});
// ===== 點擊頂部統計列的互動處理(結束) ===== //

for(const kind of Object.keys(TREES)){
  const prefix = TREES[kind].prefix;
  $(`${prefix}ModalClose`).addEventListener('click', () => closeTreeModal(kind));
  $(`${prefix}ModalResearchBtn`).addEventListener('click', () => unlockSelectedNode(kind, render));
}

$('eventModalClose').addEventListener('click', () => {
  $('eventModalBackdrop').classList.remove('show');
  render();
});

function switchTab(tab){
  if(currentTab == tab) return;
  if(currentTab === 'tech' || currentTab === 'culture') {
    const scroller = $(`${currentTab}TreeContainer`)?.querySelector('.tech-tree-scroller');
    treeTabScrollPositions[currentTab] = {
      pageY: window.scrollY,
      treeX: scroller?.scrollLeft || 0
    };
  }
  playSound('page');
  document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
  document.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));
  const btn = document.querySelector(`.tab-btn[data-tab="${tab}"]`);
  if(btn) btn.classList.add('active');
  currentTab = tab;
  if(tab === 'achievements') btn?.classList.remove('has-reward');
  document.getElementById('tab-' + tab).classList.add('active');
  hideCellTip(); tipKey = null;
  render();
  if(tab === 'tech' || tab === 'culture') {
    const position = treeTabScrollPositions[tab];
    requestAnimationFrame(() => {
      const scroller = $(`${tab}TreeContainer`)?.querySelector('.tech-tree-scroller');
      if (scroller) scroller.scrollLeft = position.treeX;
      window.scrollTo(0, position.pageY);
    });
  }
}

function highlightAndScroll(element) {
  if (!element) return;
  element.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
  element.classList.add('highlight-flash');
  setTimeout(() => element.classList.remove('highlight-flash'), 1500);
}

document.addEventListener('navigate-to-encyclopedia-card', event => {
  const target = event.detail?.target;
  if (!target) return;
  closeTreeModal('tech');
  closeTreeModal('culture');
  resetEncyclopediaFilters();
  switchTab('encyclopedia');
  requestAnimationFrame(() => highlightAndScroll($(`encyclopedia-card-${target}`)));
});

document.addEventListener('navigate-to-tree-node', event => {
  const { kind, target } = event.detail || {};
  if (!kind || !target || !TREES[kind]?.tree[target]) return;
  switchTab(kind);
  requestAnimationFrame(() => {
    highlightAndScroll($(`${kind}-node-${target}`));
    openTreeModal(kind, target);
  });
});

document.addEventListener('navigate-to-wonder', event => {
  const target = event.detail?.target;
  if (!target || !CARDS[target] || CARDS[target].rarity !== 'wonder') return;
  closeTreeModal('tech');
  closeTreeModal('culture');
  focusProductionItem(target);
  switchTab('city');
  message('已選好奇觀：請在棋盤上點選城市領地內的空地，生產面板就會出現，再按「加入生產佇列」。');
});

document.addEventListener('click', event => {
  const link = event.target.closest('.tree-building-link');
  const wonderLink = event.target.closest('.tree-wonder-link');
  if(wonderLink){
    event.preventDefault();
    event.stopPropagation();
    document.dispatchEvent(new CustomEvent('navigate-to-wonder', { detail: { target: wonderLink.dataset.target } }));
    return;
  }
  if (!link) return;
  event.preventDefault();
  event.stopPropagation();
  document.dispatchEvent(new CustomEvent('navigate-to-encyclopedia-card', {
    detail: { target: link.dataset.target }
  }));
});

// ===== 城市改名：點 ✏️ 後名稱變成輸入框，Enter / 離開輸入框確認，Esc 取消 =====
document.addEventListener('click', e => {
  const btn = e.target.closest?.('.city-rename-btn');
  if(!btn) return;
  const city = getCity(Number(btn.dataset.cityId));
  const label = btn.parentElement.querySelector('.city-name-text');
  if(!city || !label) return;
  const input = document.createElement('input');
  input.value = city.name; input.maxLength = 12;
  input.style.cssText = 'width:9em;padding:2px 6px;font-size:13px';
  label.replaceWith(input); btn.remove();
  input.focus(); input.select();
  let done = false;
  const finish = save => {
    if(done) return; done = true;
    // 名稱會被放進 innerHTML，先移除 HTML 特殊字元
    const clean = input.value.replace(/[<>&"'`]/g, '').trim().slice(0, 12);
    if(save && clean && clean !== city.name){
      const old = city.name;
      city.name = clean;
      addLog(`${old} 改名為 ${clean}。`);
    }
    render();
  };
  input.addEventListener('keydown', ev => { if(ev.key === 'Enter') finish(true); else if(ev.key === 'Escape') finish(false); ev.stopPropagation(); });
  input.addEventListener('blur', () => finish(true));
});

// ===== 宗教：升級與改名 =====
document.addEventListener('click', e => {
  const up = e.target.closest?.('.religion-upgrade-btn');
  if(up){
    const id = up.dataset.religion;
    if(upgradeReligion(id)){
      playSound('upgrade');
      message(`${religionName(id)} 升級到 Lv.${religionLevel(id)}！`, false, true);
      addLog(`${religionName(id)} 升級到 Lv.${religionLevel(id)}。`);
    } else message('信仰點不足，或已達目前最高等級。', true);
    render();
    return;
  }
  const af = e.target.closest?.('.religion-affix-btn');
  if(af){
    if(af.dataset.action === 'on' ? !equipAffix(af.dataset.affix) : !unequipAffix(af.dataset.affix)) message('信仰點不足，或裝備欄位已滿。', true);
    else playSound('upgrade');
    render();
    return;
  }
  const rn = e.target.closest?.('.religion-rename-btn');
  if(!rn) return;
  const id = rn.dataset.religion;
  const label = rn.parentElement.querySelector('.religion-name-text');
  const input = document.createElement('input');
  input.value = religionName(id); input.maxLength = 10;
  input.style.cssText = 'width:8em;padding:2px 6px;font-size:13px';
  label.replaceWith(input); rn.remove();
  input.focus(); input.select();
  let done = false;
  const finish = save => { if(done) return; done = true; if(save) renameReligion(id, input.value); render(); };
  input.addEventListener('keydown', ev => { if(ev.key === 'Enter') finish(true); else if(ev.key === 'Escape') finish(false); ev.stopPropagation(); });
  input.addEventListener('blur', () => finish(true));
});

document.querySelectorAll('.tab-btn').forEach(btn => {
  btn.addEventListener('click', () => switchTab(btn.getAttribute('data-tab')));
});

// ===== 鍵盤快速鍵 =====
// 快速鍵一律「代按」畫面上真正的按鈕：按鈕被停用時快速鍵也不會動作，
// 邏輯只有一份（按鈕的 click 處理函式），不會出現「快速鍵能做、按鈕不能做」的漏洞。
const MODALS = [   // [視窗 backdrop, 關閉按鈕]；排在前面的優先關閉
  ['shortcutModalBackdrop', 'shortcutModalClose'],
  ['eventModalBackdrop', 'eventModalClose'],
  ['techModalBackdrop', 'techModalClose'],
  ['cultureModalBackdrop', 'cultureModalClose'],
  ['modalBackdrop', 'modalClose']
];
const isShown = id => $(id).classList.contains('show');

function pressButton(id, blockedMsg){
  if(currentTab !== 'city') return;
  const btn = $(id);
  if(!btn) return;
  if(btn.disabled) return message(blockedMsg, true);
  btn.click();
}
function pressBuildingButton(id, blockedMsg){
  if(currentTab !== 'city') return;
  const btn = $(id);
  if(!btn) return message('請先點選棋盤上的一座建築。', true);
  if(btn.disabled) return message(blockedMsg, true);
  btn.click();
}

initKeyboard({
  isModalOpen: () => !$('loadingOverlay').hidden || MODALS.some(([b]) => isShown(b)),
  isHelpOpen: () => isShown('shortcutModalBackdrop'),
  closeModal: () => { const m = MODALS.find(([b]) => isShown(b)); if(m) $(m[1]).click(); },
  toggleHelp: () => $('shortcutModalBackdrop').classList.add('show'),
  tab: switchTab,
  toggleHand: () => $('toggleHandBtn').click(),
  pan: (dx, dy) => { if(currentTab !== 'city') return false; panView(dx, dy); return true; },
  zoom: delta => { if(currentTab !== 'city') return false; zoomView(delta); return true; },
  selectSlot: (i) => {
    if(currentTab !== 'city') return;
    const card = state.hand[i];
    if(!card) return message(`第 ${i + 1} 格沒有手牌。`, true);
    onHandCardClick(card);
  },
  endTurn: () => pressButton('endTurnBtn', '遊戲已結束。'),
  draw: () => pressButton('drawBtn', '無法抽牌：金幣不足（需 3 ◈）、手牌已滿，或遊戲已結束。'),
  demolish: () => pressBuildingButton('demolishBuildingBtn', '遊戲已結束，無法拆除。'),
  escape: () => {
    if(pendingDemolish){ clearPendingDemolish(); render(); message('已取消拆除。'); return; }
    if(state.selectedUnitId){ state.selectedUnitId = null; state.inspectedCell = null; render(); message('已取消選取單位。'); return;}
    if(state.selected){ state.selected = null; render(); message('已取消選牌。'); return; }
    if(state.inspectedCell){ state.inspectedCell = null; render(); message('已取消選取格子。'); }
  }
});

$('shortcutList').innerHTML = SHORTCUT_LIST.map(s => `
  <div class="sc-row">
    <span class="sc-keys">${s.keys.map(k => `<kbd>${k}</kbd>`).join('')}</span>
    <span class="sc-desc">${s.desc}${s.scope ? `<small>（${s.scope}分頁）</small>` : ''}</span>
  </div>`).join('');
$('helpBtn').addEventListener('click', () => $('shortcutModalBackdrop').classList.add('show'));
$('shortcutModalClose').addEventListener('click', () => $('shortcutModalBackdrop').classList.remove('show'));

document.title = `Card City｜卡牌城市建造 v${VERSION}`;
document.querySelectorAll('[data-version]').forEach(el => { el.textContent = 'v' + VERSION; });
startGame();

// ===== 公告與新手教學邏輯 =====

// 開啟公告彈窗
function openNoticeModal(defaultTab = 'tutorial') {
  switchNoticeTab(defaultTab);
  $('noticeModalBackdrop').classList.add('show');
}

// 切換公告裡的分頁（新手教學 / 更新日誌）
function switchNoticeTab(tabName) {
  if (tabName === 'tutorial') {
    $('noticeTabTutorial').style.display = 'block';
    $('noticeTabChangelog').style.display = 'none';
    $('noticeTabTutorialBtn').classList.add('active');
    $('noticeTabChangelogBtn').classList.remove('active');
  } else {
    $('noticeTabTutorial').style.display = 'none';
    $('noticeTabChangelog').style.display = 'block';
    $('noticeTabTutorialBtn').classList.remove('active');
    $('noticeTabChangelogBtn').classList.add('active');
  }
}

// 檢查是否為「首次遊玩」或「有版號更新」
function checkNoticeModalOnLoad() {
  const lastSeenVersion = localStorage.getItem('cardCity_lastSeenVersion');

  if (!lastSeenVersion) {
    // 1. 完全的新玩家：彈出公告（預設顯示新手教學）
    openNoticeModal('tutorial');
    localStorage.setItem('cardCity_lastSeenVersion', VERSION);
  } else if (lastSeenVersion !== VERSION) {
    // 2. 老玩家遭遇新版本更新：自動彈出公告，且「預設直接切到更新日誌分頁」！
    openNoticeModal('changelog');
    localStorage.setItem('cardCity_lastSeenVersion', VERSION);
  }
}
function escapeHtml(value){
  return String(value).replace(/[&<>"']/g, character => ({
    '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
  })[character]);
}

async function renderChangelog(){
  const container = $('changelogEntries');
  if(!container) return;
  try{
    const response = await fetch('./changelog.json');
    if(!response.ok) throw new Error(`HTTP ${response.status}`);
    const entries = await response.json();
    container.innerHTML = entries.map((entry, index) => {
      const title = `v${escapeHtml(entry.version)}${index === 0 ? ' (目前版本)' : ''}`;
      const items = Array.isArray(entry.items) && entry.items.length
        ? entry.items.map(item => `<li>${escapeHtml(item)}</li>`).join('')
        : '<li>尚未填寫本次更新內容。</li>';
      return `<div style="margin-bottom:15px;">
        <strong style="color:var(--gold);">${title}</strong> <small style="color:var(--muted);">- ${escapeHtml(entry.date)}</small>
        <ul style="margin:5px 0; padding-left:20px;">${items}</ul>
      </div>`;
    }).join('');
  } catch(error){
    console.error('載入更新日誌失敗：', error);
    container.textContent = '更新日誌載入失敗。';
  }
}

// 事件綁定
$('noticeBtn').addEventListener('click', () => openNoticeModal('tutorial')); // 點擊按鈕預設開新手教學
$('noticeModalClose').addEventListener('click', () => $('noticeModalBackdrop').classList.remove('show'));
$('noticeModalConfirmBtn').addEventListener('click', () => $('noticeModalBackdrop').classList.remove('show'));

$('noticeTabTutorialBtn').addEventListener('click', () => switchNoticeTab('tutorial'));
$('noticeTabChangelogBtn').addEventListener('click', () => switchNoticeTab('changelog'));

initDevMode({ render, showGameEnd });   // 開發者模式（預設關閉；?dev=1 或 Ctrl+Shift+D 開啟）
// 在遊戲初始化後呼叫檢查
checkNoticeModalOnLoad();
renderChangelog();
