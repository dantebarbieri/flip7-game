//! Where randomness comes from. Every shuffle and every bot decision gets its
//! own generator derived from the game seed, so a game's cards depend only on
//! its seed and never on how often a bot asked for a random number.

use std::fmt;

use chacha20::ChaCha12Rng;
use rand::SeedableRng;
use serde::{Deserialize, Deserializer, Serialize, Serializer, de};

/// What a game's cards come from.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Seed {
    /// For simulations, tests and games on one's own device. Few enough to
    /// search, so not for a game against others.
    Small(u64),
    /// 256 random bits, for online games. It is the key of a ChaCha stream
    /// cipher, and shuffles and bots read separate streams, so nothing seen in
    /// play says anything about the cards to come.
    Secret([u8; 32]),
}

const SHUFFLES: u64 = 1 << 56;
const DECISIONS: u64 = 2 << 56;

impl Seed {
    fn small_rng(seed: u64, purpose: &[u8; 8], a: u64, b: u64) -> ChaCha12Rng {
        ChaCha12Rng::seed_from_u64(derive(seed, purpose, a, b))
    }

    fn secret_rng(key: [u8; 32], stream: u64) -> ChaCha12Rng {
        let mut rng = ChaCha12Rng::from_seed(key);
        rng.set_stream(stream);
        rng
    }
}

impl From<u64> for Seed {
    fn from(seed: u64) -> Self {
        Self::Small(seed)
    }
}

/// Never shows a secret, so that no log or panic message can.
impl fmt::Debug for Seed {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Small(seed) => write!(f, "Seed({seed})"),
            Self::Secret(_) => f.write_str("Seed(secret)"),
        }
    }
}

/// A number, or 64 hexadecimal digits for a secret.
impl Serialize for Seed {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match self {
            Self::Small(seed) => serializer.serialize_u64(*seed),
            Self::Secret(key) => {
                let hex: String = key.iter().map(|byte| format!("{byte:02x}")).collect();
                serializer.serialize_str(&hex)
            }
        }
    }
}

impl<'de> Deserialize<'de> for Seed {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct Visitor;

        // The messages must not repeat the value.
        impl de::Visitor<'_> for Visitor {
            type Value = Seed;

            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("a whole number or 64 hexadecimal digits")
            }

            fn visit_u64<E: de::Error>(self, seed: u64) -> Result<Seed, E> {
                Ok(Seed::Small(seed))
            }

            fn visit_str<E: de::Error>(self, hex: &str) -> Result<Seed, E> {
                let bad = || E::custom("a seed must be 64 hexadecimal digits");
                if hex.len() != 64 || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
                    return Err(bad());
                }
                let mut key = [0; 32];
                for (i, byte) in key.iter_mut().enumerate() {
                    *byte = u8::from_str_radix(&hex[2 * i..2 * i + 2], 16).map_err(|_| bad())?;
                }
                Ok(Seed::Secret(key))
            }
        }

        deserializer.deserialize_any(Visitor)
    }
}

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
pub fn shuffle_rng(game_seed: Seed, index: u64) -> ChaCha12Rng {
    match game_seed {
        Seed::Small(seed) => Seed::small_rng(seed, b"shuffle\0", index, 0),
        Seed::Secret(key) => Seed::secret_rng(key, SHUFFLES | index),
    }
}

/// Generator handed to a bot for the decision before action `action_index`.
pub fn strategy_rng(game_seed: Seed, action_index: u64, seat: usize) -> ChaCha12Rng {
    match game_seed {
        Seed::Small(seed) => Seed::small_rng(seed, b"strategy", action_index, seat as u64),
        Seed::Secret(key) => Seed::secret_rng(key, DECISIONS | action_index << 8 | seat as u64),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rand::Rng;

    const KEY: [u8; 32] = [0xab; 32];

    fn first(mut rng: ChaCha12Rng) -> u64 {
        rng.next_u64()
    }

    #[test]
    fn every_purpose_has_its_own_numbers() {
        for seed in [Seed::Small(7), Seed::Secret(KEY)] {
            let mut seen = vec![first(shuffle_rng(seed, 0)), first(shuffle_rng(seed, 1))];
            for action in 0..3 {
                for seat in 0..8 {
                    seen.push(first(strategy_rng(seed, action, seat)));
                }
            }
            let count = seen.len();
            seen.sort_unstable();
            seen.dedup();
            assert_eq!(seen.len(), count);
            assert_eq!(first(shuffle_rng(seed, 1)), first(shuffle_rng(seed, 1)));
        }
    }

    #[test]
    fn seeds_survive_json_and_stay_out_of_messages() {
        for seed in [Seed::Small(u64::MAX), Seed::Secret(KEY)] {
            let json = serde_json::to_string(&seed).unwrap();
            assert_eq!(serde_json::from_str::<Seed>(&json).unwrap(), seed);
        }
        assert!(!format!("{:?}", Seed::Secret(KEY)).contains("ab"));
        for bad in ["\"feedface\"", "-5", "1.5", "null"] {
            let error = serde_json::from_str::<Seed>(bad).unwrap_err().to_string();
            assert!(!error.contains("feedface"), "{error}");
        }
    }
}
