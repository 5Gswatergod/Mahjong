# 雀局優化驗收紀錄

驗收日期：2026-09-07 至 2026-09-08。實作基線為 `eb63af6449ca55211074a6daaeffaadcd1b76179`。正式環境未部署，沒有新增會員、跨重啟續局或多節點功能，也沒有更改台麻／日麻計分規則。

## 分階段交付

1. **安全與公平性**：所有公開出口統一隱藏手牌、私人動作及暗槓資訊，包含原始牌 ID；執行期驗證、逐次授權、容量／限流、管理 CSRF、安全 Cookie、CSP、安全標頭、敏感回應禁止快取與憑證日誌遮蔽。
2. **穩定與效能**：伺服器 factory、房間序列、連線取代與恢復、TTL 回收、有界事件佇列、資料庫降級、稽核成功才關房、維護通知、readiness；AI worker 與有界運算快取；房間成員廣播及共用公開投影。
3. **操作體驗**：進階設定收合、清楚的開房／輸入房號、Enter 提交、分享回饋、手牌水平捲動、選牌確認、重複提交鎖定、斷線／逾時回饋、焦點管理、44px 主要控制與減少動畫；後台搜尋、狀態篩選、關房確認及降級提示。既有 CSS 按頁面／元件拆開並保留原本覆寫順序。

## 自動與瀏覽器驗證

| 驗證 | 結果 |
| --- | --- |
| 根目錄 `typecheck`、`test`、`build` | 通過；伺服器 60、網頁 22、遊戲引擎 47、部署設定 5、負載握手 3，共 137 項測試 |
| 真實 HTTP／Socket | 16 項整合情境（新增代理鏈、HTTPS 與短 TTL 活躍觀戰），涵蓋畸形握手／事件、超量資料、來源、容量、限流、越權、公開封包、舊分頁取代、換人／離開、逾時、回收、重複出牌、資料庫錯誤、關機、排隊操作遇到關房 |
| Playwright | Edge 與 WebKit 各完整 20 項通過；原生選單顏色最後調整後，WebKit 另通過 axe 與 5 項體驗測試，Edge 完整重跑 20 項通過 |
| 畫面尺寸 | 390×844、844×390、768×1024、1440×900；檢查頁面不水平溢出、鍵盤選牌／出牌與對話框 Escape |
| 台麻／日麻 | 開房、補 AI、開局、出牌；確定牌局逐一驗證吃、碰、槓、胡及自摸結算 |
| 連線與後台 | 觀戰、多分頁取代、離線／恢復、管理登入、搜尋及關房 |
| 異常 UI | 丟失出牌 acknowledgement 後重同步、只送一次出牌；禁止 localStorage 仍能開房；素材失敗／重試；公開與私人 URL SEO |
| npm audit | Windows 與 Linux Docker 建置依賴 0 已知漏洞；包含 Browserslist 修補 |

確定牌局使用測試伺服器建構子注入，真實規則引擎處理瀏覽器送出的動作。隨機 AI 流程另由負載測試驗證。axe 掃描主要手機流程，修正 ARIA 標籤、文字對比與手牌鍵盤捲動。WebKit 點擊不會自動聚焦按鈕，因此明確保存對話框觸發焦點。隨機牌局的鍵盤測試會先回應鳴牌「過」，再等待本人出牌，避免誤把合法等待當作卡住。這些測試不等於實體手機／Safari、螢幕閱讀器或所有網路條件都已驗證。

後續新增 `e2e/latency.spec.ts`，在 390×844 下將 Socket 雙向訊息各延遲 350 ms（模擬往返 700 ms），Edge 與 WebKit 各通過 1 項。驗證等待 acknowledgement 期間手牌與出牌按鈕鎖定、Enter 不重複送出，回覆後解除 pending；累計為原 20 項加此新增情境，未宣稱整套 21 項重新執行。此模擬不涵蓋真實網路丟包、頻寬與裝置效能。

## 負載與效能

第一輪記憶體儲存負載已通過：20 桌、100 連線、30 個最高難度 AI，持續 30 分鐘，97,121 次操作、1,395 局。動作 p95 100.81 ms，事件迴圈 p95 75.50 ms；錯誤、逾時、隱藏資訊檢查異常、非預期斷線與遺失事件均為 0。回收後訪客／房間／連線／房間工作／待寫入皆為 0。

負載腳本混合 10 桌四名模擬玩家＋觀戰，以及 10 桌一名模擬玩家＋三 AI＋四觀戰，台麻與日麻各半，持續開始下一局，避免只測閒置連線。

測試硬體為 Windows x64、Intel Core Ultra 9 275HX、24 個邏輯核心、約 127.4 GiB RAM，Node 24.16.0；客戶端與服務端在同一台機器。Docker 使用 Node 22。第一輪 30 分鐘測試採記憶體事件儲存；下方另記 PostgreSQL 16＋TLS 完整測試。**不把此結果推算為正式主機容量。**

### PostgreSQL 16＋Caddy TLS 最終負載

20 桌、100 連線、30 個最高難度 AI 持續 1800 秒，另耗約 20 秒完成清理：100,754 次動作、1,298 局，動作 p95 **102.54 ms**、伺服器事件迴圈 p95 **59.51 ms**。錯誤、逾時、觀戰隱藏資訊異常、非預期斷線及遺失事件皆為 0；回收後六項資源計數全為 0，通過 500 ms／100 ms 目標。

與前輪相同 Windows 主機執行負載客戶端；服務端為 Docker Desktop Linux／Node 22，應用上限 2 CPU／384 MiB、1 個 AI worker；PostgreSQL 上限 0.5 CPU／256 MiB、使用磁碟 volume；Caddy 上限 0.25 CPU／48 MiB。應用取樣 RSS 最高 129.63 MiB、事件佇列最高 183，三個容器無 OOM。CPU 配額合計 2.75，並非一台 2 核 VM 的等效測試，**不據此宣告正式主機容量通過**。

前期 1 CPU smoke 雖無錯誤，但 p95 動作 836.95 ms／事件迴圈 101.58 ms，未達標；96 MiB＋tmpfs 的 PostgreSQL 曾 OOM，負載守衛偵測遺失事件後中止。改用上述 CPU、256 MiB 資料庫及磁碟 volume 後，重新完成整輪 30 分鐘，保留失敗報告供比較。另修正短 TTL 活躍觀戰被清理的真實問題。

壓測啟動後只有 UI 封裝變更；從受測容器取出後端檔案比對，58 個 server／shared／game-core 成品與最終交付映像完全一致。完整報告 `load-postgres-tls.json` 與 `load-environment-verification.json` 保留本機。

| 比較項目 | 原始版本 | 優化後 |
| --- | ---: | ---: |
| 首次進入遊戲 JS gzip，含入口＋App＋必要共用 chunk | 89.09 kB | 85.34 kB |
| 主頁 CSS gzip | 17.30 kB | 15.01 kB |
| 台麻範例觀戰公開狀態 JSON | 7938 bytes | 1483 bytes |
| 日麻範例觀戰公開狀態 JSON | 6665 bytes | 1366 bytes |
| 每房廣播遍歷連線，100 連線／每房 5 人 | 100 | 5 |
| 單次遊戲廣播的公開投影數 | 2 | 1 |
| 5 秒大廳閒置 App 渲染，開發 StrictMode | 40 | 0 |
| 5 秒等待本人出牌 App 渲染，開發 StrictMode | 40 | 0 |

JS 比較沒有把 lazy App 排除以誇大首載改善。後台 JS 6.70 kB、圖鑑 2.94 kB gzip 按需載入。JSON 大小以同一個確定牌局比較原始 `revealHands` 與公開投影，不含傳輸 framing／壓縮，不能當作完整網路流量。React 數據使用暫時 Vite transform 計數 App 實際執行，不是正式版 CPU 耗時。原始正式部署沒有歷史負載基準，所以不報告虛構的正式環境加速倍數。

## Docker、PostgreSQL 16 與安全掃描

最終 Linux 映像執行根目錄 typecheck／134 tests／build 通過；138 個建置檔案與操作 CLI 的 SHA-256 與本機一致。容器使用 `appuser`／UID 100、唯讀 rootfs、移除 capabilities 及 no-new-privileges；health healthy、readiness 200。SIGTERM 會通知維護並正常退出，實測 428 ms、exit code 0，見本機 `docker-verification.json`。發布 workflow 保留 SBOM 與 `provenance: mode=max`，新增 High／Critical 掃描阻擋；部署 workflow 加入不可變 commit、環境檢查及 readiness。YAML 與嵌入 Bash 語法通過，本輪沒有在 GitHub 執行發布或部署。

Docker Hub 語法映像 DNS 暫時失敗時，使用僅移除首行 `syntax` 宣告的本機 Dockerfile 副本與內建解析器；所有建置步驟、基底映像相同，副本留在已忽略的 `.performance/`。

隔離 PostgreSQL 16 實測通過事件 ID 去重、資料庫停止時 ready 503／health 200、遺失計數及恢復後 ready 200。另完成 custom-format 備份、SHA-256、還原到新庫及筆數／排序內容摘要比對；保留腳本預覽不寫入、錯誤資料庫確認拒絕、每次刪除上限、管理稽核與近期事件保留均通過。Linux 備份 shell 通過語法檢查；實際 dump／restore 由本機驗收程式執行，尚未在遠端執行 shell 排程。

Caddy 2／本機有效 TLS 憑證鏈實測：Secure／HttpOnly／SameSite Cookie、CSRF、安全標頭與 HSTS、敏感 no-store、私人 SEO、版本素材快取、100 連線同時恢復、錯誤 WebSocket Origin 拒絕、偽造 X-Forwarded-For 無法繞過限流。Fastify 僅信任固定 Caddy IP，資料庫僅在 internal network。

原 Debian 13.6 候選映像有 50 High／3 Critical，現已改用固定 digest 的 Node 22／Alpine 3.24.1，所有建置階段一致並重驗 runtime。Trivy 0.74.0 對交付映像的 OS 與 Node 套件掃描均為 0 High／Critical，沒有使用忽略清單；不表示沒有中低風險、未知漏洞或日後新通報。掃描器仍提示 Alpine 3.24 不在其 EOL 清單，但已載入 3.24 advisory repository 執行 18 項 OS 套件掃描。發布時必須重新掃描。

完整輸出與截圖在本機 `docs/*-verification.json`、`docs/load-*.json`、`docs/react-render-comparison.json`、`docs/image-scan-summary.json`、`docs/ui-*.png` 及 `.performance/`。依使用者要求，這些產出已忽略，不上傳 GitHub；可由交付的測試腳本重現。需要後續處理的項目見根目錄 `REMAINING_WORK.md`。

收尾已移除 `mahjong-validation` 隔離容器、測試 volume／network 及 `mahjong-db-validation`；保留本機報告與備份證據。沒有清除其他專案容器、上傳 GitHub 或變更遠端服務。

## 遠端維護驗收後續（2026-09-09）

已依使用者授權進行原主機維護，隔離測試的 TLS／標頭檢查通過；完整容量測試尚未通過。建桌階段的 swap 增量保護中止後，原服務、原映像與資料掛載已恢復並核對，公開 HTTPS 200。詳細歷程與限制見 [遠端驗收執行單](REMOTE_ACCEPTANCE.md)。

負載工具新增 HTTP 與握手期限、遠端回收等待參數、握手失敗清理與報告；root typecheck／137 tests／build 通過。真實拒絕連線能以 exit 1 正常結束並保存失敗報告，本機 10 秒工具 smoke 的 512 次動作與回收皆正常；不取代 30 分鐘容量驗收。這些修改只在測試工具與文件，應用建置檔名及內容維持原交付版本。
