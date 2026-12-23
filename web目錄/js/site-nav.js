// 【說明】site-nav.js：產生左側欄的「總功能」導覽，每一頁共用。
// (() => { … })() 是「寫好馬上執行」的函式，裡面的變數不會和其他檔案撞名。
// The same global destinations on every main page, including before sign-in.
(() => {
  const menu = document.querySelector('[data-site-nav]');
  if (!menu) return;
  const mode = menu.dataset.siteNav;
  // 每一項：代號、圖示、名稱、網址、說明。要增減導覽項目就改這裡。
  const items = [
    ['my-projects', '▣', '我的專案', 'studio.html#my-projects', '建立、編輯與管理你的設計專案'],
    // ['my-showcase', '◎', '我的展示頁', 'showcase.html?u=me', '查看自己的公開內容'],  // 【停用】展示頁
    // ['canvas', '⌘', '靈感畫布', 'index.html?view=all#canvas', '查看及整理靈感畫布'],  // 【停用】靈感畫布
    ['decks', '▱', '卡牌與牌組', 'index.html?view=all#decks', '設計卡牌與組合牌組'],
    ['account', '⚙', '帳號與隱私', 'studio.html#account', '查詢、更正及管理個人資料']
  ];
  // 在同一頁可以切換的用按鈕，要換頁的用連結。
  menu.replaceChildren(...items.map(([id, icon, label, href, preview]) => {
    const studioView = mode === 'studio' && ['my-projects', 'overview', 'designers', 'account'].includes(id);
    const toolView = mode === 'toolbox' && ['canvas', 'decks'].includes(id);
    const item = document.createElement(studioView || toolView ? 'button' : 'a');
    item.dataset.globalDestination = id;
    item.dataset.preview = preview;
    if (studioView || toolView) {
      item.type = 'button';
      if (studioView) item.dataset.view = id;
      if (toolView) item.dataset.page = id;
    } else item.href = href;
    const mark = document.createElement('span');
    mark.setAttribute('aria-hidden', 'true');
    mark.textContent = icon;
    item.append(mark, document.createTextNode(` ${label}`));
    if (mode === 'studio' && id === 'my-projects') {
      const count = document.createElement('small');
      count.hidden = true;
      item.append(count);
    }
    if (mode === 'showcase' && id === (new URLSearchParams(location.search).get('u') === 'me' ? 'my-showcase' : 'designers')) item.setAttribute('aria-current', 'page');
    return item;
  }));
})();
