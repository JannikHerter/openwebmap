//! CRC-32 (the one of zip and gzip).

const TABLES: [[u32; 256]; 4] = tables();

const fn tables() -> [[u32; 256]; 4] {
    let mut t = [[0u32; 256]; 4];
    let mut i = 0;
    while i < 256 {
        let mut c = i as u32;
        let mut k = 0;
        while k < 8 {
            c = if c & 1 == 1 { 0xEDB8_8320 ^ (c >> 1) } else { c >> 1 };
            k += 1;
        }
        t[0][i] = c;
        i += 1;
    }
    let mut n = 1;
    while n < 4 {
        let mut i = 0;
        while i < 256 {
            let c = t[n - 1][i];
            t[n][i] = t[0][(c & 0xFF) as usize] ^ (c >> 8);
            i += 1;
        }
        n += 1;
    }
    t
}

pub fn crc32(data: &[u8]) -> u32 {
    let mut c = !0u32;
    let (fours, rest) = data.as_chunks::<4>();
    for b in fours {
        c ^= u32::from_le_bytes(*b);
        c = TABLES[3][(c & 0xFF) as usize]
            ^ TABLES[2][(c >> 8 & 0xFF) as usize]
            ^ TABLES[1][(c >> 16 & 0xFF) as usize]
            ^ TABLES[0][(c >> 24) as usize];
    }
    for b in rest {
        c = TABLES[0][((c ^ *b as u32) & 0xFF) as usize] ^ (c >> 8);
    }
    !c
}

#[cfg(test)]
mod tests {
    #[test]
    fn check_value() {
        assert_eq!(super::crc32(b"123456789"), 0xCBF4_3926);
        assert_eq!(super::crc32(b""), 0);
    }
}
