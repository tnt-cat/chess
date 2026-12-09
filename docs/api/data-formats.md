# Форматы данных для интерфейса (`Data`)

Модуль `web/core/data.js` (зона Claude) — единственная точка, через которую интерфейс получает данные
для экранов из [карты сайта](../product/SITEMAP.md). Подключён в `web/index.html` после `core/analysis.js`.
Правила шахмат — `ChessCore`, разбор — `Analysis` (см. [`chess-core.md`](chess-core.md)).

Общее:
- Каждый ответ — объект с полем `demo`: `true` — демо-данные для макетов (показывать пометку «демо»),
  `false` — настоящие.
- Асинхронные функции возвращают `Promise`; ошибка загрузки — исключение с текстом на русском.
- Даты — строки ISO: день `YYYY-MM-DD`, момент `YYYY-MM-DDTHH:MM:SSZ`.
- Ходы — UCI (`e2e4`, `e7e8q`). Результат партии — `1-0`, `0-1`, `1/2-1/2`.
- Коды (титулы, навыки, сетки, темы) стабильны; названия для показа брать из справочников.
- Когда демо станет настоящим, функции и поля останутся прежними; новые поля могут добавиться.

---

## Бот: уровни

`Data.levels()` → `{demo:false, levels:[{level, name, kind, description}]}` (синхронно).
`level` 1–5 — то же число, что в `POST /api/move`. `kind`: `human` (ошибается как человек) или `search`.

## Справочники (настоящие)

`await Data.themes()` → `{demo:false, themes:[{code, name, short, explanation}]}` — темы тактики
(коды тем базы задач Lichess: `fork`, `pin`, `mateIn2`…).

`await Data.titles()` → `{demo:false, skills, titles, brackets}`:
- `skills[]`: `{code, name, optional?}` — навыки арен (`attack`, `defense`, `tactical`…).
- `titles[]`: `{code, name, kind, skills:[код навыка], legendary?}`, `kind`: `single` | `combined` | `special`.
- `brackets[]`: `{code, name, nameStatus, losses, optional?, description}`;
  `code`: `UB` | `LB1` | `LB2` | `LB3` | `REC`; `nameStatus`: `approved` (Apex) | `working`;
  `losses` — сколько поражений у ботов этой сетки (`null` у Recovery).

## Статистика игрока (настоящая, по партиям в этом браузере)

`Data.playerStats()` (синхронно) →
```text
{ demo: false,
  games:   { total, vsBot, local, imported },
  vsBots:  { win, draw, loss, winRate (0–100 | null),
             byColor:    { w:{win,draw,loss}, b:{win,draw,loss} },
             byLevel:    { "1":{win,draw,loss}, … },          // только уровни, где были партии
             byCategory: { bullet|blitz|rapid|classical|none: {win,draw,loss} },
             streak:     { current: {kind:'win'|'draw'|'loss', length} | null, bestWin } },
  timeline: [ {date:'YYYY-MM-DD', win, draw, loss} ],         // по дням, по возрастанию
  recent:   [ {id, date, opponent:{kind:'bot', level, name}, color:'w'|'b',
               result:'win'|'draw'|'loss', score, plies,
               timeControl:{initial(мс), inc(мс), category}} ], // до 20, новые первыми
  ratings:  { bullet:null, blitz:null, rapid:null, classical:null }, // рейтинг с людьми — с онлайном
  puzzles:  { rating, solved, failed } }
```
Категория времени: (`initial` + 40 × `inc`) < 3 мин — `bullet`, < 10 — `blitz`, ≤ 30 — `rapid`, больше — `classical`,
без часов — `none`.

## Задачи (настоящие: база Lichess, CC0)

Набор — `web/data/puzzles/` (5886 задач рейтинга 400–2999, выбраны `scripts/puzzles/select.py` из базы Lichess
и проверены нашим ядром `scripts/puzzles/check.cjs`; обновляется ручным запуском workflow «Puzzles»).
Если набора нет — функции работают на демо-задачах (`demo: true`).

`await Data.puzzleSet()` → `{demo, count, source, license, version, themes:{код: число задач}}`.

`await Data.nextPuzzle({theme?})` → задача или `null` (нет задач с такой темой):
```text
{ demo, id, fen, moves:[UCI], rating, themes:[код], source:'demo'|'lichess',
  url,             // страница задачи на Lichess (null у демо)
  color:'w'|'b',   // за кого играет игрок
  total }          // сколько ходов должен сделать игрок
```
`moves[0]` — ход соперника, с которого задача начинается (показать его анимацией), затем по очереди:
ход игрока, ответ соперника, ход игрока… Номер шага игрока — нечётный индекс в `moves` (1, 3, 5…).
Выбирается одна из ближайших к рейтингу игрока, последние 200 сыгранных пропускаются.

`Data.puzzleThemes()` → `{demo:false, themes:{код:{solved, failed}}}` — успехи игрока по темам (для «Над чем поработать»).

`Data.checkPuzzleMove(puzzle, step, uci)` (синхронно) → `{correct, expected, done, reply}`:
`reply` — ответ соперника (UCI) после верного хода, `null` на последнем шаге; `done` — задача закончена.
На последнем шаге засчитывается любой ход, который ставит мат.

`Data.submitPuzzle(puzzle, solved)` → `{demo:false, solved, rating:{before, after}}` — сохраняет результат.
`Data.puzzleProgress()` → `{demo:false, rating, solved, failed, history:[{id, solved, date, before, after, puzzleRating, themes}], summary}`.
Рейтинг задач — эксперимент: простой Elo (старт 800, K = 32); позже Glicko-2 (бриф §2.2).

## Evolution Core (демо до этапов 5–7)

`await Data.bots()` → `{demo, bots:[бот]}`; `await Data.bot(id)` → `{demo, …бот}` или `null`.
```text
бот = { id, name, version,
        generation: { born:'G1', active:'G1' },
        bracket: 'UB'|'LB1'|'LB2'|'LB3'|null, status: 'active'|'eliminated'|'archived',
        elo: { value, interval:[низ, верх], kind:'internal', limit:'nodes:20000' },
        titles: [ { code, place:1|2|3, scope:'generation'|'absolute', generation, active:bool, date } ],
        skills: [ { code, score:0–100, interval:[низ, верх], n } ],   // n — число испытаний
        parent: id|null, teachers:[id], mutations:[текст],
        weights: 'kept'|'metadata-only', playable: bool }
```
`elo.kind: 'internal'` — внутренний рейтинг движков, **не** рейтинг Chess.com (бриф §2.2).

`await Data.generations()` → `{demo, generations:[{id, status, mode:'lite'|'standard', size, startedAt, finishedAt,
tournament, champion, alpha, dataset}]}`; `status`: `planned` | `running` | `finished`.

`await Data.tournament(id)` → `{demo, id, generation, format:'triple-elimination', status, limit, participants:[id],
matches:[матч], champion}` или `null`:
```text
матч = { id, round, bracket:'UB'|'LB1'|'LB2'|'LB3'|'FINAL', a, b,
         status:'planned'|'running'|'finished', winner:id|null,
         games:[ {white, black, result} ] }
```
Матч — две партии (каждый бот по разу белыми); победитель — по сумме очков, тай-брейк по регламенту (бриф §8).

## Позже (форматы появятся на своих этапах)
Трансляция партий (WebSocket), Hall of Fame, родословная (`nodes` и `edges` с `kind: parent|teacher`),
Time Machine, аккаунты и рейтинг с людьми, Sandbox.
