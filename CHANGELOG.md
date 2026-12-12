# Changelog

## Unreleased

- RU: правки фактов справочника владельцем (`src/catalog-facts.js`, `/api/admin/facts*`, только владелец): слой в `data/facts-overlay.json` поверх рёбер справочника с причиной, источником и датой сверки; ложится на справочник сразу, пересборка идёт фоном. Нужен core 0.5.50.
- EN: owner-only fact edits over the catalog graph (`/api/admin/facts*`): overlay stored in `data/facts-overlay.json`, each edit has a reason, source and check date; applied immediately, full rebuild runs in the background. Needs core 0.5.50.
- RU: редактор нод «Что делать» (`src/plan-graph.js`, `/api/admin/plan-graph*`, только владелец): слой правок владельца в `data/plan-overlay.json` поверх графа справочника (ноды — id справочника, правятся связи «открывает» и описание нод), проверка до сохранения, история и откат, ✓/✕ нод на профиле, предпросмотр маршрута. При каждой пересборке справочника api вызывает `setCatalog` в core. Нужен core с `goalTree({overlay})` (после слияния графа справочника).
- EN: "What to do" node editor API (owner only): owner overlay stored in `data/plan-overlay.json`, validation, history and rollback, per-profile node states, route preview.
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
