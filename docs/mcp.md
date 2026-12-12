# Коннектор Sky Guide для Claude (`/mcp`)

MCP-сервер внутри api: Claude (claude.ai, Desktop, мобильный, Claude Code, треды проекта) читает справочник и сайт напрямую, без поиска в интернете.
Только чтение. Код — `src/mcp/` (`index.js` — протокол, `oauth.js` — вход, `tools.js` — инструменты), тесты — `test/mcp.test.js`.

## Как подключить (claude.ai)
Customize → Connectors → **Add custom connector** → URL `https://sky-guide.ru/mcp` → Add → **Connect** → откроется sky-guide.ru → войти → **Разрешить**.
Claude Code: `claude mcp add --transport http sky-guide https://sky-guide.ru/mcp`.

## Протокол
Streamable HTTP без сессий: `POST /mcp`, ответ `application/json` (`initialize`, `ping`, `tools/list`, `tools/call`; уведомления → 202). `GET /mcp` → 405.

## Вход и права
- OAuth 2.1 по правилам claude.ai (https://claude.com/docs/connectors/building/authentication): без токена `401` + `WWW-Authenticate: Bearer resource_metadata=…`;
  `/.well-known/oauth-protected-resource[/mcp]`, `/.well-known/oauth-authorization-server`, `POST /oauth/register` (DCR, только адреса возврата Claude:
  `https://claude.ai/api/mcp/auth_callback` и `http://localhost|127.0.0.1:<порт>/callback`), `GET/POST /oauth/authorize` (страница «Разрешить», нужен вход на сайт),
  `POST /oauth/token` (PKCE S256; токен на час, токен продления меняется при каждом продлении), `POST /oauth/revoke`. В `data/mcp-oauth.json` — только sha256 токенов.
- Подключиться может любой аккаунт сайта. Права считаются на каждом запросе: справочник, вики, гайды, механики, рынок, события — всем;
  профили игроков (`player`, `/v1/players/…`) — владельцу и ролям с правом `claude.players`; владелец видит и игроков из `HIDDEN_PLAYERS` (как на сайте).
- Запасной вход — ключ `/v1` в заголовке `X-API-Key` (Request headers в claude.ai, бета): права и лимит ключа.
- Лимиты: подключение владельца 240 вызовов в минуту, остальные 60, ключ — его `perMin`.
- `/account` → «Подключения Claude»: список и «Отозвать» (владелец — все, остальные — свои).

## Инструменты
`search`, `fact`, `requirements` — справочник через `core/catalog/fact.js` (то же, что `npm run fact` в core). `mechanic` — словарь `core/guides/glossary.js` + узлы справочника.
`wiki`, `guide`, `market`, `events`, `player`, `api_get` — те же ручки `/v1`, вызов изнутри сервера одним из трёх секретов (admin / players / open; новые на каждый запуск).
Каждый ответ заканчивается строкой «Источник»: версия и дата сборки справочника, ссылка на страницу сайта.

## Правила Hypixel
https://developer.hypixel.net/policies (18.11.2026): нельзя просить чужие ключи Hypixel и нельзя проксировать Public API сторонним разработчикам.
Поэтому профили игроков — только владельцу и тем, кому он выдал право; отдаются разборы сайта, а не сырой ответ Hypixel.
