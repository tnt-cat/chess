#!/usr/bin/env python3
"""Picks a small, balanced set of Lichess puzzles for the site and the skill arenas.

Input: lichess_db_puzzle.csv (decompressed) on stdin or as a file argument.
Source: https://database.lichess.org/#puzzles, licence CC0.
Columns: PuzzleId,FEN,Moves,Rating,RatingDeviation,Popularity,NbPlays,Themes,GameUrl,OpeningTags

Output: <out>/index.json and <out>/rNNNN.json, one file per 200 rating points.
The choice is deterministic: within each group the puzzles with the smallest
salted SHA-1 of the id win, so a re-run on the same database gives the same set.
Legality is checked afterwards with our own core (scripts/puzzles/check.cjs).
Standard library only.
"""
import argparse, csv, hashlib, heapq, json, os, re, sys

VERSION = "lichess-puzzles-v1"
SALT = b"chess-puzzles-v1:"
MIN_RATING, MAX_RATING, BUCKET = 400, 3000, 200
PER_RATING_STEP = 150          # per 100 rating points
PER_THEME = 160                # extra puzzles for themes the trainer and the arenas need
THEMES_NEEDED = [
    # trainer (web/data/themes.json) and arenas (brief §9)
    "mate", "mateIn1", "mateIn2", "mateIn3", "backRankMate", "smotheredMate", "fork", "pin", "skewer",
    "discoveredAttack", "doubleCheck", "hangingPiece", "trappedPiece", "deflection", "attraction",
    "sacrifice", "promotion", "quietMove", "defensiveMove", "zugzwang", "kingsideAttack",
    "queensideAttack", "attackingF2F7", "exposedKing", "clearance", "interference", "intermezzo",
    "opening", "middlegame", "endgame", "rookEndgame", "pawnEndgame", "queenEndgame",
]
UCI = re.compile(r"^[a-h][1-8][a-h][1-8][qrbn]?$")
FEN = re.compile(r"^[pnbrqkPNBRQK1-8/]{15,71} [wb] (-|[KQkq]{1,4}) (-|[a-h][36]) \d{1,3} \d{1,4}$")
ID = re.compile(r"^[A-Za-z0-9]{4,12}$")


def good(row):
    try:
        if not ID.match(row["PuzzleId"]) or not FEN.match(row["FEN"]):
            return None
        moves = row["Moves"].split()
        if not 2 <= len(moves) <= 12 or len(moves) % 2 or not all(UCI.match(m) for m in moves):
            return None
        rating, deviation = int(row["Rating"]), int(row["RatingDeviation"])
        popularity, plays = int(row["Popularity"]), int(row["NbPlays"])
    except (KeyError, ValueError, AttributeError):
        return None
    if not MIN_RATING <= rating < MAX_RATING or deviation > 100 or popularity < 80 or plays < 300:
        return None
    themes = [t for t in row["Themes"].split() if re.match(r"^[A-Za-z0-9]{2,32}$", t)][:12]
    return {"id": row["PuzzleId"], "fen": row["FEN"], "moves": moves, "rating": rating, "themes": themes}


def key(puzzle_id):
    return hashlib.sha1(SALT + puzzle_id.encode()).hexdigest()


def keep(heap, limit, item):
    # max-heap on the hash through negated ints: keep the `limit` smallest hashes
    k = -int(key(item["id"])[:15], 16)
    if len(heap) < limit:
        heapq.heappush(heap, (k, item["id"], item))
    elif k > heap[0][0]:
        heapq.heapreplace(heap, (k, item["id"], item))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("csv", nargs="?", help="puzzle CSV, default stdin")
    ap.add_argument("--out", required=True)
    ap.add_argument("--sha256", default=None, help="checksum of the downloaded database file, kept in the index")
    args = ap.parse_args()
    src = open(args.csv, newline="", encoding="utf-8") if args.csv else sys.stdin
    by_rating, by_theme, seen = {}, {t: [] for t in THEMES_NEEDED}, 0
    for row in csv.DictReader(src):
        seen += 1
        p = good(row)
        if not p:
            continue
        keep(by_rating.setdefault(p["rating"] // 100, []), PER_RATING_STEP, p)
        if 600 <= p["rating"] < 2400:
            for t in p["themes"]:
                if t in by_theme:
                    keep(by_theme[t], PER_THEME, p)
    chosen = {}
    for heap in list(by_rating.values()) + list(by_theme.values()):
        for _, pid, p in heap:
            chosen[pid] = p
    os.makedirs(args.out, exist_ok=True)
    for name in os.listdir(args.out):
        if re.match(r"^r\d{4}\.json$", name):
            os.remove(os.path.join(args.out, name))
    buckets, theme_count = [], {}
    for low in range(MIN_RATING, MAX_RATING, BUCKET):
        items = sorted((p for p in chosen.values() if low <= p["rating"] < low + BUCKET), key=lambda p: (p["rating"], p["id"]))
        if not items:
            continue
        name = "r%04d.json" % low
        with open(os.path.join(args.out, name), "w", encoding="utf-8") as f:
            json.dump({"version": VERSION, "puzzles": items}, f, ensure_ascii=False, separators=(",", ":"))
            f.write("\n")
        buckets.append({"file": name, "min": low, "max": low + BUCKET - 1, "count": len(items)})
        for p in items:
            for t in p["themes"]:
                theme_count[t] = theme_count.get(t, 0) + 1
    index = {
        "version": VERSION,
        "source": "Lichess puzzle database, https://database.lichess.org/#puzzles",
        "license": "CC0 1.0",
        "about": "Задачи Lichess: moves[0] — ход соперника, дальше решение и ответы по очереди. Отобраны scripts/puzzles/select.py, проверены ядром scripts/puzzles/check.cjs.",
        "databaseSha256": args.sha256,
        "rowsRead": seen,
        "count": sum(b["count"] for b in buckets),
        "buckets": buckets,
        "themes": dict(sorted(theme_count.items())),
    }
    with open(os.path.join(args.out, "index.json"), "w", encoding="utf-8") as f:
        json.dump(index, f, ensure_ascii=False, indent=1)
        f.write("\n")
    print("read %d rows, kept %d puzzles in %d files" % (seen, index["count"], len(buckets)))


if __name__ == "__main__":
    main()
