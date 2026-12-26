use link_protocol::assistant::CalendarDate;

/// Read the date before durations so the day in "12월 20일" cannot become a 20-day period.
pub(super) fn read(text: &str) -> Option<(CalendarDate, &str)> {
    fn digits(text: &str) -> (&str, &str) {
        text.split_at(text.bytes().take_while(u8::is_ascii_digit).count())
    }
    let (first, suffix) = digits(text);
    let iso = suffix.starts_with('-');
    let (year, month, rest) = if let Some(rest) = suffix.strip_prefix(['년', '-']) {
        let year = first.parse::<u16>().ok()?;
        if first.len() != 4 || !(1970..=9999).contains(&year) {
            return None;
        }
        let (month, rest) = digits(rest);
        (Some(year), month, rest)
    } else {
        (None, first, suffix)
    };
    let (day, rest) = digits(rest.strip_prefix(if iso { '-' } else { '월' })?);
    let rest = if iso { rest } else { rest.strip_prefix('일')? };
    let width = if iso { 2..=2 } else { 1..=2 };
    if !width.contains(&month.len()) || !width.contains(&day.len()) {
        return None;
    }
    let month = month.parse().ok()?;
    let day = day.parse().ok()?;
    // A yearless leap day is resolved on the phone.
    let leap = year.is_none_or(|y| y % 4 == 0 && (y % 100 != 0 || y % 400 == 0));
    let end = match month {
        2 if leap => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        _ => return None,
    };
    if day == 0 || day > end {
        return None;
    }
    let rest = super::strip_any(rest, ["에", "날", "날에"]).unwrap_or(rest);
    let rest = rest.strip_prefix("세션").unwrap_or(rest);
    Some((CalendarDate { year, month, day }, rest))
}
