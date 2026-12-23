// 【說明】players.js：遊戲人數的格式轉換（例如 1~4）。
// 人數用一個格子填，例如「1~4」或「4」；資料仍分成最少、最多人數儲存。
export function formatPlayers(min, max) {
  const low = min ?? max, high = max ?? min;
  if (low == null || low === '') return '';
  return Number(low) === Number(high) ? String(low) : `${low}~${high}`;
}

// 空白回傳兩個空字串；看不懂的寫法回傳 null。
export function parsePlayers(text) {
  const value = String(text).trim();
  if (!value) return { min: '', max: '' };
  const match = value.match(/^(\d{1,2})\s*(?:[~～\-–]\s*(\d{1,2}))?\s*人?$/);
  if (!match) return null;
  const min = Number(match[1]), max = Number(match[2] ?? match[1]);
  return min >= 1 && max >= min ? { min: String(min), max: String(max) } : null;
}
