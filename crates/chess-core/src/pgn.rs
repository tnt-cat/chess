//! PGN reading and writing. Reads the first game of the text; skips comments,
//! variations and annotations. Input is limited in size so that hostile text
//! cannot exhaust memory or time.

use crate::game::{Game, MAX_PLIES};
use crate::position::{Position, START_FEN};
use crate::types::{Error, Move};

pub const MAX_PGN_BYTES: usize = 200_000;
const MAX_HEADERS: usize = 64;
const MAX_HEADER_NAME: usize = 64;
const MAX_HEADER_VALUE: usize = 512;
const MAX_VARIATION_DEPTH: usize = 64;
const RESULTS: [&str; 4] = ["1-0", "0-1", "1/2-1/2", "*"];

#[derive(Clone, Debug)]
pub struct PgnGame {
    pub headers: Vec<(String, String)>,
    pub game: Game,
    /// Result token at the end of the movetext, if any.
    pub result: Option<String>,
}

impl PgnGame {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str())
    }
}

pub fn read(text: &str) -> Result<PgnGame, Error> {
    if text.len() > MAX_PGN_BYTES {
        return Err(Error::new("PGN is too long"));
    }
    let chars: Vec<char> = text.chars().collect();
    let mut i = 0;
    let mut headers: Vec<(String, String)> = Vec::new();
    let mut tokens: Vec<String> = Vec::new();
    let mut result = None;
    let mut line_start = true;

    while i < chars.len() {
        let c = chars[i];
        if c == '\n' {
            line_start = true;
            i += 1;
            continue;
        }
        if c.is_whitespace() {
            i += 1;
            continue;
        }
        let at_line_start = line_start;
        line_start = false;
        match c {
            '%' if at_line_start => i = skip_line(&chars, i),
            ';' => i = skip_line(&chars, i),
            '[' => {
                if !tokens.is_empty() {
                    break; // the next game starts
                }
                let (name, value, next) = read_header(&chars, i)?;
                if headers.len() >= MAX_HEADERS {
                    return Err(Error::new("too many PGN headers"));
                }
                headers.push((name, value));
                i = next;
            }
            '{' => i = skip_comment(&chars, i)?,
            '(' => i = skip_variation(&chars, i)?,
            ')' => return Err(Error::new("unmatched ) in PGN")),
            '}' => return Err(Error::new("unmatched } in PGN")),
            '$' => {
                i += 1;
                while i < chars.len() && chars[i].is_ascii_digit() {
                    i += 1;
                }
            }
            _ => {
                let start = i;
                while i < chars.len() && !chars[i].is_whitespace() && !"{}();[$".contains(chars[i]) {
                    i += 1;
                }
                let token: String = chars[start..i].iter().collect();
                if RESULTS.contains(&token.as_str()) {
                    result = Some(token);
                    break;
                }
                let san = strip_move_number(&token);
                let san = san.trim_end_matches(['!', '?']);
                if !san.is_empty() {
                    if tokens.len() >= MAX_PLIES {
                        return Err(Error::new("too many moves in PGN"));
                    }
                    tokens.push(san.to_string());
                }
            }
        }
    }

    let fen = headers.iter().find(|(k, _)| k == "FEN").map(|(_, v)| v.as_str());
    let start = match fen {
        Some(fen) => Position::from_fen(fen)?,
        None => Position::default(),
    };
    let mut game = Game::new(start);
    for (ply, token) in tokens.iter().enumerate() {
        game.play_san(token).map_err(|e| Error::new(format!("move {}: {e}", ply + 1)))?;
    }
    Ok(PgnGame { headers, game, result })
}

fn skip_line(chars: &[char], mut i: usize) -> usize {
    while i < chars.len() && chars[i] != '\n' {
        i += 1;
    }
    i
}

fn skip_comment(chars: &[char], i: usize) -> Result<usize, Error> {
    match chars[i..].iter().position(|&c| c == '}') {
        Some(offset) => Ok(i + offset + 1),
        None => Err(Error::new("unterminated comment in PGN")),
    }
}

fn skip_variation(chars: &[char], mut i: usize) -> Result<usize, Error> {
    let mut depth = 0usize;
    while i < chars.len() {
        match chars[i] {
            '(' => {
                depth += 1;
                if depth > MAX_VARIATION_DEPTH {
                    return Err(Error::new("variations are nested too deeply"));
                }
            }
            ')' => {
                depth -= 1;
                if depth == 0 {
                    return Ok(i + 1);
                }
            }
            '{' => {
                i = skip_comment(chars, i)?;
                continue;
            }
            ';' => {
                i = skip_line(chars, i);
                continue;
            }
            _ => {}
        }
        i += 1;
    }
    Err(Error::new("unterminated variation in PGN"))
}

fn read_header(chars: &[char], mut i: usize) -> Result<(String, String, usize), Error> {
    let bad = || Error::new("bad PGN header");
    i += 1; // [
    while i < chars.len() && chars[i].is_whitespace() {
        i += 1;
    }
    let name_start = i;
    while i < chars.len() && (chars[i].is_ascii_alphanumeric() || chars[i] == '_') {
        i += 1;
    }
    let name: String = chars[name_start..i].iter().collect();
    if name.is_empty() || name.len() > MAX_HEADER_NAME {
        return Err(bad());
    }
    while i < chars.len() && chars[i].is_whitespace() {
        i += 1;
    }
    if chars.get(i) != Some(&'"') {
        return Err(bad());
    }
    i += 1;
    let mut value = String::new();
    loop {
        match chars.get(i) {
            None | Some('\n') => return Err(bad()),
            Some('\\') if matches!(chars.get(i + 1), Some('"' | '\\')) => {
                value.push(chars[i + 1]);
                i += 2;
            }
            Some('"') => {
                i += 1;
                break;
            }
            Some(&c) => {
                if !c.is_control() {
                    value.push(c);
                }
                i += 1;
            }
        }
        if value.len() > MAX_HEADER_VALUE {
            return Err(bad());
        }
    }
    while i < chars.len() && chars[i].is_whitespace() && chars[i] != '\n' {
        i += 1;
    }
    if chars.get(i) != Some(&']') {
        return Err(bad());
    }
    Ok((name, value, i + 1))
}

/// `12.` `12...` `12.e4` → `` `` `e4`
fn strip_move_number(token: &str) -> &str {
    let digits = token.bytes().take_while(u8::is_ascii_digit).count();
    if digits > 0 && token[digits..].starts_with('.') {
        token[digits..].trim_start_matches('.')
    } else {
        token
    }
}

/// Writes a game as PGN. `FEN` and `SetUp` headers are produced from the start
/// position; given ones are ignored so the text always matches the moves.
pub fn write(headers: &[(String, String)], start: &Position, moves: &[Move]) -> Result<String, Error> {
    if moves.len() > MAX_PLIES || headers.len() > MAX_HEADERS {
        return Err(Error::new("game is too long"));
    }
    let mut game = Game::new(start.clone());
    for &mv in moves {
        if !game.current().legal_moves().contains(&mv) {
            return Err(Error::new(format!("illegal move {mv}")));
        }
        game.play(mv);
    }

    let mut text = String::new();
    let mut result = "*".to_string();
    for (name, value) in headers {
        if name == "FEN" || name == "SetUp" {
            continue;
        }
        if name.is_empty() || name.len() > MAX_HEADER_NAME || !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
            return Err(Error::new("bad PGN header name"));
        }
        if name == "Result" {
            if !RESULTS.contains(&value.as_str()) {
                return Err(Error::new("bad PGN result"));
            }
            result = value.clone();
        }
        let clean: String = value.chars().filter(|c| !c.is_control()).take(MAX_HEADER_VALUE).collect();
        text.push_str(&format!("[{name} \"{}\"]\n", clean.replace('\\', "\\\\").replace('"', "\\\"")));
    }
    let fen = start.to_fen();
    if fen != START_FEN {
        text.push_str(&format!("[SetUp \"1\"]\n[FEN \"{fen}\"]\n"));
    }
    if !text.is_empty() {
        text.push('\n');
    }

    let mut words = Vec::with_capacity(moves.len() * 3 / 2 + 1);
    let mut number = start.fullmove();
    let mut white = start.side() == crate::types::Color::White;
    for (i, san) in game.sans().into_iter().enumerate() {
        if white {
            words.push(format!("{number}. {san}"));
        } else if i == 0 {
            words.push(format!("{number}... {san}"));
        } else {
            words.push(san);
        }
        if !white {
            number += 1;
        }
        white = !white;
    }
    words.push(result);

    let mut line_len = 0;
    for word in words {
        if line_len > 0 && line_len + 1 + word.len() > 80 {
            text.push('\n');
            line_len = 0;
        } else if line_len > 0 {
            text.push(' ');
            line_len += 1;
        }
        text.push_str(&word);
        line_len += word.len();
    }
    Ok(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_comments_variations_and_numbers() {
        let text = r#"[Event "Test \"quoted\""]
[White "A"]
% escaped line
1. e4 {best by test} e5 (1... c5 2. Nf3 (2. c3) d6) 2.Nf3 $1 Nc6!? ; comment
3. Bb5 a6 1-0 4. Nf6 extra text ignored"#;
        let pgn = read(text).unwrap();
        assert_eq!(pgn.header("Event"), Some("Test \"quoted\""));
        assert_eq!(pgn.game.sans(), ["e4", "e5", "Nf3", "Nc6", "Bb5", "a6"]);
        assert_eq!(pgn.result.as_deref(), Some("1-0"));
        // Text after the result belongs to the next game and is not read.
    }

    #[test]
    fn reads_fen_header() {
        let pgn = read("[SetUp \"1\"]\n[FEN \"7k/P7/8/8/8/8/8/4K3 w - - 0 1\"]\n\n1. a8=N *").unwrap();
        assert_eq!(pgn.game.sans(), ["a8=N"]);
        assert_eq!(pgn.game.current().to_fen(), "N6k/8/8/8/8/8/8/4K3 b - - 0 1");
    }

    #[test]
    fn write_then_read_round_trip() {
        let mut game = Game::new(Position::default());
        for san in ["e4", "a6", "e5", "d5", "exd6", "exd6", "Nf3", "Nf6", "Be2", "Be7", "O-O"] {
            game.play_san(san).unwrap();
        }
        let headers = vec![("White".to_string(), "Игрок \"1\"".to_string()), ("Result".to_string(), "*".to_string())];
        let text = write(&headers, game.start(), game.moves()).unwrap();
        assert!(text.starts_with("[White \"Игрок \\\"1\\\"\"]\n[Result \"*\"]\n\n1. e4 a6 2. e5 d5 3. exd6"));
        let back = read(&text).unwrap();
        assert_eq!(back.header("White"), Some("Игрок \"1\""));
        assert_eq!(back.game.moves(), game.moves());
        assert_eq!(back.game.current(), game.current());
    }

    #[test]
    fn black_to_move_start() {
        let start = Position::from_fen("4k3/8/8/8/8/8/4P3/4K3 b - - 0 12").unwrap();
        let mut game = Game::new(start.clone());
        game.play_san("Kd7").unwrap();
        game.play_san("e4").unwrap();
        let text = write(&[], &start, game.moves()).unwrap();
        assert_eq!(text, "[SetUp \"1\"]\n[FEN \"4k3/8/8/8/8/8/4P3/4K3 b - - 0 12\"]\n\n12... Kd7 13. e4 *");
        assert_eq!(read(&text).unwrap().game.moves(), game.moves());
    }

    #[test]
    fn long_games_wrap_lines() {
        let mut game = Game::new(Position::default());
        for _ in 0..10 {
            for san in ["Nf3", "Nf6", "Ng1", "Ng8"] {
                game.play_san(san).unwrap();
            }
        }
        let text = write(&[], game.start(), game.moves()).unwrap();
        assert!(text.lines().all(|line| line.len() <= 80));
        assert_eq!(read(&text).unwrap().game.moves().len(), 40);
    }

    #[test]
    fn rejects_bad_input() {
        for text in [
            "1. e4 e4",
            "1. e4 { open comment",
            "1. e4 (1. d4",
            "1. e4 )",
            "[Event \"open",
            "[Event open]",
            "[FEN \"bad\"]\n1. e4",
            &"(".repeat(100),
            &"a".repeat(MAX_PGN_BYTES + 1),
        ] {
            assert!(read(text).is_err(), "{}", &text[..text.len().min(40)]);
        }
        assert!(write(&[("Bad Name".into(), "x".into())], &Position::default(), &[]).is_err());
        assert!(write(&[("Result".into(), "2-0".into())], &Position::default(), &[]).is_err());
    }

    #[test]
    fn never_panics_on_noise() {
        // Deterministic pseudo-random text built from PGN-like pieces.
        let pieces = ["1.", "e4", "{", "}", "(", ")", "[", "]", "\"", "\\", "$", ";", "\n", " ", "O-O", "=Q", "x", "N", "Ж", "%", "1-0"];
        let mut state = 0x1234_5678u64;
        for _ in 0..3000 {
            let mut text = String::new();
            for _ in 0..(state % 40) {
                state = state.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
                text.push_str(pieces[(state >> 33) as usize % pieces.len()]);
            }
            let _ = read(&text);
            state = state.wrapping_add(1);
        }
    }
}
