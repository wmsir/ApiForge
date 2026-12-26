use std::cmp::Ordering;
use std::collections::HashMap;

use serde_json::{Map, Value};

use super::{
    cmp_values, eval_agg, eval_or, find_kw, is_kw, lookup_col, parse_col_name, SelectItem, Tok,
};
use crate::error::ApiForgeError;

pub(super) struct JoinSpec {
    pub left_alias: String,
    pub is_left_join: bool,
    pub right_table: String,
    pub right_alias: String,
    pub on_lhs: String,
    pub on_rhs: String,
}

fn is_clause_kw(tok: Option<&Tok>) -> bool {
    matches!(tok, Some(Tok::Ident(s)) if matches!(
        s.to_ascii_uppercase().as_str(),
        "INNER" | "LEFT" | "RIGHT" | "FULL" | "CROSS" | "JOIN" | "WHERE" | "GROUP" | "HAVING" | "ORDER" | "LIMIT" | "ON"
    ))
}

fn parse_table_alias(toks: &[Tok], p: &mut usize, default_name: &str) -> String {
    if is_kw(toks.get(*p), "AS") { *p += 1; }
    if !is_clause_kw(toks.get(*p)) {
        if let Some(Tok::Ident(a)) = toks.get(*p) {
            *p += 1;
            return a.clone();
        }
    }
    default_name.to_string()
}

pub(super) fn parse_join_spec(toks: &[Tok], from_idx: usize, primary_table: &str) -> Option<JoinSpec> {
    let mut p = from_idx + 1;
    let tbl1 = match toks.get(p) {
        Some(Tok::Ident(n)) => { p += 1; n.clone() }
        _ => primary_table.to_string(),
    };
    let left_alias = parse_table_alias(toks, &mut p, &tbl1);
    let mut is_left_join = false;
    if is_kw(toks.get(p), "INNER") {
        p += 1;
    } else if is_kw(toks.get(p), "LEFT") {
        is_left_join = true;
        p += 1;
        if is_kw(toks.get(p), "OUTER") { p += 1; }
    }
    if !is_kw(toks.get(p), "JOIN") { return None; }
    p += 1;
    let Tok::Ident(right_table) = toks.get(p)?.clone() else { return None; };
    p += 1;
    let right_alias = parse_table_alias(toks, &mut p, &right_table);
    if !is_kw(toks.get(p), "ON") { return None; }
    p += 1;
    let on_lhs = parse_col_name(toks, &mut p)?;
    if !matches!(toks.get(p), Some(Tok::Op(op)) if op == "=") { return None; }
    p += 1;
    let on_rhs = parse_col_name(toks, &mut p)?;
    Some(JoinSpec { left_alias, is_left_join, right_table, right_alias, on_lhs, on_rhs })
}

fn merge_row(
    l_alias: &str, l_table: &str, l_row: &Map<String, Value>,
    r_alias: &str, r_table: &str, r_cols: &[String], r_row: Option<&Map<String, Value>>,
) -> Value {
    let mut out = Map::new();
    for (k, v) in l_row {
        out.insert(k.clone(), v.clone());
        out.insert(format!("{l_alias}.{k}"), v.clone());
        if !l_table.eq_ignore_ascii_case(l_alias) {
            out.insert(format!("{l_table}.{k}"), v.clone());
        }
    }
    for rc in r_cols {
        let v = r_row.map_or(Value::Null, |m| lookup_col(m, rc).clone());
        out.entry(rc.clone()).or_insert_with(|| v.clone());
        out.insert(format!("{r_alias}.{rc}"), v.clone());
        if !r_table.eq_ignore_ascii_case(r_alias) {
            out.insert(format!("{r_table}.{rc}"), v);
        }
    }
    Value::Object(out)
}

pub(super) fn execute_join(
    spec: &JoinSpec,
    primary_table: &str,
    left_cols: &[String],
    left_rows: Vec<Value>,
    other_tables: &HashMap<String, (Vec<String>, Vec<Value>)>,
    max_scan: usize,
) -> Result<(Vec<String>, Vec<Value>), ApiForgeError> {
    let (_, (right_cols, right_rows)) = other_tables
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case(&spec.right_table))
        .ok_or_else(|| ApiForgeError::Stream(format!("JOIN table not found: {}", spec.right_table)))?;
    let mut combined_cols: Vec<String> = left_cols.to_vec();
    for rc in right_cols {
        if !combined_cols.iter().any(|c| c.eq_ignore_ascii_case(rc)) {
            combined_cols.push(rc.clone());
        }
    }
    let mut out = Vec::new();
    for lval in &left_rows {
        let Some(lmap) = lval.as_object() else { continue; };
        let mut matched = false;
        for rval in right_rows {
            if out.len() >= max_scan { break; }
            let Some(rmap) = rval.as_object() else { continue; };
            let candidate = merge_row(
                &spec.left_alias, primary_table, lmap,
                &spec.right_alias, &spec.right_table, right_cols, Some(rmap),
            );
            let cm = candidate.as_object().expect("merged row object");
            let lv = lookup_col(cm, &spec.on_lhs);
            let rv = lookup_col(cm, &spec.on_rhs);
            if !lv.is_null() && !rv.is_null() && cmp_values(lv, rv) == Ordering::Equal {
                out.push(candidate);
                matched = true;
            }
        }
        if !matched && spec.is_left_join && out.len() < max_scan {
            out.push(merge_row(
                &spec.left_alias, primary_table, lmap,
                &spec.right_alias, &spec.right_table, right_cols, None,
            ));
        }
    }
    Ok((combined_cols, out))
}

pub(super) fn parse_group_by_cols(toks: &[Tok], from_idx: usize) -> Option<(Vec<String>, usize)> {
    let gi = find_kw(toks, from_idx + 1, "GROUP")?;
    let mut p = if is_kw(toks.get(gi + 1), "BY") { gi + 2 } else { gi + 1 };
    let end = find_kw(toks, p, "HAVING")
        .or_else(|| find_kw(toks, p, "ORDER"))
        .or_else(|| find_kw(toks, p, "LIMIT"))
        .unwrap_or(toks.len());
    let mut cols = Vec::new();
    while p < end {
        if let Some(c) = parse_col_name(toks, &mut p) { cols.push(c); } else { p += 1; }
        if matches!(toks.get(p), Some(Tok::Comma)) { p += 1; }
    }
    if cols.is_empty() { None } else { Some((cols, gi)) }
}

pub(super) fn eval_group_by(
    group_cols: &[String],
    select_items: &[SelectItem],
    rows: Vec<Value>,
    having_toks: Option<&[Tok]>,
) -> Result<(Vec<String>, Vec<Value>), ApiForgeError> {
    let mut order: Vec<String> = Vec::new();
    let mut buckets: HashMap<String, Vec<Value>> = HashMap::new();
    for row in rows {
        let key = if let Some(m) = row.as_object() {
            group_cols.iter().map(|c| lookup_col(m, c).to_string()).collect::<Vec<_>>().join("\x1f")
        } else {
            String::new()
        };
        if !buckets.contains_key(&key) { order.push(key.clone()); }
        buckets.entry(key).or_default().push(row);
    }
    let mut out_cols = Vec::new();
    for it in select_items {
        match it {
            SelectItem::Col(_, a) | SelectItem::Agg(_, _, a) => out_cols.push(a.clone()),
            SelectItem::All => out_cols.extend(group_cols.iter().cloned()),
        }
    }
    let mut out_rows = Vec::with_capacity(order.len());
    for key in order {
        let grp = buckets.remove(&key).unwrap_or_default();
        let mut out_map = Map::new();
        let mut eval_map = Map::new();
        for it in select_items {
            match it {
                SelectItem::Agg(f, c, alias) => {
                    let v = eval_agg(f, c.as_deref(), &grp);
                    out_map.insert(alias.clone(), v.clone());
                    eval_map.insert(alias.clone(), v.clone());
                    eval_map.insert(format!("{f}({})", c.as_deref().unwrap_or("*")), v);
                }
                SelectItem::Col(c, alias) => {
                    let v = grp.first().and_then(Value::as_object).map_or(Value::Null, |m| lookup_col(m, c).clone());
                    out_map.insert(alias.clone(), v.clone());
                    eval_map.insert(alias.clone(), v.clone());
                    eval_map.entry(c.clone()).or_insert(v);
                }
                SelectItem::All => {
                    if let Some(m) = grp.first().and_then(Value::as_object) {
                        for gc in group_cols {
                            let v = lookup_col(m, gc).clone();
                            out_map.insert(gc.clone(), v.clone());
                            eval_map.insert(gc.clone(), v);
                        }
                    }
                }
            }
        }
        if let Some(htoks) = having_toks {
            let mut hp = 0usize;
            if !eval_or(htoks, &mut hp, &eval_map)? { continue; }
        }
        out_rows.push(Value::Object(out_map));
    }
    Ok((out_cols, out_rows))
}

pub(super) fn sort_rows_by_order(toks: &[Tok], order_idx: Option<usize>, limit_idx: Option<usize>, rows: &mut [Value]) {
    let Some(oi) = order_idx else { return; };
    let (mut op, oend) = (if is_kw(toks.get(oi + 1), "BY") { oi + 2 } else { oi + 1 }, limit_idx.unwrap_or(toks.len()));
    let mut order_keys = Vec::new();
    while op < oend {
        if let Some(col) = parse_col_name(toks, &mut op) {
            let desc = if is_kw(toks.get(op), "DESC") { op += 1; true } else { if is_kw(toks.get(op), "ASC") { op += 1; } false };
            order_keys.push((col, desc));
        } else { op += 1; }
        if matches!(toks.get(op), Some(Tok::Comma)) { op += 1; }
    }
    if !order_keys.is_empty() {
        rows.sort_by(|a, b| {
            for (k, desc) in &order_keys {
                let ord = cmp_values(a.as_object().map_or(&Value::Null, |m| lookup_col(m, k)), b.as_object().map_or(&Value::Null, |m| lookup_col(m, k)));
                if ord != Ordering::Equal { return if *desc { ord.reverse() } else { ord }; }
            }
            Ordering::Equal
        });
    }
}

pub(super) fn dedup_rows(rows: Vec<Value>) -> Vec<Value> {
    let mut seen = Vec::with_capacity(rows.len());
    let mut out = Vec::with_capacity(rows.len());
    for r in rows {
        let key = serde_json::to_string(&r).unwrap_or_default();
        if !seen.contains(&key) {
            seen.push(key);
            out.push(r);
        }
    }
    out
}
