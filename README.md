# Taiwan Mahjong Online MVP

React + Fastify + Socket.IO 的線上麻將 MVP，使用 npm workspaces 管理前端、後端與共用套件。

## Structure

- `apps/web`: React + Vite client
- `apps/server`: Fastify + Socket.IO server
- `packages/game-core`: Mahjong rules and game state engine
- `packages/shared`: Shared TypeScript types and constants

## Local development

```bash
npm install
npm run dev
```

Web: http://localhost:5173

API / Socket server: http://localhost:4000

## Checks

```bash
npm run typecheck
npm run test
npm run build
```

瀏覽器驗收：`npm run test:e2e`。20 桌／100 連線持續測試：`npm run test:load`（預設 30 分鐘）。

- [優化操作文件](docs/OPTIMIZATION_OPERATIONS.md)
- [優化驗收紀錄](docs/OPTIMIZATION_ACCEPTANCE.md)
- [部署前剩餘事項](REMAINING_WORK.md)

測試截圖、負載／掃描 JSON 與暫存產出只保留本機，不上傳 GitHub；提交測試程式及 Markdown 摘要即可。

## Production deployment

This repo can build one Docker image that serves both the Vite frontend and the Fastify / Socket.IO backend.

- Docker image workflow: `.github/workflows/publish-image.yml`
- Oracle VM deploy workflow: `.github/workflows/deploy-oracle.yml`
- Oracle + Cloudflare guide: `docs/ORACLE_CLOUD_DEPLOYMENT.md`

Default GHCR image:

```txt
ghcr.io/5gswatergod/mahjong
```
