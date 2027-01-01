//! Terrain tiles as PNG: larger than WebP, and much faster to make.

use openwebmap_tiles::convert::Result;

/// An image of red, green and blue, `width` pixels wide. Each row is the difference to the one above ("up"): on
/// terrain tiles that was smaller and faster than PNG's other predictions, also than the best one for each row.
pub fn encode(rgb: &[u8], width: usize, level: i32) -> Result<Vec<u8>> {
    let stride = width * 3;
    let mut rows = Vec::with_capacity(rgb.len() + rgb.len() / stride);
    let nothing = vec![0; stride];
    for (i, row) in rgb.chunks_exact(stride).enumerate() {
        let above = if i > 0 { &rgb[(i - 1) * stride..][..stride] } else { &nothing };
        rows.push(2);
        rows.extend(row.iter().zip(above).map(|(a, b)| a.wrapping_sub(*b)));
    }
    let level = libdeflater::CompressionLvl::new(level).map_err(|_| "no such level")?;
    let mut c = libdeflater::Compressor::new(level);
    let mut data = vec![0; c.zlib_compress_bound(rows.len())];
    let n = c.zlib_compress(&rows, &mut data).map_err(|e| format!("zlib: {e:?}"))?;
    let mut head = Vec::new();
    head.extend((width as u32).to_be_bytes());
    head.extend(((rgb.len() / stride) as u32).to_be_bytes());
    // 8 bits, red green blue, and the only ways there are to pack, filter and not interlace
    head.extend([8, 2, 0, 0, 0]);
    let mut out = b"\x89PNG\r\n\x1a\n".to_vec();
    for (name, bytes) in [(b"IHDR", &head[..]), (b"IDAT", &data[..n]), (b"IEND", &[])] {
        out.extend((bytes.len() as u32).to_be_bytes());
        let from = out.len();
        out.extend(name);
        out.extend(bytes);
        out.extend(libdeflater::crc32(&out[from..]).to_be_bytes());
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Takes the prediction off again.
    fn decoded(png: &[u8], width: usize, height: usize) -> Vec<u8> {
        let length = u32::from_be_bytes(png[33..37].try_into().unwrap()) as usize;
        assert_eq!(&png[37..41], b"IDAT");
        let mut rows = vec![0; (width * 3 + 1) * height];
        let n = libdeflater::Decompressor::new().zlib_decompress(&png[41..41 + length], &mut rows).unwrap();
        assert_eq!(n, rows.len());
        let mut out: Vec<u8> = vec![];
        for row in rows.chunks(width * 3 + 1) {
            assert_eq!(row[0], 2);
            for x in &row[1..] {
                let above = out.len().checked_sub(width * 3).map_or(0, |i| out[i]);
                out.push(x.wrapping_add(above));
            }
        }
        out
    }

    #[test]
    fn comes_back() {
        let rgb: Vec<u8> =
            (0..40 * 30 * 3u32).map(|i| (i.wrapping_mul(2_654_435_761) >> (i / 120)) as u8).collect();
        let png = encode(&rgb, 40, 6).unwrap();
        assert!(decoded(&png, 40, 30) == rgb);
        assert_eq!(&png[16..24], [0, 0, 0, 40, 0, 0, 0, 30]);
    }
}
