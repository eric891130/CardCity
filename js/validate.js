// 設定檢查器：啟動時掃過 CARDS / cardPool / 科技樹 / 文化樹，把「寫錯」的地方用白話講出來，
// 而不是讓建築「安靜地沒有效果」。回傳問題清單（空陣列 = 沒問題）。
// 規則來源是 effects.js 的登記表，所以新增效果類型時，這裡不用改。
import { CARDS, OUTPUTS, LANDFORM_NAMES, BIOME_NAMES, TECH_TREE, CULTURE_TREE, cardPool } from './config.js';
import { EFFECT_TYPES, TREE_EFFECT_TYPES } from './effects.js';
import { targetList } from './board.js';
import { UNIT_TYPES } from './units.js';
import { createCity } from './cities.js';
export { validateBalance } from './balance.js';   // 平衡檢查（改造 1.2 倍規則）；與結構檢查分開，不會在遊戲啟動時打擾玩家

// 舊格式欄位 → 新格式欄位的對照（貼舊程式碼進來時，直接告訴你怎麼改）
const LEGACY_EFFECT_FIELDS = { kind: 'type', key: 'output', category: 'output', value: 'amount' };

export function validateCards(cards = CARDS, pool = cardPool, trees = { tech: TECH_TREE, culture: CULTURE_TREE }) {
  const problems = [];
  const unlockMap = {};
  const bad = (where, text) => problems.push(`[${where}] ${text}`);
  const isNum = v => typeof v === 'number' && Number.isFinite(v);
  const landforms = Object.keys(LANDFORM_NAMES);
  const biomes = Object.keys(BIOME_NAMES);
  const outputList = Object.keys(OUTPUTS).join(' / ');

  // 資源範圍：每一種產出都要標明屬於「城市」還是「帝國」，之後結算才知道加到哪一層（見 js/cities.js）
  const sampleCity = createCity(0);
  for (const [id, o] of Object.entries(OUTPUTS)) {
    const where = `OUTPUTS.${id}`;
    if (['resource', 'capacity'].includes(o.group) && !['city', 'empire'].includes(o.scope)) problems.push(`[${where}] scope 必須是 'city'（每座城市各自一份）或 'empire'（整個帝國共用），目前是 ${o.scope === undefined ? '沒有填' : `"${o.scope}"`}。`);
    if (o.group === 'score' && o.scope !== undefined && o.scope !== 'empire') problems.push(`[${where}] 分數一律是帝國層級，scope 只能是 'empire'。`);
    if (o.group === 'resource' && !o.stateKey) problems.push(`[${where}] 資源類產出必須有 stateKey（要加到哪個欄位）。`);
    if (o.group === 'resource' && o.scope === 'city' && o.stateKey && !(o.stateKey in sampleCity)) problems.push(`[${where}] 城市層級資源的 stateKey "${o.stateKey}" 不是城市物件的欄位（見 cities.js 的 createCity）。`);
  }
  const typeList = Object.keys(EFFECT_TYPES).join(' / ');

  // target 可以是單一 id、id 陣列、或 'any'
  const checkTarget = (w, target) => {
    if (target === 'any') return;
    const list = targetList(target);
    if (!list.length) bad(w, 'target 不能是空的。');
    for (const t of list) if (!(t in cards)) bad(w, `target "${t}" 不是任何建築的 id。`);
  };
  const checkOutput = (w, output, allowedGroups, typeName) => {
    if (!(output in OUTPUTS)) { bad(w, `output ${output === undefined ? '沒有填' : `"${output}" 不存在`}（可用：${outputList}）。`); return; }
    if (allowedGroups && !allowedGroups.includes(OUTPUTS[output].group)) {
      const ok = Object.keys(OUTPUTS).filter(id => allowedGroups.includes(OUTPUTS[id].group)).join(' / ');
      bad(w, `${typeName} 的 output 不能是 "${output}"（${OUTPUTS[output].label}屬於 ${OUTPUTS[output].group} 類）。可用：${ok}。`);
    }
  };

  const CARD_FIELDS = ['name', 'emoji', 'type', 'rarity', 'cost', 'upkeep', 'landforms', 'biomes', 'preserveForest', 'requiresRiver', 'upgradesTo', 'upgradeCost', 'buildTurns', 'productionCost', 'productionTurns', 'effects', 'desc', 'isTownCenter'];
  for (const id in cards) {
    const c = cards[id], at = `CARDS.${id}`;
    if (typeof c.name !== 'string' || !c.name) bad(at, '缺少 name。');
    if (typeof c.emoji !== 'string' || !c.emoji) bad(at, '缺少 emoji。');
    if (!c.cost || !isNum(c.cost.gold) || !isNum(c.cost.pop) || c.cost.gold < 0) bad(at, 'cost 必須包含非負數的 gold 與 pop。');
    if (c.upkeep !== undefined && (!isNum(c.upkeep) || c.upkeep < 0)) bad(at, 'upkeep 必須是非負數字。');
    
    // 檢查稀有度是否在合法範圍內
    if (!c.rarity || !['common', 'rare', 'epic', 'legendary', 'wonder'].includes(c.rarity)) {
      bad(at, `rarity 必須是 common / rare / epic / legendary / wonder 其中之一。`);
    }
    if(c.rarity === 'wonder' && (!Number.isInteger(c.buildTurns) || c.buildTurns < 1)) bad(at, '奇觀需要設定正整數 buildTurns。');
    if(c.productionCost !== undefined && (!isNum(c.productionCost) || c.productionCost < 1)) bad(at, 'productionCost 必須是至少 1 的數字。');
    if(c.productionTurns !== undefined && (!Number.isInteger(c.productionTurns) || c.productionTurns < 1)) bad(at, 'productionTurns 必須是正整數。');
    if(c.rarity === 'wonder' && c.upgradesTo && (Array.isArray(c.upgradesTo) ? c.upgradesTo.length > 0 : true)) bad(at, '奇觀不能設定升級或改造目標。');
    if(c.rarity !== 'wonder' && c.buildTurns !== undefined) bad(at, 'buildTurns 只能用於 rarity 為 wonder 的奇觀。');

    // 檢查升級目標是否真實存在於 CARDS 中
    if (c.upgradesTo !== undefined) {
      const targets = Array.isArray(c.upgradesTo) ? c.upgradesTo : [c.upgradesTo];
      targets.forEach(tId => {
        if (tId && !(tId in cards)) bad(at, `upgradesTo 中的目標 "${tId}" 不存在於 CARDS 中。`);
      });
    }
	
    if (c.landforms !== undefined) {
      if (!Array.isArray(c.landforms) || !c.landforms.length) bad(at, 'landforms 若有設定，必須是非空陣列。');
      else for (const t of c.landforms) if (!landforms.includes(t)) bad(at, `landforms 裡的 "${t}" 不是有效地形（可用：${landforms.join(' / ')}）。`);
    }
    if (c.biomes !== undefined) {
      if (!Array.isArray(c.biomes) || !c.biomes.length) bad(at, 'biomes 若有設定，必須是非空陣列。');
      else for (const b of c.biomes) if (!biomes.includes(b)) bad(at, `biomes 裡的 "${b}" 不是有效地貌（可用：${biomes.join(' / ')}）。`);
    }
    if ('terrain' in c) bad(at, 'terrain 已拆成 landforms（地形）與 biomes（地貌）。');
    if ('production' in c) bad(at, '"production" 已移除：固定產出改寫成 effects 裡的 {type:\'points\', output:\'gold\', amount:2}（人口寫 output:\'population\'）。');
    for (const k in c) if (!CARD_FIELDS.includes(k) && k !== 'production') bad(at, `未知的欄位 "${k}"（可用：${CARD_FIELDS.join(' / ')}）。`);
    if (c.effects !== undefined && !Array.isArray(c.effects)) { bad(at, 'effects 必須是陣列。'); continue; }

    (c.effects || []).forEach((e, i) => {
      const w = `${at}.effects[${i}]`;
      let legacy = false;
      for (const old in LEGACY_EFFECT_FIELDS) if (old in e) { legacy = true; bad(w, `舊格式欄位 "${old}" 已改名為 "${LEGACY_EFFECT_FIELDS[old]}"。`); }
      if (legacy) return;
      const spec = EFFECT_TYPES[e.type];
      if (!spec) { bad(w, `type ${e.type === undefined ? '沒有填' : `"${e.type}" 不存在`}（可用：${typeList}）。`); return; }
      for (const k in e) if (!['type', 'output', 'amount', ...spec.needs, ...spec.optional].includes(k)) bad(w, `${e.type} 沒有 "${k}" 這個欄位（可用：${['type', 'output', 'amount', ...spec.needs, ...spec.optional].join(' / ')}）。`);
      if (!isNum(e.amount)) bad(w, 'amount 必須是數字。');
      for (const f of spec.needs) if (e[f] === undefined) bad(w, `${e.type} 需要欄位 "${f}"。`);
      checkOutput(w, e.output, spec.outputs, e.type);
      if (e.target !== undefined) checkTarget(w, e.target);
      if (e.landform !== undefined && !landforms.includes(e.landform)) bad(w, `landform "${e.landform}" 不是有效地形（可用：${landforms.join(' / ')}）。`);
      if (e.biome !== undefined && !biomes.includes(e.biome)) bad(w, `biome "${e.biome}" 不是有效地貌（可用：${biomes.join(' / ')}）。`);
      for (const f of ['radius', 'min', 'cap']) if (e[f] !== undefined && !isNum(e[f])) bad(w, `${f} 必須是數字。`);
      if (e.by !== undefined && !['id', 'type'].includes(e.by)) bad(w, `by 只能是 'id'（不同的建築）或 'type'（不同的建築類型），目前是 \"${e.by}\"。`);
      if (e.targetType !== undefined) {
        const known = new Set(Object.values(cards).map(card => card.type));
        for (const t of (Array.isArray(e.targetType) ? e.targetType : [e.targetType])) if (!known.has(t)) bad(w, `targetType \"${t}\" 不是任何建築的 type（現有：${[...known].join(' / ')}）。`);
      }
      if (e.amount < 0 && !['adjacentAura', 'adjacentBuilding', 'adjacentSame', 'adjacentVariety', 'adjacentEmpty', 'adjacentLandform', 'adjacentBiome', 'adjacentRiver', 'radiusBuilding'].includes(e.type))
        bad(w, `${e.type} 的 amount 是負數：負面效果請用鄰接 / 光環類的效果（adjacentAura、adjacentBuilding、adjacentSame…），固定產出不要寫負數。`);
    });
  }

  // 科技 / 文化樹
  const unlockable = new Set();
  const wonderUnlockable = new Set();
  const upgradeOnlyBuildings = new Set(); // 👈 記錄僅限升級獲得的建築
  const upgradeTargets = new Set(); // 👈 用來收集所有「可透過升級取得」的建築目標
  const TREE_FIELDS = ['name', 'icon', 'cost', 'requires', 'desc', 'unlocked', 'effects'];
  
  // 先掃描所有 CARDS，把被當作升級目標的建築全部收集起來
  for (const id in cards) {
    const c = cards[id];
    if (c.upgradesTo !== undefined) {
      const targets = Array.isArray(c.upgradesTo) ? c.upgradesTo : [c.upgradesTo];
      targets.forEach(tId => {
        if (tId && (tId in cards)) {
          upgradeTargets.add(tId);
        }
      });
    }
  }

  // 💡 統一將 trees（無論是物件或陣列）轉換為統一的 [treeKey, treeObj] 陣列安全走訪
  const treeEntries = Array.isArray(trees) ? trees : Object.entries(trees).map(([k, v]) => ({ name: k, tree: v }));

  treeEntries.forEach(({ name: treeKey, tree }) => {
    const displayName = treeKey === 'tech' || treeKey === '科技樹' ? '科技樹' : (treeKey === 'culture' || treeKey === '文化樹' ? '文化樹' : treeKey);

    for (const id in tree) {
      const n = tree[id], at = `${displayName}.${id}`;
      if (typeof n.name !== 'string' || !n.name) bad(at, '缺少 name。');
      if (!isNum(n.cost)) bad(at, 'cost 必須是數字。');
      if (!Array.isArray(n.requires)) bad(at, 'requires 必須是陣列（沒有前置就寫 []）。');
      else for (const r of n.requires) if (!(r in tree)) bad(at, `requires 裡的 "${r}" 不是這棵樹的節點 id。`);
      if ('effect' in n) bad(at, '"effect" 已改為 "effects"（陣列），例如 effects:[{type:\'unlockBuilding\', target:\'watermill\'}]。');
      if ('modifyCell' in n) bad(at, '"modifyCell" 函式已移除：請改用 effects 裡的 buildingBonus / effectBoost（見 config.js 說明）。');
      for (const k in n) if (!TREE_FIELDS.includes(k) && k !== 'effect' && k !== 'modifyCell') bad(at, `未知的欄位 "${k}"（可用：${TREE_FIELDS.join(' / ')}）。`);
      if (n.effects !== undefined && !Array.isArray(n.effects)) { bad(at, 'effects 必須是陣列。'); continue; }

      (n.effects || []).forEach((e, i) => {
        const w = `${at}.effects[${i}]`, spec = TREE_EFFECT_TYPES[e.type];
        if (!spec) { bad(w, `type ${e.type === undefined ? '沒有填' : `"${e.type}" 不存在`}（可用：${Object.keys(TREE_EFFECT_TYPES).join(' / ')}）。`); return; }
        const allowed = ['type', ...spec.needs, ...spec.optional];
        for (const k in e) if (!allowed.includes(k)) bad(w, `${e.type} 沒有 "${k}" 這個欄位（可用：${allowed.join(' / ')}）。`);
        for (const f of spec.needs) if (e[f] === undefined) bad(w, `${e.type} 需要欄位 "${f}"。`);
        if (e.target !== undefined && e.type !== 'unlockUnit') checkTarget(w, e.target);
        if (e.type === 'unlockUnit' && !(typeof e.target === 'string' && e.target in UNIT_TYPES)) bad(w, `unlockUnit 的 target "${e.target}" 不是任何單位的 id（可用：${Object.keys(UNIT_TYPES).join(' / ')}）。`);
        
        if (e.type === 'unlockBuilding') { 
          if (typeof e.target === 'string') {
            unlockable.add(e.target);
            if (e.mode && !['addPool', 'replacePool', 'upgradeOnly'].includes(e.mode)) {
              bad(w, `unlockBuilding 的 mode 只能是 addPool, replacePool 或 upgradeOnly。`);
            }
            if (e.mode === 'upgradeOnly') {
              upgradeOnlyBuildings.add(e.target);
            }
            // 💡 同時在這裡順便登記重複解鎖檢查用的 unlockMap
            if (!unlockMap[e.target]) unlockMap[e.target] = [];
            unlockMap[e.target].push(`${displayName}的 [${n.name || id}]`);
          }
          if (Array.isArray(e.target) || e.target === 'any') bad(w, 'unlockBuilding 的 target 必須是單一建築 id。'); 
        }
        if(e.type === 'unlockWonder'){
          if(typeof e.target !== 'string' || Array.isArray(e.target) || e.target === 'any') bad(w, 'unlockWonder 的 target 必須是單一奇觀 id。');
          else if(!cards[e.target] || cards[e.target].rarity !== 'wonder') bad(w, `unlockWonder 的 target "${e.target}" 必須是 rarity 為 wonder 的奇觀。`);
          else wonderUnlockable.add(e.target);
        }
        if (e.type === 'buildingBonus') { checkOutput(w, e.output, ['resource', 'capacity', 'score'], e.type); if (!isNum(e.amount)) bad(w, 'amount 必須是數字。'); }
        if (e.type === 'effectBoost') {
          if (!isNum(e.amount)) bad(w, 'amount 必須是數字。');
          if (!(e.effectType in EFFECT_TYPES)) bad(w, `effectType ${e.effectType === undefined ? '沒有填' : `"${e.effectType}" 不存在`}（可用：${typeList}）。`);
          else if (typeof e.target === 'string' && cards[e.target] && !(cards[e.target].effects || []).some(x => x.type === e.effectType))
            bad(w, `${cards[e.target].name} 沒有任何 ${e.effectType} 效果，這個強化不會有作用。`);
          if (typeof e.target !== 'string' || e.target === 'any') bad(w, 'effectBoost 的 target 必須是單一建築 id。');
        }
      });
    }
  });

  // 💡 檢查是否有重複解鎖同一建築的情況
  for (const buildingId in unlockMap) {
    const sources = unlockMap[buildingId];
    if (sources.length > 1) {
      problems.push(`⚠️ 建築 [${CARDS[buildingId]?.name || buildingId}] 被多個科技重複解鎖：${sources.join(' 與 ')}`);
    }
  }

  // 卡池與解鎖：每座建築都必須「抽得到」或是「僅限升級獲得 (upgradeOnly)」
  pool.forEach(id => { if (!(id in cards)) bad('cardPool', `"${id}" 不是任何建築的 id。`); });
  new Set(pool.filter((id, i) => pool.indexOf(id) !== i)).forEach(id => bad('cardPool', `"${id}" 重複出現了。`));
  
  for (const id in cards) {
    if(cards[id].isTownCenter){
      if(pool.includes(id)) bad(`CARDS.${id}`, '城鎮中心由空地建造，不可加入 cardPool。');
      if(unlockable.has(id) || upgradeTargets.has(id)) bad(`CARDS.${id}`, '城鎮中心由空地建造，不應透過科技解鎖或建築改造取得。');
      continue;
    }
    if(cards[id].rarity === 'wonder' && wonderUnlockable.has(id)) continue;
    if (!pool.includes(id) && !unlockable.has(id) && !upgradeOnlyBuildings.has(id) && !upgradeTargets.has(id)) {
      bad(`CARDS.${id}`, '沒有加進 cardPool、沒有被任何科技解鎖，也無法透過建築升級取得，所以永遠無法取得。');
    }
  }

  return problems;
}
