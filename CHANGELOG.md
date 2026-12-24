# Changelog

## Unreleased

- RU: подробности подвисаний (по списку, одобренному владельцем 24.12.2026): вкладка раздела (`guides/hunting`, `roadmap/steps`; гайды — только настоящие id), что было перед подвисанием (открытие, переход, нажатие, фоновое обновление), длительность (до 0,2 / 0,5 / 1 с / дольше), мощность устройства словом, версия сайта, облегчённый режим; «один посетитель или многие» — по хешу дня в `today-seen.json` (стирается в полночь), в файл дня только итоги. Политика RU и EN дописана (заодно названы уже собираемые страна, язык браузера, utm, браузер и система, час), редакция 24.12.2026. Старый формат `/api/t` принимается как раньше. / EN: jank details (owner-approved list): tab, cause, duration, device power class, site version, lite mode; one-visitor-or-many by the daily hash only; privacy policy RU and EN updated.
- RU: учёт подвисаний — разделы отдельно для телефона и ПК (`jank.mobile.sections`, `jank.desktop.sections` в файле дня и в `summary()`); сводка пишет разделы у каждого устройства, старый общий список дня подписан «ПК и телефон вместе». Новых сведений о посетителях нет. / EN: jank stats keep sections per device (phone vs desktop); the daily digest lists each device's sections, old combined lists are labelled as such. No new visitor data.
- RU: core 0.5.126 — выключенные перки HotM не входят в доход, учтены бонусы вещей с условием. / EN: core 0.5.126 — disabled HotM perks no longer count in income; conditional gear bonuses are included.
- RU: core 0.5.124 — холод Glacite Tunnels в доходе с добычи по Cold Resistance; в профиле `reaperPeppers`. / EN: core 0.5.124 — Glacite Tunnels Cold counts in mining income by Cold Resistance; `reaperPeppers` in the profile.
- RU: core 0.5.123 — доход с Pests, добычи и темп Dungeons по условиям игрока; в профиле `dungeons.recentRuns` (этаж и время недавних заходов, без участников). / EN: core 0.5.123 — Pests, mining and Dungeon pace follow the player's own conditions; `dungeons.recentRuns` in the profile (floor and time of recent runs, no party members).
- RU: core 0.5.120 — доход с урожая по Farming Fortune каждой культуры; в `/api/money` у культур нет `wasFortune` и `wasPerHour`. / EN: core 0.5.120 — harvest income uses each crop's Farming Fortune; crops no longer carry `wasFortune` and `wasPerHour`.
- RU: core 0.5.119 — Diana считается по модели нор, Nucleus отделяет удачу; `dianaBurrows` до 600 (было 400). / EN: core 0.5.119 — Diana uses the burrow model, Nucleus separates luck; `dianaBurrows` up to 600 (was 400).
- RU: core 0.5.118 — Magic Find множит весь дроп с мобов, доход Wolf Slayer считается; у дропа на странице моба `noMf`, в личном слое вики `mf.slayers`. / EN: core 0.5.118 — Magic Find multiplies all mob drops, Wolf Slayer income works; mob page drops have `noMf`, the personal wiki layer has `mf.slayers`.
- RU: core 0.5.115 — новость и перевод о карточке профиля. / EN: core 0.5.115 — news entry about the share card fix.
- RU: core 0.5.114 — новость и перевод о простом графике цен. / EN: core 0.5.114 — news entry and translation for the simpler price chart.
- RU: core 0.5.112 — тир и количество коллекций считаются по всему коопу, в «Как получить» нет «0 из 100» у открытого тира. / EN: core 0.5.112 — collection tiers and amounts count the whole co-op; no “0 of 100” next to an unlocked tier.
- RU: core 0.5.95. Hypixel — только по действию человека (правила Hypixel): убран переключатель автоопроса (`/api/admin/hypixel-poll`, `createAutoPoll`; `data/hypixel-poll.json` больше не читается); `/api/compare` спрашивает Hypixel только с `X-SB-Open` (перечитывание по таймеру — кэш); бот, анкета и коннектор берут профиль как открытие (`playerView` → `open: true`); сырые ответы чужих игроков на диске живут сутки (`expire` у `hypixel-cache`); ИИ-советчик не отправляет чужой профиль сам — только кнопкой ↻. Сторож — `test/hypixel-policy.test.js`. / EN: core 0.5.95. Hypixel is queried only on a person's action: auto-poll switch removed, compare refresh is cache-only, raw profiles of other players kept for 24 h, the AI advisor no longer sends other players' profiles on its own.
- RU: core 0.5.91 — советы по чарам инструментов из справочника: Turbo своей культуры, полный набор и Endcap. / EN: core 0.5.91 — tool enchant advice from the catalog: Turbo for the tool's own crop, full sets and Endcaps.
- RU: core 0.5.90. Снайп аукциона убран (правило Hypixel о нечестном преимуществе): адреса `/api/market/flips/snipes` и `/v1/flips/snipes` удалены, в MCP нет `flips_snipes`. / EN: core 0.5.90. Auction sniping removed (Hypixel unfair-advantage rule): `/api/market/flips/snipes`, `/v1/flips/snipes` and the MCP `flips_snipes` are gone.
- RU: core 0.5.87. Открытого API для сторонних больше нет (правила API Hypixel запрещают отдавать их данные сторонним разработчикам): убраны выдача ключей `/v1` на «Аккаунте» и их расход на «Сервере» (`src/v1/keys.js`), страница Swagger `/api/docs` (`src/v1/docs.js`, зависимость `swagger-ui-dist`), страница условий `/api-terms` и `/en/api-terms`, CORS и заголовки `X-Attribution`/`Link` у `/v1`. `/v1` остаётся только для страниц самого сайта; данные игроков в `/v1` — только внутреннему ключу коннектора владельца. Коннектор `/mcp` — только аккаунт владельца: другим «Коннектор закрыт», вход по `X-API-Key` убран, право роли `claude.players` убрано. `openapi.yaml` — внутреннее описание, на сайте не публикуется. / EN: no public API for third parties anymore: API keys, Swagger `/api/docs`, `/api-terms`, CORS on `/v1` removed; `/mcp` connector is owner-only.
- RU: core 0.5.86 — «Музей» засчитывает сданные сеты: части сетов больше не идут отдельными записями с 0 XP (Hypixel сменил вид данных музея 18.12). / EN: core 0.5.86 — Museum counts donated armor sets again; set pieces are no longer separate 0 XP entries (Hypixel changed museum data format on 18 Dec).
- RU: core 0.5.85 — «Состояние» без случайных скачков: цена вещи с одним завышенным лотом на аукционе срезается до обычной за неделю; не пришедшие страницы аукциона запрашиваются повторно. / EN: core 0.5.85 — networth no longer jumps when only one overpriced auction listing is left; missing auction pages are retried.
- RU: несуществующий адрес сайта (удалённый предмет `/item/…`, опечатка) отвечает кодом 404, сайт при этом открывается как раньше; поисковик больше не записывает такие страницы как «ложную 404». / EN: unknown site URLs now return HTTP 404 (the app still opens), fixing “soft 404” reports.
- RU: разовая чистка канала новостей Discord после сбоя (`src/discord-news-cleanup.js`): через 30 с после запуска удаляет сообщения бота за 15–18.12 с заголовком новости сайта, если это не первая её отправка или новость старше 14.12. Патчноуты и новые новости не трогает. Итог и отметка «уже сделано» — `data/discord-news-cleanup-1218.json`. / EN: one-off cleanup of repeated site news in the Discord channel (15–18 Dec).
- RU: Discord-новости больше не повторяются по кругу: список отправленных новостей сайта не обрезается до 200 (новостей стало 202, самые старые «забывались» и уходили в канал по 5 штук каждые 15 минут). Новости старше 14 дней в канал не уходят никогда, только отмечаются. / EN: Discord news no longer re-posts old site news in a loop (sent-id list was capped at 200 while there are 202 entries); news older than 14 days is never posted.
- RU: тревога «Сайт отвечает медленно» (`monitor/perf.js`) считается по точному p95, а не по корзинам (раньше p95 2,5 с округлялся до «до 3 с» и будил при 0,3% долгих), по времени самого сайта без ожидания модели ИИ, и без первых 3 минут после запуска api. Эти минуты — отдельно: `window.startup` в `/api/status` (запросов, дольше 3 с, самый долгий). Порог прежний: у 5% запросов дольше 3 с, не меньше 300 запросов за 15 минут. / EN: slow-site alert uses the exact p95 (no bucket rounding), excludes AI-model wait and the first 3 minutes after start (reported separately as `window.startup`); threshold unchanged.
- RU: Проверка списка моделей на api.anthropic.com передаёт заголовок `anthropic-version`. Запросы к другим поставщикам остались прежними.
- EN: The model list check now sends `anthropic-version` to api.anthropic.com only.
- RU: «Скорость за сутки»: ожидание ответа модели ИИ — отдельная часть времени `ai` рядом с Mojang, Hypixel, разбором и анализом (`WAIT_KINDS` в `monitor/perf.js`, добавлена в конец — прежние часы на диске читаются). Время `messages.create`/`stream` считает `timedAi` в советчике (`/api/live/ask`), в пересказах «Новостей Hypixel» и у своего поставщика ИИ. Пороги тревог не менялись: запросы к ИИ дольше 3 с попадают в тревогу, а в тексте тревоги видна доля «ответ модели ИИ». Нужен web с колонкой «ИИ».
- EN: "Speed per day": time spent waiting for the AI model is a separate share (`ai`) next to Mojang/Hypixel/parse/analyze; alert thresholds unchanged, alert text shows the AI share.
- RU: свой поставщик ИИ для пересказов «Новостей Hypixel» (`src/ai-provider.js`): любой API как у OpenAI (`<адрес>/chat/completions`), адрес, модель и ключ задаёт владелец на странице «Ключ ИИ» (`GET/PUT/DELETE /api/admin/ai-key`, `POST /api/admin/ai-key/check`), хранится в `data/ai-provider.json` (600), ключ наружу только маской. Пока задан — главнее `ANTHROPIC_API_KEY`. Проверка связи — `GET <адрес>/models` (баланс не тратит): ok / нет модели (с похожими) / ключ не принят / не отвечает; при сохранении, при заходе (если старше 10 мин) и кнопкой. Последний настоящий запрос (успех или ошибка) виден на странице.
- EN: custom OpenAI-compatible AI provider for Hypixel news drafts, set by the owner on the page; free connection check via `/models`.
- RU: «Новости Hypixel»: сбой черновика повторяется через 15 мин, 1 ч и 4 ч (повторы входят в суточный лимит 8 запросов, переживают перезапуск); кнопка владельца и фоновая проверка делят один запрос; пустой пересказ считается сбоем. Ярлык поста — `postStage` из core (метка вики и заголовок главнее ответа модели), ручной выбор владельца сохраняется (`stageEdited`). `/api/news/latest` отдаёт `hypixel: [{ id, stage, title, summary }]` для счётчика и окошка патчей. SDK Claude без своих повторов (`maxRetries: 0`). Нужен core 0.5.81.
- EN: Hypixel news: failed drafts retry after 15 min, 1 h and 4 h within the daily cap; owner button and background check share one request; post label from core `postStage`; `/api/news/latest` lists published patch notes for the unread counter and pop-up. Needs core 0.5.81.
- RU: правки фактов справочника владельцем (`src/catalog-facts.js`, `/api/admin/facts*`, только владелец): слой в `data/facts-overlay.json` поверх рёбер справочника с причиной, источником и датой сверки; ложится на справочник сразу, пересборка идёт фоном. Нужен core 0.5.50.
- EN: owner-only fact edits over the catalog graph (`/api/admin/facts*`): overlay stored in `data/facts-overlay.json`, each edit has a reason, source and check date; applied immediately, full rebuild runs in the background. Needs core 0.5.50.
- RU: редактор нод «Что делать» (`src/plan-graph.js`, `/api/admin/plan-graph*`, только владелец): слой правок владельца в `data/plan-overlay.json` поверх графа справочника (ноды — id справочника, правятся связи «открывает» и описание нод), проверка до сохранения, история и откат, ✓/✕ нод на профиле, предпросмотр маршрута. При каждой пересборке справочника api вызывает `setCatalog` в core. Нужен core с `goalTree({overlay})` (после слияния графа справочника).
- EN: "What to do" node editor API (owner only): owner overlay stored in `data/plan-overlay.json`, validation, history and rollback, per-profile node states, route preview.

- RU: core 0.5.67 — новость о вкладке «Путь», Treasure Ring при стиле «покупать»; core 0.5.66 — питомец в «Заработке» открывает карточку.
- EN: core 0.5.67 — news about the Path tab, Treasure Ring under the “buy” style; core 0.5.66 — the pet in Money opens its card.

- RU: `/api/route` — расчёт «Что делать» (тот же, что `/v1/…/route`) для игрока, которого смотрит сайт; нужен новой вкладке «Путь».
- EN: `/api/route` — the “What to do” calculation (same as `/v1/…/route`) for the player the site is viewing; used by the new “Path” tab.

- RU: core 0.5.65 — пробная ручка `route`: «как получить» у аксессуаров по-русски; стиль «покупать» не ставит в шаги вещь дороже свободных монет; новое поле шага `buyPrice`.
- EN: core 0.5.65 — trial `route` endpoint: accessory obtain texts in Russian; the “buy” style skips items above free coins; new step field `buyPrice`.

- RU: core 0.5.63 — пробная ручка `route`: аксессуары-цели по пометкам справочника (старых Personal Compactor 4000–7000 нет, шесть новых по навыкам есть), порядок M1 и Catacombs 28, цена шага по частям рецепта.
- EN: core 0.5.63 — trial `route` endpoint: accessory goals follow catalog flags (legacy Personal Compactor 4000–7000 gone, the six skill compactors added), M1 before Catacombs 28, step cost by recipe parts.

- RU: core 0.5.62 — пауза после 429 (суточный лимит Hypixel) снимается при смене ключа: баннер «профиль не обновляется» и тревога бота гаснут.
- EN: core 0.5.62 — the 429 pause (daily Hypixel limit) clears when the key changes, so the "profile not updating" banner and the bot alert go away.

- RU: core 0.5.61 — пробная ручка `route`: способ получения по карману, ингредиенты без рынка из справочника, у шага уровня Slayer остаток опыта, число боссов и цена квестов, порядок шагов по условиям.
- EN: core 0.5.61 — trial `route` endpoint: affordable obtain method, no-market ingredients from the catalog, slayer level steps show remaining XP, boss count and quest cost, step order follows prerequisites.

- RU: core 0.5.60 — слееры: долгий бой без запаса живучести оценивается «тяжело»; в `obtain` пробной ручки `route` раскрыт состав крафта и Forge, способ выбирается по карману.
- EN: core 0.5.60 — slayers: a long fight without a survivability margin is rated “hard”; `obtain` in the trial `route` endpoint lists craft and Forge ingredients and picks an affordable method.

- RU: core 0.5.59 — расчёт силы по слеерам выбирает оружие под босса по фактам справочника (луки там, где босс принимает стрелы; Ferocity по Voidgloom вне щита ÷4), в гайдах слееров блок «Чем бить», пробная ручка `route` отдаёт `slayers` (готовность по тирам).
- EN: core 0.5.59 — slayer readiness picks the weapon per boss from catalog facts (bows where the boss takes arrows; Voidgloom Ferocity ÷4 outside the shield), slayer guides get a “What to hit it with” block, the trial `route` endpoint returns `slayers` (per-tier readiness).

- RU: core 0.5.58 — слежение за Hypixel: раз в 15 минут посты и данные Hypixel, пересборка справочника при обновлении Hypixel, правки из NEU/SkyHanni/вики ждут «Принять», пересказ без замечаний выходит сам; без ключа Claude очередь забирает облачная сессия через коннектор (инструменты `watch_*`, только владелец).
- EN: core 0.5.58 — Hypixel watch: posts and Hypixel data every 15 minutes, catalog rebuild on Hypixel updates, NEU/SkyHanni/wiki edits wait for “Accept”, clean retells publish themselves; without a Claude key a scheduled cloud session takes the queue via the connector (`watch_*` tools, owner only).

- RU: core 0.5.57 — у шагов-вещей пробной ручки `route` поле `obtain`: «как выполнить» по шагам (NPC, остров, ближайший варп, координаты, цена; шаги квеста Romero and Juliette из справочника).
- EN: core 0.5.57 — item steps of the trial `route` endpoint carry `obtain`: step-by-step “how to do it” (NPC, island, nearest warp, coordinates, price; Romero and Juliette quest steps from the catalog).

- RU: core 0.5.56 — расчёт «Что делать» (пробная ручка `route`): требования вещи и её ингредиентов, вещи с событий не предлагаются шагом, этап шага по справочнику.
- EN: core 0.5.56 — plan calculation (trial `route` endpoint): item and ingredient requirements are checked, event-only items are not offered as steps, step stage comes from the catalog.

- RU: core 0.5.54 и пробная ручка `/v1/players/:name/profiles/:profile/route` (в коннекторе — раздел `route`): новый расчёт «Что делать» на графе справочника, одно направление за раз. Страница сайта не меняется.
- EN: core 0.5.54 and a trial endpoint `/v1/players/:name/profiles/:profile/route` (connector section `route`): the new graph-based plan, one direction at a time. The site page is unchanged.

- RU: «API и правила» (RU/EN) и описание API: ключи — только официальным продуктам и сервисам Sky Guide (в том числе доверенных разработчиков с одобрения сайта), без «выдаёт владелец» и «ключ личный»; за нарушения — «доступ может быть ограничен».
- EN: API terms (RU/EN) and API docs: keys only for official Sky Guide products and services; dropped "issued by the owner" and "a key is personal".

- RU: Коннектор Claude `/mcp` (docs/mcp.md): MCP-сервер только на чтение, вход OAuth (DCR + PKCE) для любого аккаунта сайта, 10 инструментов (справочник через `core/catalog/fact.js`, остальное — через `/v1`), профили игроков — владельцу и праву `claude.players`, «Подключения Claude» на `/account`. Ключи API: журнал последних запросов и смена лимита на `/account`. 
- EN: Claude connector `/mcp` (docs/mcp.md): read-only MCP server, OAuth (DCR + PKCE) for any site account, 10 tools (catalog via `core/catalog/fact.js`, the rest via `/v1`), player profiles for the owner and the `claude.players` permission, "Claude connections" on `/account`. API keys: request log and limit change on `/account`. 

- RU: core 0.5.51: справочник — дроп мобов Stranded только для Stranded, Kat Common → Epic у Ghoul и Tarantula и уровень Taming у Kat, Oringo только в Traveling Zoo, шанс Ender Dragon Pet по 0.28; вместе с 0.5.50 (призыв драконов, обмен Fairy Souls у Tia).
- EN: core 0.5.51: catalog fixes (Stranded-only drops, Kat upgrades and Taming gates, Oringo during Traveling Zoo, Ender Dragon Pet odds), plus 0.5.50.
- RU: Страницы входа и `/account` грузят свой шрифт Onest (`@fontsource/onest`, `GET /account-fonts/:file`) вместо системного: у части браузеров кириллица (ф, Д) рисовалась чужими знаками.
- EN: Sign-in and `/account` pages load their own Onest font instead of relying on a system font.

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
