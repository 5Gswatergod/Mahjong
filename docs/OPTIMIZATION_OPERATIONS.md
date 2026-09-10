# 雀局優化操作文件

本次沿用 React／Fastify／Socket.IO 與原有素材、台麻／日麻計分規則。房間、訪客及管理登入仍屬單一程序記憶體狀態；事件資料庫提供紀錄，不提供重啟續局。

## 啟動與關閉

```sh
npm ci
npm run typecheck
npm run test
npm run build
npm run start -w apps/server
```

正式環境設定 `NODE_ENV=production`、`WEB_ORIGIN=https://實際網域`、`STATIC_DIR` 及資料庫連線。前後端必須同版交付，因為觀戰封包現在只含公開資訊。Docker 採固定 digest 的 Node 22／Alpine，所有階段使用同一基底，執行階段套用可用更新並移除 npm／Corepack／Yarn，以 `appuser` 執行。Alpine 使用 musl，新增原生依賴時必須重做 Linux 建置及 runtime 驗證，不能直接複製 glibc binary。[Node 官方映像說明](https://github.com/nodejs/docker-node/blob/main/README.md#nodealpine)

入口 `index.ts` 只負責監聽與訊號。`createMahjongServer()` 可注入事件儲存、時鐘、容量與設定，回傳 `fastify`、`io`、`close()`、`sweep()`、`diagnostics()`。認證、安全標頭、Socket 動作驗證、房間投影、廣播、事件佇列及 AI worker 各自有模組，遊戲流程由 `server.ts` 協調。

SIGTERM／SIGINT 會停止新操作、發送維護通知、停止計時器、結束 AI worker、等待房間工作、限時排空事件，再關閉 Socket／HTTP／資料庫。事件排空期限為 5 秒，程序入口總期限為 10 秒。玩家會收到原房間不保留的說明；重新啟動後必須開新房。

## 健康狀態與資料庫故障

| 入口 | 用途 |
| --- | --- |
| `GET /health` | 程序存活；資料庫故障不使存活檢查失敗 |
| `GET /ready` | 維護、事件寫入降級或資料庫不可用時回傳 503 |
| `GET /api/admin/dashboard` | 需管理登入；提供訪客、連線、限流、待寫入、失敗、遺失計數，以及伺服器 RSS／heap／事件迴圈 p95 |

事件使用有界 FIFO，最多嘗試 3 次。PostgreSQL 連線、查詢及 statement timeout 均為 1.5 秒；事件 ID 衝突不重複插入。一般遊戲動作完成後，紀錄失敗不會撤回動作或回覆「出牌失敗」。佇列滿載或重試耗盡會增加遺失計數。儲存恢復且後續寫入成功後解除寫入降級，遺失計數仍保留。

管理員關房採不同語意：稽核寫入成功才刪除房間；失敗回傳 `AUDIT_UNAVAILABLE`，房間維持存在。資料庫初始連線失敗會阻止啟動，不會偷偷改用記憶體儲存。記憶體事件達上限時淘汰最舊紀錄，是保留政策，不算資料庫寫入遺失。

## 容量與回收設定

所有數值須為正整數。`.env.example` 及 `deploy/oracle.env.example` 提供範例，Compose 已傳遞以下設定。

| 環境變數 | 預設 | 語意 |
| --- | ---: | --- |
| `MAHJONG_MAX_ROOMS` | 100 | 房間總數；另限制每名房主最多 3 房 |
| `MAHJONG_MAX_SESSIONS` | 10000 | 訪客工作階段 |
| `MAHJONG_MAX_CONNECTIONS` | 1000 | Socket transport 連線 |
| `MAHJONG_MAX_SPECTATORS` | 20 | 每房觀戰連線 |
| `MAHJONG_SESSION_IDLE_MS` | 86400000 | 訪客閒置 24 小時失效 |
| `MAHJONG_ROOM_IDLE_MS` | 1800000 | 沒有真人連線後保留 30 分鐘 |
| `MAHJONG_MAX_MEMORY_EVENTS` | 10000 | 記憶體事件保留數 |
| `MAHJONG_MAX_QUEUED_EVENTS` | 1000 | 含正在寫入項目的事件佇列容量 |
| `MAHJONG_BOT_WORKERS` | Compose 為 1 | 可設定 1–4；獨立啟動未設定時依 CPU 數調整 |

每 30 秒清理訪客、管理登入、限流鍵及無人房間；有效玩家或觀戰連線用引用計數維持訪客活躍，最後一條連線斷開後才開始計算閒置期限，即使測試 TTL 短於清理週期也不會誤過期。回收房間會清除抓位、AI、自動出牌及斷線計時器。房間序列最多容納 64 項待處理工作；AI 最多 4 個 worker、100 項排隊工作、單次 10 秒期限。worker 只接收自己的私人狀態及可見資訊。

## 限流與代理

HTTP 以實際認定的來源 IP 限流，再加上訪客憑證雜湊限制。每分鐘 IP 上限：建立訪客 120、建立房間 60、管理登入 20、一般 API 1200；有憑證的開房另限 6 次，一般 API 300 次。管理登入另有 15 分鐘內 5 次失敗限制。

Socket 握手每個直接來源 IP 每分鐘 300 次，事件每連線每秒 60、每玩家每秒 120 次。限流儲存最多 20000 鍵，容量滿時拒絕新鍵，並清理到期資料。這些是目前程式內的固定限流政策；容量與 TTL 由上表設定。

獨立啟動的 `TRUSTED_PROXIES` 只填入已確認的 HTTP 反向代理 IP／CIDR，以逗號分隔；未設定時不信任轉送 IP。Compose 則只信任固定的 `MAHJONG_PROXY_IP`，應用使用另一個 `MAHJONG_APP_IP`。預設子網為 `172.30.251.0/28`，若與主機網路重疊，需一起修改子網與兩個 IP。PostgreSQL 僅加入獨立 internal network，不發布主機連接埠。

Caddy 預設不信任遠端上游的 X-Forwarded-For；`CADDY_TRUSTED_PROXIES` 可填已核對的上游代理 CIDR，以空白分隔。Cloudflare 的來源範圍需依官方清單更新，並限制 origin ingress，不能將所有來源標成可信。Caddy 由右往左檢查來源鏈；應用只信任最後一跳 Caddy。[Caddy 官方可信代理設定](https://caddyserver.com/docs/caddyfile/options#trusted-proxies)

Socket 握手依直接 TCP 來源限流，代理後方共用每分鐘 300 次配額。本機已驗證 100 條連線同時重新連線及錯誤 Origin 拒絕；更大規模或多次連續重連仍需在實際代理環境驗證。

WebSocket 另外透過 `allowRequest` 驗證 Origin。沒有 Origin 的原生客戶端仍須通過認證及限流；瀏覽器來源必須等於 `WEB_ORIGIN`。[Socket.IO 官方文件說明 CORS 僅涵蓋 HTTP long-polling。](https://socket.io/docs/v4/handling-cors/)

## 認證、CSRF 與封包

管理頁先呼叫 `GET /api/admin/session` 取得 `csrfToken`，瀏覽器同時收到簽章、HttpOnly 的 CSRF Cookie。所有管理員寫入都必須在 `x-csrf-token` 帶回該值，包括登入與登出。管理 Cookie 採 HttpOnly、SameSite=Strict；正式環境加 Secure。遇到 `CSRF_REJECTED` 時重新整理頁面取得新 token。

HTTP／Socket 輸入在解構前通過執行期 schema，資料大小上限 16 KiB。錯誤提供穩定 `code` 與繁體中文 `message`，不把內部例外文字送給客戶端。API 回應為 `no-store`，日誌遮蔽 Authorization、Cookie、Set-Cookie。

既有 REST 路徑、Socket 事件名稱保留；動作最後一個參數可帶 acknowledgement：

```ts
socket.emit("game.discard", { tileId }, (result) => {
  // result: { ok: true } | { ok: false, error: { code, message } }
});
```

同玩家、同房只保留一個有效遊戲連線，舊分頁收到 `connection.replaced`。離開、被換人或被取代後，舊連線立即失去操作權限。每個排隊動作執行時再次確認房間、在席身分、房主及遊戲狀態。

公開快照／廣播／重同步不含手牌、私人合法動作、暗槓牌面或暗槓原始牌 ID；結算沿用既有公開展示。觀戰視角只改變桌面方向。本人私人狀態仍保留本人暗槓資料。

前端出牌保留「點選、再點出牌」，另提供鍵盤可操作的確認按鈕。送出後鎖定重複提交，5 秒無回覆先重同步，**不自動重送出牌**；斷線停用操作。同步仍無回覆時可用重新連線控制。

## 本機驗收與 Git 邊界

```sh
npm run test:e2e
npm run test:load
node scripts/performance-report.mjs
docker build -t mahjong:optimization-check .
node scripts/verify-docker.mjs
node scripts/verify-image-content.mjs
```

Windows 瀏覽器測試使用已安裝的 Edge，Linux CI 使用 Playwright Chromium。`fixture-server.mjs` 僅在 loopback 4174 提供建構子注入的確定牌局，不是正式 API，也不包含在 Docker runner。`preview.mjs` 的管理密碼僅用於本機測試。

要重現 React 渲染比較，先把基線 `eb63af6449ca55211074a6daaeffaadcd1b76179` 的 `apps/web`、`packages`、`tsconfig.base.json` 用 `git archive` 匯出到 `.performance/baseline/`，再執行 `node scripts/profile-react.mjs`。該腳本僅透過本機 Vite transform 插入計數，不會修改正式程式。

`verify-postgres.mjs` 會停止／重新啟動名為 `mahjong-db-validation` 的隔離測試容器，先檢查其資料庫名稱及測試密碼；不可改為正式容器。容器發布的本機埠須固定，否則 Docker 動態埠在重啟後可能變動。驗收後刪除該測試容器及其匿名 volume。

`.gitignore`／`.dockerignore` 排除環境密碼、私鑰、資料庫、備份、CPU profile、Docker tar、Playwright trace／HTML／截圖與產生的 JSON。原始碼、測試程式、範例環境設定、Markdown 驗收摘要仍可追蹤。產出證據保留本機；不要用 `git add -f` 強制加入敏感檔。既有公開遊戲素材不受影響。

### PostgreSQL 16 與 HTTPS 完整驗收

以下 PowerShell 指令只使用獨立 `mahjong-validation` Compose 專案、測試資料庫與 loopback 44333，請先確認該埠及 `172.30.252.0/28` 未被占用。

```powershell
docker build -t mahjong:optimization-check .
node scripts/start-validation.mjs
$env:NODE_EXTRA_CA_CERTS = "$PWD/.performance/validation-root.crt"
node scripts/verify-proxy.mjs
Start-Sleep -Seconds 65 # 等待測試房間回收及前一輪限流到期
$env:LOAD_URL = 'https://localhost:44333'
$env:LOAD_ALLOW_ORIGIN = 'https://localhost:44333'
$env:LOAD_ISOLATED = '1'
$env:LOAD_ADMIN_PASSWORD = 'local-validation-only'
$env:LOAD_DURATION_MS = '1800000'
$env:LOAD_REPORT = 'docs/load-postgres-tls.json'
node scripts/load-test.mjs
docker compose -f deploy/docker-compose.validation.yml down --volumes
```

最後一行只清除該測試專案及其測試資料 volume；先保存報告。不要在壓測執行中重建／重啟此 stack。Caddy 每次重建會換測試 CA，`start-validation.mjs` 會重新匯出公開根憑證；不使用停用 TLS 驗證的方式。測試密碼只限此隔離設定。

外部負載模式必須明確指定隔離旗標、完全相符的 Origin 及管理認證，並拒絕已有房間／連線的服務。發現事件遺失、非預期斷線或過多錯誤時提早中止；短時間 smoke 不算 30 分鐘容量通過。容器限額由 validation Compose 設定，不能將高規格本機硬體的結果換算為正式 VM 容量。

經 WAN／SSH tunnel 測試時，不要沿用本機加速回收的 5 秒 TTL：建立訪客至 Socket 認證之間的延遲可能使其過期。隔離遠端測試可用 60 秒閒置期限，並設定 `LOAD_CLEANUP_WAIT_MS=100000` 等候期限加上清理排程；允許範圍為 1000–180000 ms。HTTP 請求與握手各有 10 秒期限，建桌／連線階段失敗也會寫入失敗報告。調整測試 TTL 不改變正式環境的 24 小時訪客與 30 分鐘房間政策。

WebKit 可用 `npx playwright install webkit` 安裝後，在 PowerShell 設定 `$env:PLAYWRIGHT_BROWSER='webkit'` 再執行 `npm run test:e2e`。未設定時 Windows 使用 Edge。`accessibility.spec.ts` 使用 axe 檢查主要流程的 WCAG A／AA 自動規則，仍需實體裝置與螢幕閱讀器人工測試；WebKit 自動化不等於實際 iOS Safari 驗收。

### 備份、還原與事件保留

Linux 主機從 checkout 執行 `bash scripts/backup-postgres.sh`，可設定 `MAHJONG_ENV_FILE`、`COMPOSE_FILE`、`BACKUP_DIR`。腳本產生權限受限的 custom-format `pg_dump`，先寫 `.partial`、驗證 archive 清單，再改名並附 SHA-256。請另將備份加密保存於主機外；目前沒有自動排程或雲端備份。

還原演練應建立全新的空資料庫，以 `pg_restore --exit-on-error --no-owner --no-acl` 還原，再比對事件筆數與排序內容摘要；成功後才安排正式資料切換。`scripts/verify-backup.mjs` 已在標記為測試用途的 PostgreSQL 16 容器實作此流程，拒絕覆蓋既有還原資料庫。此腳本不可改指正式資料庫。

事件清理預設只預覽。例如在正式 Compose 相同環境執行：

```sh
docker compose --env-file .env -f docker-compose.oracle.yml run --rm --no-deps mahjong node scripts/event-retention.mjs --days 30
```

只有保留政策經營運決定、近期備份已完成還原演練後，才加入 `--apply --confirm-database <實際資料庫名> --backup /backups/<備份>.dump`，並以唯讀 volume 掛入備份目錄。程式要求備份 24 小時內、SHA-256 相符；每批最多 500 筆、每次預設最多 10000 筆，`admin.*` 稽核保留。校驗碼只能確認檔案完整性，不能取代還原演練。`--max-rows` 可降低每次上限。大型資料庫查詢超時時先停止清理並評估索引／離峰維護，勿直接提高所有 timeout。

### 發布與監控

發布 workflow 在推送前掃描候選映像，High／Critical 使工作失敗；保留 SBOM 與最大層級來源證明。部署 workflow 的 `image_tag` 留空時，自動選取同 repository、所選分支最新成功發布工作的 `sha-<40 字元 commit>`；手動指定也必須對應同分支成功發布工作。選定 tag 與來源工作連結顯示於摘要，找不到版本時在 SSH 前停止。查詢使用 `actions: read`，不需新增 secret。成功工作的查詢上限為最近 1,000 筆；找不到更早版本時需重新發布。

VM checkout 必須乾淨，選定 commit 必須仍在分支歷史中，並以 detached HEAD 切到與映像相同的 commit；因此分支前進但新版本尚未成功發布時，仍可部署上一個成功版本。同時只執行一個正式部署，拒絕覆寫非 Git 目錄。Compose 設定透過容器內 `check-deployment-config.mjs` 驗證密碼、HTTPS、明確代理 IP、資料庫隔離及容器限制，不印出解析後的憑證。

更新前保存舊映像完整引用、備份與環境設定，在維護窗口通知玩家房間會失效。啟動採 `--wait --wait-timeout 90`，另檢查 `/health` 與 `/ready`；失敗時停止流量切換，使用保存的上一版映像與相符 checkout 回復，保留資料 volume。不要用 `down --volumes` 或清除舊映像來回滾正式服務。本次尚未執行 GitHub workflow 或遠端部署。

監控至少包含 readiness 非 200、事件遺失增量、持續 pending queue、RSS 接近容器上限、磁碟剩餘量、備份年齡及容器重啟次數。事件迴圈 p95 是程序啟動至今的累積 histogram，需搭配時間窗監控，不能當作每分鐘獨立數值。管理 API 需要認證；不要將其憑證放入公開監控網址。正式告警通道與排程仍待營運環境設定。
