//! Revoked license IDs refused by this build.

pub const REVOKED_LICENSE_IDS: &[&str] = &[];

pub fn is_revoked(license_id_hex: &str) -> bool {
    REVOKED_LICENSE_IDS
        .iter()
        .any(|id| id.eq_ignore_ascii_case(license_id_hex))
}

#[cfg(test)]
mod tests {
    #[test]
    fn empty_list_revokes_nothing() {
        assert!(!super::is_revoked("1FFE273ECEE9405D"));
    }
}
