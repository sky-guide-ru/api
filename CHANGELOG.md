# Changelog

## Unreleased

- RU: Коннектор Claude `/mcp` (docs/mcp.md): MCP-сервер только на чтение, вход OAuth (DCR + PKCE) для любого аккаунта сайта, 10 инструментов (справочник через `core/catalog/fact.js`, остальное — через `/v1`), профили игроков — владельцу и праву `claude.players`, «Подключения Claude» на `/account`. Ключи API: журнал последних запросов и смена лимита на `/account`. Pin core v0.5.50.
- EN: Claude connector `/mcp` (docs/mcp.md): read-only MCP server, OAuth (DCR + PKCE) for any site account, 10 tools (catalog via `core/catalog/fact.js`, the rest via `/v1`), player profiles for the owner and the `claude.players` permission, "Claude connections" on `/account`. API keys: request log and limit change on `/account`. Pin core v0.5.50.

- RU: `/account`: «Аккаунты сайта» (пароль) и «Игроки через Discord» — отдельные блоки. Discord-вход с тем же ником, что у аккаунта сайта, показывается внутри его карточки, а не отдельной строкой (данные не меняются). У игроков из Discord видно имя Discord, первый и последний вход (`firstAt`/`lastAt` в `public-accounts.json`) и подтверждение на сервере Discord.
- EN: `/account` splits password accounts from Discord sign-ins; a Discord sign-in with the same nick as a site account sits inside that account's card. Discord players show their Discord name, first/last sign-in and Discord-server verification.

- RU: Роли доступа на `/account`: готовые «Друг», «Просмотр сервера», «Редактор графа» и свои (название, цвет, права). Роли получают друзья с паролем и игроки из Discord; `auth.requirePlanEditor` и поле `planEditor` в `/api/me` для редактора нод. Страница `/account` в стиле сайта.
- EN: Access roles on `/account`: built-in Friend, Server view and Graph editor roles plus custom ones (name, colour, permissions), for password friends and Discord players; `auth.requirePlanEditor` and `planEditor` in `/api/me`. Restyled `/account`.

- RU: «Новости Hypixel» (`src/hypixel-news.js`): раз в 3 часа сервер ищет новые посты о SkyBlock на вики, пишет черновик пересказа через Claude и хранит его в `data/hypixel-news.json`. Владелец правит и публикует на странице «Новости Hypixel» (`/api/admin/hypixel-news*`); опубликованное отдаёт `/api/news` в поле `hypixel` на языке запроса.
- EN: "Hypixel news": the server finds new SkyBlock posts, drafts a summary and serves the ones the owner published via `/api/news` (`hypixel` field).

- RU: core v0.2.126 — улучшения бура в Mining и индивидуальные отметки для всех 289 Fairy Souls, включая 18 душ без постоянных координат.
- EN: core v0.2.126 — drill upgrades in Mining and individual marks for all 289 Fairy Souls, including 18 souls without fixed coordinates.

- Pin core v0.2.120; Discord accounts share the guest profile-browsing quota and cannot receive owner advisor events over SSE.

- Browser Discord sign-in uses identify, verified UUID bindings and sessions without storing OAuth tokens; owner-page OAuth settings and revisioned per-UUID/profile preference sync.

- English SEO pages keep navigation, guide links, structured-data URLs and `inLanguage` in English. Canonical and reciprocal RU/EN hreflang links remain consistent with the sitemap.
- Pin core v0.2.119 with the optional Coflnet history/icon fix.
