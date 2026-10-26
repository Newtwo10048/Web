# PLAYGROUND 卡牌交易 W05 / W06 設計

## 使用者要求與範圍
使用者先要求建立卡牌交易系統，接著指定「實作w05 W06進度」。本次將這個指示視為開始實作課程階段的授權；採既有專案新增交易頁，不更換整個網站。以課程可展示、可解釋的流程為目標。

## 流程
交易市場 → 搜尋/類型篩選 → 查看詳情/收藏 → 提出購買或交換意向 → 查看與取消自己的示範申請。
公開卡牌查詢 → 呼叫 Scryfall 搜尋英文卡名 → 顯示前 12 筆結果 → 帶入刊登表單 → 送出示範刊登。

## W05
事件委派、input/change/submit/keydown、dialog 開關、aria-pressed、文字及列表更新、手機側欄與 Escape 關閉。收藏存在本瀏覽器。可用英文、中文搜尋站內刊登。

## W06
外部 GET https://api.scryfall.com/cards/search?q=...&unique=cards，手動送出、單次請求、不自動重試；最多顯示前 12 筆，標示非全部結果。直接跨來源 fetch，無金鑰；HTTP 404 無結果、429、網路/CORS、逾時和錯誤 JSON 各顯示可理解訊息。
同來源 FastAPI JSON API：GET/POST api/trade/listings；GET/POST api/trade/requests；DELETE api/trade/requests/{id}。SQLite 放在非公開的 data/，內建 6 筆明確標示為示範的卡牌刊登。

## 資料與界線
每個瀏覽器以隨機 UUID 示範識別碼，在 X-Demo-Session header 傳送；後端只存雜湊並用於隔離示範申請及判斷自己的刊登。這不是正式帳號登入，清除瀏覽器資料後無法找回，頁面不收集聯絡資料。
刊登欄位：名稱、遊戲（本階段 Magic）、卡況、sale/exchange、整數新臺幣示範價格或想交換的卡、說明。
購買/交換只是意向，不扣庫存、不代表付款或成交；同瀏覽器同刊登不得有重複待處理申請；不得申請自己的刊登。取消只允許本人識別碼。
使用者輸入以 textContent 呈現；禁止從 API 字串產生可執行 HTML。外部連結只允許 Scryfall 官方 HTTPS 網址。

## 驗收
真實 API 測試包含保存後重建 app、跨示範身分隔離、重複請求、錯誤欄位、自己的刊登禁止申請。
瀏覽器驗證包含搜尋、收藏重整保存、詳情 Escape、申請/取消、API 失敗及重試、外部查詢空結果/429/錯誤 JSON、手機無橫向溢位。外部 API mock 測試與真實外部連線結果分開記錄。
文件包含 W05 Prompt、Event → Function → DOM、W06 十題 Review、至少一項實際除錯紀錄、測試結果與未完成的 OAuth 範圍。
