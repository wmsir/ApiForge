#[path = "db_sqlite_sql.rs"]
pub mod db_sqlite_sql;
#[path = "db_sqlite_wal.rs"]
pub mod db_sqlite_wal;

use std::collections::HashMap;

use serde_json::{json, Map, Value};

use crate::error::ApiForgeError;
use crate::net::aws_sigv4::hex_lower;
use db_sqlite_sql::{eval_sqlite_sql, eval_sqlite_sql_with_tables};

const SQLITE_MAGIC: &[u8; 16] = b"SQLite format 3\0";
const MAX_ROWS: usize = 500;
const MAX_SCAN_ROWS: usize = 10_000;
const MAX_COLS: usize = 512;
const MAX_TREE_DEPTH: u8 = 16;
const MAX_OVERFLOW_PAGES: usize = 64;

/// Reads a SQLite 1-to-9 byte big-endian varint from `buf` at `*pos`.
pub fn read_sqlite_varint(buf: &[u8], pos: &mut usize) -> Option<i64> {
    let mut val: u64 = 0;
    for i in 0..9 {
        let &b = buf.get(*pos)?; *pos += 1;
        if i == 8 { return Some(((val << 8) | u64::from(b)) as i64); }
        val = (val << 7) | u64::from(b & 0x7f);
        if b & 0x80 == 0 { return Some(val as i64); }
    }
    Some(val as i64)
}

fn take<'a>(b: &'a [u8], p: &mut usize, n: usize) -> Option<&'a [u8]> {
    let end = p.checked_add(n)?; let s = b.get(*p..end)?; *p = end; Some(s)
}

/// Decodes a SQLite record payload (header serial types + body) into JSON values.
pub fn decode_sqlite_record(payload: &[u8]) -> Vec<Value> {
    let mut pos = 0usize;
    let Some(hdr_end) = read_sqlite_varint(payload, &mut pos).and_then(|n| usize::try_from(n).ok()) else { return Vec::new(); };
    if hdr_end < pos || hdr_end > payload.len() { return Vec::new(); }
    let mut serials = Vec::new();
    while pos < hdr_end && serials.len() < MAX_COLS {
        let Some(st) = read_sqlite_varint(payload, &mut pos).filter(|&v| v >= 0) else { break; };
        serials.push(st as u64);
    }
    let (mut body, mut vals) = (hdr_end, Vec::with_capacity(serials.len()));
    for st in serials {
        let val = match st {
            0 | 10 | 11 => Value::Null,
            8 => Value::from(0i64), 9 => Value::from(1i64),
            1 => { let Some(s) = take(payload, &mut body, 1) else { break; }; Value::from(i64::from(s[0] as i8)) }
            2 => { let Some(s) = take(payload, &mut body, 2) else { break; }; Value::from(i64::from(i16::from_be_bytes([s[0], s[1]]))) }
            3 => { let Some(s) = take(payload, &mut body, 3) else { break; }; Value::from(i64::from(i32::from_be_bytes([if s[0] & 0x80 != 0 { 0xff } else { 0 }, s[0], s[1], s[2]]))) }
            4 => { let Some(s) = take(payload, &mut body, 4) else { break; }; Value::from(i64::from(i32::from_be_bytes([s[0], s[1], s[2], s[3]]))) }
            5 => { let Some(s) = take(payload, &mut body, 6) else { break; }; let sg = if s[0] & 0x80 != 0 { 0xff } else { 0 }; Value::from(i64::from_be_bytes([sg, sg, s[0], s[1], s[2], s[3], s[4], s[5]])) }
            6 => { let Some(s) = take(payload, &mut body, 8) else { break; }; Value::from(i64::from_be_bytes([s[0], s[1], s[2], s[3], s[4], s[5], s[6], s[7]])) }
            7 => { let Some(s) = take(payload, &mut body, 8) else { break; }; serde_json::Number::from_f64(f64::from_be_bytes([s[0], s[1], s[2], s[3], s[4], s[5], s[6], s[7]])).map_or(Value::Null, Value::Number) }
            n => {
                let is_blob = n.is_multiple_of(2);
                let Ok(len) = usize::try_from((n - if is_blob { 12 } else { 13 }) / 2) else { break; };
                let Some(slice) = take(payload, &mut body, len) else { break; };
                Value::String(if is_blob { format!("0x{}", hex_lower(slice)) } else { String::from_utf8_lossy(slice).into_owned() })
            }
        };
        vals.push(val);
    }
    vals
}

fn page_slice(file_bytes: &[u8], page_no: usize, page_size: usize) -> Option<&[u8]> {
    if page_no == 0 || page_size < 512 { return None; }
    let start = page_no.checked_sub(1)?.checked_mul(page_size)?;
    file_bytes.get(start..start.checked_add(page_size)?)
}

fn assemble_overflow_payload(file_bytes: &[u8], page: &[u8], pos: usize, plen: usize, local_len: usize, sizes: (usize, usize)) -> Vec<u8> {
    let (page_size, usable) = sizes;
    let local_end = pos.saturating_add(local_len).min(page.len());
    let mut out = Vec::with_capacity(plen.min(local_len + MAX_OVERFLOW_PAGES * usable));
    out.extend_from_slice(&page[pos..local_end]);
    let Some(ptr) = page.get(local_end..local_end + 4) else { return out; };
    let mut next_pg = u32::from_be_bytes([ptr[0], ptr[1], ptr[2], ptr[3]]) as usize;
    let ovf_cap = usable.saturating_sub(4);
    let mut visited = [0usize; MAX_OVERFLOW_PAGES];
    for hop in 0..MAX_OVERFLOW_PAGES {
        if out.len() >= plen || next_pg == 0 || ovf_cap == 0 || visited[..hop].contains(&next_pg) { break; }
        visited[hop] = next_pg;
        let Some(ovf) = page_slice(file_bytes, next_pg, page_size).filter(|o| o.len() >= 4) else { break; };
        let nxt = u32::from_be_bytes([ovf[0], ovf[1], ovf[2], ovf[3]]) as usize;
        let need = (plen - out.len()).min(ovf_cap).min(ovf.len() - 4);
        out.extend_from_slice(&ovf[4..4 + need]);
        next_pg = nxt;
    }
    out
}

/// Parses a single SQLite3 Leaf-Table B-Tree page (`0x0D`), supporting overflow page chains.
pub fn parse_sqlite_leaf_table_page(file_bytes: &[u8], page_no: usize, page_size: usize) -> Vec<(i64, Vec<Value>)> {
    let Some(page) = page_slice(file_bytes, page_no, page_size) else { return Vec::new(); };
    let hdr_off = if page_no == 1 { 100 } else { 0 };
    if hdr_off + 8 > page.len() || page[hdr_off] != 0x0d { return Vec::new(); }
    let cell_count = usize::from(u16::from_be_bytes([page[hdr_off + 3], page[hdr_off + 4]]));
    let usable = page_size.saturating_sub(usize::from(file_bytes.get(20).copied().unwrap_or(0)));
    let max_local = usable.saturating_sub(35);
    let mut rows = Vec::with_capacity(cell_count.min(MAX_SCAN_ROWS));
    for idx in 0..cell_count.min(4096) {
        let Some(pb) = page.get(hdr_off + 8 + idx * 2..hdr_off + 10 + idx * 2) else { break; };
        let mut pos = usize::from(u16::from_be_bytes([pb[0], pb[1]]));
        if pos < hdr_off || pos >= page.len() { continue; }
        let Some(plen) = read_sqlite_varint(page, &mut pos).and_then(|v| usize::try_from(v).ok()) else { continue; };
        let Some(rowid) = read_sqlite_varint(page, &mut pos) else { continue; };
        if plen <= max_local || usable <= 35 {
            rows.push((rowid, decode_sqlite_record(&page[pos..pos.saturating_add(plen).min(page.len())])));
        } else {
            let m = ((usable.saturating_sub(12)) * 32 / 255).saturating_sub(23);
            let k = m + (plen.saturating_sub(m) % usable.saturating_sub(4).max(1));
            let local_len = if k <= max_local { k } else { m };
            rows.push((rowid, decode_sqlite_record(&assemble_overflow_payload(file_bytes, page, pos, plen, local_len, (page_size, usable)))));
        }
    }
    rows
}

fn collect_table_rows(file_bytes: &[u8], page_no: usize, page_size: usize, depth: u8, out: &mut Vec<(i64, Vec<Value>)>) {
    if depth >= MAX_TREE_DEPTH || out.len() >= MAX_SCAN_ROWS { return; }
    let Some(page) = page_slice(file_bytes, page_no, page_size) else { return; };
    let hdr_off = if page_no == 1 { 100 } else { 0 };
    match page.get(hdr_off).copied() {
        Some(0x0d) => for row in parse_sqlite_leaf_table_page(file_bytes, page_no, page_size) { if out.len() >= MAX_SCAN_ROWS { break; } out.push(row); },
        Some(0x05) if hdr_off + 12 <= page.len() => {
            let count = usize::from(u16::from_be_bytes([page[hdr_off + 3], page[hdr_off + 4]]));
            let right = u32::from_be_bytes([page[hdr_off + 8], page[hdr_off + 9], page[hdr_off + 10], page[hdr_off + 11]]) as usize;
            for idx in 0..count {
                if out.len() >= MAX_SCAN_ROWS { return; }
                let Some(pb) = page.get(hdr_off + 12 + idx * 2..hdr_off + 14 + idx * 2) else { break; };
                let off = usize::from(u16::from_be_bytes([pb[0], pb[1]]));
                if let Some(cb) = page.get(off..off + 4) {
                    let child = u32::from_be_bytes([cb[0], cb[1], cb[2], cb[3]]) as usize;
                    if child != page_no { collect_table_rows(file_bytes, child, page_size, depth + 1, out); }
                }
            }
            if right != page_no { collect_table_rows(file_bytes, right, page_size, depth + 1, out); }
        }
        _ => {}
    }
}

fn unquote_ident(s: &str) -> String {
    let t = s.trim();
    if t.len() >= 2 && matches!((t.as_bytes()[0], t.as_bytes()[t.len() - 1]), (b'"', b'"') | (b'`', b'`') | (b'[', b']') | (b'\'', b'\'')) {
        t[1..t.len() - 1].to_string()
    } else { t.to_string() }
}

fn extract_select_table(sql: &str) -> Option<String> {
    let cleaned = sql.trim().trim_end_matches(';').trim();
    let bytes = cleaned.as_bytes();
    if bytes.len() < 12 || !bytes.get(..6).is_some_and(|p| p.eq_ignore_ascii_case(b"select")) { return None; }
    let from_end = (6..bytes.len().saturating_sub(4)).find(|&i| {
        (bytes[i - 1].is_ascii_whitespace() || bytes[i - 1] == b')')
            && bytes.get(i + 4).is_some_and(u8::is_ascii_whitespace)
            && bytes[i..i + 4].eq_ignore_ascii_case(b"from")
    })? + 4;
    let rest = cleaned[from_end..].trim_start();
    let end = rest.find(|c: char| c.is_ascii_whitespace() || matches!(c, ';' | ',' | '(' | ')')).unwrap_or(rest.len());
    let name = unquote_ident(rest[..end].rsplit('.').next().unwrap_or(&rest[..end]));
    if name.is_empty() { None } else { Some(name) }
}

fn parse_create_table_columns(ddl: &str) -> (Vec<String>, Option<usize>) {
    let (Some(open), Some(close)) = (ddl.find('('), ddl.rfind(')')) else { return (Vec::new(), None); };
    if close <= open { return (Vec::new(), None); }
    let (mut parts, mut cur, mut depth, mut quote) = (Vec::new(), String::new(), 0usize, None::<char>);
    for ch in ddl[open + 1..close].chars() {
        if let Some(q) = quote { cur.push(ch); if ch == q { quote = None; } }
        else if matches!(ch, '\'' | '"' | '`') { quote = Some(ch); cur.push(ch); }
        else if ch == '(' { depth += 1; cur.push(ch); }
        else if ch == ')' { depth = depth.saturating_sub(1); cur.push(ch); }
        else if ch == ',' && depth == 0 { parts.push(std::mem::take(&mut cur)); }
        else { cur.push(ch); }
    }
    if !cur.is_empty() { parts.push(cur); }
    let (mut cols, mut rowid_col) = (Vec::new(), None);
    for raw in &parts {
        let def = raw.trim();
        let Some(first) = def.split_whitespace().next() else { continue; };
        if matches!(first.to_ascii_uppercase().as_str(), "PRIMARY" | "UNIQUE" | "CHECK" | "FOREIGN" | "CONSTRAINT") { continue; }
        let col = unquote_ident(first);
        if col.is_empty() { continue; }
        let up = def.to_ascii_uppercase();
        if rowid_col.is_none() && up.contains("INTEGER") && up.contains("PRIMARY") && up.contains("KEY") { rowid_col = Some(cols.len()); }
        cols.push(col);
    }
    (cols, rowid_col)
}

fn build_rows(cols: &[String], raw: &[(i64, Vec<Value>)], rowid_col: Option<usize>) -> Vec<Value> {
    raw.iter().take(MAX_SCAN_ROWS).map(|(rowid, vals)| {
        let mut map = Map::with_capacity(cols.len());
        for (i, col) in cols.iter().enumerate() {
            let v = vals.get(i).cloned().unwrap_or(Value::Null);
            map.insert(col.clone(), if rowid_col == Some(i) && v.is_null() { Value::from(*rowid) } else { v });
        }
        Value::Object(map)
    }).collect()
}

fn decode_table_entry(file_bytes: &[u8], page_size: usize, entry: &[Value]) -> Option<(Vec<String>, Vec<Value>)> {
    let rootpage = entry.get(3).and_then(Value::as_i64).and_then(|p| usize::try_from(p).ok())?;
    let (mut cols, rowid_col) = parse_create_table_columns(entry.get(4).and_then(Value::as_str).unwrap_or(""));
    let mut tbl_raw = Vec::new();
    collect_table_rows(file_bytes, rootpage, page_size, 0, &mut tbl_raw);
    if cols.is_empty() {
        cols = (0..tbl_raw.iter().map(|(_, v)| v.len()).max().unwrap_or(0)).map(|i| format!("col_{i}")).collect();
    }
    let decoded = build_rows(&cols, &tbl_raw, rowid_col);
    Some((cols, decoded))
}

/// Executes a read-only SQLite3 schema or `SELECT` query directly from file bytes.
pub fn query_sqlite_pure_rust(file_bytes: &[u8], sql: &str) -> Result<Value, ApiForgeError> {
    if file_bytes.len() < 100 || &file_bytes[..16] != SQLITE_MAGIC {
        return Err(ApiForgeError::Stream("invalid SQLite3 database header".into()));
    }
    let raw_ps = u16::from_be_bytes([file_bytes[16], file_bytes[17]]);
    let page_size = if raw_ps == 1 { 65_536 } else { usize::from(raw_ps) };
    if page_size < 512 || !page_size.is_power_of_two() {
        return Err(ApiForgeError::Stream(format!("invalid SQLite page size: {page_size}")));
    }
    let mut master_raw = Vec::new();
    collect_table_rows(file_bytes, 1, page_size, 0, &mut master_raw);
    let master_cols: Vec<String> = ["type", "name", "tbl_name", "rootpage", "sql"].into_iter().map(str::to_string).collect();

    if let Some(table) = extract_select_table(sql).filter(|t| !matches!(t.to_ascii_lowercase().as_str(), "sqlite_master" | "sqlite_schema")) {
        let (_, entry) = master_raw.iter().find(|(_, v)| {
            v.first().and_then(Value::as_str).is_some_and(|k| k.eq_ignore_ascii_case("table"))
                && (v.get(1).and_then(Value::as_str).is_some_and(|n| n.eq_ignore_ascii_case(&table))
                    || v.get(2).and_then(Value::as_str).is_some_and(|n| n.eq_ignore_ascii_case(&table)))
        }).ok_or_else(|| ApiForgeError::Stream(format!("SQLite table not found: {table}")))?;
        let (cols, rows) = decode_table_entry(file_bytes, page_size, entry)
            .ok_or_else(|| ApiForgeError::Stream(format!("invalid rootpage for table: {table}")))?;
        let mut others = HashMap::new();
        if sql.to_ascii_uppercase().contains(" JOIN ") {
            for (_, v) in &master_raw {
                if v.first().and_then(Value::as_str).is_some_and(|k| k.eq_ignore_ascii_case("table")) {
                    if let Some(name) = v.get(1).and_then(Value::as_str).filter(|n| !n.eq_ignore_ascii_case(&table)) {
                        if let Some(pair) = decode_table_entry(file_bytes, page_size, v) {
                            others.insert(name.to_string(), pair);
                        }
                    }
                }
            }
        }
        let (out_cols, out_rows) = eval_sqlite_sql_with_tables(sql, &table, &cols, rows, &others, MAX_ROWS)?;
        return Ok(json!({ "columns": out_cols, "rows": out_rows, "rowCount": out_rows.len(), "mode": "pure-btree" }));
    }
    let (out_cols, rows) = eval_sqlite_sql(sql, &master_cols, build_rows(&master_cols, &master_raw, None), MAX_ROWS)?;
    Ok(json!({ "columns": out_cols, "rows": rows, "rowCount": rows.len(), "mode": "pure-btree" }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn enc_vi(mut v: u64) -> Vec<u8> {
        let mut t = vec![(v & 0x7f) as u8]; v >>= 7;
        while v > 0 { t.push(((v & 0x7f) as u8) | 0x80); v >>= 7; }
        t.reverse(); t
    }
    fn enc_rec(fields: &[Value]) -> Vec<u8> {
        let (mut ser, mut body) = (Vec::new(), Vec::new());
        for f in fields {
            match f {
                Value::Null => ser.push(0u64),
                Value::Number(n) if n.as_i64() == Some(0) => ser.push(8),
                Value::Number(n) if n.as_i64() == Some(1) => ser.push(9),
                Value::Number(n) => if let Some(i) = n.as_i64() { ser.push(4); body.extend_from_slice(&(i as i32).to_be_bytes()); }
                    else if let Some(fl) = n.as_f64() { ser.push(7); body.extend_from_slice(&fl.to_be_bytes()); },
                Value::String(s) => { ser.push(13 + (s.len() as u64) * 2); body.extend_from_slice(s.as_bytes()); }
                _ => ser.push(0),
            }
        }
        let sb: Vec<u8> = ser.into_iter().flat_map(enc_vi).collect();
        let mut hl = sb.len() + 1;
        if enc_vi(hl as u64).len() > 1 { hl = sb.len() + enc_vi((sb.len() + 2) as u64).len(); }
        [enc_vi(hl as u64), sb, body].concat()
    }
    fn leaf_page(ps: usize, p1: bool, cells: &[(i64, Vec<u8>, Option<u32>, usize)]) -> Vec<u8> {
        let mut pg = vec![0u8; ps];
        let hdr = if p1 { pg[..16].copy_from_slice(SQLITE_MAGIC); pg[16..18].copy_from_slice(&(ps as u16).to_be_bytes()); 100 } else { 0 };
        pg[hdr] = 0x0d; pg[hdr + 3..hdr + 5].copy_from_slice(&(cells.len() as u16).to_be_bytes());
        let mut cp = ps;
        for (i, (rid, local, ovf, full_len)) in cells.iter().enumerate() {
            let mut cell = [enc_vi(*full_len as u64), enc_vi(*rid as u64), local.clone()].concat();
            if let Some(p) = ovf { cell.extend_from_slice(&p.to_be_bytes()); }
            cp -= cell.len(); pg[cp..cp + cell.len()].copy_from_slice(&cell);
            pg[hdr + 8 + i * 2..hdr + 10 + i * 2].copy_from_slice(&(cp as u16).to_be_bytes());
        }
        pg[hdr + 5..hdr + 7].copy_from_slice(&(cp as u16).to_be_bytes()); pg
    }

    #[test]
    fn reassembles_overflow_page_chain_and_evaluates_sql() {
        let ps = 512usize;
        let ddl = "CREATE TABLE docs (id INTEGER PRIMARY KEY, body TEXT, score REAL)";
        let mrec = enc_rec(&[json!("table"), json!("docs"), json!("docs"), json!(2), json!(ddl)]);
        let p1 = leaf_page(ps, true, &[(1, mrec.clone(), None, mrec.len())]);
        let full = enc_rec(&[Value::Null, json!("A".repeat(1200)), json!(95.5)]);
        let m = ((ps - 12) * 32 / 255) - 23;
        let k = m + (full.len() - m) % (ps - 4);
        let loc = if k <= ps - 35 { k } else { m };
        let r2 = enc_rec(&[Value::Null, json!("short"), json!(50.0)]);
        let p2 = leaf_page(ps, false, &[(1, full[..loc].to_vec(), Some(3), full.len()), (2, r2.clone(), None, r2.len())]);
        let mut p3 = vec![0u8; ps]; p3[0..4].copy_from_slice(&4u32.to_be_bytes());
        let c1 = (ps - 4).min(full.len() - loc); p3[4..4 + c1].copy_from_slice(&full[loc..loc + c1]);
        let mut p4 = vec![0u8; ps]; p4[4..4 + (full.len() - loc - c1)].copy_from_slice(&full[loc + c1..]);
        let db = [p1, p2, p3, p4].concat();
        let res = query_sqlite_pure_rust(&db, "SELECT id, body, score FROM docs WHERE score > 60 ORDER BY id DESC").expect("ovf");
        assert_eq!((&res["rowCount"], res["rows"][0]["body"].as_str().expect("body").len()), (&json!(1), 1200));
        let agg = query_sqlite_pure_rust(&db, "SELECT COUNT(*) AS cnt, MAX(score) AS top FROM docs").expect("agg");
        assert_eq!(agg["rows"][0], json!({"cnt": 2, "top": 95.5}));
    }
}
