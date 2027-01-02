//! The models' places: each question that [`crate::walk`] and [`crate::places`] ask has a block of contexts, one for each
//! circumstance that changes the answer much.

use crate::tile::LAYERS;

/// Contexts of a [`Coder::number`] and of a [`Coder::signed`].
pub const N: usize = 16;
pub const S: usize = 17;
pub const L: usize = LAYERS.len();
/// Kinds of geometry (0 is none).
pub const K: usize = 4;

macro_rules! contexts {
    ($($name:ident $n:expr;)*) => { contexts!(@ 0; $($name $n;)*); };
    (@ $at:expr; $name:ident $n:expr; $($rest:tt)*) => {
        pub const $name: usize = $at;
        contexts!(@ $at + $n; $($rest)*);
    };
    (@ $at:expr;) => { pub const CONTEXTS: usize = $at; };
}
contexts! {
    POINTS_BITS 1;
    LAYER L;
    FEATURES L * N;
    // a feature's shape
    SAME L * 2;
    SHAPE L * (1 + 16 + 256);
    OWN_SHAPE N;
    OWN_KIND 1;
    OWN_COUNT N;
    OWN_KEY L * 4 * N;
    OWN_SLOT L * 8;
    OWN_VALUE L * 8 * N;
    OWN_LENGTH N;
    // its id
    ID_TYPE L;
    ID_RISES L * 3;
    ID_STEP L * 3;
    // its other attributes
    SAID L * 8 * 2;
    SAID_BACK 2 * N;
    HOUSE_PLAIN 1;
    HOUSE_NEAR 1;
    HOUSE_STEP 4 * S;
    HOUSE_NEW N;
    HOUSE_END 1;
    HOUSE_LETTER 1 + 16;
    HEIGHT 16;
    HEIGHT_NUMBER 3 * N;
    INTEGER S;
    // its parts, and where they start
    PARTS L * K * N;
    POINTS L * K * N;
    ADDRESS 2;
    ADDRESS_SKIP S;
    ADDRESS_OFF 1;
    START L * 2;
    START_FAR L * 3 * 8 * S;
    START_ROW 2 * 3;
    START_BACK L * N;
    // steps along known points, any others, and those of buildings
    WAY L * 3 * 4;
    SECTOR L * 4 * 4 * 2;
    LARGE L * 8 * 2 * N;
    SMALL 5 * 16;
    SLOPE L * 3 * 8;
    LAST_CORNER 3;
    FIRST_TURN 9;
    TURN 2 * 3 * 36;
    AS_BEFORE 2 * 4;
    WALL 4 * 16 * N;
    OFF 4 * 6 * S;
    // from here on they don't adapt
    NAME 1024 * 17;
    LABEL 256 * 17;
}
pub const STILL_FROM: usize = NAME;
