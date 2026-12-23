// 【說明】phases.js：階段名稱對照。資料庫有五個階段代號，畫面只顯示三個：探索、原型迭代、發佈。
// Three phases instead of five stages: 探索 → 原型迭代 (做 → 測 → 改, one version per turn) → 發佈.
// The server keeps its five stage keys (idea, prototype, playtest, production, done); every page shows
// them through this file, so the API and older data stay as they are:
//   idea → 探索 · prototype, playtest → 原型迭代 · production → 發佈（準備中） · done → 發佈（已發佈）.

export const PHASES = ['explore', 'iterate', 'release'];
export const PHASE_OF = { idea: 'explore', prototype: 'iterate', playtest: 'iterate', production: 'release', done: 'release' };
// The stage a phase switch sets, and the key its own name is saved under (progress_api.py stage labels).
export const PHASE_STAGE = { explore: 'idea', iterate: 'prototype', release: 'production' };

// 需求 67 and the game type: a video game iterates on builds and ships; card and board games print and publish.
const DEFAULT_NAMES = {
  default: { explore: '探索', iterate: '原型迭代', release: '發佈' },
  video: { explore: '探索', iterate: '開發迭代', release: '上線' }
};

// 【說明】五個代號中的一個 → 屬於哪個大階段。
export function phaseOf(stage) {
  return PHASE_OF[stage] || 'explore';
}

// Phase names for a project: its game type's words, then any names the project chose itself.
// 【說明】依照遊戲類型決定階段的叫法，專案有自訂名稱就用自訂的。
export function phaseNames(genre, custom = {}) {
  const names = { ...(DEFAULT_NAMES[genre] || DEFAULT_NAMES.default) };
  for (const phase of PHASES) {
    const label = custom?.[PHASE_STAGE[phase]];
    if (label) names[phase] = label;
  }
  return names;
}

// 【說明】不看自訂名稱，只給預設的叫法。
export function defaultPhaseNames(genre) {
  return { ...(DEFAULT_NAMES[genre] || DEFAULT_NAMES.default) };
}

// What a stage is called on a card, a filter or the showcase: 「原型迭代」, 「發佈準備中」, 「已發佈」.
// 【說明】一個階段代號在畫面上要顯示什麼字。
export function stageLabel(stage, genre, custom = {}) {
  const names = phaseNames(genre, custom);
  if (stage === 'production') return `${names.release}準備中`;
  if (stage === 'done') return `已${names.release}`;
  return names[phaseOf(stage)];
}

// For lists without a game type (filters, the studio overview).
export const STAGE_LABELS = Object.fromEntries(Object.keys(PHASE_OF).map(stage => [stage, stageLabel(stage)]));
