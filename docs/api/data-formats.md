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
- `brackets[]`: `{code, name, nameStatus, losses, optional?, display?, description}`;
  `code`: `START` | `UB` | `LB1` | `LB2` | `LB3` | `FINAL` | `REC`. Названия утверждены владельцем 2026-12-10:
  Старт, Apex · Высшая, Нижняя 1, Нижняя 2, Нижняя 3, Финал за Альфу, Recovery.
  `START` (`display: true`) — только для показа: так подписывается 1-й раунд матчей с `bracket: "UB"`
  (в данных матчей кода `START` нет, это не отдельный уровень поражений).
  `losses` — сколько поражений у ботов этой сетки (`null` у финала и Recovery).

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

## Evolution Core и Sandbox (настоящие с Rust-сервером; без сервера — демо)

Настоящие данные приходят с сервера (`docs/api/lab.md`); если сервера нет (статическая копия сайта) —
демо из `web/demo/evolution.json` с `demo: true`. Форматы одинаковые, у настоящих есть дополнительные поля.

`await Data.lab()` → `{demo, running, pausing, progress, defaults, puzzles, threads, generations, sandbox}`
(без сервера: `{demo:true, unavailable:true, …}`).
`progress` = `{stage:'tournament'|'arenas'|'recovery'|'done', matches:{done, estimate}, arenas:{done,total}, recovery:{done,total}, games}`.

`await Data.bots()` → `{demo, bots:[бот]}`; `await Data.bot(id)` → `{demo, …бот}` или `null`.
```text
бот = { id, name, version, kind:'genesis'|'descendant'|'mutant'|'recovered'|'sandbox',
        generation: { born:'G1'|null, active:'G3'|null },
        bracket: 'UB'|'LB1'|'LB2'|'LB3'|null,
        status: 'active'|'eliminated'|'archived'|'genesis'|'sandbox',
        elo: { value, interval:[низ, верх], kind:'internal', limit:'nodes:5000' } | null,
        titles: [ { code, place:1|2|3, scope:'generation', generation:'G1', active:bool, provisional:bool, value } ],
        skills: [ { code, score:0–100, interval:[низ, верх], n } ],   // n — число испытаний
        parent: id|null, teachers:[id], mutations:[текст], notes:[текст],
        genes: {…30 чисел…}, weights:'kept', playable:true, createdAt }
```
`elo.kind: 'internal'` — внутренний рейтинг движков (якорь GENESIS-000 = 1500), **не** рейтинг Chess.com.
Название титула для показа: одиночный на 1-м месте — «Alpha Oracle», 2-е и 3-е — «Oracle II», «Oracle III»;
остальные — название + II/III. `provisional` — предварительный (порог ещё калибруется).

`await Data.generations()` → `{demo, generations:[{id, status:'running'|'paused'|'finished', stage, mode:'lite', size,
startedAt, finishedAt, tournament:'T-G1', champion, alpha:null, dataset, limit, progress}]}`.

`await Data.generation(id)` (только сервер) → `{summary, settings, seed, participants:[{id, name, role, elo, skills}],
arenas:[{code, mode:'tasks'|'games', available, reason, n, items}], titles, titleNotes, recovery:[{original, recovered,
diagnosis, vsOriginal, swissPoints, games}], swiss:[матч], log}`.

`await Data.tournament(id)` → `{demo, id, generation, format:'triple-elimination', lives, status, limit, participants:[id],
names:{id:имя}, losses:{id:число}, matches:[матч], champion}`:
```text
матч = { id, round, bracket:'UB'|'LB1'|'LB2'|'LB3'|'FINAL', a, b,
         status:'planned'|'finished', winner:id|null, points:[a, b],
         decidedBy:'games'|'tiebreak'|'seed',      // seed — административное правило, показать пометкой
         games:[ {id, white, black, result, reason} ] }
```

`await Data.game(id)` → `{white, black, whiteName, blackName, context, start, prelude:[UCI], moves:[UCI], result, reason}` —
для просмотра партии: позиция `start`, затем `prelude` (дебют или первый ход задачи), затем `moves`.

Управление (владелец; на сайте без сервера — сам посетитель в своём браузере):
`Data.labStart({size?, nodes?, lives?, matchPairs?, tiebreakPairs?, arenaTasks?, arenaGames?, recoveryRounds?,
recoverySwissMax?, maxPlies?, arenaPlies?, generations?})` — `generations` 1–20: столько поколений подряд;
`Data.labPause()` (отменяет и серию). `Data.lab()` → `series` — сколько поколений серии ещё впереди.

Sandbox: `Data.sandbox()`, `Data.sandboxBot({parent, name, genes})`,
`Data.sandboxJob({kind, bots, gamesPerPair, nodes})` (`kind`: `match` | `tournament` | `league` — Alpha League: первый бот
против каждого из остальных, 2–9 ботов, чётное 2–20 партий), `Data.sandboxStop()`, `Data.sandboxSettings({trainingAllowed})`.
Ошибки — исключение с текстом от сервера (по-русски, можно показывать).

История (без демо-данных; у пустой лаборатории — пустые списки):
- `await Data.hall()` → `{alphas, titles, legends}` — Hall of Fame; запись =
  `{generation, bot, label, title, place, provisional, value, active, elo}`; `alphas` — главные чемпионы поколений,
  новые первыми; `legends` — обладатели Apex Sovereign (пока всегда пусто: титул не выдаётся).
- `await Data.tree()` → `{latest, nodes:[{id, label, code, kind, born, parent, teachers, generations:[G…],
  titles:[{code, generation}] (места I), alive, lineAlive}]}` — родословная; `alive` — играет в последнем поколении,
  `lineAlive: false` — вымершая ветка.
- `await Data.history()` → `{generations:[{id, status, size, matchPairs, nodes, champion, championLabel, championElo,
  meanElo, maxElo, matches, games, decidedBy:{games, tiebreak, seed}, bestSkills:{навык:{bot, label, score}}, startedAt,
  finishedAt}]}` — поколения рядом (Машина времени). Elo разных поколений сравнимо только через якорь GENESIS-000.
- `await Data.compare(a, b)` → `{a, b, genes:[{path, key, index, group, a, b}], headToHead:{points:[a, b],
  games:[{id, white, black, result, context}]}}` — два бота рядом: карточки (как `Data.bot`, без генов), гены, которые
  отличаются, все их партии друг с другом (Evolution Core и Sandbox).

## Позже (форматы появятся на своих этапах)
Трансляция партий (WebSocket), аккаунты и рейтинг с людьми, закрепление моделей в Hall of Fame (pin).
