# Адреса сервера

Все маршруты api. Сайт ходит в `/api/*`, поэтому эти адреса заморожены: те же пути, параметры, cookie и форма ответов,
пока сайт не переедет на `/v1`. Новое — только в `/v1` с описанием в [`openapi.yaml`](../openapi.yaml).

Список сверяет с настоящим сервером `test/routes.test.js`. Добавил маршрут — допиши его сюда
(или `UPDATE_ROUTES=1 npm test` пересоберёт список). Убрал или переименовал — тест упадёт: сначала договорись с `web`.

## /api: остальное

- `GET /api/accessories/mechanics`
- `GET /api/bank`
- `GET /api/bazaar`
- `GET /api/bits`
- `GET /api/calendar`
- `GET /api/collectibles/marks`
- `GET /api/collections`
- `GET /api/compare`
- `GET /api/coop`
- `GET /api/crafts`
- `GET /api/crops`
- `GET /api/essence`
- `GET /api/flips`
- `GET /api/guides`
- `GET /api/guides/:id`
- `GET /api/head/:who`
- `GET /api/hero-bg`
- `GET /api/history`
- `GET /api/icon/:id`
- `GET /api/img/:id`
- `GET /api/inventory`
- `GET /api/maxwell`
- `GET /api/me`
- `GET /api/minions`
- `GET /api/museum`
- `GET /api/museum/item/:id`
- `GET /api/my-auctions`
- `GET /api/my-items`
- `GET /api/news`
- `GET /api/news/latest`
- `GET /api/part/:name`
- `GET /api/route`
- `GET /api/plan-view`
- `GET /api/plan-view/branch/:id`
- `GET /api/player-skin/:uuid`
- `GET /api/players/stats`
- `GET /api/quotes`
- `GET /api/refs/data`
- `GET /api/refs/lexicon`
- `GET /api/rift/marks`
- `GET /api/sacks`
- `GET /api/search`
- `GET /api/sell`
- `GET /api/skin/:hash`
- `GET /api/state`
- `GET /api/status`
- `GET /api/stream`
- `GET /api/texture/:name`
- `GET /api/version`
- `POST /api/collectibles/marks`
- `POST /api/feedback`
- `POST /api/hero-bg`
- `POST /api/icons`
- `POST /api/refresh`
- `POST /api/rift/marks`
- `POST /api/t`

## /api/admin

- `DELETE /api/admin/ai-key`
- `GET /api/admin/ai-key`
- `GET /api/admin/catalog`
- `GET /api/admin/catalog/disputes`
- `GET /api/admin/catalog/disputes/:key`
- `GET /api/admin/catalog/find`
- `GET /api/admin/catalog/health`
- `GET /api/admin/catalog/health/:metric`
- `GET /api/admin/catalog/impact`
- `GET /api/admin/catalog/review/:key`
- `GET /api/admin/discord`
- `GET /api/admin/feedback`
- `GET /api/admin/feedback/:id/shot`
- `GET /api/admin/hypixel-key`
- `GET /api/admin/hypixel-news`
- `GET /api/admin/hypixel-news/queue`
- `GET /api/admin/hypixel-poll`
- `GET /api/admin/leaderboard/removed`
- `GET /api/admin/mail/check`
- `GET /api/admin/monitor`
- `GET /api/admin/monitor/day/:day`
- `GET /api/admin/facts`
- `GET /api/admin/facts/node/:id`
- `GET /api/admin/facts/search`
- `GET /api/admin/plan-graph`
- `GET /api/admin/plan-graph/history`
- `GET /api/admin/status`
- `GET /api/admin/surveys`
- `POST /api/admin/ai-key/check`
- `POST /api/admin/catalog/disputes/:key`
- `POST /api/admin/catalog/guard/accept` Параметр `?hash=` — отпечаток увиденной сборки.
- `POST /api/admin/catalog/impact/run`
- `POST /api/admin/catalog/rebuild`
- `POST /api/admin/catalog/review/:key/:act`
- `POST /api/admin/discord/feature/:id/channel`
- `POST /api/admin/discord/feature/:id/roles`
- `POST /api/admin/discord/test`
- `POST /api/admin/feedback-test`
- `POST /api/admin/feedback/:id/delete`
- `POST /api/admin/feedback/:id/resend`
- `POST /api/admin/feedback/:id/status`
- `POST /api/admin/hypixel-news/:id/draft`
- `POST /api/admin/hypixel-news/:id/publish`
- `POST /api/admin/hypixel-news/:id/review/:rid/:act`
- `POST /api/admin/hypixel-news/:id/skip`
- `POST /api/admin/hypixel-news/:id/submit`
- `POST /api/admin/hypixel-news/:id/unpublish`
- `POST /api/admin/hypixel-news/check`
- `POST /api/admin/monitor/resolve`
- `POST /api/admin/monitor/test-discord`
- `POST /api/admin/monitor/test-mail`
- `POST /api/admin/facts/rollback`
- `POST /api/admin/plan-graph/check`
- `POST /api/admin/plan-graph/preview`
- `POST /api/admin/plan-graph/rollback`
- `POST /api/admin/plan-graph/states`
- `PUT /api/admin/ai-key`
- `PUT /api/admin/discord/feature/:id`
- `PUT /api/admin/discord/guild`
- `PUT /api/admin/hypixel-key`
- `PUT /api/admin/hypixel-news/:id`
- `PUT /api/admin/hypixel-poll`
- `PUT /api/admin/facts`
- `PUT /api/admin/plan-graph`
- `PUT /api/admin/hypixel-news/ai`
- `PUT /api/admin/surveys`

## /api/docs

- `GET /api/docs`
- `GET /api/docs/:file`
- `GET /api/docs/init.js`
- `GET /api/docs/openapi.yaml`

## /api/greenhouse

- `GET /api/greenhouse`
- `GET /api/greenhouse/list`
- `GET /api/greenhouse/profit`
- `POST /api/greenhouse/check`
- `POST /api/greenhouse/plan`
- `POST /api/greenhouse/stages`
- `POST /api/greenhouse/state`

## /api/item

- `GET /api/item/:id`
- `GET /api/item/:id/obtain`
- `GET /api/item/:id/upgrades`

## /api/leaderboard

- `GET /api/leaderboard`
- `POST /api/leaderboard/remove`
- `POST /api/leaderboard/restore`

## /api/live

- `GET /api/live/state`
- `POST /api/live/ask`
- `POST /api/live/chat/clear`
- `POST /api/live/goal/clear`
- `POST /api/live/refresh`
- `POST /api/live/settings`

## /api/market

- `GET /api/market/ah`
- `GET /api/market/ah-help`
- `GET /api/market/candles/:id`
- `GET /api/market/charts`
- `GET /api/market/crops`
- `GET /api/market/flips/bazaar`
- `GET /api/market/flips/craft`
- `GET /api/market/flips/forge`
- `GET /api/market/flips/npc`
- `GET /api/market/flips/snipes`
- `GET /api/market/help`
- `GET /api/market/item/:id`
- `GET /api/market/loadout/:id`
- `GET /api/market/money`
- `GET /api/market/movers`
- `GET /api/market/sessions`
- `GET /api/market/settings`
- `GET /api/market/status`
- `GET /api/market/trend/:id`
- `POST /api/market/sessions`
- `POST /api/market/settings`

## /api/packs

- `GET /api/packs`
- `GET /api/packs/probe/:id`
- `POST /api/packs/reload`

## /api/progress-survey

- `GET /api/progress-survey`
- `GET /api/progress-survey/results.csv`
- `GET /api/progress-survey/results.json`
- `GET /api/progress-survey/stats`
- `POST /api/progress-survey/submit`

## /api/roadmap

- `GET /api/roadmap/cart`
- `GET /api/roadmap/hidden`
- `POST /api/roadmap/cart`
- `POST /api/roadmap/hidden`

## /api/survey

- `GET /api/survey`
- `GET /api/survey/results`
- `GET /api/survey/results.csv`
- `POST /api/survey/answer`

## /v1

- `GET /v1/account/discord/callback`
- `GET /v1/account/discord/settings`
- `GET /v1/account/discord/start`
- `GET /v1/account/discord/verify`
- `GET /v1/account/preferences`
- `GET /v1/auctions`
- `GET /v1/bazaar`
- `GET /v1/calendar`
- `GET /v1/catalog`
- `GET /v1/catalog/items/:id`
- `GET /v1/compare`
- `GET /v1/election`
- `GET /v1/flips/:kind`
- `GET /v1/greenhouse`
- `GET /v1/guides`
- `GET /v1/guides/:id`
- `GET /v1/items/:id`
- `GET /v1/items/:id/image`
- `GET /v1/items/:id/obtain`
- `GET /v1/leaderboard`
- `GET /v1/market/candles/:id`
- `GET /v1/market/crops`
- `GET /v1/market/movers`
- `GET /v1/market/trend/:id`
- `GET /v1/mining-events`
- `GET /v1/news`
- `GET /v1/players/:name/profiles`
- `GET /v1/players/:name/profiles/:profile/accessories`
- `GET /v1/players/:name/profiles/:profile/accessories/mechanics`
- `GET /v1/players/:name/profiles/:profile/accessories/missing`
- `GET /v1/players/:name/profiles/:profile/auctions`
- `GET /v1/players/:name/profiles/:profile/bank`
- `GET /v1/players/:name/profiles/:profile/bits`
- `GET /v1/players/:name/profiles/:profile/collections`
- `GET /v1/players/:name/profiles/:profile/essence`
- `GET /v1/players/:name/profiles/:profile/gear`
- `GET /v1/players/:name/profiles/:profile/guides`
- `GET /v1/players/:name/profiles/:profile/guides/:id`
- `GET /v1/players/:name/profiles/:profile/history`
- `GET /v1/players/:name/profiles/:profile/items/:id/upgrades`
- `GET /v1/players/:name/profiles/:profile/map`
- `GET /v1/players/:name/profiles/:profile/maxwell`
- `GET /v1/players/:name/profiles/:profile/minions`
- `GET /v1/players/:name/profiles/:profile/money`
- `GET /v1/players/:name/profiles/:profile/money/:method/loadout`
- `GET /v1/players/:name/profiles/:profile/museum`
- `GET /v1/players/:name/profiles/:profile/my-items`
- `GET /v1/players/:name/profiles/:profile/networth`
- `GET /v1/players/:name/profiles/:profile/pets`
- `GET /v1/players/:name/profiles/:profile/plan`
- `GET /v1/players/:name/profiles/:profile/route`
- `GET /v1/players/:name/profiles/:profile/progress`
- `GET /v1/players/:name/profiles/:profile/sacks`
- `GET /v1/players/:name/profiles/:profile/summary`
- `GET /v1/quotes`
- `GET /v1/refs/lexicon`
- `GET /v1/search`
- `GET /v1/status`
- `GET /v1/version`
- `GET /v1/wiki`
- `GET /v1/wiki/islands`
- `GET /v1/wiki/islands/:id`
- `GET /v1/wiki/items/:id`
- `GET /v1/wiki/items/:id/upgrades`
- `GET /v1/wiki/maps/:id`
- `GET /v1/wiki/maps/:id/route`
- `GET /v1/wiki/mobs`
- `GET /v1/wiki/mobs/:id`
- `GET /v1/wiki/npcs`
- `GET /v1/wiki/npcs/:id`
- `GET /v1/wiki/path-units/:id`
- `GET /v1/wiki/sections/:id`
- `POST /v1/account/discord/verify`
- `PUT /v1/account/discord/settings`
- `PUT /v1/account/preferences`

## Вход и аккаунт

- `GET /account`
- `GET /account-fonts/:file`
- `GET /login`
- `GET /logout`
- `POST /account/api-keys`
- `POST /account/api-keys/limit`
- `POST /account/api-keys/pause`
- `POST /account/api-keys/players`
- `POST /account/api-keys/revoke`
- `POST /account/claude/revoke`
- `POST /account/logout-all`
- `POST /account/password`
- `POST /account/players/roles`
- `POST /account/roles`
- `POST /account/roles/delete`
- `POST /account/roles/update`
- `POST /account/users`
- `POST /account/users/delete`
- `POST /account/users/reset`
- `POST /account/users/update`
- `POST /login`
- `POST /logout`

## Страницы и файлы

- `DELETE /mcp`
- `GET /`
- `GET /.well-known/oauth-authorization-server`
- `GET /.well-known/oauth-authorization-server/mcp`
- `GET /.well-known/oauth-protected-resource`
- `GET /.well-known/oauth-protected-resource/mcp`
- `GET /<INDEXNOW_KEY>.txt`
- `GET /^\/(?!api).*/`
- `GET /^\/en$/`
- `GET /^\/google([0-9a-f]{8,32})\.html$/`
- `GET /^\/sitemap-([a-z]+)\.xml$/`
- `GET /^\/yandex_([0-9a-f]{8,32})\.html$/`
- `GET /api-terms`
- `GET /consent`
- `GET /discord`
- `GET /discord/callback`
- `GET /discord/logo.png`
- `GET /discord/start`
- `GET /en/api-terms`
- `GET /en/consent`
- `GET /en/discord`
- `GET /en/guides/accessories`
- `GET /en/legal`
- `GET /en/llms-full.txt`
- `GET /en/llms.txt`
- `GET /en/privacy`
- `GET /en/terms`
- `GET /favicon.svg`
- `GET /guides/accessories`
- `GET /healthz`
- `GET /index.html`
- `GET /legal`
- `GET /llms-full.txt`
- `GET /llms.txt`
- `GET /mcp`
- `GET /oauth/authorize`
- `GET /og-en.png`
- `GET /og.png`
- `GET /privacy`
- `GET /robots.txt`
- `GET /sitemap.xml`
- `GET /terms`
- `POST /discord/interactions`
- `POST /mcp`
- `POST /oauth/authorize`
- `POST /oauth/register`
- `POST /oauth/revoke`
- `POST /oauth/token`
