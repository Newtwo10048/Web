// 【說明】back-link.js：錯誤頁的「回上一頁」連結；沒有上一頁就回到「我的專案」。
'use strict';
// 「回上一頁」 links (error pages): go back in history, or to My Projects when there is nothing to go back to.
document.querySelectorAll('[data-back]').forEach(link => {
  link.href = history.length > 1 ? '#' : 'studio.html#my-projects';
  link.addEventListener('click', event => {
    if (history.length > 1) { event.preventDefault(); history.back(); }
  });
});
