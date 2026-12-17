//! Crockford Base32 (no padding) used for human-typable license keys.

const ALPHABET: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";

pub fn encode(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 8 / 5 + 1);
    let mut buffer: u32 = 0;
    let mut bits = 0u32;
    for &byte in bytes {
        buffer = (buffer << 8) | u32::from(byte);
        bits += 8;
        while bits >= 5 {
            bits -= 5;
            out.push(ALPHABET[((buffer >> bits) & 0x1F) as usize] as char);
        }
    }
    if bits > 0 {
        out.push(ALPHABET[((buffer << (5 - bits)) & 0x1F) as usize] as char);
    }
    out
}

fn decode_char(ch: char) -> Option<u32> {
    let upper = ch.to_ascii_uppercase();
    let normalized = match upper {
        'O' => '0',
        'I' | 'L' => '1',
        other => other,
    };
    ALPHABET
        .iter()
        .position(|&a| a as char == normalized)
        .map(|p| p as u32)
}

/// Decodes Crockford Base32, ignoring `-` separators and whitespace.
pub fn decode(text: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(text.len() * 5 / 8);
    let mut buffer: u32 = 0;
    let mut bits = 0u32;
    for ch in text.chars() {
        if ch == '-' || ch.is_whitespace() {
            continue;
        }
        let value = decode_char(ch)?;
        buffer = (buffer << 5) | value;
        bits += 5;
        if bits >= 8 {
            bits -= 8;
            out.push(((buffer >> bits) & 0xFF) as u8);
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrips_arbitrary_bytes() {
        for len in 0..80usize {
            let data: Vec<u8> = (0..len).map(|i| (i * 37 + 11) as u8).collect();
            let encoded = encode(&data);
            assert_eq!(decode(&encoded).expect("decode"), data, "len {len}");
        }
    }

    #[test]
    fn tolerates_separators_case_and_lookalikes() {
        let data = b"ApiForge";
        let encoded = encode(data);
        let mangled: String = encoded
            .chars()
            .enumerate()
            .flat_map(|(i, c)| {
                let c = if c == '0' { 'o' } else { c.to_ascii_lowercase() };
                if i % 5 == 4 { vec![c, '-'] } else { vec![c] }
            })
            .collect();
        assert_eq!(decode(&mangled).expect("decode"), data);
        assert!(decode("U!").is_none());
    }
}
