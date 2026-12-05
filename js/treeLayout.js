// ============================================================================
//  科技 / 文化樹的排版（純計算，不碰 DOM）
// ============================================================================
//  目標：連線「只走在節點之間的空隙」，不會穿過任何節點。
//
//  做法（分層圖排版）：
//   1. 層級 = 節點深度（由 requires 算出），每一層是一欄。
//   2. 跨好幾層的連線，在中間每一欄各放一個「虛擬節點」，替那條線預留一條水平通道，
//      所以線經過中間欄時，是從節點與節點之間的縫隙穿過去的。
//   3. 欄內順序用「重心法」反覆調整，並做相鄰交換，減少連線交叉。
//   4. 垂直位置用最小平方誤差（保序）把每個節點盡量對齊它連到的節點，讓線盡量平直。
//
//  layoutTree(tree) 回傳：
//    { width, height, nodes: { id: {x,y,w,h,layer} }, edges: [{ from, to, points }] }
//    points：沿途的轉折點 [{x,y,curve}]；curve:true 表示「從上一點用平滑 S 形曲線過來」，
//            curve:false 表示「從上一點直線過來」（通過虛擬通道時）。
//  edgePath(points) 把 points 轉成 SVG path 字串。
// ============================================================================

const DEFAULTS = {
  nodeW: 176, nodeH: 54,   // 節點大小
  gapX: 84,                // 欄與欄之間（S 形曲線所在的空間）
  rowGap: 22,              // 同欄兩個節點之間的最小空隙
  laneH: 12, laneGap: 12,  // 預留給穿越連線的通道：高度、與鄰近節點的距離
  pad: 28,
  vertical: false,         // true = 由上而下排列（每一層是一列）；false = 由左而右（每一層是一欄）
  gapY: 56                 // 由上而下時，列與列之間（S 形曲線所在的空間）
};

const SNAP = 50;
const PULL = 0.15;
export function layoutTree(tree, options = {}) {
  const o = { ...DEFAULTS, ...options };
  // 內部一律用「主軸（層與層的方向）／橫軸（同層節點並排的方向）」計算，最後才換成 x / y：
  //   由左而右：主軸 = x，橫軸 = y；由上而下：主軸 = y，橫軸 = x。
  const mainSize = o.vertical ? o.nodeH : o.nodeW;      // 節點在主軸方向的長度
  const crossNode = o.vertical ? o.nodeW : o.nodeH;     // 節點在橫軸方向的長度
  const gapMain = o.vertical ? o.gapY : o.gapX;
  const toXY = (m, c, curve) => o.vertical ? { x: c, y: m, curve } : { x: m, y: c, curve };

  // ---- 1. 層級 ----
  const level = {};
  const getLevel = id => level[id] ??= (tree[id].requires && tree[id].requires.length ? Math.max(...tree[id].requires.map(getLevel)) + 1 : 0);
  for (const id in tree) getLevel(id);
  const maxLevel = Math.max(0, ...Object.values(level));

  // ---- 2. 建立節點與虛擬通道 ----
  const layers = Array.from({ length: maxLevel + 1 }, () => []);
  const items = {};
  const addItem = (key, layer, lane) => {
    const it = { key, layer, lane, h: lane ? o.laneH : crossNode, up: [], down: [], idx: 0, y: 0 };
    items[key] = it; layers[layer].push(it); return it;
  };
  for (const id in tree) addItem(id, level[id], false);
  const chains = [];
  for (const id in tree) {
    for (const from of tree[id].requires || []) {
      const chain = [from];
      for (let l = level[from] + 1; l < level[id]; l++) { const k = `${from}>${id}@${l}`; addItem(k, l, true); chain.push(k); }
      chain.push(id);
      for (let i = 0; i < chain.length - 1; i++) { items[chain[i]].down.push(items[chain[i + 1]]); items[chain[i + 1]].up.push(items[chain[i]]); }
      chains.push({ from, to: id, chain });
    }
  }

  // ---- 3. 欄內排序：重心法 + 相鄰交換 ----
  const reindex = () => layers.forEach(L => L.forEach((it, i) => { it.idx = i; }));
  const crossings = () => {
    let total = 0;
    for (let l = 0; l < maxLevel; l++) {
      const segs = [];
      for (const it of layers[l]) for (const d of it.down) segs.push([it.idx, d.idx]);
      for (let i = 0; i < segs.length; i++) for (let j = i + 1; j < segs.length; j++) {
        if ((segs[i][0] - segs[j][0]) * (segs[i][1] - segs[j][1]) < 0) total++;
      }
    }
    return total;
  };
  const bary = (it, nbrs) => nbrs.length ? nbrs.reduce((s, n) => s + n.idx, 0) / nbrs.length : it.idx;
  const sweep = () => {
    for (let pass = 0; pass < 24; pass++) {
      const down = pass % 2 === 0;
      const order = down ? layers.slice(1) : layers.slice(0, -1).reverse();
      for (const L of order) {
        const keyed = L.map(it => ({ it, b: bary(it, down ? it.up : it.down) }));
        keyed.sort((a, b) => a.b - b.b || a.it.idx - b.it.idx);
        keyed.forEach((k, i) => { L[i] = k.it; });
        reindex();
      }
    }
  };
  const transpose = () => {
    let improved = true, guard = 0;
    while (improved && guard++ < 50) {
      improved = false;
      for (const L of layers) for (let i = 0; i < L.length - 1; i++) {
        const before = crossings();
        [L[i], L[i + 1]] = [L[i + 1], L[i]]; reindex();
        if (crossings() < before) improved = true;
        else { [L[i], L[i + 1]] = [L[i + 1], L[i]]; reindex(); }
      }
    }
  };
  reindex();
  // 以資料順序、反向順序各試一次，取交叉較少者（兩者都是確定性的）
  const snapshot = () => layers.map(L => L.map(it => it.key));
  const restore = snap => { snap.forEach((keys, l) => { layers[l] = keys.map(k => items[k]); }); reindex(); };
  const start = snapshot();
  sweep(); transpose();
  let best = { c: crossings(), snap: snapshot() };
  restore(start.map(keys => [...keys].reverse()));
  sweep(); transpose();
  const c2 = crossings();
  if (c2 < best.c) best = { c: c2, snap: snapshot() };
  restore(best.snap);

  // ---- 4. 垂直位置 ----
  const sep = (a, b) => (a.h + b.h) / 2 + ((a.lane || b.lane) ? o.laneGap : o.rowGap);
  // 在「保持順序、保持最小間距」下，讓每個項目盡量靠近目標位置（最小平方誤差，池相鄰違規者演算法）
  const placeLayer = (L, target) => {
    const off = [0];
    for (let i = 1; i < L.length; i++) off[i] = off[i - 1] + sep(L[i - 1], L[i]);
    const blocks = [];
    for (let i = 0; i < L.length; i++) {
      blocks.push({ sum: target[i] - off[i], n: 1, start: i });
      while (blocks.length > 1) {
        const b = blocks[blocks.length - 1], a = blocks[blocks.length - 2];
        if (a.sum / a.n <= b.sum / b.n) break;
        blocks.splice(blocks.length - 2, 2, { sum: a.sum + b.sum, n: a.n + b.n, start: a.start });
      }
    }
    for (const b of blocks) { const z = b.sum / b.n; for (let i = b.start; i < b.start + b.n; i++) L[i].y = z + off[i]; }
  };
  layers.forEach(L => placeLayer(L, L.map((_, i) => i * (crossNode + o.rowGap))));
  const meanY = (list, fallback) => list.length ? list.reduce((s, n) => s + n.y, 0) / list.length : fallback;
  for (let pass = 0; pass < 16; pass++) {
    if (pass % 2 === 0) for (let l = 1; l <= maxLevel; l++) placeLayer(layers[l], layers[l].map(it => meanY(it.up, it.y)));
    else for (let l = maxLevel - 1; l >= 0; l--) placeLayer(layers[l], layers[l].map(it => meanY(it.down, it.y)));
  }
  // 最後一次同時參考上下游，讓連線更平均
  for (let l = 0; l <= maxLevel; l++) placeLayer(layers[l], layers[l].map(it => meanY([...it.up, ...it.down], it.y)));

  // 由上而下時：把偏左／偏右的節點拉回中間，並讓連線盡量垂直（減少橫向移動的橫槓）
  if (o.vertical) {
    const med = (list, fb) => {
      if (!list.length) return fb;
      const v = list.map(n => n.y).sort((a, b) => a - b), m = v.length >> 1;
      return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
    };
    const center = () => { let lo = Infinity, hi = -Infinity; for (const L of layers) for (const it of L) { lo = Math.min(lo, it.y); hi = Math.max(hi, it.y); } return (lo + hi) / 2; };
    for (let pass = 0; pass < 24; pass++) {
      const c = center();
      const down = pass % 2 === 1;
      const order = down ? [...layers.keys()].reverse() : [...layers.keys()];
      for (const l of order) {
        const L = layers[l];
        placeLayer(L, L.map(it => {
          const nb = down ? it.down : it.up;
          const t = nb.length ? med(nb, it.y) : med([...it.up, ...it.down], it.y);
          return t + (c - t) * PULL;
        }));
      }
    }
  }

  if (o.vertical) {
    // 吸附：和上游／下游節點只差一點點的，直接對齊成垂直線（不會擠到同層鄰居才吸附）
    for (let round = 0; round < 3; round++) for (let l = 0; l <= maxLevel; l++) {
      const L = layers[l];
      L.forEach((it, i) => {
        if (it.lane) return;
        const cands = [...it.up, ...it.down].map(n => n.y).sort((a, b) => Math.abs(a - it.y) - Math.abs(b - it.y));
        for (const y of cands) {
          if (Math.abs(y - it.y) > SNAP) break;
          const prev = L[i - 1], next = L[i + 1];
          if ((prev && y - prev.y < sep(prev, it) - 1e-6) || (next && next.y - y < sep(it, next) - 1e-6)) continue;
          it.y = y; break;
        }
      });
    }
  }

  let top = Infinity, bottom = -Infinity;
  for (const L of layers) for (const it of L) { top = Math.min(top, it.y - it.h / 2); bottom = Math.max(bottom, it.y + it.h / 2); }
  const shift = o.pad - top;
  for (const L of layers) for (const it of L) it.y += shift;
  // 由上而下時，只有一個起點的樹（科技樹的農業、文化樹的傳統文化）把起點置中在整張圖的橫向範圍，不要被下游節點拉到偏一邊
  if (o.vertical && layers[0].length === 1) {
    let lo = Infinity, hi = -Infinity;
    for (const L of layers) for (const it of L) { lo = Math.min(lo, it.y - it.h / 2); hi = Math.max(hi, it.y + it.h / 2); }
    layers[0][0].y = (lo + hi) / 2;
  }

  // ---- 5. 座標輸出 ----
  const colLeft = l => o.pad + l * (mainSize + gapMain);
  const nodes = {};
  for (const id in tree) {
    const it = items[id];
    const main = colLeft(it.layer), cross = it.y - crossNode / 2;
    nodes[id] = { x: o.vertical ? cross : main, y: o.vertical ? main : cross, w: o.nodeW, h: o.nodeH, layer: it.layer, cy: it.y, cross: it.y };
  }
  const edges = chains.map(({ from, to, chain }) => {
    const f = nodes[from], t = nodes[to];
    const points = [toXY(colLeft(f.layer) + mainSize, f.cy, false)];
    for (const key of chain.slice(1, -1)) {
      const it = items[key];
      points.push(toXY(colLeft(it.layer), it.y, true));                            // 從上一點以 S 形曲線進入通道
      points.push(toXY(colLeft(it.layer) + mainSize, it.y, false));                // 在通道裡走直線穿過這一層
    }
    points.push(toXY(colLeft(t.layer), t.cy, true));
    return { from, to, points };
  });

  return {
    width: o.vertical ? bottom + shift + o.pad : colLeft(maxLevel) + mainSize + o.pad,
    height: o.vertical ? colLeft(maxLevel) + mainSize + o.pad : bottom + shift + o.pad,
    vertical: !!o.vertical,
    nodes, edges, crossings: best.c, options: o
  };
}

// points → SVG path：curve 的段落畫水平出入的 S 形曲線，其餘畫直線
export function edgePath(points, vertical = false) {
  let d = `M ${points[0].x} ${points[0].y}`;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    if (b.curve && vertical) { const k = (b.y - a.y) / 2; d += ` C ${a.x} ${a.y + k}, ${b.x} ${b.y - k}, ${b.x} ${b.y}`; }
    else if (b.curve) { const k = (b.x - a.x) / 2; d += ` C ${a.x + k} ${a.y}, ${b.x - k} ${b.y}, ${b.x} ${b.y}`; }
    else d += ` L ${b.x} ${b.y}`;
  }
  return d;
}

// 沿著連線取樣（供測試用）：回傳一串 {x,y}
export function samplePath(points, stepsPerCurve = 24) {
  const out = [{ x: points[0].x, y: points[0].y }];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    if (b.curve) {
      const k = (b.x - a.x) / 2, c1 = { x: a.x + k, y: a.y }, c2 = { x: b.x - k, y: b.y };
      for (let s = 1; s <= stepsPerCurve; s++) {
        const t = s / stepsPerCurve, u = 1 - t;
        out.push({
          x: u * u * u * a.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * b.x,
          y: u * u * u * a.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * b.y
        });
      }
    } else {
      for (let s = 1; s <= stepsPerCurve; s++) { const t = s / stepsPerCurve; out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }); }
    }
  }
  return out;
}

// ============================================================================
//  網格排版（由上而下，固定欄數）：科技 / 文化樹使用
// ============================================================================
//  - 每一層是一列；每列最多 columns 個位置（預設 5），節點一定對齊欄位，沒用到的位置留空。
//  - 欄位用反覆「向父節點／子節點靠攏」的方式選：盡量讓父子在同一欄，連線就是一條直線。
//  - 連線全部是直角折線（圓角）：同欄直接往下；不同欄時在兩列之間的空隙橫向移動；
//    跨很多層的連線改走「欄與欄之間的走廊」垂直通過，不會壓到任何節點。
//  layoutGrid(tree) 回傳：{ width, height, nodes:{id:{x,y,w,h,layer,col}}, edges:[{from,to,path,points}] }
// ============================================================================
const GRID_DEFAULTS = { columns: 5, nodeW: 136, nodeH: 50, gutter: 28, gapY: 50, pad: 20, radius: 9 };

function roundedPolyline(pts, r) {
  const clean = pts.filter((p, i) => i === 0 || p.x !== pts[i - 1].x || p.y !== pts[i - 1].y);
  let d = `M ${clean[0].x} ${clean[0].y}`;
  for (let i = 1; i < clean.length; i++) {
    const p = clean[i], n = clean[i + 1];
    if (!n) { d += ` L ${p.x} ${p.y}`; break; }
    const prev = clean[i - 1];
    const len1 = Math.hypot(p.x - prev.x, p.y - prev.y), len2 = Math.hypot(n.x - p.x, n.y - p.y);
    const rr = Math.min(r, len1 / 2, len2 / 2);
    const a = { x: p.x - (p.x - prev.x) / len1 * rr, y: p.y - (p.y - prev.y) / len1 * rr };
    const b = { x: p.x + (n.x - p.x) / len2 * rr, y: p.y + (n.y - p.y) / len2 * rr };
    d += ` L ${a.x} ${a.y} Q ${p.x} ${p.y} ${b.x} ${b.y}`;
  }
  return { d, points: clean };
}

export function layoutGrid(tree, options = {}) {
  const o = { ...GRID_DEFAULTS, ...options };
  const ids = Object.keys(tree);
  const level = {};
  const getLevel = id => level[id] ??= (tree[id].requires?.length ? Math.max(...tree[id].requires.map(getLevel)) + 1 : 0);
  ids.forEach(getLevel);
  const maxLevel = Math.max(0, ...Object.values(level));
  const layers = Array.from({ length: maxLevel + 1 }, () => []);
  ids.forEach(id => layers[level[id]].push(id));
  const cols = Math.max(o.columns, ...layers.map(l => l.length));
  const parents = id => tree[id].requires || [];
  const children = {};
  ids.forEach(id => { children[id] = []; });
  ids.forEach(id => parents(id).forEach(p => children[p].push(id)));

  // 把一層的節點依「想去的欄」排序後，用 DP 指定互不相同、遞增的欄位，使總偏移最小
  const assign = (layer, want, prefer) => {
    const order = [...layer].sort((a, b) => want[a] - want[b] || prefer[a] - prefer[b]);
    const n = order.length, INF = 1e9;
    const dp = Array.from({ length: n + 1 }, () => new Array(cols + 1).fill(INF));
    const pick = Array.from({ length: n + 1 }, () => new Array(cols + 1).fill(-1));
    dp[0].fill(0);
    for (let i = 1; i <= n; i++) {
      for (let c = i; c <= cols; c++) {
        const here = dp[i - 1][c - 1] + Math.abs(c - 1 - want[order[i - 1]]);
        const skip = dp[i][c - 1];
        if (here <= skip) { dp[i][c] = here; pick[i][c] = 1; } else { dp[i][c] = skip; pick[i][c] = 0; }
      }
    }
    const out = {};
    let c = cols;
    for (let i = n; i >= 1; i--) {
      while (pick[i][c] === 0) c--;
      out[order[i - 1]] = c - 1; c--;
    }
    return out;
  };
  const crossingsOf = col => {
    let total = 0;
    for (let l = 0; l < maxLevel; l++) {
      const segs = [];
      for (const id of layers[l]) for (const ch of children[id]) if (level[ch] === l + 1) segs.push([col[id], col[ch]]);
      for (let i = 0; i < segs.length; i++) for (let j = i + 1; j < segs.length; j++) {
        if ((segs[i][0] - segs[j][0]) * (segs[i][1] - segs[j][1]) < 0) total++;
      }
    }
    return total;
  };
  const costOf = col => {
    let dx = 0;
    ids.forEach(id => parents(id).forEach(p => { dx += Math.abs(col[id] - col[p]) * (level[id] - level[p] === 1 ? 1 : 0.5); }));
    return dx + 4 * crossingsOf(col);
  };
  const spread = (layer, ordered) => {   // 初始：把這一層平均撒在欄位上
    const out = {}; const n = ordered.length;
    ordered.forEach((id, i) => { out[id] = n === 1 ? Math.floor((cols - 1) / 2) : Math.round(i * (cols - 1) / (n - 1)); });
    return out;
  };
  const solve = ordering => {
    let col = {};
    layers.forEach((layer, l) => Object.assign(col, spread(layer, ordering(layer, l))));
    for (let pass = 0; pass < 30; pass++) {
      const down = pass % 3 !== 1;
      const seq = pass % 3 === 2 ? [...layers.keys()].reverse() : [...layers.keys()];
      for (const l of seq) {
        const layer = layers[l], want = {}, prefer = {};
        for (const id of layer) {
          const refs = [];
          if (pass % 3 !== 2) parents(id).forEach(p => refs.push(col[p]));
          if (pass % 3 !== 0) children[id].forEach(ch => refs.push(col[ch]));
          want[id] = refs.length ? refs.reduce((a, b) => a + b, 0) / refs.length : col[id];
          prefer[id] = col[id];
        }
        Object.assign(col, assign(layer, want, prefer));
      }
      void down;
    }
    return col;
  };
  // 多種初始順序各試一次，取成本最低者（都是確定性的）
  const base = layoutTree(tree, { vertical: true });
  const byBase = (layer) => [...layer].sort((a, b) => base.nodes[a].x - base.nodes[b].x);
  const candidates = [
    solve(byBase),
    solve(layer => [...byBase(layer)].reverse()),
    solve(layer => [...layer]),
    solve(layer => [...layer].reverse())
  ];
  let col = candidates[0], best = costOf(col);
  for (const c of candidates.slice(1)) { const v = costOf(c); if (v < best) { best = v; col = c; } }

  // ---- 座標 ----
  const colLeft = c => o.pad + c * (o.nodeW + o.gutter);
  const rowTop = r => o.pad + r * (o.nodeH + o.gapY);
  const nodes = {};
  ids.forEach(id => { nodes[id] = { x: colLeft(col[id]), y: rowTop(level[id]), w: o.nodeW, h: o.nodeH, layer: level[id], col: col[id] }; });
  const occupied = new Set(ids.map(id => `${col[id]}:${level[id]}`));
  const gapUse = {};   // 每個列間空隙裡橫向線的條數，用來讓重疊的橫線錯開一點點
  const lane = r => { const k = gapUse[r] = (gapUse[r] || 0) + 1; return ((k - 1) % 7 - 3) * 5; };
  const gapMid = r => rowTop(r) + o.nodeH + o.gapY / 2;
  const edges = [];
  for (const to of ids) for (const from of parents(to)) {
    const r1 = level[from], r2 = level[to], c1 = col[from], c2 = col[to];
    const x1 = colLeft(c1) + o.nodeW / 2, x2 = colLeft(c2) + o.nodeW / 2;
    const S = { x: x1, y: rowTop(r1) + o.nodeH }, E = { x: x2, y: rowTop(r2) };
    let pts;
    let clear = true;
    for (let r = r1 + 1; r < r2; r++) if (occupied.has(`${c2}:${r}`)) clear = false;
    if (c1 === c2 && clear) pts = [S, E];
    else if (r2 === r1 + 1) { const y = gapMid(r1) + lane(r1); pts = [S, { x: x1, y }, { x: x2, y }, E]; }
    else {
      const goLeft = c1 < c2 || (c1 === c2 && c2 === cols - 1);
      const xg = goLeft ? colLeft(c2) - o.gutter / 2 : colLeft(c2) + o.nodeW + o.gutter / 2;
      const ya = gapMid(r1) + lane(r1), yb = gapMid(r2 - 1) + lane(r2 - 1);
      pts = [S, { x: x1, y: ya }, { x: xg, y: ya }, { x: xg, y: yb }, { x: x2, y: yb }, E];
    }
    const { d, points } = roundedPolyline(pts, o.radius);
    edges.push({ from, to, path: d, points });
  }
  return {
    width: colLeft(cols - 1) + o.nodeW + o.pad,
    height: rowTop(maxLevel) + o.nodeH + o.pad,
    nodes, edges, columns: cols, cost: best, options: o
  };
}
