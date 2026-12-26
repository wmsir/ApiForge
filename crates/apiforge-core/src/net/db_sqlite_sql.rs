#[path = "db_sqlite_join.rs"]
mod db_sqlite_join;

use std::cmp::Ordering;
use std::collections::HashMap;

use serde_json::{Map, Value};

use crate::error::ApiForgeError;
use db_sqlite_join::{dedup_rows, eval_group_by, execute_join, parse_group_by_cols, parse_join_spec, sort_rows_by_order};

#[derive(Clone, Debug, PartialEq)]
enum Tok { Ident(String), Str(String), Num(String), Op(String), Star, Comma, LParen, RParen, Dot }

fn tokenize(sql: &str) -> Result<Vec<Tok>, ApiForgeError> {
    let (b, mut i, mut out) = (sql.as_bytes(), 0usize, Vec::new());
    while i < b.len() {
        match b[i] {
            c if c.is_ascii_whitespace() || c == b';' => i += 1,
            b'*' => { out.push(Tok::Star); i += 1; }
            b',' => { out.push(Tok::Comma); i += 1; }
            b'(' => { out.push(Tok::LParen); i += 1; }
            b')' => { out.push(Tok::RParen); i += 1; }
            b'.' => { out.push(Tok::Dot); i += 1; }
            b'\'' => {
                i += 1; let mut s = String::new();
                while i < b.len() {
                    if b[i] == b'\'' { if b.get(i + 1) == Some(&b'\'') { s.push('\''); i += 2; } else { i += 1; break; } }
                    else { s.push(b[i] as char); i += 1; }
                }
                out.push(Tok::Str(s));
            }
            b'"' | b'`' | b'[' => {
                let end_ch = if b[i] == b'[' { b']' } else { b[i] };
                i += 1; let start = i;
                while i < b.len() && b[i] != end_ch { i += 1; }
                out.push(Tok::Ident(sql[start..i].to_string()));
                if i < b.len() { i += 1; }
            }
            b'!' | b'<' | b'>' | b'=' => {
                if matches!(b.get(i..i + 2), Some(b"!=" | b"<>" | b"<=" | b">=")) { out.push(Tok::Op(sql[i..i + 2].to_string())); i += 2; }
                else { out.push(Tok::Op(sql[i..i + 1].to_string())); i += 1; }
            }
            b'-' if b.get(i + 1).is_some_and(u8::is_ascii_digit) => {
                let start = i; i += 1;
                while i < b.len() && (b[i].is_ascii_digit() || b[i] == b'.') { i += 1; }
                out.push(Tok::Num(sql[start..i].to_string()));
            }
            c if c.is_ascii_digit() => {
                let start = i;
                while i < b.len() && (b[i].is_ascii_digit() || b[i] == b'.') { i += 1; }
                out.push(Tok::Num(sql[start..i].to_string()));
            }
            c if c.is_ascii_alphabetic() || c == b'_' => {
                let start = i;
                while i < b.len() && (b[i].is_ascii_alphanumeric() || b[i] == b'_') { i += 1; }
                out.push(Tok::Ident(sql[start..i].to_string()));
            }
            other => return Err(ApiForgeError::InvalidInput(format!("unexpected SQL character '{}'", other as char))),
        }
    }
    Ok(out)
}

fn is_kw(tok: Option<&Tok>, kw: &str) -> bool { matches!(tok, Some(Tok::Ident(s)) if s.eq_ignore_ascii_case(kw)) }

fn find_kw(toks: &[Tok], start: usize, kw: &str) -> Option<usize> {
    let mut depth = 0usize;
    for (i, t) in toks.iter().enumerate().skip(start) {
        match t { Tok::LParen => depth += 1, Tok::RParen => depth = depth.saturating_sub(1), Tok::Ident(s) if depth == 0 && s.eq_ignore_ascii_case(kw) => return Some(i), _ => {} }
    }
    None
}

fn lookup_col<'a>(row: &'a Map<String, Value>, name: &str) -> &'a Value {
    if let Some(v) = row.get(name).or_else(|| row.iter().find(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, v)| v)) {
        return v;
    }
    if let Some((_, bare)) = name.rsplit_once('.') {
        if let Some(v) = row.get(bare).or_else(|| row.iter().find(|(k, _)| k.eq_ignore_ascii_case(bare)).map(|(_, v)| v)) {
            return v;
        }
    }
    &Value::Null
}

fn parse_col_name(toks: &[Tok], p: &mut usize) -> Option<String> {
    let Tok::Ident(mut name) = toks.get(*p)?.clone() else { return None; };
    *p += 1;
    if let (Some(Tok::Dot), Some(Tok::Ident(sub))) = (toks.get(*p), toks.get(*p + 1)) {
        name = format!("{name}.{sub}");
        *p += 2;
    }
    Some(name)
}

fn cmp_values(a: &Value, b: &Value) -> Ordering {
    match (a, b) {
        (Value::Null, Value::Null) => Ordering::Equal,
        (Value::Null, _) => Ordering::Less,
        (_, Value::Null) => Ordering::Greater,
        (Value::Number(na), Value::Number(nb)) => na.as_f64().unwrap_or(0.0).total_cmp(&nb.as_f64().unwrap_or(0.0)),
        (Value::Bool(ba), Value::Bool(bb)) => ba.cmp(bb),
        _ => a.as_str().map(String::from).unwrap_or_else(|| a.to_string()).cmp(&b.as_str().map(String::from).unwrap_or_else(|| b.to_string())),
    }
}

fn sql_like(text: &str, pat: &str) -> bool {
    let (t, p): (Vec<char>, Vec<char>) = (text.to_lowercase().chars().collect(), pat.to_lowercase().chars().collect());
    let (mut ti, mut pi, mut star, mut matched) = (0usize, 0usize, None::<usize>, 0usize);
    while ti < t.len() {
        if pi < p.len() && (p[pi] == '_' || p[pi] == t[ti]) { ti += 1; pi += 1; }
        else if pi < p.len() && p[pi] == '%' { star = Some(pi); matched = ti; pi += 1; }
        else if let Some(sp) = star { pi = sp + 1; matched += 1; ti = matched; }
        else { return false; }
    }
    while pi < p.len() && p[pi] == '%' { pi += 1; }
    pi == p.len()
}

fn eval_operand(toks: &[Tok], p: &mut usize, row: &Map<String, Value>) -> Option<Value> {
    match toks.get(*p)? {
        Tok::Str(s) => { *p += 1; Some(Value::String(s.clone())) }
        Tok::Num(n) => { *p += 1; n.parse::<i64>().map(Value::from).ok().or_else(|| n.parse::<f64>().ok().and_then(serde_json::Number::from_f64).map(Value::Number)) }
        Tok::Ident(s) if s.eq_ignore_ascii_case("NULL") => { *p += 1; Some(Value::Null) }
        Tok::Ident(s) if s.eq_ignore_ascii_case("TRUE") => { *p += 1; Some(Value::Bool(true)) }
        Tok::Ident(s) if s.eq_ignore_ascii_case("FALSE") => { *p += 1; Some(Value::Bool(false)) }
        Tok::Ident(fn_name) if matches!(toks.get(*p + 1), Some(Tok::LParen)) => {
            let up = fn_name.to_ascii_uppercase();
            *p += 2;
            let arg = if matches!(toks.get(*p), Some(Tok::Star)) { *p += 1; "*".to_string() } else { parse_col_name(toks, p).unwrap_or_default() };
            if matches!(toks.get(*p), Some(Tok::RParen)) { *p += 1; }
            Some(lookup_col(row, &format!("{up}({arg})")).clone())
        }
        Tok::Ident(_) => parse_col_name(toks, p).map(|c| lookup_col(row, &c).clone()),
        _ => None,
    }
}

fn eval_or(toks: &[Tok], p: &mut usize, row: &Map<String, Value>) -> Result<bool, ApiForgeError> {
    let mut lhs = eval_and(toks, p, row)?;
    while is_kw(toks.get(*p), "OR") { *p += 1; let rhs = eval_and(toks, p, row)?; lhs = lhs || rhs; }
    Ok(lhs)
}

fn eval_and(toks: &[Tok], p: &mut usize, row: &Map<String, Value>) -> Result<bool, ApiForgeError> {
    let mut lhs = eval_primary(toks, p, row)?;
    while is_kw(toks.get(*p), "AND") { *p += 1; let rhs = eval_primary(toks, p, row)?; lhs = lhs && rhs; }
    Ok(lhs)
}

fn eval_primary(toks: &[Tok], p: &mut usize, row: &Map<String, Value>) -> Result<bool, ApiForgeError> {
    if is_kw(toks.get(*p), "NOT") { *p += 1; return Ok(!eval_primary(toks, p, row)?); }
    if matches!(toks.get(*p), Some(Tok::LParen)) {
        *p += 1; let v = eval_or(toks, p, row)?;
        if matches!(toks.get(*p), Some(Tok::RParen)) { *p += 1; }
        return Ok(v);
    }
    let lhs = eval_operand(toks, p, row).ok_or_else(|| ApiForgeError::InvalidInput("invalid WHERE operand".into()))?;
    if is_kw(toks.get(*p), "IS") {
        *p += 1; let neg = is_kw(toks.get(*p), "NOT"); if neg { *p += 1; }
        if !is_kw(toks.get(*p), "NULL") { return Err(ApiForgeError::InvalidInput("expected NULL after IS".into())); }
        *p += 1; return Ok(if neg { !lhs.is_null() } else { lhs.is_null() });
    }
    let neg = is_kw(toks.get(*p), "NOT"); if neg { *p += 1; }
    if is_kw(toks.get(*p), "IN") {
        *p += 1; if !matches!(toks.get(*p), Some(Tok::LParen)) { return Err(ApiForgeError::InvalidInput("expected '(' after IN".into())); }
        *p += 1; let mut found = false;
        while *p < toks.len() && !matches!(toks.get(*p), Some(Tok::RParen)) {
            if eval_operand(toks, p, row).is_some_and(|item| !lhs.is_null() && !item.is_null() && cmp_values(&lhs, &item) == Ordering::Equal) { found = true; }
            if matches!(toks.get(*p), Some(Tok::Comma)) { *p += 1; } else { break; }
        }
        if matches!(toks.get(*p), Some(Tok::RParen)) { *p += 1; }
        return Ok(if neg { !found } else { found });
    }
    if is_kw(toks.get(*p), "LIKE") {
        *p += 1;
        let rhs = eval_operand(toks, p, row).ok_or_else(|| ApiForgeError::InvalidInput("missing LIKE pattern".into()))?;
        let m = match (lhs.as_str(), rhs.as_str()) { (Some(a), Some(b)) => sql_like(a, b), _ => false };
        return Ok(if neg { !m } else { m });
    }
    let Some(Tok::Op(op)) = toks.get(*p).cloned() else { return Ok(!lhs.is_null() && lhs != Value::Bool(false) && lhs != 0); };
    *p += 1;
    let rhs = eval_operand(toks, p, row).ok_or_else(|| ApiForgeError::InvalidInput("missing WHERE comparison RHS".into()))?;
    if lhs.is_null() || rhs.is_null() { return Ok(false); }
    let ord = cmp_values(&lhs, &rhs);
    Ok(match op.as_str() { "=" => ord == Ordering::Equal, "!=" | "<>" => ord != Ordering::Equal, "<" => ord == Ordering::Less, "<=" => ord != Ordering::Greater, ">" => ord == Ordering::Greater, ">=" => ord != Ordering::Less, _ => false })
}

enum SelectItem { All, Col(String, String), Agg(String, Option<String>, String) }

fn parse_opt_alias(slice: &[Tok], p: &mut usize) -> Option<String> {
    if is_kw(slice.get(*p), "AS") { *p += 1; }
    if let Some(Tok::Ident(a)) = slice.get(*p) { *p += 1; Some(a.clone()) } else { None }
}

fn parse_select_items(slice: &[Tok]) -> Vec<SelectItem> {
    let (mut items, mut p) = (Vec::new(), 0usize);
    while p < slice.len() {
        if matches!(slice.get(p), Some(Tok::Star)) { items.push(SelectItem::All); p += 1; }
        else if let Some(Tok::Ident(fn_name)) = slice.get(p).cloned() {
            let up = fn_name.to_ascii_uppercase();
            if matches!(up.as_str(), "COUNT" | "SUM" | "MIN" | "MAX" | "AVG") && matches!(slice.get(p + 1), Some(Tok::LParen)) {
                p += 2;
                let arg = if matches!(slice.get(p), Some(Tok::Star)) { p += 1; None } else { parse_col_name(slice, &mut p) };
                if matches!(slice.get(p), Some(Tok::RParen)) { p += 1; }
                let alias = parse_opt_alias(slice, &mut p).unwrap_or_else(|| format!("{up}({})", arg.as_deref().unwrap_or("*")));
                items.push(SelectItem::Agg(up, arg, alias));
            } else if let Some(col) = parse_col_name(slice, &mut p) {
                let default_alias = col.rsplit('.').next().unwrap_or(&col).to_string();
                let alias = parse_opt_alias(slice, &mut p).unwrap_or(default_alias);
                items.push(SelectItem::Col(col, alias));
            } else { p += 1; }
        } else { p += 1; }
        if matches!(slice.get(p), Some(Tok::Comma)) { p += 1; }
    }
    items
}

fn eval_agg(func: &str, col: Option<&str>, rows: &[Value]) -> Value {
    if func == "COUNT" {
        let n = match col { None => rows.len(), Some(c) => rows.iter().filter(|r| r.as_object().is_some_and(|m| !lookup_col(m, c).is_null())).count() };
        return Value::from(n as u64);
    }
    let Some(c) = col else { return Value::Null; };
    let vals: Vec<&Value> = rows.iter().filter_map(|r| r.as_object().map(|m| lookup_col(m, c)).filter(|v| !v.is_null())).collect();
    if vals.is_empty() { return Value::Null; }
    match func {
        "MIN" => vals.into_iter().min_by(|a, b| cmp_values(a, b)).cloned().unwrap_or(Value::Null),
        "MAX" => vals.into_iter().max_by(|a, b| cmp_values(a, b)).cloned().unwrap_or(Value::Null),
        "SUM" | "AVG" => {
            let nums: Vec<f64> = vals.iter().filter_map(|v| v.as_f64()).collect();
            if nums.is_empty() { return Value::Null; }
            let sum: f64 = nums.iter().sum();
            let val = if func == "AVG" { sum / (nums.len() as f64) } else { sum };
            if val.fract() == 0.0 && func == "SUM" && vals.iter().all(|v| v.is_i64()) { Value::from(val as i64) }
            else { serde_json::Number::from_f64(val).map_or(Value::Null, Value::Number) }
        }
        _ => Value::Null,
    }
}

/// Evaluates projection, `DISTINCT`, `JOIN`, `WHERE`, `GROUP BY`/`HAVING`, aggregates, `ORDER BY`, and `LIMIT`/`OFFSET`.
pub fn eval_sqlite_sql_with_tables(
    sql: &str,
    primary_table: &str,
    all_cols: &[String],
    mut rows: Vec<Value>,
    other_tables: &HashMap<String, (Vec<String>, Vec<Value>)>,
    max_rows: usize,
) -> Result<(Vec<String>, Vec<Value>), ApiForgeError> {
    let toks = tokenize(sql)?;
    if !is_kw(toks.first(), "SELECT") { return Ok((all_cols.to_vec(), rows.into_iter().take(max_rows).collect())); }
    let Some(from_idx) = find_kw(&toks, 1, "FROM") else { return Ok((all_cols.to_vec(), rows.into_iter().take(max_rows).collect())); };
    let distinct = is_kw(toks.get(1), "DISTINCT");
    let select_items = parse_select_items(&toks[if distinct { 2 } else { 1 }..from_idx]);
    let mut active_cols = all_cols.to_vec();
    if let Some(jspec) = parse_join_spec(&toks, from_idx, primary_table) {
        let (jcols, jrows) = execute_join(&jspec, primary_table, &active_cols, rows, other_tables, 10_000)?;
        active_cols = jcols;
        rows = jrows;
    }
    let group_info = parse_group_by_cols(&toks, from_idx);
    let group_idx = group_info.as_ref().map(|(_, gi)| *gi);
    let having_idx = find_kw(&toks, from_idx + 1, "HAVING");
    let order_idx = find_kw(&toks, from_idx + 1, "ORDER");
    let limit_idx = find_kw(&toks, from_idx + 1, "LIMIT");
    if let Some(wi) = find_kw(&toks, from_idx + 1, "WHERE") {
        let wend = group_idx.or(having_idx).or(order_idx).or(limit_idx).unwrap_or(toks.len());
        let wtoks = &toks[wi + 1..wend];
        let mut kept = Vec::with_capacity(rows.len());
        for row in rows {
            if let Some(map) = row.as_object() { let mut wp = 0; if eval_or(wtoks, &mut wp, map)? { kept.push(row); } }
        }
        rows = kept;
    }

    let (out_cols, mut out_rows) = if let Some((gcols, _)) = group_info {
        let htoks = having_idx.map(|hi| &toks[hi + 1..order_idx.or(limit_idx).unwrap_or(toks.len())]);
        let (cols, mut grouped) = eval_group_by(&gcols, &select_items, rows, htoks)?;
        sort_rows_by_order(&toks, order_idx, limit_idx, &mut grouped);
        (cols, grouped)
    } else if select_items.iter().any(|it| matches!(it, SelectItem::Agg(..))) {
        let (mut cols, mut map) = (Vec::new(), Map::new());
        for it in &select_items {
            match it {
                SelectItem::Agg(f, c, alias) => { cols.push(alias.clone()); map.insert(alias.clone(), eval_agg(f, c.as_deref(), &rows)); }
                SelectItem::Col(c, alias) => { cols.push(alias.clone()); map.insert(alias.clone(), rows.first().and_then(Value::as_object).map_or(Value::Null, |m| lookup_col(m, c).clone())); }
                SelectItem::All => {}
            }
        }
        (cols, vec![Value::Object(map)])
    } else {
        sort_rows_by_order(&toks, order_idx, limit_idx, &mut rows);
        let mut cols = Vec::new();
        for it in &select_items { match it { SelectItem::All => cols.extend(active_cols.iter().cloned()), SelectItem::Col(_, a) => cols.push(a.clone()), SelectItem::Agg(..) => {} } }
        if cols.is_empty() { cols = active_cols.clone(); }
        let projected = if select_items.is_empty() || (select_items.len() == 1 && matches!(select_items[0], SelectItem::All)) { rows } else {
            rows.into_iter().map(|r| {
                let mut m = Map::new();
                if let Some(src) = r.as_object() {
                    for it in &select_items {
                        match it { SelectItem::All => for c in &active_cols { m.insert(c.clone(), lookup_col(src, c).clone()); }, SelectItem::Col(c, a) => { m.insert(a.clone(), lookup_col(src, c).clone()); }, SelectItem::Agg(..) => {} }
                    }
                }
                Value::Object(m)
            }).collect()
        };
        (cols, projected)
    };
    if distinct { out_rows = dedup_rows(out_rows); }

    let (mut limit, mut offset) = (max_rows, 0usize);
    if let Some(Tok::Num(n)) = limit_idx.and_then(|li| toks.get(li + 1)) {
        let li = limit_idx.unwrap_or(0);
        let first = n.parse::<usize>().unwrap_or(max_rows);
        if matches!(toks.get(li + 2), Some(Tok::Comma)) {
            offset = first;
            if let Some(Tok::Num(m)) = toks.get(li + 3) { limit = m.parse::<usize>().unwrap_or(max_rows).min(max_rows); }
        } else {
            limit = first.min(max_rows);
            if let Some(Tok::Num(m)) = is_kw(toks.get(li + 2), "OFFSET").then(|| toks.get(li + 3)).flatten() {
                offset = m.parse::<usize>().unwrap_or(0);
            }
        }
    }
    out_rows = out_rows.into_iter().skip(offset).take(limit).collect();
    Ok((out_cols, out_rows))
}

/// Evaluates single-table SQL over decoded rows.
pub fn eval_sqlite_sql(sql: &str, all_cols: &[String], rows: Vec<Value>, max_rows: usize) -> Result<(Vec<String>, Vec<Value>), ApiForgeError> {
    eval_sqlite_sql_with_tables(sql, "", all_cols, rows, &HashMap::new(), max_rows)
}

#[cfg(test)]
#[path = "db_sqlite_sql_tests.rs"]
mod tests;
