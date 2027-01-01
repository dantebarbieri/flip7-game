use std::fmt;

use crate::card::Card;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Flip7Error {
    NotEnoughPlayers { min: usize, got: usize },
    TooManyPlayers { max: usize, got: usize },
    GameAlreadyOver,
    UnexpectedAction { expected: &'static str },
    CannotStayWithoutCards,
    InvalidTarget { target: usize },
    InvalidDealer { dealer: usize },
    InvalidScriptedDeck { card: Card },
    UnknownCard(String),
    UnsupportedBot,
}

impl fmt::Display for Flip7Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NotEnoughPlayers { min, got } => {
                write!(f, "not enough players: need at least {min}, got {got}")
            }
            Self::TooManyPlayers { max, got } => {
                write!(f, "too many players: at most {max}, got {got}")
            }
            Self::GameAlreadyOver => write!(f, "game is already over"),
            Self::UnexpectedAction { expected } => {
                write!(f, "unexpected action: the game is waiting for {expected}")
            }
            Self::CannotStayWithoutCards => {
                write!(f, "cannot stay without a card in front of you")
            }
            Self::InvalidTarget { target } => write!(f, "player {target} is not a legal target"),
            Self::InvalidDealer { dealer } => write!(f, "player {dealer} cannot deal"),
            Self::InvalidScriptedDeck { card } => {
                write!(f, "scripted deck asks for too many copies of {card}")
            }
            Self::UnknownCard(code) => write!(f, "unknown card code: {code}"),
            Self::UnsupportedBot => {
                write!(f, "Grandmaster requires two players and Standard rules")
            }
        }
    }
}

impl std::error::Error for Flip7Error {}

pub type Result<T> = std::result::Result<T, Flip7Error>;
