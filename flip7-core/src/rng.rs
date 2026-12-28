//! Where randomness comes from. Every shuffle and every bot decision gets its
//! own generator derived from the game seed, so a game's cards depend only on
//! its seed and never on how often a bot asked for a random number.

use chacha20::ChaCha12Rng;
use rand::SeedableRng;

fn derive(seed: u64, purpose: &[u8; 8], a: u64, b: u64) -> u64 {
    fn mix(mut z: u64) -> u64 {
        z = z.wrapping_add(0x9e37_79b9_7f4a_7c15);
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }
    mix(mix(mix(seed ^ u64::from_le_bytes(*purpose)) ^ a) ^ b)
}

/// Generator for the `index`th shuffle of a game.
pub fn shuffle_rng(game_seed: u64, index: u64) -> ChaCha12Rng {
    ChaCha12Rng::seed_from_u64(derive(game_seed, b"shuffle\0", index, 0))
}

/// Generator handed to a bot for the decision before action `action_index`.
pub fn strategy_rng(game_seed: u64, action_index: u64, seat: usize) -> ChaCha12Rng {
    ChaCha12Rng::seed_from_u64(derive(game_seed, b"strategy", action_index, seat as u64))
}
