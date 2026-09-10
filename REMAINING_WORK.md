# 雀局：部署前剩餘事項

更新：2026-09-09。本機驗收見 `docs/OPTIMIZATION_ACCEPTANCE.md`，操作方式見 `docs/OPTIMIZATION_OPERATIONS.md`。本機完成後，使用者已授權原主機維護驗收；隔離測試已執行，正式應用版本未更新，未發布 GitHub。遠端 30 分鐘容量仍需取得完整通過報告。

## 已完成的本機剩餘工作

- PostgreSQL 16＋Caddy TLS：20 桌／100 連線／30 個最高難度 AI 持續 30 分鐘；100,754 次動作，p95 102.54 ms、事件迴圈 p95 59.51 ms。錯誤、逾時、斷線、隱藏資訊檢查異常、遺失事件與回收後資源數量皆為 0。
- 真實 PostgreSQL 16 故障恢復、備份還原與內容比對；事件保留預覽、資料庫確認、有界清理及保留管理稽核。
- 明確代理信任、TLS／Secure Cookie／CSRF／HSTS、快取／SEO、100 連線同步恢復及轉送 IP 防偽造測試。
- 修正活躍觀戰短 TTL 誤過期、WebKit 對話框焦點、ARIA 標籤、手機手牌鍵盤捲動與後台對比。
- 一致的 Node 22／Alpine 建置與執行環境；最終映像 Trivy 掃描 0 High／Critical，取代先前 Debian 的 50 High／3 Critical 結果。發布 workflow 已加入掃描檢查並保留 SBOM／來源證明。
- 部署前設定檢查、不可變版本要求、健康與 readiness、非 root／唯讀執行及維護關機；備份、保留、監控與回滾文件。

## P0：需要正式環境才能完成

實際紀錄見 [遠端驗收執行單](docs/REMOTE_ACCEPTANCE.md)。使用者授權維護後已進行隔離測試；建桌階段因主機 swap 增量保護中止，未取得完整 30 分鐘通過結果。原服務已恢復，原映像與資料掛載一致，公開 HTTPS 200。下一輪需先處理測試主機可用資源、背景 swap 成長及穩定負載來源，不能將保護中止當作 OOM 或容量已獲證明。

| 項目 | 外部前提與完成標準 |
| --- | --- |
| 目標主機容量 | 修正測試環境資源與負載來源後，使用獨立目錄與測試資料重跑 30 分鐘，記錄實際硬體、CPU／RAM／swap／磁碟與容器限額；p95 動作 ≤500 ms、事件迴圈 ≤100 ms，沒有遺失、異常斷線或殘留資源。本機結果不能推算 VM 容量。 |
| 真實 TLS／Cloudflare 路徑 | 實際網域與代理設定；核對上游 CIDR、origin ingress、WEB_ORIGIN、Cookie、WebSocket Origin、限流共用配額、快取／noindex 及大批重連。不得套用本機測試密碼。 |
| 發布及回滾 | 維護窗口、前後端同版、不可變映像及相符 checkout；重新掃描最新漏洞資料，GitHub workflow 實跑，確認 health／readiness 和上一版回滾。現有房間不跨重啟保留。 |
| 營運資料與告警 | 決定事件／稽核保留週期、備份目的地及加密權限，設定異地主機備份與定期還原演練；接上 readiness、遺失事件、佇列、RSS、磁碟、備份年齡及重啟告警。工具已完成，目前沒有自動刪除或排程。 |

## 後續體驗驗證

- Edge／WebKit 無頭瀏覽器、四種尺寸、鍵盤與 axe 主要流程已驗證。仍需實體 iPhone／Android、實際 Safari、螢幕閱讀器及高延遲行動網路；WebKit 測試不等同 iOS Safari 認證，axe 不涵蓋所有無障礙問題。
- 新增 700 ms Socket 往返延遲的手機尺寸測試，驗證待回覆鎖定與單次出牌；這是本機封包延遲模擬，實際行動網路抖動、頻寬限制與封包遺失仍需裝置測試。
- React 渲染比較為同瀏覽器開發 StrictMode 計數；正式 CPU trace、使用者 Web Vitals、CDN 傳輸量與長期資料成長需部署後取樣。

## 不在本輪範圍

跨伺服器重啟續局、會員系統、多節點部署，以及台麻／日麻計分規則修改。沒有新增牌局復原資料表。

## GitHub 排除範圍

環境密碼、私鑰、資料庫與備份、Docker tar、CPU profile、Playwright trace／HTML／截圖、壓測與掃描 JSON 都保留本機並被忽略。原始碼、測試、部署範例與 Markdown 摘要可以提交。`git ls-files -ci --exclude-standard` 已確認沒有輸出；既有追蹤檔需另外處理，單改 `.gitignore` 不會移除 Git 歷史。
