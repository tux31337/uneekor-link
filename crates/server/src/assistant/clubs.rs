use super::{number, strip_any};

// The mobile Live Range catalog includes older clubs that no longer appear in the picker.
const NAMED: &[(&str, &[&str])] = &[
    (
        "all",
        &["클럽별로", "클럽별", "클럽마다", "전체클럽", "모든클럽"],
    ),
    ("DRIVER", &["드라이버", "드라이바", "driver", "dr"]),
    ("WEDGE_P", &["피칭웨지", "피칭", "wedge_p", "pw"]),
    ("WEDGE_A", &["어프로치웨지", "어프로치", "wedge_a", "aw"]),
    ("WEDGE_G", &["갭웨지", "갭", "wedge_g", "gw"]),
    ("WEDGE_S", &["샌드웨지", "샌드", "wedge_s", "sw"]),
    ("WEDGE_L", &["로브웨지", "로브", "wedge_l", "lw"]),
];

const NUMBERED: &[(&str, &[&str], &str)] = &[
    ("IRON", &["아이언", "iron"], "i"),
    ("WOOD", &["우드", "wood"], "w"),
    ("HYBRID", &["하이브리드", "유틸리티", "유틸", "hybrid"], "h"),
];

fn numbered_id(kind: &str, n: u32) -> Option<String> {
    match (kind, n) {
        ("IRON" | "HYBRID", 1..=9) | ("WOOD", 2..=9 | 11) => Some(format!("{kind}{n}")),
        ("WEDGE", 46..=60) if n.is_multiple_of(2) => Some(format!("WEDGE_{n}")),
        _ => None,
    }
}

/// `None` as the ID means a club this report cannot pick: "10번 아이언" or a bare "아이언".
pub(super) fn read(text: &str) -> Option<(Option<String>, &str)> {
    for (id, aliases) in NAMED {
        if let Some(rest) = strip_any(text, aliases.iter().copied()) {
            return Some((Some(id.to_string()), rest));
        }
    }
    if let Some((n, suffix)) = number(text) {
        if let Some(rest) = strip_any(suffix, ["도", "°"]) {
            return Some((
                numbered_id("WEDGE", n),
                rest.strip_prefix("웨지").unwrap_or(rest),
            ));
        }
        let name = suffix.strip_prefix('번').unwrap_or(suffix);
        for (kind, aliases, badge) in NUMBERED {
            if let Some(rest) =
                strip_any(name, aliases.iter().copied()).or_else(|| suffix.strip_prefix(badge))
            {
                return Some((numbered_id(kind, n), rest));
            }
        }
    }
    for (kind, aliases, _) in NUMBERED {
        if let Some(rest) = strip_any(text, aliases.iter().copied()) {
            return Some(match number(rest) {
                Some((n, rest)) => (
                    numbered_id(kind, n),
                    rest.strip_prefix('번').unwrap_or(rest),
                ),
                None => (None, rest),
            });
        }
    }
    let rest = strip_any(text, ["웨지", "wedge_"])?;
    Some(match number(rest) {
        Some((n, rest)) => (
            numbered_id("WEDGE", n),
            strip_any(rest, ["도", "°"]).unwrap_or(rest),
        ),
        None => (None, rest),
    })
}
