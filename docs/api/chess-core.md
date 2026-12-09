# API технической части для интерфейса

Интерфейс (зона ChatGPT) пользуется только тем, что описано здесь. Внутренности ядра, движка и сервера
могут меняться; этот контракт меняется только с записью в этом файле и в `docs/agents/FRONTEND_TASKS.md`.

Скрипты подключаются в `web/index.html` в таком порядке — до `art.js`, `profile.js`, `effects.js`, `app.js`:

```html
<script src="core/chess-core.js"></script><script src="core/analysis.js"></script>
```

## 1. `ChessCore` — правила шахмат в браузере

Правила написаны один раз на Rust (`crates/chess-core`) и работают в браузере через WebAssembly
(`web/core/chess_core.wasm`, собирается `scripts/build.sh`).

### `ChessCore.start(main)`
Загружает ядро и затем вызывает `main()`. Весь код интерфейса, который трогает правила, запускается внутри `main`.
Если ядро не загрузилось, показывается сообщение `<p class="core-error" role="alert">` в начале `<body>`
(его оформление — зона интерфейса).

### `ChessCore.DEFAULT_POSITION`
FEN начальной позиции.

### `new ChessCore.Chess(fen?)`
Партия с позиции `fen` (по умолчанию — начальная). Неверный FEN → исключение.

| Метод | Что возвращает |
|---|---|
| `move(m)` | Делает ход. `m` — SAN-строка (`'Nf3'`, `'e8=Q'`, `'O-O'`) или `{from, to, promotion}`. Возвращает ход (см. ниже). Нелегальный ход → исключение, позиция не меняется. |
| `moves()` / `moves({verbose:true})` / `moves({square:'e2', verbose:true})` | Легальные ходы: SAN-строки или объекты ходов. |
| `history()` / `history({verbose:true})` | Сделанные ходы: SAN или объекты ходов с `before`/`after`. |
| `get('e4')` | `{type, color}` или `undefined`. `type`: `p n b r q k`, `color`: `w b`. |
| `board()` | 8 рядов от 8-й горизонтали к 1-й; клетка — `{square, type, color}` или `null`. |
| `fen()`, `turn()`, `moveNumber()` | FEN, чей ход (`w`/`b`), номер хода. |
| `inCheck()`, `isCheckmate()`, `isStalemate()` | Шах, мат, пат. |
| `isInsufficientMaterial()`, `isThreefoldRepetition()`, `isDrawByFiftyMoves()`, `isDraw()`, `isGameOver()` | Ничьи и конец партии. |
| `load(fen)` | Начать с позиции. |
| `loadPgn(text)` | Загрузить первую партию из PGN (комментарии и варианты пропускаются). Ошибка → исключение. |
| `pgn()` | PGN партии. |
| `setHeader(name, value)`, `getHeaders()`, `removeHeader(name)` | Заголовки PGN (`White`, `Black`, `Result`…). |

**Объект хода:** `color`, `from`, `to`, `piece`, `captured` (если взятие), `promotion` (если превращение),
`flags`, `san`, `lan` (`e2e4`), `before` и `after` (FEN до и после).
Флаги — буквы: `n` обычный, `c` взятие, `b` ход пешки на два поля, `e` взятие на проходе,
`p` превращение, `k` короткая рокировка, `q` длинная.

## 2. `Analysis` — разбор партии Stockfish на сервере

### `Analysis.analyse(start, moves, signal, progress)` → `Promise<report>`
- `start` — FEN начала, `moves` — SAN-ходы, `signal` — `AbortSignal` для остановки,
  `progress(report)` вызывается после каждой позиции.
- `report = {version, nodes, rows}`; `rows[i]` — позиция после `i` ходов:
  `cp` (сотые пешки), `mate` (мат в N, плюс — у белых), `wdl` (`[белые, ничья, чёрные]` в промилле),
  `depth`, `pv` (UCI), `lines` (`[{san, cp, mate}]`, до двух вариантов), `turn`, `verdict`
  («Лучший ход», «Неточность», «Ошибка», «Зевок» с потерей в п. п.), `terminal` («Мат»/«Ничья» в конце партии).
- Все оценки — с точки зрения белых.
- Ошибка или нет анализатора на сервере → исключение с понятным текстом на русском.

## 3. HTTP API сервера

Все запросы — с той же страницы (чужие сайты и чужие адреса сервер отклоняет). Ответы — JSON.

| Запрос | Тело | Ответ |
|---|---|---|
| `GET /api/ready` | — | `{engine, analysis}`: имя движка и есть ли Stockfish |
| `POST /api/move` | `{start?, moves: [UCI], level: 1-3}` | `{move, san, score: {cp, mate}, depth, nodes}` — ход бота |
| `POST /api/analyse` | `{start?, moves: [UCI]}` | Оценка последней позиции Stockfish (используется внутри `Analysis`) |

Коды ошибок: `400` неверный запрос, `403` чужой сайт/адрес, `409` партия окончена,
`413` слишком большой запрос, `422` нелегальная позиция или ход, `429`/`503` сервер занят или анализатора нет.
