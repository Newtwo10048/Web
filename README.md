# PLAYGROUND — 遊戲玩家與創作者社群

Web Programming 課程 prototype，學號 112321008。
使用原生 HTML、CSS、JavaScript 與 FastAPI 靜態網站服務。

## 啟動

先安裝 Python 依賴（首次執行）：

```powershell
python -m pip install fastapi uvicorn
```

在專案目錄執行：

```powershell
npm run dev
```

或直接使用：

```powershell
python -m uvicorn server:app --host 127.0.0.1 --port 7777
```

開啟 http://localhost:7777/ 。部署到課程的區域網路環境時，可將 host 改為 0.0.0.0。

## 功能

- 論壇：A／B／C 領域篩選、搜尋、熱門／最新排序、發文、留言、支持／反對；再次點擊可取消投票。
- 卡牌：新增、編輯、刪除，設定領域、類型、費用。
- 牌組：新增、命名、刪除與卡牌數量調整；只可加入相同遊戲領域卡牌。
- 靈感畫布：多畫布管理、概念節點、便利貼、文字編輯、拖曳、方向鍵移動、節點連線、刪除、PNG 匯出與分享到論壇。
- 手機優先的響應式介面，支援手機、平板與桌機；按 `/` 聚焦搜尋。
- 右上角可切換淺色／深色模式，選擇會保存在本機瀏覽器；首次開啟時跟隨系統設定。

畫布操作：點選起點節點後按「連線」，再點選終點；拖曳節點頂部移動。選取節點後可使用方向鍵移動。

## Prototype 範圍

資料使用 localStorage 保存在同一瀏覽器、同一來源，重新整理後仍會保留。預設提供示範文章、卡牌、牌組與畫布。沒有登入、跨裝置同步或多人即時分享；「分享至論壇」會在本機社群新增概念圖快照。清除網站儲存資料後會回復示範資料。畫布是自製的類 Canva 概念圖編輯器，沒有串接 Canva 服務。

## 檔案

- `web目錄/index.html`：網站結構。
- `web目錄/css/style.css`：視覺與響應式樣式。
- `web目錄/css/w04.css`：第四週的設計變數、手機優先版面與深色模式。
- `web目錄/js/app.js`：互動、示範資料與本機保存。
- `web目錄/js/theme.js`：色彩模式切換與偏好保存。
- `server.py`：靜態網站入口，支援子路徑部署的相對資源路徑。

語法檢查：`npm run check`。

## Playwright 瀏覽器測試

測試使用已安裝的 Microsoft Edge（headless），在獨立瀏覽器環境中執行，不會更動你的日常瀏覽器資料。

```powershell
npm install --no-save --package-lock=false playwright
# 先在另一個終端執行 npm run dev
node tests/prototype.cjs
```

涵蓋發文、留言、投票切換、搜尋分類、卡牌／牌組管理、畫布拖曳連線、PNG 下載、分享、本機保存與手機版溢位檢查。截圖與結果會寫入 `test-results/`。
