// ============================================================================
//  改造關係圖：圖鑑裡的另一個檢視（原本的圖鑑不受影響）
// ============================================================================
//  把所有 upgradesTo 畫成一張由左到右的關係圖：左邊是來源，右邊是改造後的目標，
//  多個來源指向同一個目標 = 共用終點。點選建築會凸顯它的整條改造鏈，並列出每條路線的數值檢查
//  （目標 Lv.1 基礎數值是否達到來源 Lv.3 的 1.2 倍，規則見 balance.js）。
//
//  這個模組自己建立畫面（含樣式），只需要在圖鑑分頁顯示時呼叫 setupUpgradeMap()。
//  排版沿用 treeLayout.js（科技樹用的同一套分層圖排版）。
// ============================================================================
import { CARDS, RARITY_CONFIG } from './config.js';
import { layoutTree, edgePath } from './treeLayout.js';
import { renovationEdges, BALANCE } from './balance.js';
import { isDevMode } from './devmode.js';

const TYPE_COLORS = {
  '糧食': '#7cdbab', '生產': '#e0a458', '金幣': '#f1c40f', '科技': '#5dade2',
  '信仰': '#bb8fce', '文化': '#ec7063', '特殊': '#aab7b8'
};
const colorOf = id => TYPE_COLORS[CARDS[id]?.type] || '#8aa0ab';
const $ = id => document.getElementById(id);
const fmt = n => Number.isFinite(n) ? (Math.round(n * 10) / 10).toString() : '∞';

let selected = null;
let view = 'encyclopedia';

const CSS = `
.um-bar{display:flex;gap:6px;margin-bottom:10px}
.um-bar button{padding:6px 12px;font-size:12px}
.um-bar button.active{border-color:var(--gold);color:var(--gold)}
.um-legend{display:flex;flex-wrap:wrap;gap:10px;font-size:11px;color:var(--muted);margin-bottom:8px}
.um-legend i{display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:4px;vertical-align:-1px}
.um-summary{font-size:12px;color:var(--muted);margin-bottom:8px}
.um-summary b.bad{color:#ff8f86}.um-summary b.good{color:#7cdbab}
.um-detail{min-height:64px;border:1px solid var(--line);border-radius:10px;background:#101820;padding:10px 12px;margin-bottom:10px;font-size:12px;line-height:1.65}
.um-detail h4{margin:0 0 4px;font-size:14px;color:var(--text)}
.um-detail .um-edge{display:block;color:var(--muted)}
.um-detail .um-edge.ok b{color:#7cdbab}.um-detail .um-edge.bad b{color:#ff8f86}
.um-scroller{width:100%;overflow:auto;max-height:70vh;border:1px solid var(--line);border-radius:10px;background:#0d151b}
.um-node{cursor:pointer;min-width:0 !important;padding:0 8px !important;gap:6px !important;border-left-width:5px !important;font-size:12px}
.um-node .tech-name{font-size:12px;overflow:hidden;text-overflow:ellipsis}
.um-node.um-selected{box-shadow:0 0 0 2px var(--gold),0 0 14px #f1c40f66}
.um-node.um-dim{opacity:.22}
.um-edge-path.um-dim{opacity:.12}
.um-standalone{margin-top:12px;font-size:12px;color:var(--muted)}
.um-standalone summary{cursor:pointer;color:var(--text)}
.um-chips{display:flex;flex-wrap:wrap;gap:6px;margin:8px 0}
.um-chip{padding:2px 8px;border:1px solid var(--line);border-left-width:4px;border-radius:6px;background:#101820;color:var(--text)}
`;

function upgradeTargets(id){
  const ups = CARDS[id]?.upgradesTo;
  return (Array.isArray(ups) ? ups : ups ? [ups] : []).filter(t => CARDS[t]);
}

function buildGraph(){
  const edges = renovationEdges();
  const ids = new Set();
  const tree = {};
  for(const e of edges){ ids.add(e.from); ids.add(e.to); }
  for(const id of ids) tree[id] = { requires: [] };
  for(const e of edges) tree[e.to].requires.push(e.from);
  return { edges, ids, tree };
}

function reach(startId, edges, forward){
  const seen = new Set([startId]);
  const queue = [startId];
  while(queue.length){
    const cur = queue.shift();
    for(const e of edges){
      const next = forward ? (e.from === cur ? e.to : null) : (e.to === cur ? e.from : null);
      if(next && !seen.has(next)){ seen.add(next); queue.push(next); }
    }
  }
  return seen;
}

function detailHtml(graph){
  if(!selected) return '<span style="color:var(--muted)">點選任一建築，會凸顯它的整條改造鏈，並列出每條路線的數值檢查。紅色代表目標數值不足。</span>';
  const card = CARDS[selected], rarity = RARITY_CONFIG[card.rarity] || {};
  const incoming = graph.edges.filter(e => e.to === selected), outgoing = graph.edges.filter(e => e.from === selected);
  const line = (e, label) => {
    const other = CARDS[label === 'in' ? e.from : e.to];
    const arrow = label === 'in' ? `${other.emoji} ${other.name} → ${card.emoji} ${card.name}` : `${card.emoji} ${card.name} → ${other.emoji} ${other.name}`;
    const target = CARDS[e.to];
    const cost = CARDS[e.from].upgradeCost?.gold ?? target.cost.gold;
    const verdict = e.v3 <= 0 ? '來源基礎數值 ≤ 0，無法套用規則' : `目標 Lv.1 基礎 <b>${fmt(e.v1)}</b>，需要 ≥ ${fmt(e.need)}（來源 Lv.3 ${fmt(e.v3)} × ${BALANCE.renovationRatio}） ${e.ok ? '✓' : '✗'}`;
    return `<span class="um-edge ${e.ok ? 'ok' : 'bad'}">${arrow}：${verdict}；改造費用 ${cost}◈</span>`;
  };
  return `<h4>${card.emoji} ${card.name} <small style="color:${rarity.color || 'var(--muted)'}">[${rarity.name || card.rarity}]</small> <small style="color:${colorOf(selected)}">${card.type}</small></h4>
    ${incoming.length ? `<div><b>可由這些建築改造而來</b>（${incoming.length}）</div>${incoming.map(e => line(e, 'in')).join('')}` : '<div>沒有來源：只能由抽牌 / 解鎖直接取得。</div>'}
    ${outgoing.length ? `<div style="margin-top:4px"><b>Lv.3 後可改造成</b>（${outgoing.length}）</div>${outgoing.map(e => line(e, 'out')).join('')}` : '<div style="margin-top:4px">已是最終形態，沒有後續改造。</div>'}`;
}

function renderGraph(){
  const box = $('upgradeMapContainer');
  if(!box) return;
  const graph = buildGraph();
  const { edges, ids, tree } = graph;
  const layout = layoutTree(tree, { nodeW: 150, nodeH: 38, rowGap: 10, gapX: 72, pad: 14 });
  const failing = edges.filter(e => !e.ok);
  const related = selected ? { up: reach(selected, edges, false), down: reach(selected, edges, true) } : null;
  const onChain = e => !related || (related.up.has(e.from) && related.up.has(e.to)) || (related.down.has(e.from) && related.down.has(e.to));
  const nodeOnChain = id => !related || related.up.has(id) || related.down.has(id);

  const sharedEnds = [...ids].filter(id => edges.filter(e => e.to === id).length > 1).length;
  const standalone = Object.keys(CARDS).filter(id => !ids.has(id) && CARDS[id].rarity !== 'wonder' && !CARDS[id].isTownCenter);
  const byType = {};
  for(const id of standalone) (byType[CARDS[id].type] ??= []).push(id);

  const svgEdges = [...edges].sort((a, b) => (onChain(a) ? 1 : 0) - (onChain(b) ? 1 : 0)).map(e => {
    const pts = layout.edges.find(l => l.from === e.from && l.to === e.to)?.points;
    if(!pts) return '';
    const on = onChain(e);
    const stroke = !e.ok ? '#ff8f86' : (related && on ? '#f1c40f' : '#5b7482');
    return `<path class="um-edge-path${on ? '' : ' um-dim'}" d="${edgePath(pts)}" stroke="${stroke}" stroke-width="${related && on ? 2.4 : 1.4}" fill="none" marker-end="url(#um-arrow${e.ok ? '' : '-bad'})"/>`;
  }).join('');

  const nodes = [...ids].map(id => {
    const pos = layout.nodes[id], card = CARDS[id];
    const cls = ['tech-node', 'um-node', id === selected ? 'um-selected' : '', nodeOnChain(id) ? '' : 'um-dim'].filter(Boolean).join(' ');
    return `<div class="${cls}" data-id="${id}" title="${card.name}（${card.type}）" style="position:absolute;left:${pos.x}px;top:${pos.y}px;width:${pos.w}px;height:${pos.h}px;box-sizing:border-box;border-left-color:${colorOf(id)};white-space:nowrap"><span class="tech-icon" style="font-size:16px">${card.emoji}</span><span class="tech-name">${card.name}</span></div>`;
  }).join('');

  box.innerHTML = `
    <div class="um-legend">${Object.entries(TYPE_COLORS).map(([t, c]) => `<span><i style="background:${c}"></i>${t}</span>`).join('')}<span>｜ 箭頭 = 可改造成（來源需 Lv.3）　紅線 = 數值不符規則</span></div>
    <div class="um-summary">共 <b>${ids.size}</b> 座建築、<b>${edges.length}</b> 條改造路線，<b>${sharedEnds}</b> 個共用終點；
      ${failing.length ? `<b class="bad">${failing.length} 條不符合 ${BALANCE.renovationRatio} 倍規則</b>` : '<b class="good">全部符合 ' + BALANCE.renovationRatio + ' 倍規則</b>'}
      ${selected ? '　<a href="#" id="umClear" style="color:var(--gold)">取消選取</a>' : ''}</div>
    <div class="um-detail" id="umDetail">${detailHtml(graph)}</div>
    <div class="um-scroller"><div style="position:relative;width:${layout.width}px;height:${layout.height}px">
      <svg width="${layout.width}" height="${layout.height}" style="position:absolute;left:0;top:0;pointer-events:none">
        <defs>
          <marker id="um-arrow" viewBox="0 0 10 10" refX="6" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#5b7482"/></marker>
          <marker id="um-arrow-bad" viewBox="0 0 10 10" refX="6" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#ff8f86"/></marker>
        </defs>${svgEdges}</svg>${nodes}
    </div></div>
    <details class="um-standalone"><summary>沒有改造關係的建築（${standalone.length}）</summary>
      ${Object.entries(byType).map(([t, list]) => `<div><b style="color:${TYPE_COLORS[t] || 'var(--muted)'}">${t}</b><div class="um-chips">${list.map(id => `<span class="um-chip" style="border-left-color:${colorOf(id)}">${CARDS[id].emoji} ${CARDS[id].name}</span>`).join('')}</div></div>`).join('')}
    </details>`;

  box.querySelectorAll('.um-node').forEach(el => el.addEventListener('click', () => {
    selected = selected === el.dataset.id ? null : el.dataset.id;
    renderGraph();
  }));
  const clear = $('umClear');
  if(clear) clear.addEventListener('click', event => { event.preventDefault(); selected = null; renderGraph(); });
}

function showView(next){
  view = next;
  const book = $('encyclopediaContainer'), map = $('upgradeMapContainer');
  if(!book || !map) return;
  book.style.display = view === 'encyclopedia' ? '' : 'none';
  map.style.display = view === 'upgradeMap' ? '' : 'none';
  document.querySelectorAll('#umBar [data-view]').forEach(button => button.classList.toggle('active', button.dataset.view === view));
  if(view === 'upgradeMap') renderGraph();
}

// 離開開發者模式（或一開始就沒開）：移除切換列與關係圖，圖鑑恢復原樣
function removeUpgradeMap(){
  $('umBar')?.remove();
  $('upgradeMapContainer')?.remove();
  $('upgradeMapStyle')?.remove();
  const book = $('encyclopediaContainer');
  if(book) book.style.display = '';
  view = 'encyclopedia';
  selected = null;
}

let watching = false;

// 在圖鑑分頁加上「圖鑑 / 改造關係圖」切換列，只在開發者模式下顯示；可重複呼叫
export function setupUpgradeMap(){
  const book = $('encyclopediaContainer');
  if(!book) return;
  if(!watching){
    watching = true;   // 在面板按「關閉開發者模式」後，下一個事件迴圈就把關係圖收起來
    document.addEventListener('click', () => setTimeout(() => { if($('umBar') && !isDevMode()) removeUpgradeMap(); }, 0), true);
  }
  if(!isDevMode()){ removeUpgradeMap(); return; }
  if($('umBar')) return;
  if(!$('upgradeMapStyle')){
    const style = document.createElement('style');
    style.id = 'upgradeMapStyle';
    style.textContent = CSS;
    document.head.appendChild(style);
  }
  const bar = document.createElement('div');
  bar.id = 'umBar';
  bar.className = 'um-bar';
  bar.innerHTML = '<button type="button" class="subtle" data-view="encyclopedia">📖 圖鑑</button><button type="button" class="subtle" data-view="upgradeMap">🔀 改造關係圖</button>';
  bar.querySelectorAll('[data-view]').forEach(button => button.addEventListener('click', () => showView(button.dataset.view)));
  const map = document.createElement('div');
  map.id = 'upgradeMapContainer';
  map.style.display = 'none';
  book.parentNode.insertBefore(bar, book);
  book.parentNode.insertBefore(map, book.nextSibling);
  showView(view);
}
