# Reze personal bot (Cloudflare Worker)

Private Telegram bot + Workers AI + D1 + R2. The web UI (Vite + Preact, `web/`) is built to `dist/` and served by the
same Worker as static assets; the Worker also serves the JSON API, the Telegram webhook and a per-minute cron
(todo reminders, unfinished Telegram messages, monthly fixed expenses).

## Reze pet motion

The five GLBs in `web/public/models` include a custom Idle clip and three retargeted captures.
The data used in this project was obtained from [the CMU Graphics Lab Motion Capture Database](https://mocap.cs.cmu.edu/).
The database was created with funding from NSF EIA-0196217. See [usage terms](https://mocap.cs.cmu.edu/faqs.php).

| Clip | CMU trial | Source frames (zero-based, inclusive) |
| --- | --- | --- |
| Walk | 07_01 | 63–195 |
| Wave | 141_16 | 0–228 |
| Jump | 83_42 | 228–456 |

Run `node scripts/retarget.mjs` to regenerate the 40 Hz quaternion data from CMU, or pass a directory with the original ASF and AMC files.
Run `node scripts/reze-model.mts` with Node 22.24+ to rebuild the models from the checked-in data.
Set `GLTFPACK` to the path to gltfpack 1.3's cli.js to compress the web assets.
After changing a model, run `node scripts/reze-thumbs.mjs` and open the printed URL to refresh the wardrobe thumbnails.
The viewer adds cel shading, garment deformation, ledge placement, gaze and procedural sleep poses.

## Layout
`web/` Vite+Preact UI · `src/` Worker (`index.ts` routing, `bot.ts` updates, `commands.ts` /note /todo /checknote /checktodo,
`inbox.ts` retry of unfinished messages, `reminders.ts` cron, `ai/` per-task models (`understand.ts` message → actions, `perform.ts` writes them,
`receipt.ts` images), `api/` HTTP API) · `schema.sql` idempotent D1 schema.

## Setup modes
Config is read from env first, then the D1 `settings` table. On first visit the web page asks for a mode:
**IT** (secrets via wrangler, page only verifies) or **non-IT** (5-step wizard stores token/webhook/owner in D1).
Build and deploy with `pnpm run deploy` (= `pnpm build:web && wrangler deploy`). Dev: `pnpm build:web && pnpm dev`, or `pnpm dev:web` (Vite, proxies `/api` to wrangler).

Step-by-step setup guide (Vietnamese): **[GUIDE.md](GUIDE.md)**. Live status (bot, owner id,
webhook, last error) is on the admin page under **Cài đặt → Kết nối Telegram**.

## Access (Owner-only)
- Strictly a single-user personal assistant bot: only the owner (`OWNER_CHAT_ID`) in a private chat is processed.
- Anyone else (stranger IDs, `/start`, `/connect`, groups, channels) is silently ignored without storing messages, downloading files, or calling Workers AI.
- If `OWNER_CHAT_ID` is unset, every message is ignored.

## Setup
```
pnpm install
pnpm wrangler d1 create reze-bot            # paste database_id into wrangler.toml
pnpm wrangler r2 bucket create reze-bot-files
pnpm db:remote
pnpm wrangler secret put BOT_TOKEN           # from @BotFather
pnpm wrangler secret put OWNER_CHAT_ID       # your personal chat id (message @userinfobot)
pnpm wrangler secret put ADMIN_TOKEN         # any long random string; also used in the app + web page
pnpm wrangler secret put WEBHOOK_SECRET      # random [A-Za-z0-9_-] string
pnpm run deploy
```
Register the webhook (replace values):
```
curl "https://api.telegram.org/bot<BOT_TOKEN>/setWebhook" -d "url=https://reze.likecactus.com/tg/<WEBHOOK_SECRET>" -d "secret_token=<WEBHOOK_SECRET>"
```
Open `https://reze.likecactus.com/` and enter `ADMIN_TOKEN`.

### Switch to another bot
`pnpm bot:connect` (Windows PowerShell) asks for the new BotFather token (hidden input), checks it,
uploads `BOT_TOKEN` + a fresh `WEBHOOK_SECRET` and registers the webhook on the main domain.
No redeploy needed. Delete the old bot afterwards with `/deletebot` in @BotFather.

Main domain: **reze.likecactus.com**, attached as a Worker custom domain by the `routes` entry in
`wrangler.toml` (the `likecactus.com` zone must be in the same Cloudflare account). The
`reze-bot.<account>.workers.dev` address is disabled while a route is set; add `workers_dev = true`
to `wrangler.toml` to keep it.

## Local dev
Create `.dev.vars` with the four secrets, then `pnpm db:local && pnpm dev`.

## Tests
`pnpm test` runs `tests/*.test.ts` (message understanding in `manage`, wallets and debt in `ledger`, reminders and API checks in `reliability`,
retries, web chat and login in `delivery`, budgets, fixed expenses and file cleanup in `upkeep`) against an in-memory SQLite with the real schema.
Needs Node 22.13+. When the bot misreads a message, add that message there first.

## Upgrading
The D1 schema lives in `migrations/` (`schema.sql` is a readable copy of all of them).
After pulling, run `pnpm db:remote` (`wrangler d1 migrations apply --remote`), then `pnpm run deploy`. Schema changes go in a
new `migrations/000N_*.sql` file (e.g. `ALTER TABLE ... ADD COLUMN`); never edit a migration that was already applied.

### Vector search filters
Searches filter by `kind` and `ref`, which Vectorize only honours when an index exists for them. Once per account:
```
pnpm exec wrangler vectorize create-metadata-index reze-rag --property-name=kind --type=string
pnpm exec wrangler vectorize create-metadata-index reze-rag --property-name=ref --type=string
```
Vectors stored before that are not covered: re-index them afterwards (`POST /api/rag/reindex`).

## API (`Authorization: Bearer ADMIN_TOKEN` header only - no `?token=`)
All endpoints are strictly scoped to `OWNER_CHAT_ID`:
- `POST /api/auth/password {password}` (public) → `{token}`: a 30-day web session; 10 wrong tries block an address for 15 minutes
- `GET /api/messages?after=` (`after=latest` returns just `last_id`), `GET /api/messages?before=<id|latest>` (newest page first, `more`), `POST /api/messages {text,file_id?}` (direct chat with AI), `DELETE /api/messages`
- `POST /api/files` (raw body, `X-Filename` URL-encoded), `GET /api/files`, `GET /api/files/:id?inline=1`, `DELETE /api/files/:id`
- `GET|PUT /api/settings` (per-task models, personalization, RAG), `GET /api/status`
- `GET|POST /api/notes`, `GET|PUT|DELETE /api/notes/:id`; `GET|POST /api/todos`, `GET|PUT|DELETE /api/todos/:id`; `POST|DELETE /api/{notes|todos}/:id/files`
- `GET /api/sync?since=<ms>` and `POST /api/sync {notes:[…], todos:[…]}` - desktop-app sync. All timestamps are epoch **ms**.
  Pull returns every row with `mod_ms > since` (tombstones included, `deleted:true`) plus `next_since`/`more`; push upserts by
  `id` or `client_id` (idempotent), applies an item only if its `updated_ms` is not older than the row's (newest edit wins) and
  answers one `{client_id, id, applied}` per item. Deletes are soft (tombstones purged after 30 days).
- `/api/life/*`: `dashboard`, `expenses`, `transfers`, `wallets`, `pay-debt`, `budget`, `recurring`, `export`; `POST /api/life/{expenses|transfers}/:id/restore` undoes a delete
- `GET /api/setup/state` (public), `POST /api/setup/{admin,token,webhook,finish}`, `GET /api/setup/check`
