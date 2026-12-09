//! The fixed, versioned set of start positions for tournament matches (brief §8):
//! both games of a match start from the same opening, each bot plays it once with white.

pub const VERSION: &str = "openings-v1";

pub const OPENINGS: [(&str, &str); 16] = [
    ("Итальянская партия", "e2e4 e7e5 g1f3 b8c6 f1c4 f8c5"),
    ("Испанская партия", "e2e4 e7e5 g1f3 b8c6 f1b5 a7a6"),
    ("Сицилианская защита", "e2e4 c7c5 g1f3 d7d6 d2d4 c5d4 f3d4 g8f6 b1c3 a7a6"),
    ("Французская защита", "e2e4 e7e6 d2d4 d7d5 b1c3 g8f6"),
    ("Защита Каро — Канн", "e2e4 c7c6 d2d4 d7d5 b1c3 d5e4 c3e4 c8f5"),
    ("Ферзевый гамбит", "d2d4 d7d5 c2c4 e7e6 b1c3 g8f6"),
    ("Славянская защита", "d2d4 d7d5 c2c4 c7c6 g1f3 g8f6"),
    ("Староиндийская защита", "d2d4 g8f6 c2c4 g7g6 b1c3 f8g7 e2e4 d7d6"),
    ("Защита Нимцовича", "d2d4 g8f6 c2c4 e7e6 b1c3 f8b4"),
    ("Английское начало", "c2c4 e7e5 b1c3 g8f6 g2g3 d7d5"),
    ("Скандинавская защита", "e2e4 d7d5 e4d5 d8d5 b1c3 d5a5"),
    ("Защита Пирца", "e2e4 d7d6 d2d4 g8f6 b1c3 g7g6"),
    ("Лондонская система", "d2d4 d7d5 g1f3 g8f6 c1f4 e7e6"),
    ("Шотландская партия", "e2e4 e7e5 g1f3 b8c6 d2d4 e5d4 f3d4 g8f6"),
    ("Начало Рети", "g1f3 d7d5 g2g3 g8f6 f1g2 e7e6"),
    ("Защита Грюнфельда", "d2d4 g8f6 c2c4 g7g6 b1c3 d7d5"),
];

pub fn moves(index: usize) -> Vec<String> {
    OPENINGS[index % OPENINGS.len()].1.split(' ').map(String::from).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_opening_is_legal_and_distinct() {
        let mut seen = std::collections::HashSet::new();
        for i in 0..OPENINGS.len() {
            let game = chess_core::Game::from_uci("startpos", &moves(i)).expect(OPENINGS[i].0);
            assert!(!game.status().game_over());
            assert_eq!(game.current().side(), chess_core::Color::White, "{}", OPENINGS[i].0);
            assert!(seen.insert(game.current().to_fen()));
        }
    }
}
