//! Browser bridge to chess-core.
//!
//! The browser sends a UTF-8 text request and gets a JSON answer. The request
//! is lines; the first line names the command:
//!
//! - `position\n<start FEN>\n<UCI moves separated by spaces>` → state of the position after the moves
//! - `move\n<start FEN>\n<UCI moves>\n<move in SAN or UCI>` → `{"uci": ...}` of that move, if legal
//! - `pgn_read\n<PGN text>` → start FEN, moves, headers, result
//! - `pgn_write\n<start FEN>\n<UCI moves>\n<name TAB value>...` → `{"pgn": ...}`
//!
//! Every answer has `"ok": true` or `"ok": false, "error": "..."`.
//! The logic is plain Rust and tested natively; only the small `ffi` module
//! below is specific to WebAssembly.

#[cfg(feature = "lab")]
mod local;

use chess_core::game::Game;
use chess_core::pgn;
use chess_core::position::Position;
use chess_core::san::{parse_san, to_san};
use chess_core::types::{square_name, Error, Move};

const MAX_REQUEST_BYTES: usize = pgn::MAX_PGN_BYTES + 1024;

pub fn handle(request: &str) -> String {
    match dispatch(request) {
        Ok(json) => json,
        Err(e) => format!("{{\"ok\":false,\"error\":{}}}", string(&e.0)),
    }
}

fn dispatch(request: &str) -> Result<String, Error> {
    let (command, body) = request.split_once('\n').unwrap_or((request, ""));
    #[cfg(feature = "lab")]
    if let Some(answer) = local::dispatch(command, body) {
        return answer;
    }
    if request.len() > MAX_REQUEST_BYTES {
        return Err(Error::new("request is too long"));
    }
    match command {
        "position" => {
            let (start, moves) = body.split_once('\n').unwrap_or((body, ""));
            position(&game(start, moves)?)
        }
        "move" => {
            let mut lines = body.splitn(3, '\n');
            let game = game(lines.next().unwrap_or(""), lines.next().unwrap_or(""))?;
            let mv = parse_san(game.current(), lines.next().unwrap_or("").trim())?;
            Ok(format!("{{\"ok\":true,\"uci\":{}}}", string(&mv.uci())))
        }
        "pgn_read" => pgn_read(body),
        "pgn_write" => {
            let mut lines = body.splitn(3, '\n');
            let game = game(lines.next().unwrap_or(""), lines.next().unwrap_or(""))?;
            let headers: Vec<(String, String)> = lines
                .next()
                .unwrap_or("")
                .lines()
                .filter(|l| !l.is_empty())
                .map(|l| {
                    let (k, v) = l.split_once('\t').unwrap_or((l, ""));
                    (k.to_string(), v.to_string())
                })
                .collect();
            let text = pgn::write(&headers, game.start(), game.moves())?;
            Ok(format!("{{\"ok\":true,\"pgn\":{}}}", string(&text)))
        }
        _ => Err(Error::new("unknown command")),
    }
}

fn game(start: &str, moves: &str) -> Result<Game, Error> {
    let moves: Vec<&str> = moves.split_ascii_whitespace().collect();
    Game::from_uci(start.trim(), &moves)
}

fn position(game: &Game) -> Result<String, Error> {
    let p = game.current();
    let status = game.status();
    let legal = p.legal_moves();
    let mut board = String::with_capacity(64);
    for rank in (0..8u8).rev() {
        for file in 0..8u8 {
            board.push(p.piece_at(rank * 8 + file).map_or('.', |piece| piece.fen_char()));
        }
    }
    let moves: Vec<String> = legal.iter().map(|&mv| move_json(p, mv, &legal)).collect();
    Ok(format!(
        "{{\"ok\":true,\"fen\":{},\"turn\":\"{}\",\"moveNumber\":{},\"check\":{},\"checkmate\":{},\"stalemate\":{},\
\"insufficient\":{},\"threefold\":{},\"fifty\":{},\"board\":\"{}\",\"moves\":[{}]}}",
        string(&p.to_fen()),
        p.side().letter(),
        p.fullmove(),
        status.check,
        status.checkmate,
        status.stalemate,
        status.insufficient_material,
        status.threefold,
        status.fifty_moves,
        board,
        moves.join(",")
    ))
}

fn move_json(p: &Position, mv: Move, legal: &[Move]) -> String {
    let mut json = format!(
        "{{\"from\":\"{}\",\"to\":\"{}\",\"piece\":\"{}\",\"flags\":\"{}\",\"san\":{},\"lan\":\"{}\"",
        square_name(mv.from),
        square_name(mv.to),
        mv.piece.letter(),
        mv.flag_letters(),
        string(&to_san(p, mv, legal)),
        mv.uci()
    );
    if let Some(kind) = mv.captured {
        json.push_str(&format!(",\"captured\":\"{}\"", kind.letter()));
    }
    if let Some(kind) = mv.promotion {
        json.push_str(&format!(",\"promotion\":\"{}\"", kind.letter()));
    }
    json.push('}');
    json
}

fn pgn_read(text: &str) -> Result<String, Error> {
    let parsed = pgn::read(text)?;
    let moves: Vec<String> = parsed.game.moves().iter().map(|m| string(&m.uci())).collect();
    let sans: Vec<String> = parsed.game.sans().iter().map(|s| string(s)).collect();
    let headers: Vec<String> =
        parsed.headers.iter().map(|(k, v)| format!("[{},{}]", string(k), string(v))).collect();
    let result = parsed.result.as_deref().map_or("null".to_string(), string);
    Ok(format!(
        "{{\"ok\":true,\"start\":{},\"moves\":[{}],\"sans\":[{}],\"headers\":[{}],\"result\":{}}}",
        string(&parsed.game.start().to_fen()),
        moves.join(","),
        sans.join(","),
        headers.join(","),
        result
    ))
}

/// JSON string literal.
fn string(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 2);
    out.push('"');
    for c in text.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 || c == '\u{2028}' || c == '\u{2029}' => {
                out.push_str(&format!("\\u{:04x}", c as u32))
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// WebAssembly exports. The browser copies the request into memory from
/// `chess_alloc`, calls `chess_call`, reads `chess_result_len` bytes at the
/// returned address, then releases the request with `chess_free`.
/// The answer stays valid until the next `chess_call`.
#[cfg(target_arch = "wasm32")]
mod ffi {
    use std::cell::RefCell;

    thread_local! {
        static RESULT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    }

    #[no_mangle]
    pub extern "C" fn chess_alloc(len: usize) -> *mut u8 {
        let mut buffer = Vec::<u8>::with_capacity(len.max(1));
        let ptr = buffer.as_mut_ptr();
        std::mem::forget(buffer);
        ptr
    }

    /// # Safety
    /// `ptr` and `len` must come from one `chess_alloc` call, released once.
    #[no_mangle]
    pub unsafe extern "C" fn chess_free(ptr: *mut u8, len: usize) {
        // SAFETY: the caller passes back exactly what chess_alloc returned.
        unsafe { drop(Vec::from_raw_parts(ptr, 0, len.max(1))) }
    }

    /// # Safety
    /// `ptr..ptr+len` must be initialized memory from `chess_alloc`.
    #[no_mangle]
    pub unsafe extern "C" fn chess_call(ptr: *const u8, len: usize) -> *const u8 {
        // SAFETY: guaranteed by the caller, see above.
        let request = unsafe { std::slice::from_raw_parts(ptr, len) };
        let answer = match std::str::from_utf8(request) {
            Ok(text) => super::handle(text),
            Err(_) => "{\"ok\":false,\"error\":\"request is not UTF-8\"}".to_string(),
        };
        RESULT.with(|r| {
            let mut r = r.borrow_mut();
            *r = answer.into_bytes();
            r.as_ptr()
        })
    }

    #[no_mangle]
    pub extern "C" fn chess_result_len() -> usize {
        RESULT.with(|r| r.borrow().len())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chess_core::START_FEN;

    #[test]
    fn position_answer() {
        let json = handle(&format!("position\n{START_FEN}\ne2e4 e7e5"));
        assert!(json.starts_with("{\"ok\":true,\"fen\":\"rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2\""));
        assert!(json.contains("\"turn\":\"w\",\"moveNumber\":2,\"check\":false"));
        assert!(json.contains("{\"from\":\"g1\",\"to\":\"f3\",\"piece\":\"n\",\"flags\":\"n\",\"san\":\"Nf3\",\"lan\":\"g1f3\"}"));
    }

    #[test]
    fn move_and_pgn_commands() {
        assert_eq!(handle(&format!("move\n{START_FEN}\n\nNf3")), "{\"ok\":true,\"uci\":\"g1f3\"}");
        let read = handle("pgn_read\n[White \"A\\\"B\"]\n1. e4 e5 *");
        assert!(read.contains("\"moves\":[\"e2e4\",\"e7e5\"],\"sans\":[\"e4\",\"e5\"],\"headers\":[[\"White\",\"A\\\"B\"]],\"result\":\"*\""), "{read}");
        let write = handle(&format!("pgn_write\n{START_FEN}\ne2e4\nResult\t*\n"));
        assert_eq!(write, "{\"ok\":true,\"pgn\":\"[Result \\\"*\\\"]\\n\\n1. e4 *\"}");
    }

    #[test]
    fn errors_are_json() {
        for request in ["", "nonsense", "position\nbad fen\n", "position\nstartpos\ne2e5", "move\nstartpos\n\nQh5"] {
            let json = handle(request);
            assert!(json.starts_with("{\"ok\":false,\"error\":\""), "{request}: {json}");
        }
        assert!(handle(&"x".repeat(MAX_REQUEST_BYTES + 1)).contains("too long"));
    }

    #[test]
    fn strings_are_escaped() {
        assert_eq!(string("a\"b\\c\n\u{1}\u{2028}"), "\"a\\\"b\\\\c\\n\\u0001\\u2028\"");
    }
}
