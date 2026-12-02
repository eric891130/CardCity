import { state, playSound } from './state.js';
import { cityOfCell, activeCity, townCenterRadius } from './cities.js';
import { SIZE, CARDS, LANDFORM_NAMES, BIOME_NAMES, SHOP_ITEMS, OUTPUTS, RARITY_CONFIG, TECH_TREE, CULTURE_TREE, cardPool} from './config.js';
import { canPlace, canPlaceWonder, canAffordAnywhere, isBuildingUnlocked, isWonderUnlocked, availableCardPool } from './game.js';
import { countBuilding, uniqueBuildingTypes, hasRiver } from './board.js';
import { describeCard, computeOnBuild } from './effects.js';
import { hasResearchableNodes } from './trees.js';
import { constructionProductionCost, constructionTurns } from './production.js';
import { workerCapacity, assignedWorkers, populationPerWorker, cityAssignedPopulation, cityUnassignedWorkers, maxAssignableWorkers } from './workers.js';

const $ = id => document.getElementById(id);
const CITY_COLORS = ['#ef4444', '#f97316', '#3b82f6', '#22c55e', '#a855f7', '#ec4899', '#111827', '#9ca3af', '#f8fafc'];
let lastProductionBuildingId = null;

// 記錄上一次的狀態，避免重複觸發音效
let prevHasMissionReward = false;
let prevHasTechReward = false;
let prevHasCultReward = false;

// 格子上的簡短標示：每回合資源 / 人口用「+數字＋圖示」，最終分數合計成「★數字」
export function formatBonus(s){
  const bits = []; let score = 0;
  for(const id in OUTPUTS){
    const v = s[id] || 0;
    if(!v) continue;
    if(OUTPUTS[id].group === 'score') score += v;
    else bits.push((v > 0 ? '+' : '') + v + OUTPUTS[id].icon);
  }
  if(score) bits.push('★' + score);
  return bits.join(' ');
}
// 建築資訊面板用的完整標示：「金幣 +4　糧食 +2」，只列出指定 group 的產出
function formatStats(s, groups){
  const bits = [];
  for(const id in OUTPUTS){
    const v = s[id] || 0;
    if(v && groups.includes(OUTPUTS[id].group)) bits.push(`${OUTPUTS[id].label} ${v > 0 ? '+' : ''}${v}`);
  }
  return bits.join('　');
}

export function renderBoard(onCellClick, onCellPointer, onCellLeave, displayMode = 'output'){
  const boardEl = document.getElementById('board');
  if (!boardEl) return;

  const validDisplayMode = ['off', 'output', 'population'].includes(displayMode) ? displayMode : 'output';
  boardEl.classList.remove('display-mode-off', 'display-mode-output', 'display-mode-population');
  boardEl.classList.add(`display-mode-${validDisplayMode}`);

  // 將 config.js 中的 SIZE 動態寫入 CSS 變數 --board-size
  boardEl.style.setProperty('--board-size', SIZE);
  
  const el=$('board');el.innerHTML='';
  hideCellTip();   // 格子會整批重建，舊的預覽提示一併收起
  const selCard = state.selected ? state.hand.find(h=>h.id===state.selected) : null;
  const cellsByPosition = new Map(state.board.map(cell => [`${cell.x},${cell.y}`, cell]));
  state.board.forEach(c=>{
    let b=document.createElement('button');
    const owner = cityOfCell(c);
    let valid = !!selCard && canPlace(selCard, c);
    let validWonder = !!state.selectedWonder && canPlaceWonder(state.selectedWonder, c);
    let isInspected = state.inspectedCell && state.inspectedCell.x === c.x && state.inspectedCell.y === c.y;
    const cityColor = owner ? CITY_COLORS[(owner.id - 1) % CITY_COLORS.length] : null;

    b.className=`cell landform-${c.landform} biome-${c.biome} ${owner ? `city-${owner.id}` : 'outside-city'} ${(c.building || c.construction)?'occupied':'empty'}${valid || validWonder?' selected':''}${isInspected?' inspected':''}`;
    if(owner){
      b.classList.add('city-owned');
      b.style.setProperty('--city-color', cityColor);
      b.title = owner.name;
    } else b.title = '城鎮中心範圍外';
    const boundaryMarkup = owner ? [
      ['n', 0, -1], ['e', 1, 0], ['s', 0, 1], ['w', -1, 0]
    ].filter(([, dx, dy]) => {
      const neighbor = cellsByPosition.get(`${c.x + dx},${c.y + dy}`);
      return (neighbor ? cityOfCell(neighbor)?.id : null) !== owner.id;
    })
      .map(([side]) => `<span class="city-boundary city-boundary-${side}" aria-hidden="true"></span>`).join('') : '';
    if(valid || validWonder) b.setAttribute('data-ghost', valid ? CARDS[selCard.type].emoji : CARDS[state.selectedWonder].emoji);
    
    let terrainIcon={plain:'·',hill:'⌁',water:'≈',mountain:'▲'}[c.landform] || '·';
    let biomeIcon={grassland:'🌱',forest:'🌲',desert:'🏜️',snow:'❄️',water:'🌊',wetland:'🌿'}[c.biome] || '';
    const riverMarkup=(c.riverEdges||[]).map(dir=>`<span class="river-edge river-${dir.toLowerCase()}" aria-hidden="true"></span>`).join('');
    const buildingLevel = Math.max(1, Math.min(3, Math.floor(c.level || 1)));
    const buildingEmoji = c.building ? CARDS[c.building].emoji : '';
    const isTownCenter = c.building && CARDS[c.building].isTownCenter;
    const buildingName = isTownCenter ? (owner?.name || '城市') : CARDS[c.building]?.name;
    const buildingIcons = buildingLevel === 1 || CARDS[c.building]?.isTownCenter
      ? `<span class="emoji">${buildingEmoji}</span>`
      : `<span class="building-level-icons level-${buildingLevel}" aria-hidden="true">${Array.from({length:buildingLevel}, () => `<span class="emoji">${buildingEmoji}</span>`).join('')}</span>`;
    const site = c.construction ? CARDS[c.construction.wonderId || c.construction.buildingId] : null;
    const siteMarkup = site ? `<span class="emoji construction-icon">🏗️</span><span class="bname">${site.name}</span><span class="construction-status">${c.construction.kind === 'production' ? (c.construction.queued ? '排隊中' : c.construction.waitingForPlacement ? '待施工處理' : `剩 ${c.construction.turnsRemaining} 回合`) : `剩 ${c.construction.turnsRemaining} 回合`}</span>` : '';
    const outputText = c.building && !CARDS[c.building].isTownCenter ? formatBonus(c.stats) : '';
    const buildingBonus = outputText ? `<span class="tile-output">${outputText}</span>` : '';
    const workerSlots = c.building ? workerCapacity(c) : 0;
    const perWorker = c.building ? populationPerWorker(c) : 0;
    const usedPopulation = c.building ? assignedWorkers(c) * perWorker : 0;
    const workerPopulationMarkup = workerSlots > 0 && perWorker > 0
      ? `<span class="tile-population" title="工作人口 ${assignedWorkers(c)} / ${workerSlots} 人">人口 ${usedPopulation} / ${workerSlots * perWorker}</span>`
      : '';
    const tileIndicator = buildingBonus || workerPopulationMarkup ? `<span class="tile-indicator">${buildingBonus}${workerPopulationMarkup}</span>` : '';
    b.innerHTML=`${riverMarkup}${boundaryMarkup}<span class="terrain" title="${LANDFORM_NAMES[c.landform]}">${terrainIcon}</span><span class="biome" title="${BIOME_NAMES[c.biome]}">${biomeIcon}</span>${c.building?`${buildingIcons}<span class="bname"${isTownCenter ? ` style="color:${cityColor}"` : ''}>${buildingName}</span>${tileIndicator}`:siteMarkup}`;
	
    b.addEventListener('click',()=>{ if(onCellClick) onCellClick(c); });
    b.addEventListener('mouseenter',(ev)=>{ if(onCellPointer) onCellPointer(c, ev); });
    b.addEventListener('mousemove',(ev)=>{ if(onCellPointer) onCellPointer(c, ev); });
    b.addEventListener('mouseleave',()=>{ if(onCellLeave) onCellLeave(c); });
    el.appendChild(b);
  });
}

// ===== 放置預覽提示框 =====
const signed = n => (n > 0 ? '+' : '') + n;

// 預覽差值的列：[差值的 key, 圖示, 名稱]。糧食顯示「淨值」（產出 − 人口消耗），後面接「可用人口」。
function tipTurnRows(){
  const rows = [];
  for(const id in OUTPUTS){
    const o = OUTPUTS[id];
    if(o.group !== 'resource') continue;
    if(id === 'food'){ rows.push(['foodNet', o.icon, '糧食淨值']); rows.push(['freePop', OUTPUTS.population.icon, '可用人口']); }
    else rows.push([id, o.icon, o.label]);
  }
  return rows;
}
function tipScoreRows(){
  return Object.keys(OUTPUTS).filter(id => OUTPUTS[id].group === 'score').map(id => [id, OUTPUTS[id].icon, OUTPUTS[id].label]);
}
const tipRow = (cls, icon, label, v) => `<div class="tip-row ${cls}"><span>${icon} ${label}</span><b>${v}</b></div>`;

export function buildPlacementTip(card, cell, pv){
  const d = CARDS[card.type];
  let html = `<div class="tip-title">${d.emoji} ${d.name}<span class="tip-sub">${LANDFORM_NAMES[cell.landform]}・${BIOME_NAMES[cell.biome]} (${cell.x}, ${cell.y})</span></div>`;
  html += pv.upgrade
    ? `<div class="tip-cost">升級至 Lv.${pv.upgrade.nextLevel}：卡牌 ${pv.upgrade.cardCost} ◈ + 升級 ${pv.upgrade.extraCost} ◈（共 ${pv.upgrade.totalCost} ◈）</div>`
    : `<div class="tip-cost">建造費用 ${d.cost.gold} ◈${d.cost.pop > 0 ? ` · 每工作人口占用 ${d.cost.pop} 人口` : ''}</div>`;
  if(pv.cityFounding) html += `<div class="tip-muted">在此成立新城市（城鎮中心 Lv.1），取得半徑 ${pv.cityRadius || townCenterRadius(1)} 格內尚未劃分的土地。</div>`;
  if(pv.reason) html += `<div class="tip-warn">⚠ ${pv.reason}</div>`;
  if(pv.delta){
    const section = (title, rowDefs, emptyText) => {
      const rows = rowDefs.filter(([k]) => pv.delta[k] !== 0)
        .map(([k, icon, label]) => tipRow(pv.delta[k] > 0 ? 'pos' : 'neg', icon, label, signed(pv.delta[k])));
      return `<div class="tip-head">${title}</div>` + (rows.length ? rows.join('') : `<div class="tip-muted">${emptyText}</div>`);
    };
    html += section('每回合變化（整座城市）', tipTurnRows(), '沒有變化');
    const scoreRows = tipScoreRows().filter(([k]) => pv.delta[k] !== 0);
    if(scoreRows.length) html += section('最終分數變化', scoreRows, '沒有變化');
  }
  if(pv.once){
    const rows = Object.keys(pv.once).map(id => {
      const o = OUTPUTS[id];
      return tipRow('pos', o.icon, o.group === 'score' ? `${o.label}（最終）` : o.label, signed(pv.once[id]));
    });
    html += `<div class="tip-head">建造時一次性獲得</div>` + rows.join('');
  }
  return html;
}

export function setCellTip(html){
  const tip = $('cellTip'); if(!tip) return;
  tip.innerHTML = html;
  tip.classList.add('show');
}
export function moveCellTip(ev){
  const tip = $('cellTip'); if(!tip) return;
  const pad = 14, w = tip.offsetWidth || 0, h = tip.offsetHeight || 0;
  let x = ev.clientX + pad, y = ev.clientY + pad;
  if(x + w > window.innerWidth - 8) x = ev.clientX - w - pad;    // 靠右 / 靠下時改放到游標另一側
  if(y + h > window.innerHeight - 8) y = ev.clientY - h - pad;
  tip.style.left = Math.max(8, x) + 'px';
  tip.style.top = Math.max(8, y) + 'px';
}
export function hideCellTip(){
  const tip = $('cellTip'); if(tip) tip.classList.remove('show');
}

export function renderHand(onCardClick, onToggleLock, onDiscard){
  const el=$('hand'); el.innerHTML='';
  state.hand.forEach((card, idx)=>{
    const cardType = (typeof card === 'object' && card !== null) ? card.type : card;
    let d = CARDS[cardType];
    
    if(!d) {
      console.error("❌ 錯誤：手牌中出現未定義的卡片類型 ->", card);
      return;
    }

    // 取得該卡片的稀有度與對應顏色（若沒填預設為 common）
    let rarityKey = d.rarity || 'common';
    let rarityInfo = RARITY_CONFIG[rarityKey] || RARITY_CONFIG.common;
	
	let upkeepCost = d.upkeep || 0;
    let upkeepHtml = upkeepCost > 0 ? `<br><span style="color:var(--orange, #e67e22);">維護: -${upkeepCost}◈/回合</span>` : '';

    let b=document.createElement('div');
    b.className = 'card' + (state.selected === card.id ? ' active' : '') + (card.locked ? ' locked' : '');
    
    // 👈 這裡利用 rarityInfo.color 動態為卡牌加上稀有度邊框或色塊提示
    b.style.borderColor = rarityInfo.color;

    b.innerHTML = `
      ${idx < 10 ? `<span class="slot-key" title="快速鍵">${(idx + 1) % 10}</span>` : ''}
      <div class="card-body">
        <span class="c-emoji">${d.emoji}</span>
        <span class="c-name">${d.name}</span>
      </div>
      <!-- 顯示稀有度標籤與對應顏色 -->
      <span class="card-rarity" style="color: ${rarityInfo.color}; font-size: 10px; font-weight: bold; margin: 2px 0;">[${rarityInfo.name}]</span>
      <span class="type">${d.type}</span>
      <span class="c-desc">${describeCard(d)}</span>
      <span class="cost">費用: ${d.cost.gold}◈${d.cost.pop > 0 ? ` · 每工作人口占用 ${d.cost.pop} 人口` : ''}</span>
      <div class="card-actions">
        <button class="lock-btn ${card.locked ? 'active' : ''}" title="鎖定卡牌">${card.locked ? '🔒 已鎖定' : '🔓 鎖定'}</button>
        <button class="discard-btn" title="免費丟棄這張手牌" ${state.gameOver ? 'disabled' : ''}>丟棄</button>
      </div>
    `;

    b.addEventListener('click', () => {
      if(onCardClick) onCardClick(card);
    });

    b.querySelector('.lock-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      card.locked = !card.locked;
      if(onToggleLock) onToggleLock();
    });

    b.querySelector('.discard-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      const button = e.currentTarget;
      if(button.dataset.confirmDiscard === 'true') {
        if(onDiscard) onDiscard(card);
        return;
      }
      button.dataset.confirmDiscard = 'true';
      button.textContent = '再次確認';
      button.classList.add('armed');
    });

    if(!canAffordAnywhere(cardType)) b.style.opacity='.62';
    el.appendChild(b);
  });
  if(!state.hand.length) el.innerHTML='<div style="color:var(--muted);font-size:12px">手牌已空。</div>';
}

export function renderShop(onBuyFaithClick, onToggleLock){
  const el=$('shop');
  if(!el) return;
  el.innerHTML='';
  
  if(!state.shop) state.shop = [];

  // state.shop 只存 {id, locked}；顯示與效果從 SHOP_ITEMS 查表
  state.shop.forEach((entry, i) => {
    const item = SHOP_ITEMS.find(s => s.id === entry.id);
    if(!item) return;
    let div = document.createElement('div');
    div.className = 'shop-item' + (entry.locked ? ' locked' : '');
    div.innerHTML = `
      <span class="emoji">${item.emoji}</span>
      <strong>${item.name}</strong>
      <small>${item.desc}</small>
      <span class="cost" style="color:var(--purple);">${item.cost} ⛪</span>
      <div class="shop-actions">
        <button class="buy-btn ${state.faith >= item.cost && !state.gameOver ? 'primary' : ''}" ${state.faith < item.cost || state.gameOver ? 'disabled' : ''}>祈求</button>
        <button class="lock-btn ${entry.locked ? 'active' : ''}">${entry.locked ? '🔒' : '🔓'}</button>
      </div>
    `;
    
    // 購買（買完後不自動補充，直接移除，直到下一回合才刷新）
    div.querySelector('.buy-btn').addEventListener('click', () => {
      if(onBuyFaithClick) onBuyFaithClick(i, item);
    });

    // 鎖定
    div.querySelector('.lock-btn').addEventListener('click', () => {
      entry.locked = !entry.locked;
      if(onToggleLock) onToggleLock();
    });

    el.appendChild(div);
  });
  
  if(!state.shop.length) el.innerHTML='<div style="color:var(--muted);font-size:12px">本回合商品已售罄。下回合將自動重置！</div>';
}

export function renderMissions(onClaimClick) {
  const el = $('missionsContainer');
  if(!el) return;
  el.innerHTML = '';
  
  state.activeMissions.forEach(m => {
    let currentTotal = m.building === '__variety__' ? uniqueBuildingTypes() : countBuilding(m.building);
    let progress = Math.max(0, currentTotal - (m.baseline || 0));
    let finished = progress >= m.target;
    
    let div = document.createElement('div');
    div.className = 'mission';
    div.innerHTML = `
      <div class="mission-title">
        <span>${m.title}</span>
        <span>${Math.min(progress, m.target)} / ${m.target}</span>
      </div>
      <p>${m.desc}</p>
      <div class="progress"><i style="width:${Math.min(100, progress/m.target*100)}%"></i></div>
      <div style="display:flex; justify-content:space-between; align-items:center; margin-top:8px;">
        <div class="reward">獎勵：${m.reward} ◈</div>
        <button class="${finished ? 'primary' : ''}" style="padding:4px 10px; font-size:11px;" ${!finished || state.gameOver ? 'disabled' : ''}>領取獎勵</button>
      </div>
    `;
    if (finished) {
      div.querySelector('button').addEventListener('click', () => {
        if(onClaimClick) onClaimClick(m.instanceId);
      });
    }
    el.appendChild(div);
  });
}

export function updateAllTabNotifications() {
  // 1. 任務系統紅點
  let hasMissionReward = state.activeMissions.some(m => {
    let currentTotal = m.building === '__variety__' ? uniqueBuildingTypes() : countBuilding(m.building);
    let progress = Math.max(0, currentTotal - (m.baseline || 0));
    return progress >= m.target;
  });
  
  // 偵測狀態變化：從沒有變成有獎勵時播音效
  if (hasMissionReward && !prevHasMissionReward) {
    playSound('win'); // 播放成功/解鎖音效
  }
  prevHasMissionReward = hasMissionReward;

  let missionTabBtn = document.querySelector('.tab-btn[data-tab="missions"]');
  if (missionTabBtn) {
    if (hasMissionReward) missionTabBtn.classList.add('has-reward');
    else missionTabBtn.classList.remove('has-reward');
  }

  // 2. 科技樹紅點
  let hasTechReward = hasResearchableNodes('tech');
  if (hasTechReward && !prevHasTechReward) {
    playSound('win');
  }
  prevHasTechReward = hasTechReward;

  let techBtn = document.querySelector('.tab-btn[data-tab="tech"]');
  if (techBtn) {
    if (hasTechReward) techBtn.classList.add('has-reward');
    else techBtn.classList.remove('has-reward');
  }

  // 3. 文化樹紅點
  let hasCultReward = hasResearchableNodes('culture');
  if (hasCultReward && !prevHasCultReward) {
    playSound('win');
  }
  prevHasCultReward = hasCultReward;

  let cultBtn = document.querySelector('.tab-btn[data-tab="culture"]');
  if (cultBtn) {
    if (hasCultReward) cultBtn.classList.add('has-reward');
    else cultBtn.classList.remove('has-reward');
  }
}

export function renderLog(){
  const el=$('log');el.innerHTML='';
  state.log.forEach(x=>{
    let d=document.createElement('div');d.className='log-item';
    d.innerHTML=`<b>第 ${x.turn} 回合</b> · ${x.msg}`;
    el.appendChild(d);
  });
}

export function renderProductionPanel(onQueue, onReorder){
  const el = $('productionPanel');
  if(!el) return;
  const previousSelection = el.querySelector('#productionBuildingSelect')?.value || lastProductionBuildingId;
  const city = activeCity();
  const buildingIds = [...new Set(availableCardPool())]
    .filter(id => CARDS[id] && !CARDS[id].isTownCenter && CARDS[id].rarity !== 'wonder');
  const inspected = state.inspectedCell;
  const target = inspected && state.board.find(cell => cell.x === inspected.x && cell.y === inspected.y);
  const targetCity = target && cityOfCell(target);
  const targetReady = !!target && !target.building && !target.construction && targetCity?.id === city.id;
  const options = buildingIds.map(id => {
    const card = CARDS[id], productionCost = constructionProductionCost(id);
    const turns = constructionTurns(city, id);
    return `<option value="${id}">${card.emoji} ${card.name} · ${productionCost} ⚙️ / ${card.cost.gold} ◈${card.cost.pop > 0 ? ` / 每工人 ${card.cost.pop} 人口` : ''} / ${turns} 回合</option>`;
  }).join('');
  const queue = city.constructionQueue || [];
  const queueMarkup = queue.length ? queue.map((project, index) => {
    const card = CARDS[project.buildingId];
    const productionSpent = Number(project.productionSpent) || 0;
    const progress = project.productionCost ? Math.min(100, Math.round(productionSpent / project.productionCost * 100)) : 0;
    const remaining = project.turnsRemaining;
    const waiting = index === 0 && productionSpent >= project.productionCost;
    return `<article class="production-queue-item" draggable="true" data-project-id="${project.id}" title="拖曳以調整施工順序">
      <div class="production-queue-heading"><strong><span class="production-drag-handle" aria-hidden="true">⠿</span>${index + 1}. ${card?.emoji || '🏗️'} ${card?.name || project.buildingId}</strong><span>${waiting ? '待施工處理' : index === 0 ? `施工中 · 約 ${remaining} 回合` : `排隊中 · 約 ${remaining} 回合後完成`}</span></div>
      <div class="production-progress"><i style="width:${progress}%"></i></div>
      <small>位置 (${project.x}, ${project.y}) · 生產力 ${productionSpent} / ${project.productionCost} ⚙️ · 金幣 ${project.goldCost} ◈</small>
    </article>`;
  }).join('') : '<div class="production-empty">目前沒有建設項目。</div>';

  el.innerHTML = `<div class="production-summary"><strong>${city.name} 生產力</strong><span>${city.production || 0} ⚙️</span><small>每回合 +${city.perTurn?.production || 0} ⚙️</small></div>
    <div class="production-builder"><label for="productionBuildingSelect">選擇建築</label><select id="productionBuildingSelect" ${buildingIds.length ? '' : 'disabled'}>${options || '<option value="">沒有可用建築</option>'}</select>
    <small>${targetReady ? `指定位置：(${target.x}, ${target.y}) · ${city.name}` : '請先選擇本城市領地內的空格作為施工位置。'}</small>
    <button id="queueBuildingBtn" class="primary" ${targetReady && buildingIds.length ? '' : 'disabled'}>加入建設佇列</button></div>
    <div class="production-queue">${queueMarkup}</div>`;
  const buildingSelect = el.querySelector('#productionBuildingSelect');
  if(buildingIds.includes(previousSelection)) buildingSelect.value = previousSelection;
  lastProductionBuildingId = buildingSelect.value || null;
  buildingSelect.addEventListener('change', () => { lastProductionBuildingId = buildingSelect.value || null; });
  el.querySelector('#queueBuildingBtn')?.addEventListener('click', () => {
    if(onQueue && targetReady) onQueue(el.querySelector('#productionBuildingSelect')?.value, target);
  });
  let draggedProjectId = null;
  const queueItems = [...el.querySelectorAll('.production-queue-item')];
  queueItems.forEach(item => {
    item.addEventListener('dragstart', event => {
      draggedProjectId = item.dataset.projectId;
      item.classList.add('dragging');
      if(event.dataTransfer){
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', draggedProjectId);
      }
    });
    item.addEventListener('dragover', event => {
      event.preventDefault();
      if(event.dataTransfer) event.dataTransfer.dropEffect = 'move';
      item.classList.add('drag-over');
    });
    item.addEventListener('dragleave', () => item.classList.remove('drag-over'));
    item.addEventListener('drop', event => {
      event.preventDefault();
      const sourceId = draggedProjectId || event.dataTransfer?.getData('text/plain');
      if(!sourceId || sourceId === item.dataset.projectId) return;
      const rect = item.getBoundingClientRect();
      onReorder?.(sourceId, item.dataset.projectId, event.clientY >= rect.top + rect.height / 2);
    });
    item.addEventListener('dragend', () => {
      draggedProjectId = null;
      queueItems.forEach(queueItem => queueItem.classList.remove('dragging', 'drag-over'));
    });
  });
}

export function renderBuildingInfo(onUpgrade, onDemolish, demolishArmed, onFoundCity, onUpgradeTownCenter, onWorkersChange) {
  let el = $('buildingInfoContent');
  if(!el) return;

  if(!state.inspectedCell) {
    const city = activeCity();
    const assigned = cityAssignedPopulation(city, state.board);
    el.innerHTML = `<div class="city-population-summary"><b>${city.name} 人口管理</b><span>總人口 ${city.currentPopulation}</span><span>占用人口 ${assigned}</span><span>未分配人口 ${cityUnassignedWorkers(city, state.board)}</span></div><span style="color:var(--muted)">尚未選取格子。點擊棋盤上的格子來查看地形與建築資訊。</span>`;
    return;
  }

  let c = state.board.find(cell => cell.x === state.inspectedCell.x && cell.y === state.inspectedCell.y);
  if(!c) {
    state.inspectedCell = null;
    el.innerHTML = '<span style="color:var(--muted)">尚未選取格子。點擊棋盤上的格子來查看地形與建築資訊。</span>';
    return;
  }

  let terrainIcon = {plain:'·',hill:'⌁',water:'≈',mountain:'▲'}[c.landform] || '·';
  let terrainName = LANDFORM_NAMES[c.landform] || c.landform;
  let biomeName = BIOME_NAMES[c.biome] || c.biome;
  let biomeIcon = {grassland:'🌱',forest:'🌲',desert:'🏜️',snow:'❄️',water:'🌊',wetland:'🌿'}[c.biome] || ''; 

  // 1. 【基本地形資訊】無論如何都會在最上方顯示
  let html = `
    <div style="display:flex; align-items:center; gap:10px; margin-bottom:8px;">
      <span style="font-size:24px;">${terrainIcon} ${biomeIcon}</span>
      <div>
        <strong style="font-size:14px; color:var(--text);">地形：${terrainName}</strong>
        <div style="font-size:11px; color:var(--muted);">地貌：${biomeName}</div>
        <div style="font-size:11px; color:var(--muted);">座標 (${c.x}, ${c.y}) · ${cityOfCell(c)?.name || '城鎮中心範圍外'}${c.construction ? (c.construction.kind === 'production' ? ' · 建築施工中' : ' · 奇觀施工中') : c.building ? ' · 已有建築' : ' · 可建造'}</div>
      </div>
    </div>
  `;
  const selectedCity = cityOfCell(c);
  if(selectedCity){
    const assigned = cityAssignedPopulation(selectedCity, state.board);
    html += `<div class="city-population-summary"><b>${selectedCity.name} 人口管理</b><span>總人口 ${selectedCity.currentPopulation}</span><span>占用人口 ${assigned}</span><span>未分配人口 ${cityUnassignedWorkers(selectedCity, state.board)}</span></div>`;
  }

  if(c.construction){
    const buildingId = c.construction.wonderId || c.construction.buildingId;
    const wonder = CARDS[buildingId];
    if(c.construction.kind === 'production'){
      const project = cityOfCell(c)?.constructionQueue?.find(item => item.id === c.construction.projectId);
      html += `<hr style="border:none; border-top:1px solid var(--line); margin:10px 0;">
        <strong style="color:var(--text);">🏗️ ${wonder?.name || '建築'}${c.construction.queued ? '（排隊中）' : '施工中'}</strong>
        <p style="font-size:11px; color:var(--muted);">位置已由${cityOfCell(c)?.name || '城市'}建設佇列保留。${project ? `生產力 ${Number(project.productionSpent) || 0} / ${project.productionCost} ⚙️ · 金幣 ${project.goldCost} ◈ · 約 ${project.turnsRemaining} 回合` : ''}</p>`;
      el.innerHTML = html;
      return;
    }
    html += `<hr style="border:none; border-top:1px solid var(--line); margin:10px 0;">
      <strong style="color:var(--text);">🏗️ ${wonder.name}施工中</strong>
      <p style="font-size:11px; color:var(--muted);">已投入 ${wonder.cost.gold} ◈ · 尚需 ${c.construction.turnsRemaining} 回合。施工期間此格不能建造其他建築，奇觀不能取消、升級、改造或拆除。</p>`;
    el.innerHTML = html;
    return;
  }

  if(!c.building && !cityOfCell(c)){
    const center = CARDS.town_center;
    const validLand = (!center.landforms || center.landforms.includes(c.landform)) && (!center.biomes || center.biomes.includes(c.biome));
    const canFound = validLand && state.gold >= center.cost.gold && !state.gameOver;
    html += `<hr style="border:none; border-top:1px solid var(--line); margin:10px 0;"><p style="font-size:11px; color:var(--muted);">此地尚未劃入城市。建造 Lv.1 城鎮中心可成立新城市，並取得周圍 ${townCenterRadius(1)} 格內的未劃分土地。</p><button id="foundCityBtn" class="primary" style="width:100%;" ${canFound ? '' : 'disabled'}>🏘️ 建造城鎮中心 · ${center.cost.gold} ◈</button>`;
    el.innerHTML = html;
    el.querySelector('#foundCityBtn')?.addEventListener('click', () => { if(onFoundCity) onFoundCity(); });
    return;
  }

  // 2. 【建築資訊區塊】如果該格子有建築，則在下方新增這一欄
  if(c.building) {
    let d = CARDS[c.building];
    let lvl = c.level || 1;
    const owner = cityOfCell(c);
    if(d.isTownCenter){
      const foodNet = owner.perTurn.food - owner.currentPopulation;
      const centerLevel = Math.max(1, Math.min(3, Math.floor(c.level || 1)));
      const nextLevel = centerLevel + 1;
      const upgradeCost = d.cost.gold * (centerLevel + 1);
      const canUpgradeCenter = centerLevel < 3 && state.gold >= upgradeCost && !state.gameOver;
      html += `<hr style="border:none; border-top:1px solid var(--line); margin:10px 0;"><strong>${d.emoji} ${d.name}｜${owner?.name || '未命名城市'} Lv.${centerLevel}</strong><p style="font-size:11px; color:var(--muted);">領地半徑 ${townCenterRadius(centerLevel)} 格。升級可擴大領地並提升人口上限；城鎮中心不可改造或拆除。</p><div class="town-center-city-output"><b>中心效果：人口上限 +${c.stats.population || 0}</b><b>城市產出與存量</b><span>人口 ${owner.currentPopulation} / ${owner.maxPopulation} · 可用工人 ${owner.population}</span><span>存糧 ${Math.floor(owner.storedFood)} / ${owner.maxStoredFood}</span><span>糧食產出 ${owner.perTurn.food} · 消耗 ${owner.currentPopulation} · 淨值 ${foodNet >= 0 ? '+' : ''}${foodNet} / 回合</span></div>`;
      if(centerLevel < 3) html += `<button id="upgradeTownCenterBtn" class="primary" style="width:100%; margin-top:8px;" ${canUpgradeCenter ? '' : 'disabled'}>⬆️ 升級至 Lv.${nextLevel} · ${upgradeCost} ◈</button>`;
      else html += '<div style="margin-top:8px; font-size:11px; color:var(--muted); text-align:center;">已達最高等級 Lv.3。</div>';
      el.innerHTML = html;
      el.querySelector('#upgradeTownCenterBtn')?.addEventListener('click', () => { if(onUpgradeTownCenter) onUpgradeTownCenter(); });
      return;
    }
    
    // 檢查是否有填寫升級目標
    let hasUpgrade = d.upgradesTo && (!Array.isArray(d.upgradesTo) || d.upgradesTo.length > 0);
    
    // 🔽 分別抓取不同類型的統計數據
    let resourceStats = formatStats(c.stats, ['resource']);
    let capacityStats = formatStats(c.stats, ['capacity']);
    let scoreStats = formatStats(c.stats, ['score']);
	let upkeepCost = d.upkeep ? d.upkeep * lvl : 0;
	
    html += `
      <hr style="border:none; border-top:1px solid var(--line, #2a3b4c); margin:10px 0;">
      <div style="display:flex; align-items:center; gap:10px; margin-bottom:6px;">
        <span style="font-size:22px;">${d.emoji}</span>
        <div>
          <strong style="font-size:13px; color:var(--text);">${d.name}</strong> <span style="color:var(--gold)">Lv.${lvl}</span>
          <div style="font-size:11px; color:var(--muted);">${d.type}建築</div>
        </div>
      </div>
      <p style="margin:4px 0; color:var(--muted); line-height:1.4; font-size:11px;">${describeCard(d)}</p>
      
      <!-- 🔽 拆分顯示：每回合產出、常駐效果、最終分數 -->
      <div style="margin:6px 0; padding:6px; background:#101820; border-radius:6px; font-size:11px; line-height:1.6;">
        ${resourceStats ? `<div>每回合產出：<b>${resourceStats}</b></div>` : ''}
        ${capacityStats ? `<div>常駐效果：<b>${capacityStats}</b></div>` : ''}
		<div>建築維護費：<b style="color:var(--red);">-${upkeepCost} ◈ / 回合</b></div>
        <div>目前最終分數：<b>${scoreStats || '—'}</b></div>
      </div>
    `;

    {
      const capacity = workerCapacity(c);
      const workers = assignedWorkers(c);
      const perWorker = populationPerWorker(c);
      const running = workers > 0;
      const special = d.isTownCenter || d.rarity === 'wonder';
      if(!special && perWorker > 0) {
        const availableSlots = maxAssignableWorkers(owner, c, state.board);
        html += `<div class="building-workers"><b>工作人口</b><span>${workers} / ${capacity} 人 · 每位工作者占用 ${perWorker} 人口 · ${running ? '運作中' : '未運作'}</span><div class="worker-controls"><button class="worker-adjust" data-worker-delta="-1" ${workers <= 0 || state.gameOver ? 'disabled' : ''}>−1</button><button class="worker-adjust" data-worker-delta="1" ${workers >= availableSlots || state.gameOver ? 'disabled' : ''}>＋1（需 ${perWorker} 人口）</button><button class="worker-adjust" data-worker-delta="all" ${workers <= 0 || state.gameOver ? 'disabled' : ''}>全部撤回</button></div></div>`;
      }
    }

    if(d.rarity === 'wonder'){
      html += '<div style="margin-top:8px; font-size:11px; color:var(--gold); text-align:center;">奇觀不可升級、改造或拆除。</div>';
      el.innerHTML = html;
      return;
    }
	
    html += lvl < 3
      ? `<div style="margin-top:8px; font-size:11px; color:var(--muted); text-align:center;">打出同類建築卡並點擊此格，可升級至 Lv.${lvl + 1}，增加工作人口容量。</div>${hasUpgrade ? '<div style="margin-top:4px; font-size:10px; color:var(--muted); text-align:center;">任意等級皆可使用下方改造路線。</div>' : ''}`
      : `<div style="margin-top:8px; font-size:11px; color:var(--muted); text-align:center;">已達最高等級 Lv.3。</div>`;

    // 改造路線保留原有目標與解鎖、金幣、河流條件；任意等級皆可改造。
    if(hasUpgrade) {
    let upgradeOptions = Array.isArray(d.upgradesTo) ? d.upgradesTo : [d.upgradesTo];
    
    upgradeOptions.forEach(targetId => {
      let targetCard = CARDS[targetId];
      if(!targetCard) return;

      let isUnlocked = isBuildingUnlocked(targetId); // 檢查是否已解鎖
      let upgradeCost = d.upgradeCost ? d.upgradeCost.gold : targetCard.cost.gold;
      const targetAtLevelOne = { ...c, building:targetId, level:1 };
      const keptWorkers = Math.min(assignedWorkers(c), maxAssignableWorkers(cityOfCell(c), targetAtLevelOne, state.board, c));
      const releasedWorkers = assignedWorkers(c) - keptWorkers;
      let canUpgrade = isUnlocked && state.gold >= upgradeCost && !state.gameOver && (!targetCard.requiresRiver || hasRiver(c));

      let btnLabel = !isUnlocked ? `🔒 未解鎖 ${targetCard.name}` : `改造為 ${targetCard.name}`;
      // 改造會觸發目標建築的「建造時一次性獲得」，先告訴玩家能拿到什麼
      const onceGains = computeOnBuild(targetId, c);
      const onceText = Object.keys(onceGains).map(id => {
        const o = OUTPUTS[id];
        return o.group === 'score' ? `最終${o.label} +${onceGains[id]}` : `${o.icon}${o.label} +${onceGains[id]}`;
      }).join('、');

      html += `
        <div style="display:flex; justify-content:space-between; align-items:center; margin-top:8px;">
          <span style="font-size:11px; color:${isUnlocked ? 'var(--gold)' : 'var(--muted)'};">
            改造目標：${targetCard.emoji} ${targetCard.name} (${upgradeCost} ◈) · 改造後保留工作人口 ${keptWorkers}${releasedWorkers ? `，${releasedWorkers} 人退回未分配` : ''} ${!isUnlocked ? '<span style="color:var(--red)">(未解鎖)</span>' : ''}
          ${onceText ? `<br><span style="color:var(--green)">改造時一次性獲得：${onceText}</span>` : ''}</span>
          <button class="primary upgrade-choice-btn" data-target="${targetId}" style="padding:5px 10px; font-size:11px;" ${!canUpgrade ? 'disabled' : ''}>
            ${btnLabel}
          </button>
        </div>
      `;
    });
  } else {
      html += `
        <div style="margin-top:8px; font-size:11px; color:var(--muted); text-align:center;">此建築沒有改造路線。</div>
      `;
    }

    // 拆除按鈕
    html += `
      <div style="display:flex; justify-content:space-between; align-items:center; margin-top:8px;">
        <span style="font-size:11px; color:var(--muted);">拆除不會退還任何金錢</span>
        <button id="demolishBuildingBtn" class="danger${demolishArmed ? ' armed' : ''}" style="padding:5px 10px; font-size:11px;" ${state.gameOver ? 'disabled' : ''}>
          ${demolishArmed ? '確定拆除？ <kbd>X</kbd>' : '🔨 拆除 <kbd>X</kbd>'}
        </button>
      </div>
    `;
  }

  el.innerHTML = html;

  // 綁定動態產生的升級分支按鈕事件
  el.querySelectorAll('.upgrade-choice-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      let targetId = btn.getAttribute('data-target');
      if(onUpgrade) onUpgrade(targetId);
    });
  });

  el.querySelectorAll('.worker-adjust').forEach(btn => btn.addEventListener('click', () => {
    if(onWorkersChange) onWorkersChange(btn.dataset.workerDelta === 'all' ? 'all' : Number(btn.dataset.workerDelta));
  }));

  let dBtn = $('demolishBuildingBtn');
  if(dBtn) {
    dBtn.addEventListener('click', () => {
      if(onDemolish) onDemolish();
    });
  }
}

// 輔助函式：檢查該卡片是由哪個科技、文化或初始卡池解鎖
function getCardUnlockInfo(cardId) {
  if(CARDS[cardId]?.isTownCenter) return '可直接在未劃分土地上花費金幣建造，不需要卡牌。';
  const sources = [];
  for (const [kind, tree] of [['tech', TECH_TREE], ['culture', CULTURE_TREE]]) {
    for (const techId in tree) {
      const node = tree[techId];
      const effect = (node.effects || []).find(e => ['unlockBuilding', 'unlockWonder'].includes(e.type) && e.target === cardId);
      if (!effect) continue;
      if(effect.type === 'unlockWonder'){
        sources.push(`奇觀：<span class="encyclopedia-unlock-link" data-kind="${kind}" data-target="${techId}">${node.icon} ${node.name}</span>`);
        continue;
      }
      let detail = '';
      const mode = effect.mode || 'addPool';
      if (mode === 'upgradeOnly') detail = ' <span style="color:var(--purple);">(僅限升級)</span>';
      else if (mode === 'replacePool') {
        const relCard = CARDS[effect.replaces];
        const relName = relCard ? relCard.name : effect.replaces;
        detail = ` <span style="color:var(--orange);">(替代卡池中的【${relName}】)</span>`;
      } else detail = ' (加入卡池)';
      sources.push(`<span class="encyclopedia-unlock-link" data-kind="${kind}" data-target="${techId}">${node.icon} ${node.name}</span>${detail}`);
    }
  }
  return sources.length ? `科技/文化解鎖：${sources.join('、')}` : '初始解鎖';
}

// 輔助函式：反向檢查有哪些建築可以升級成當前卡片
function getCardUpgradeSources(targetId) {
  const sources = [];
  for (const id in CARDS) {
    const card = CARDS[id];
    if (card.upgradesTo) {
      const targets = Array.isArray(card.upgradesTo) ? card.upgradesTo : [card.upgradesTo];
      if (targets.includes(targetId)) {
        sources.push(id);
      }
    }
  }
  return sources;
}

export function renderEncyclopedia() {
  const el = $('encyclopediaContainer');
  if(!el) return;
  const countEl = $('encyclopediaBuildingCount');
  if(countEl) countEl.textContent = `目前全遊戲內的建築：${Object.keys(CARDS).length} 種`;

  let html = '<div style="display:grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap:12px;">';
  
  for(const cardId in CARDS) {
    const card = CARDS[cardId];
    let rarityKey = card.rarity || 'common';
    let rarityInfo = RARITY_CONFIG[rarityKey] || RARITY_CONFIG.common;
    
    // 1. 取得解鎖條件
    let unlockText = getCardUnlockInfo(cardId);
    
    // 2. 取得「升級自」(Reverse Lookup)
    const sources = getCardUpgradeSources(cardId);
    let sourceText = '無 (只能透過抽卡或解鎖建造)';
    if (sources.length > 0) {
      sourceText = sources.map(sId => {
        const sCard = CARDS[sId];
        return `<span class="encyclopedia-link" data-target="${sId}">${sCard ? sCard.emoji + ' ' + sCard.name : sId}</span>`;
      }).join(' / ');
    }

    // 3. 取得「升級至」
    let upgradeText = '無 (已達最終形態)';
    if (card.upgradesTo) {
      const targets = (Array.isArray(card.upgradesTo) ? card.upgradesTo : [card.upgradesTo]).filter(Boolean);
      if (targets.length > 0) {
        upgradeText = targets.map(tId => {
          const tCard = CARDS[tId];
          return `<span class="encyclopedia-link" data-target="${tId}">${tCard ? tCard.emoji + ' ' + tCard.name : tId}</span>`;
        }).join(' / ');
      }
    }

    let landformText = card.landforms ? card.landforms.map(l => LANDFORM_NAMES[l] || l).join('、') : '不限';
    let biomeText = card.biomes ? card.biomes.map(b => BIOME_NAMES[b] || b).join('、') : '不限';
    if(card.requiresRiver) biomeText += '；需鄰接河流';

    // 加上 id="encyclopedia-card-${cardId}" 以便後續點擊跳轉定位
    html += `
      <div id="encyclopedia-card-${cardId}" class="encyclopedia-card" style="background:#101820; border:1px solid var(--line); border-radius:8px; padding:12px; border-left: 4px solid ${rarityInfo.color}; display:flex; flex-direction:column; gap:6px;">
        <div style="display:flex; align-items:center; justify-content:space-between;">
          <div style="display:flex; align-items:center; gap:8px;">
            <span style="font-size:24px;">${card.emoji}</span>
            <div>
              <div style="font-size:14px; font-weight:bold; color:var(--text);">
                ${card.name} <span style="font-size:10px; color:${rarityInfo.color};">[${rarityInfo.name}]</span>
              </div>
              <div style="font-size:11px; color:var(--muted);">${card.type}建築 · 費用 ${card.cost.gold}◈${card.cost.pop > 0 ? ` · 每工作人口 ${card.cost.pop} 人口` : ''}</div>
            </div>
          </div>
        </div>
        
        <div style="font-size:11px; color:var(--muted); line-height:1.4; border-top:1px solid var(--line); padding-top:6px; margin-top:2px;">
          <div><b>效果：</b>${describeCard(card)}</div>
          <div style="margin-top:3px; color:var(--blue);"><b>限制：</b>地形[${landformText}] · 地貌[${biomeText}]</div>
          <div style="margin-top:3px; color:var(--gold);"><b>解鎖條件：</b>${unlockText}</div>
          <div style="margin-top:3px; color:var(--orange);"><b>升級自：</b>${sourceText}</div>
          <div style="margin-top:3px; color:var(--green);"><b>升級至：</b>${upgradeText}</div>
        </div>
      </div>
    `;
  }
  html += '</div>';
  el.innerHTML = html;

  // 4. 綁定圖鑑中所有「升級自 / 升級至」卡片名稱的點擊跳轉事件
  el.querySelectorAll('.encyclopedia-link').forEach(link => {
    link.addEventListener('click', (e) => {
      e.stopPropagation();
      const targetId = link.getAttribute('data-target');
      const targetEl = $(`encyclopedia-card-${targetId}`);
      if (targetEl) {
        // 平滑滾動到該張卡片
        targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
        // 加上金色發光高亮特效
        targetEl.classList.add('highlight-flash');
        setTimeout(() => {
          targetEl.classList.remove('highlight-flash');
        }, 1500);
      }
    });
  });

  el.querySelectorAll('.encyclopedia-unlock-link').forEach(link => {
    link.addEventListener('click', () => {
      document.dispatchEvent(new CustomEvent('navigate-to-tree-node', {
        detail: { kind: link.dataset.kind, target: link.dataset.target }
      }));
    });
  });
}

export function renderWonders(onSelect){
  const el = $('wondersContainer');
  if(!el) return;
  const wonders = Object.entries(CARDS).filter(([, card]) => card.rarity === 'wonder');
  if(!wonders.length){ el.innerHTML = '<p>目前還沒有設定奇觀。</p>'; return; }

  el.innerHTML = `<div class="wonder-grid">${wonders.map(([id, wonder]) => {
    const source = [];
    for(const [kind, tree] of [['tech', TECH_TREE], ['culture', CULTURE_TREE]]){
      for(const nodeId in tree){
        const node = tree[nodeId];
        if((node.effects || []).some(effect => effect.type === 'unlockWonder' && effect.target === id)){
          source.push(`<span class="wonder-unlock-link" data-kind="${kind}" data-target="${nodeId}">${node.icon} ${node.name}</span>`);
        }
      }
    }
    const construction = state.board.find(cell => cell.construction?.wonderId === id);
    const built = state.board.some(cell => cell.building === id);
    const unlocked = isWonderUnlocked(id);
    const alreadyStarted = !!construction || built;
    const selected = state.selectedWonder === id;
    const disabled = !unlocked || alreadyStarted || state.gold < wonder.cost.gold || state.gameOver;
    const status = built ? '已完工' : construction ? `施工中 · 剩 ${construction.construction.turnsRemaining} 回合` : !unlocked ? '尚未解鎖' : state.gold < wonder.cost.gold ? `金幣不足（需要 ${wonder.cost.gold} ◈）` : `建造費 ${wonder.cost.gold} ◈ · ${wonder.buildTurns} 回合`;
    return `<article id="wonder-card-${id}" class="wonder-card${selected ? ' selected' : ''}">
      <div class="wonder-card-title"><span class="emoji">${wonder.emoji}</span><div><h3>${wonder.name}</h3><small>${wonder.type} · ${RARITY_CONFIG.wonder.name}</small></div></div>
      <p>${describeCard(wonder)}</p>
      <div class="wonder-details"><span>費用：${wonder.cost.gold} ◈</span><span>工期：${wonder.buildTurns} 回合</span><span>完工得分：${RARITY_CONFIG.wonder.score} 分</span></div>
      <div class="wonder-source"><b>解鎖需求：</b>${source.length ? source.join('、') : '尚未設定'}</div>
      <div class="wonder-status">${status}</div>
      <button class="primary wonder-build-btn" data-wonder="${id}" ${disabled ? 'disabled' : ''}>${selected ? '已選擇' : alreadyStarted ? (built ? '已建造' : '建造中') : '選擇建造'}</button>
    </article>`;
  }).join('')}</div>`;

  el.querySelectorAll('.wonder-build-btn').forEach(button => {
    button.addEventListener('click', () => onSelect?.(button.dataset.wonder));
  });
  el.querySelectorAll('.wonder-unlock-link').forEach(link => {
    link.addEventListener('click', () => {
      document.dispatchEvent(new CustomEvent('navigate-to-tree-node', {
        detail: { kind: link.dataset.kind, target: link.dataset.target }
      }));
    });
  });
}
