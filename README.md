# PLAYGROUND — 遊戲玩家與創作者社群

Web Programming 課程 prototype，學號 112321008。
使用原生 HTML、CSS、JavaScript 與 FastAPI 靜態網站服務。

## W09／W10 登入、Session 與版面重排（2026-11-10）

依 `web10.md`（已包含 W01–W10）完成 W09、W10，並依 W04 的 Page Layout 重排兩個頁面：全寬 Header（右上角登入）、Sidebar + Main、全寬 Footer，手機版優先。

- **W09 登入**：交易所側欄「W09 登入與 Token」。Google OAuth 2.0 + OpenID Connect（state、nonce、PKCE，Client Secret 只放 `.env`），以及不保存 Email／密碼的課程示範登入。
- **Session Cookie**：`s112321008_playground_session`，HttpOnly、Secure、SameSite=Lax、Path 限定本站路徑、不設 Domain；登出時伺服器刪除 Session。社群首頁與交易所共用登入狀態。
- **右上角選單**：個人設定、登出（POST、`credentials: "same-origin"`、確認視窗）。
- **會員功能**：`api/member/*` 未登入回 401，側欄會員區保持空白；登入後有「我的刊登」「帳號與隱私」（個資法第 3 條查詢、更正、刪除，第 8 條告知）。
- **Token 實驗**：簽發 5 分鐘 JWT（HS256），比較 200、401（缺少或竄改）、403（權限不足），並觀察登出後 JWT 仍有效到過期。
- **W10 Cookie 實驗室**：LocalStorage／SessionStorage／Cookie 比較、FastAPI Set-Cookie 測試 API、CSRF Token 403 與 200 比較、DevTools 步驟、公用電腦登入提醒。
- [W09／W10 實作紀錄、個資法與 CSRF 分析](docs/W09-W10-實作紀錄.md)

### 設定 `.env`（Google 登入與部署）

複製 `.env.example` 成 `.env`。沒有 Google 憑證時可直接用示範登入；要啟用 Google 登入，填入 `GOOGLE_CLIENT_ID`、`GOOGLE_CLIENT_SECRET`。部署到課程主機時務必設定：

```text
PLAYGROUND_PUBLIC_URL=https://demo.wke.csie.ncnu.edu.tw/s112321008/
```

它決定 Google Redirect URI、Cookie Path（`/s112321008/`）與 Origin 檢查。`.env` 已在 `.gitignore`，不要 commit。

## W05／W06 卡牌交易所（2026-10-20）

啟動後進入 **http://127.0.0.1:7777/trading.html**，或點原首頁側欄「卡牌交易所」。

- W05：搜尋、出售／交換篩選、排序、收藏、詳情視窗、手機側欄、Escape 關閉。
- W06：直接呼叫 Scryfall 搜尋 Magic 英文卡名，將結果帶入刊登表單；顯示載入、空結果、HTTP／網路／格式／逾時錯誤。
- FastAPI + SQLite：保存示範刊登與申請，可查看與取消此瀏覽器的申請。資料庫位於非公開的 `data/trade.sqlite3`。
- 這是課程原型；價格與刊登屬示範，尚無付款、庫存保留、賣家通知或成交。未登入時使用保存在 localStorage 的示範識別碼，清除後無法找回原身分；W09 起登入後改為帳號擁有刊登與申請。
- [W05／W06 操作與作業紀錄](docs/W05-W06-卡牌交易實作紀錄.md)

新增檔案：`trade_api.py` 負責 JSON API／SQLite；`web目錄/trading.html`、`css/trading.css`、`js/trading.js` 負責交易介面；`js/trade-api.js` 負責網路請求與錯誤處理。

## 啟動

先安裝 Python 依賴（首次執行）：

```powershell
python -m pip install -r requirements.txt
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

## 原有 PLAYGROUND 功能

- 論壇：A／B／C 領域篩選、搜尋、熱門／最新排序、發文、留言、支持／反對；再次點擊可取消投票。
- 卡牌：新增、編輯、刪除，設定領域、類型、費用。
- 牌組：新增、命名、刪除與卡牌數量調整；只可加入相同遊戲領域卡牌。
- 靈感畫布：多畫布管理、概念節點、便利貼、文字編輯、拖曳、方向鍵移動、節點連線、刪除、PNG 匯出與分享到論壇。
- 手機優先的響應式介面，支援手機、平板與桌機；按 `/` 聚焦搜尋。
- 右上角可切換淺色／深色模式，選擇會保存在本機瀏覽器；首次開啟時跟隨系統設定。

畫布操作：點選起點節點後按「連線」，再點選終點；拖曳節點頂部移動。選取節點後可使用方向鍵移動。

## 原有社群 Prototype 範圍

資料使用 localStorage 保存在同一瀏覽器、同一來源，重新整理後仍會保留。預設提供示範文章、卡牌、牌組與畫布。右上角會顯示 W09 的登入狀態，但社群內容仍只存在此瀏覽器，沒有跨裝置同步或多人即時分享；「分享至論壇」會在本機社群新增概念圖快照。清除網站儲存資料後會回復示範資料。畫布是自製的類 Canva 概念圖編輯器，沒有串接 Canva 服務。

## 檔案

- `web目錄/index.html`：社群首頁結構。
- `web目錄/css/style.css`：視覺與響應式樣式。
- `web目錄/css/w04.css`：第四週的設計變數、手機優先版面、深色模式，以及全寬 Header 的版面。
- `web目錄/js/app.js`：互動、示範資料與本機保存。
- `web目錄/js/theme.js`：色彩模式切換與偏好保存。
- `web目錄/css/account.css`、`web目錄/js/account-menu.js`：兩頁共用的右上角登入／帳號選單。
- `web目錄/js/auth.js`：讀取 `api/auth/me` 的登入狀態、CSRF Token、登入登出。
- `web目錄/js/w09-auth.js`：W09 登入頁與 JWT 實驗；`web目錄/js/member.js`：會員導覽、我的刊登、帳號與隱私。
- `web目錄/js/w10-cookie-lab.js`：W10 Cookie 實驗室；`web目錄/js/lab-tools.js`：實驗頁共用工具；`web目錄/css/labs.css`：W09／W10 元件樣式。
- `auth_api.py`：登入、Session、CSRF、Google OAuth、JWT；`cookie_lab_api.py`：W10 Set-Cookie 測試 API。
- `server.py`：讀取 `.env`、註冊 API，並提供靜態網站，支援子路徑部署的相對資源路徑。

語法檢查：`npm run check`。

## Playwright 瀏覽器測試

測試預設使用已安裝的 Google Chrome（headless），在獨立瀏覽器環境中執行，不會更動你的日常瀏覽器資料。若使用 Edge，可設定 `$env:BROWSER_CHANNEL='msedge'`。

```powershell
npm install --no-save --package-lock=false playwright
# 先在另一個終端執行 npm run dev
node tests/prototype.cjs
```

涵蓋發文、留言、投票切換、搜尋分類、卡牌／牌組管理、畫布拖曳連線、PNG 下載、分享、本機保存與手機版溢位檢查。截圖與結果會寫入 `test-results/`。

交易頁驗證：

```powershell
npm run check
npm test
# 需要 Playwright 和 Chrome；此測試自行啟動 17878 埠與獨立測試資料庫
npm run test:trading
# W09／W10 登入、Cookie 與版面；自行啟動 17879 埠與獨立測試資料庫，不受個人 .env 影響
npm run test:auth
# 另啟動 npm run dev 後，可驗證真實外部 API（需要網路）
node tests/trading-live.cjs
```

`PLAYGROUND_DB` 環境變數可指定不同 SQLite 檔案；測試自動使用暫存檔，避免混入實際示範資料。

## W07 / W08 新增進度

開啟 `trading.html` 的「市場總覽」與「W08 表單驗證」。依新版 `web07+08.md`，本次實作 API 導覽、統計卡片、四欄分類列表，以及前後端表單驗證與安全文字輸出；OAuth 登入已於 W09 完成。會員表單只驗證、不建立帳號、不儲存密碼。

- `GET api/root`：`items` 陣列，每筆 `cid`、`name`、`n`；分類 1 全部、2 出售、3 交換。
- `GET api/root/co/{cid}`：`items` 陣列，依序為 `name`、`condition`、`kind`、`price` 四欄。
- `POST api/forms/registration-check`：接收 `username`、`email`、`password`；成功回傳 `username`、`message`、`account_created:false`，不回傳密碼。
- HTTP 422 回傳 `detail` 與 `errors` 欄位訊息，不包含提交的原始輸入。

驗收操作與心得提綱：[W07–W08 實作紀錄](docs/W07-W08-實作紀錄.md)。
