//! Relative time via ICU4X `RelativeTimeFormatter` (`numeric: auto`).
//! Matches Desktop `Intl.RelativeTimeFormat`. Chinese output inserts a space after digits.

use fixed_decimal::Decimal;
use icu_experimental::relativetime::options::Numeric;
use icu_experimental::relativetime::{
    RelativeTimeFormatter, RelativeTimeFormatterOptions, RelativeTimeFormatterPreferences,
};
use icu_locale::{Locale, locale};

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

#[cfg(test)]
mod tests {
    use super::{RelativeTimeEngine, Unit};

    #[test]
    fn arabic_relative_time_formats_all_six_cldr_plural_categories() {
        let engine = RelativeTimeEngine::new("ar");

        // Verify all 6 CLDR Arabic plural categories via ICU4X:
        // zero (0), one (1), two (2), few (3), many (11), other (100).
        let zero = engine.format_value(Unit::Minute, 0);
        let one = engine.format_value(Unit::Minute, -1);
        let two = engine.format_value(Unit::Minute, -2);
        let few = engine.format_value(Unit::Minute, -3);
        let many = engine.format_value(Unit::Minute, -11);
        let other = engine.format_value(Unit::Minute, -100);

        for (label, text) in [
            ("zero", &zero),
            ("one", &one),
            ("two", &two),
            ("few", &few),
            ("many", &many),
            ("other", &other),
        ] {
            assert!(
                text.chars()
                    .any(|ch| ('\u{0600}'..='\u{06FF}').contains(&ch)),
                "expected Arabic output for {label}, got: {text:?}"
            );
        }

        // Exact Arabic CLDR plural forms for minutes (past):
        assert!(one.contains("دقيقة"), "expected singular minute in {one:?}");
        assert!(two.contains("دقيقتين"), "expected dual minutes in {two:?}");
        assert!(
            few.contains("3") && few.contains("دقائق"),
            "expected few plural (3 دقائق) in {few:?}"
        );
        assert!(
            many.contains("11") && many.contains("دقيقة"),
            "expected many plural (11 دقيقة) in {many:?}"
        );
        assert!(
            other.contains("100") && other.contains("دقيقة"),
            "expected other plural (100 دقيقة) in {other:?}"
        );

        // Also verify timestamp-based `format` for seconds (0), minutes (1, 2, 3, 11), and years (100).
        let now_ms: u128 = 200 * 365 * 24 * 60 * 60 * 1_000;
        let now_text = engine.format(now_ms, now_ms);
        assert!(
            now_text
                .chars()
                .any(|ch| ('\u{0600}'..='\u{06FF}').contains(&ch)),
            "expected Arabic 'now' text, got: {now_text:?}"
        );
        assert_eq!(engine.format(now_ms - 60_000, now_ms), one);
        assert_eq!(engine.format(now_ms - 2 * 60_000, now_ms), two);
        assert_eq!(engine.format(now_ms - 3 * 60_000, now_ms), few);
        assert_eq!(engine.format(now_ms - 11 * 60_000, now_ms), many);
        let hundred_years = engine.format(now_ms - 100 * 365 * 24 * 60 * 60 * 1_000, now_ms);
        assert!(
            hundred_years.contains("100")
                && hundred_years
                    .chars()
                    .any(|ch| ('\u{0600}'..='\u{06FF}').contains(&ch)),
            "expected Arabic 100-year relative time, got: {hundred_years:?}"
        );

        // Distinct forms across singular, dual, few, and zero.
        assert_ne!(zero, one);
        assert_ne!(one, two);
        assert_ne!(two, few);
    }
}
