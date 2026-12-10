#!/usr/bin/env python3
"""Picks start positions for three skill arenas from the Lichess evaluation database.

Input: lichess_db_eval.jsonl (decompressed) on stdin, one position per line:
  {"fen": "<4 FEN fields>", "evals": [{"pvs": [{"cp": 31, "line": "e2e4 e7e5 ..."}], "knodes": ..., "depth": 36}, ...]}
Source: https://database.lichess.org/#evals, licence CC0. Evaluations are Stockfish's, from White's side
(the arenas check the sign against our own engine, crates/evolution tests).

Only the first --max-lines lines are read (the database is far too large to read whole; the stream is cut
there), so the set is a sample of the start of the file, not of the whole database.

For every position the deepest evaluation and its first line are used (brief §5). Mate scores are skipped.
Categories, from the side to move (brief §9):
  positional — balanced middlegame, |eval| <= 0.6 pawn, at least 8 pieces besides kings and pawns,
               the best move is not a capture: the bot plays it against a fixed opponent;
  conversion — the side to move is winning by 2 to 5 pawns: the bot must convert;
  survival   — the side to move is worse by 1.5 to 3.5 pawns: the bot must resist.

The choice is deterministic: within each category the positions with the smallest salted SHA-1 of the FEN win.
Output: <out>/index.json and <out>/<category>.json. Standard library only.
Legality is checked afterwards with our own core (scripts/evals/check.cjs).
"""
import argparse, hashlib, heapq, json, os, re, sys

VERSION = "lichess-evals-v1"
SALT = b"chess-evals-v1:"
FEN4 = re.compile(r"^[pnbrqkPNBRQK1-8/]{15,71} [wb] (-|[KQkq]{1,4}) (-|[a-h][36])$")
UCI = re.compile(r"^[a-h][1-8][a-h][1-8][qrbn]?$")
MIN_DEPTH = 20


def board_of(fen):
    """Square name -> piece letter, from the placement field."""
    out = {}
    for r, row in enumerate(fen.split()[0].split("/")):
        f = 0
        for c in row:
            if c.isdigit():
                f += int(c)
            else:
                out["abcdefgh"[f] + str(8 - r)] = c
                f += 1
    return out


def category(fen, cp, best):
    board = board_of(fen)
    pieces = sum(1 for p in board.values() if p.lower() in "nbrq")
    white = fen.split()[1] == "w"
    mine = cp if white else -cp
    if abs(mine) <= 60 and pieces >= 8 and best[2:4] not in board:
        return "positional"
    if 200 <= mine <= 500:
        return "conversion"
    if -350 <= mine <= -150:
        return "survival"
    return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True)
    ap.add_argument("--per-category", type=int, default=300)
    ap.add_argument("--max-lines", type=int, default=3_000_000)
    args = ap.parse_args()
    heaps = {"positional": [], "conversion": [], "survival": []}
    read = 0
    for line in sys.stdin:
        read += 1
        if read > args.max_lines:
            break
        try:
            row = json.loads(line)
            fen = row["fen"]
            if not isinstance(fen, str) or not FEN4.match(fen):
                continue
            deepest = max(row["evals"], key=lambda e: e.get("depth", 0))
            depth = int(deepest.get("depth", 0))
            pv = deepest["pvs"][0]
            if depth < MIN_DEPTH or "cp" not in pv:
                continue
            cp = int(pv["cp"])
            best = pv["line"].split()[0]
            if not UCI.match(best):
                continue
        except (ValueError, KeyError, IndexError, TypeError):
            continue
        cat = category(fen, cp, best)
        if not cat:
            continue
        key = hashlib.sha1(SALT + fen.encode()).hexdigest()
        item = {"fen": fen + " 0 1", "cp": cp, "depth": depth, "best": best}
        heap = heaps[cat]
        entry = (-int(key[:15], 16), key, item)  # max-heap on the hash: keep the smallest
        if len(heap) < args.per_category:
            heapq.heappush(heap, entry)
        elif entry[0] > heap[0][0]:
            heapq.heapreplace(heap, entry)
    os.makedirs(args.out, exist_ok=True)
    files = []
    for cat, heap in heaps.items():
        chosen = sorted(heap, key=lambda e: e[1])
        positions = [dict(id="E" + key[:10], **item) for _, key, item in chosen]
        name = cat + ".json"
        with open(os.path.join(args.out, name), "w") as f:
            json.dump({"version": VERSION, "category": cat, "positions": positions}, f, separators=(",", ":"))
            f.write("\n")
        files.append({"file": name, "category": cat, "count": len(positions)})
    index = {
        "version": VERSION,
        "source": "https://database.lichess.org/lichess_db_eval.jsonl.zst",
        "licence": "CC0",
        "linesRead": min(read, args.max_lines),
        "minDepth": MIN_DEPTH,
        "files": files,
    }
    with open(os.path.join(args.out, "index.json"), "w") as f:
        json.dump(index, f, indent=1)
        f.write("\n")
    print("read", index["linesRead"], "lines;", ", ".join(f"{x['category']} {x['count']}" for x in files))
    if not all(x["count"] for x in files):
        sys.exit(1)


if __name__ == "__main__":
    main()
