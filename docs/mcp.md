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
- **Подключиться может только аккаунт владельца сайта** (`auth.claudeRights`): любой другой аккаунт на странице согласия видит «Коннектор закрыт»,
  а его старые подключения перестают работать (права считаются на каждом запросе). Владелец видит и игроков из `HIDDEN_PLAYERS` (как на сайте).
- Входа по ключу нет: заголовок `X-API-Key` коннектор не принимает.
- Лимит: 240 вызовов в минуту.
- `/account` → «Подключения Claude» (только владельцу): список и «Отозвать».

## Инструменты
`search`, `fact`, `requirements` — справочник через `core/catalog/fact.js` (то же, что `npm run fact` в core). `mechanic` — словарь `core/guides/glossary.js` + узлы справочника.
`wiki`, `guide`, `market`, `events`, `player`, `api_get` — те же ручки `/v1`, вызов изнутри сервера своим секретом (admin / open; новые на каждый запуск, наружу не выдаются).
Каждый ответ заканчивается строкой «Источник»: версия и дата сборки справочника, ссылка на страницу сайта.

## Правила Hypixel
https://developer.hypixel.net/policies (18.11.2026): нельзя просить чужие ключи Hypixel и нельзя проксировать Public API сторонним разработчикам.
Поэтому коннектор только для владельца сайта, ключей и входа для других нет; отдаются разборы сайта, а не сырой ответ Hypixel.
