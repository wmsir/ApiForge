use std::collections::HashMap;

const WAL_MAGIC_LE: u32 = 0x377f_0682;
const WAL_MAGIC_BE: u32 = 0x377f_0683;
const WAL_HDR_LEN: usize = 32;
const WAL_FRAME_HDR_LEN: usize = 24;
const MAX_WAL_DB_BYTES: usize = 64 * 1024 * 1024;

/// Applies committed frames from a SQLite `-wal` file onto a copy of `db_bytes`.
///
/// Validates the 32-byte WAL header magic (`0x377f0682` / `0x377f0683`), page size,
/// and per-frame salt match, replaying frames up to the last valid commit marker
/// (`db_size_after_commit > 0`) while discarding trailing uncommitted frames.
pub fn apply_sqlite_wal_overlay(db_bytes: &[u8], wal_bytes: &[u8], page_size: usize) -> Vec<u8> {
    if page_size < 512 || !page_size.is_power_of_two() || wal_bytes.len() < WAL_HDR_LEN {
        return db_bytes.to_vec();
    }
    let magic = u32::from_be_bytes([wal_bytes[0], wal_bytes[1], wal_bytes[2], wal_bytes[3]]);
    if magic != WAL_MAGIC_LE && magic != WAL_MAGIC_BE {
        return db_bytes.to_vec();
    }
    let wal_ps = u32::from_be_bytes([wal_bytes[8], wal_bytes[9], wal_bytes[10], wal_bytes[11]]) as usize;
    if wal_ps != 0 && wal_ps != page_size {
        return db_bytes.to_vec();
    }
    let salt1 = &wal_bytes[16..20];
    let salt2 = &wal_bytes[20..24];
    let frame_stride = WAL_FRAME_HDR_LEN + page_size;

    let mut committed: HashMap<usize, &[u8]> = HashMap::new();
    let mut pending: Vec<(usize, &[u8])> = Vec::new();
    let mut final_db_pages: Option<usize> = None;
    let mut pos = WAL_HDR_LEN;

    while let Some(frame) = wal_bytes.get(pos..pos.saturating_add(frame_stride)) {
        pos += frame_stride;
        if &frame[8..12] != salt1 || &frame[12..16] != salt2 {
            break;
        }
        let page_no = u32::from_be_bytes([frame[0], frame[1], frame[2], frame[3]]) as usize;
        let db_size = u32::from_be_bytes([frame[4], frame[5], frame[6], frame[7]]) as usize;
        if page_no == 0 {
            break;
        }
        pending.push((page_no, &frame[WAL_FRAME_HDR_LEN..]));
        if db_size > 0 {
            for (pg, payload) in pending.drain(..) {
                committed.insert(pg, payload);
            }
            final_db_pages = Some(db_size);
        }
    }

    let Some(db_pages) = final_db_pages else {
        return db_bytes.to_vec();
    };
    let target_len = db_pages.saturating_mul(page_size).min(MAX_WAL_DB_BYTES);
    let mut out = db_bytes.to_vec();
    if out.len() < target_len {
        out.resize(target_len, 0);
    }
    for (page_no, payload) in committed {
        let Some(start) = page_no.checked_sub(1).and_then(|p| p.checked_mul(page_size)) else {
            continue;
        };
        let Some(end) = start.checked_add(page_size) else {
            continue;
        };
        if end <= out.len() && end <= target_len {
            out[start..end].copy_from_slice(payload);
        }
    }
    if target_len > 0 && out.len() > target_len {
        out.truncate(target_len);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn build_wal_header(magic: u32, page_size: usize, s1: [u8; 4], s2: [u8; 4]) -> Vec<u8> {
        let mut h = vec![0u8; WAL_HDR_LEN];
        h[0..4].copy_from_slice(&magic.to_be_bytes());
        h[4..8].copy_from_slice(&3_007_000u32.to_be_bytes());
        h[8..12].copy_from_slice(&(page_size as u32).to_be_bytes());
        h[16..20].copy_from_slice(&s1);
        h[20..24].copy_from_slice(&s2);
        h
    }

    fn build_wal_frame(page_no: u32, db_size: u32, s1: [u8; 4], s2: [u8; 4], payload: &[u8]) -> Vec<u8> {
        let mut f = vec![0u8; WAL_FRAME_HDR_LEN + payload.len()];
        f[0..4].copy_from_slice(&page_no.to_be_bytes());
        f[4..8].copy_from_slice(&db_size.to_be_bytes());
        f[8..12].copy_from_slice(&s1);
        f[12..16].copy_from_slice(&s2);
        f[WAL_FRAME_HDR_LEN..].copy_from_slice(payload);
        f
    }

    #[test]
    fn overlays_committed_wal_pages_and_ignores_uncommitted_or_mismatched_salt() {
        let ps = 512usize;
        let db = vec![0x11u8; ps * 2];
        let (s1, s2) = ([1, 2, 3, 4], [5, 6, 7, 8]);
        let mut wal = build_wal_header(WAL_MAGIC_LE, ps, s1, s2);
        wal.extend_from_slice(&build_wal_frame(2, 2, s1, s2, &vec![0x22u8; ps]));
        wal.extend_from_slice(&build_wal_frame(1, 0, s1, s2, &vec![0x99u8; ps])); // uncommitted
        wal.extend_from_slice(&build_wal_frame(2, 2, [9, 9, 9, 9], s2, &vec![0xAAu8; ps])); // bad salt

        let merged = apply_sqlite_wal_overlay(&db, &wal, ps);
        assert_eq!(merged.len(), ps * 2);
        assert!(merged[..ps].iter().all(|&b| b == 0x11));
        assert!(merged[ps..].iter().all(|&b| b == 0x22));

        // Invalid magic leaves DB untouched.
        let bad_wal = build_wal_header(0xdead_beef, ps, s1, s2);
        assert_eq!(apply_sqlite_wal_overlay(&db, &bad_wal, ps), db);
    }
}
