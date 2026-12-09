//! Zobrist keys for position hashing (repetitions, transposition tables).
//! Generated at compile time from a fixed seed, so keys are stable across
//! builds and platforms.

pub struct Keys {
    pub pieces: [[[u64; 64]; 6]; 2],
    pub side: u64,
    pub castling: [u64; 16],
    pub en_passant: [u64; 8],
}

const fn splitmix(state: u64) -> (u64, u64) {
    let state = state.wrapping_add(0x9E37_79B9_7F4A_7C15);
    let mut z = state;
    z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    (state, z ^ (z >> 31))
}

const fn build() -> Keys {
    let mut keys = Keys { pieces: [[[0; 64]; 6]; 2], side: 0, castling: [0; 16], en_passant: [0; 8] };
    let mut state = 0x0C4E_55C0_DE00_0001u64;
    let mut c = 0;
    while c < 2 {
        let mut k = 0;
        while k < 6 {
            let mut s = 0;
            while s < 64 {
                let (next, value) = splitmix(state);
                state = next;
                keys.pieces[c][k][s] = value;
                s += 1;
            }
            k += 1;
        }
        c += 1;
    }
    let (next, value) = splitmix(state);
    state = next;
    keys.side = value;
    let mut i = 0;
    while i < 16 {
        let (next, value) = splitmix(state);
        state = next;
        keys.castling[i] = value;
        i += 1;
    }
    let mut f = 0;
    while f < 8 {
        let (next, value) = splitmix(state);
        state = next;
        keys.en_passant[f] = value;
        f += 1;
    }
    keys
}

pub static KEYS: Keys = build();
