//! Relative time via ICU4X `RelativeTimeFormatter` (`numeric: auto`).
//! Matches Desktop `Intl.RelativeTimeFormat`. Chinese output inserts a space after digits.

use fixed_decimal::Decimal;
use icu_experimental::relativetime::options::Numeric;
use icu_experimental::relativetime::{
    RelativeTimeFormatter, RelativeTimeFormatterOptions, RelativeTimeFormatterPreferences,
};
use icu_locale::{Locale, locale};
use std::cell::RefCell;

thread_local! {
    static CACHED_ENGINE: RefCell<Option<(String, RelativeTimeEngine)>> = const { RefCell::new(None) };
}

#[cfg(test)]
thread_local! {
    static CACHE_BUILD_COUNT: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

const TIME_UNITS: [(Unit, i64); 7] = [
    (Unit::Year, 60 * 60 * 24 * 365),
    (Unit::Month, 60 * 60 * 24 * 30),
    (Unit::Week, 60 * 60 * 24 * 7),
    (Unit::Day, 60 * 60 * 24),
    (Unit::Hour, 60 * 60),
    (Unit::Minute, 60),
    (Unit::Second, 1),
];

#[derive(Clone, Copy)]
enum Unit {
    Year,
    Month,
    Week,
    Day,
    Hour,
    Minute,
    Second,
}

fn js_round(value: f64) -> i64 {
    (value + 0.5).floor() as i64
}

fn parse_locale(locale: &str) -> Locale {
    locale.trim().parse().unwrap_or(locale!("en-US"))
}

fn is_zh_locale(locale: &Locale) -> bool {
    locale.id.language.as_str() == "zh"
}

fn add_zh_relative_time_spaces(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 4);
    let mut prev_digit = false;
    for ch in text.chars() {
        if prev_digit && ('\u{4e00}'..='\u{9fff}').contains(&ch) {
            out.push(' ');
        }
        out.push(ch);
        prev_digit = ch.is_ascii_digit();
    }
    out
}

fn try_new_formatter(
    unit: Unit,
    prefs: RelativeTimeFormatterPreferences,
    options: RelativeTimeFormatterOptions,
) -> Option<RelativeTimeFormatter> {
    let result = match unit {
        Unit::Year => RelativeTimeFormatter::try_new_long_year(prefs, options),
        Unit::Month => RelativeTimeFormatter::try_new_long_month(prefs, options),
        Unit::Week => RelativeTimeFormatter::try_new_long_week(prefs, options),
        Unit::Day => RelativeTimeFormatter::try_new_long_day(prefs, options),
        Unit::Hour => RelativeTimeFormatter::try_new_long_hour(prefs, options),
        Unit::Minute => RelativeTimeFormatter::try_new_long_minute(prefs, options),
        Unit::Second => RelativeTimeFormatter::try_new_long_second(prefs, options),
    };
    result.ok()
}

fn new_formatter(
    unit: Unit,
    prefs: RelativeTimeFormatterPreferences,
    options: RelativeTimeFormatterOptions,
) -> RelativeTimeFormatter {
    try_new_formatter(unit, prefs, options).unwrap_or_else(|| {
        try_new_formatter(unit, locale!("en-US").into(), options)
            .expect("ICU compiled data includes English relative time")
    })
}

/// Locale-scoped ICU formatters, reused across a picker render.
pub struct RelativeTimeEngine {
    add_zh_spaces: bool,
    year: RelativeTimeFormatter,
    month: RelativeTimeFormatter,
    week: RelativeTimeFormatter,
    day: RelativeTimeFormatter,
    hour: RelativeTimeFormatter,
    minute: RelativeTimeFormatter,
    second: RelativeTimeFormatter,
}

impl RelativeTimeEngine {
    pub fn new(locale: &str) -> Self {
        let parsed = parse_locale(locale);
        let prefs = RelativeTimeFormatterPreferences::from(&parsed);
        let mut options = RelativeTimeFormatterOptions::default();
        options.numeric = Numeric::Auto;
        Self {
            add_zh_spaces: is_zh_locale(&parsed),
            year: new_formatter(Unit::Year, prefs, options),
            month: new_formatter(Unit::Month, prefs, options),
            week: new_formatter(Unit::Week, prefs, options),
            day: new_formatter(Unit::Day, prefs, options),
            hour: new_formatter(Unit::Hour, prefs, options),
            minute: new_formatter(Unit::Minute, prefs, options),
            second: new_formatter(Unit::Second, prefs, options),
        }
    }

    pub fn format(&self, unix_ms: u128, now_ms: u128) -> String {
        let delta_seconds = js_round((unix_ms as f64 - now_ms as f64) / 1000.0);
        for (unit, seconds) in TIME_UNITS {
            if delta_seconds.unsigned_abs() >= seconds as u64 || matches!(unit, Unit::Second) {
                let value = js_round(delta_seconds as f64 / seconds as f64);
                return self.format_value(unit, value);
            }
        }
        unix_ms.to_string()
    }

    fn format_value(&self, unit: Unit, value: i64) -> String {
        let formatter = match unit {
            Unit::Year => &self.year,
            Unit::Month => &self.month,
            Unit::Week => &self.week,
            Unit::Day => &self.day,
            Unit::Hour => &self.hour,
            Unit::Minute => &self.minute,
            Unit::Second => &self.second,
        };
        let text = formatter.format(Decimal::from(value)).to_string();
        if self.add_zh_spaces {
            add_zh_relative_time_spaces(&text)
        } else {
            text
        }
    }
}

/// Reuses the thread-local locale-scoped ICU4X formatter when the locale is unchanged.
pub fn with_cached_for_locale<R>(locale: &str, f: impl FnOnce(&RelativeTimeEngine) -> R) -> R {
    let key = locale.trim();
    CACHED_ENGINE.with(|cell| {
        let mut slot = cell.borrow_mut();
        let needs_rebuild = match slot.as_ref() {
            Some((cached_key, _)) => cached_key != key,
            None => true,
        };
        if needs_rebuild {
            #[cfg(test)]
            CACHE_BUILD_COUNT.with(|count| count.set(count.get() + 1));
            *slot = Some((key.to_string(), RelativeTimeEngine::new(key)));
        }
        let (_, engine) = slot.as_ref().expect("cached relative time engine");
        f(engine)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn with_cached_for_locale_reuses_engine_and_matches_fresh_instances() {
        CACHED_ENGINE.with(|cell| *cell.borrow_mut() = None);
        CACHE_BUILD_COUNT.with(|count| count.set(0));

        let now_ms = 1_700_000_000_000u128;
        let past_hour = now_ms - 3_600_000 * 3;
        let expected_en = RelativeTimeEngine::new("en-US").format(past_hour, now_ms);
        let expected_zh = RelativeTimeEngine::new("zh-Hans-CN").format(past_hour, now_ms);

        let first_en = with_cached_for_locale("en-US", |e| e.format(past_hour, now_ms));
        let second_en = with_cached_for_locale(" en-US ", |e| e.format(past_hour, now_ms));
        assert_eq!(first_en, expected_en);
        assert_eq!(second_en, expected_en);
        assert_eq!(CACHE_BUILD_COUNT.with(|c| c.get()), 1);

        let first_zh = with_cached_for_locale("zh-Hans-CN", |e| e.format(past_hour, now_ms));
        assert_eq!(first_zh, expected_zh);
        assert!(first_zh.contains("3 "));
        assert_eq!(CACHE_BUILD_COUNT.with(|c| c.get()), 2);

        let second_zh = with_cached_for_locale("zh-Hans-CN", |e| e.format(past_hour, now_ms));
        assert_eq!(second_zh, expected_zh);
        assert_eq!(CACHE_BUILD_COUNT.with(|c| c.get()), 2);
    }
}
