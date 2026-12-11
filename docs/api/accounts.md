# Аккаунты и лаборатория владельца в облаке (`/api/account/*`, `/api/cloud/*`)

Программа: `cloud/worker.mjs` (Cloudflare Worker, JavaScript — решение владельца 2026-12-11).
База: Cloudflare D1 `chess-cloud`, таблицы в `cloud/migrations/`. Тест: `tests/cloud.test.cjs`.
Выкладка: `scripts/site/deploy.sh` (CI). Worker запускается только для `/api/*`, остальное — файлы сайта.

Эти пути есть только в интернете (на Cloudflare) и в тестовом сервере `tests/static-server.cjs`. У нашего Rust-сервера
и браузерного `local.rs` их нет. В браузере — модуль `web/core/account.js` (`Account.*`, обычный `fetch`),
рабочий экран — `screens.account` в `web/screens.js`. Пароль: не короче 8 символов.

## Общие правила

- Только `GET` и `POST`. Тело — JSON (`Content-Type: application/json`), аккаунт ≤ 4 КБ, лаборатория ≤ 8 МБ.
- `POST` принимается только с `Origin`, равным адресу сайта (иначе 403).
- Вход — cookie `__Host-sid` (HttpOnly, Secure, SameSite=Strict, 30 дней). В базе только SHA-256 токена.
- Ошибка: `{error: "текст"}` и код 400/401/403/404/409/413/415/429/503.
  503 «Облако ещё не настроено» — у Worker'а нет базы или секрета.
- Текст ошибок может содержать имя устройства, введённое пользователем: показывать только через `esc`.

## Пароль

Пароль не уходит с устройства. Браузер считает
`key = hex(PBKDF2-SHA256(пароль, соль = "chess:" + ник в нижнем регистре, 600 000 раундов, 32 байта))`
и шлёт только `key` (64 hex). Worker хранит `HMAC-SHA256(PEPPER, "password:" + случайная соль + ":" + key)`.
`PEPPER` — секрет Cloudflare, создаётся в CI случайно, в репозитории и у Claude его нет.

Ник: 3–20 символов, латиница, кириллица, цифры, `_`, `-`. Ник уникален без учёта регистра.

## Аккаунт

| Путь | Тело | Ответ |
|---|---|---|
| `GET /api/account/config` | — | `{captcha}` — ключ сайта Turnstile или `null` |
| `POST /api/account/register` | `{nick, key, captcha?}` | `{nick, role, totp}` + cookie |
| `POST /api/account/login` | `{nick, key, code?}` | то же; 401 `{need:"totp"}` — нужен код |
| `POST /api/account/logout` | `{}` | `{ok:true}` |
| `GET /api/account/me` | — | `{nick, role, totp}` или `{nick:null}` |
| `POST /api/account/password` | `{key, newKey}` | `{nick, role, totp}` + новая cookie; остальные сеансы закрыты |
| `POST /api/account/totp/start` | `{}` | `{secret, uri}` — ключ для приложения (base32) и ссылка `otpauth://` |
| `POST /api/account/totp/enable` | `{code}` | `{totp:true, recovery:[8 кодов]}` — коды показываются один раз |
| `POST /api/account/totp/disable` | `{code}` | `{totp:false}` |

`code` — 6 цифр из приложения или одноразовый код восстановления (10 символов).
`role`: `user` или `owner`. Владельца назначает CI (не сайт).

Регистрация: проверка «я не робот» (Cloudflare Turnstile, `captcha` — её токен), когда у Worker'а есть оба ключа
(`TURNSTILE_SITEKEY` в настройках, `TURNSTILE_SECRET` в секретах; ставит `scripts/site/deploy.sh`). Всего не больше
300 регистраций в сутки со всех адресов вместе (дальше 429 «попробуйте завтра»).

Входная дверь (`web/core/gate.js`): на сайте в интернете без входа видно только окно входа и регистрации.
У нашего Rust-сервера и на `file://` аккаунтов нет — и двери нет.

Лимиты подбора: с одного адреса за 10 минут — регистрация 10, вход 20, смена пароля 10, коды 20 (дальше 429).
На аккаунт — 10 ошибок подряд, и вход закрыт на 15 минут.

## Лаборатория владельца (`role = owner`, иначе 403)

Файлы: `bots.json`, `sandbox.json`, `G<n>.json`; содержимое — gzip в base64, до 1,9 МБ на файл, до 3000 файлов.
Писать может только устройство, у которого «замок» (lease, 180 с, продлевается каждым сохранением).

| Путь | Тело | Ответ |
|---|---|---|
| `GET /api/cloud/lab` | — | `{files:[{name,size,updatedAt}], lease:{device,until}\|null}` |
| `GET /api/cloud/lab/file/<name>` | — | `{name, data, updatedAt}` |
| `POST /api/cloud/lab/lease` | `{device, take?:false, force?:true}` | `{lease}`; 409 — замок у другого устройства |
| `POST /api/cloud/lab/files` | `{device, files:[{name,data}]}` (≤ 50 за раз) | `{saved}`; 409 — замка нет |
| `POST /api/cloud/lab/reset` | `{confirm:"reset"}` | `{reset:true}` — всё удалено |

`device` — 1–40 символов без управляющих и без `<`, `>`.

Назначить владельца: GitHub → Actions → **Owner** → Run workflow → ник (`.github/workflows/owner.yml`).
Владелец один: прежний становится обычным. Ник, которого нет, ничего не меняет.

## Лаборатория в браузере (`web/core/lab-worker.js`)

- **Владелец** (`role = owner`): лаборатория открывается из облака. Если «замок» свободен или у этого устройства —
  она считается здесь; изменения уходят в облако раз в минуту, в конце этапа, после действий и когда страница
  скрывается. Пока ничего не меняется, замок продлевается раз в минуту.
- Если замок у другого устройства — лаборатория открыта **для просмотра** (последнее сохранённое, обновление не
  чаще раза в 30 с); действия отвечают 409. `POST /local/cloud {take:true}` («Перенести сюда») забирает замок.
  Устройство, у которого забрали замок, переходит в просмотр, несохранённое (до минуты) теряется.
- **Остальные** (без входа или обычный аккаунт): только Sandbox — GENESIS и свои боты, в IndexedDB этого браузера
  (`chess-sandbox`); `POST /api/lab/*` отвечает 403 «Evolution Core — только для владельца».
- `GET /api/lab` дополнительно содержит `access`: `owner` | `viewer` | `visitor`, и для владельца
  `cloud: {device, error, savedAt, unsaved}` (`device` — где работает лаборатория при просмотре).
- После входа и выхода `Account` перезапускает лабораторию (`Backend.restart()`: сохранить в облако, отдать замок).
- Имя устройства в замке: «имя из Управления #xxxx» (4 случайные hex-цифры этого браузера).
