use std::env;

use rust_i18n::t;

use crate::model_registry::AppConfig;

pub const DEFAULT_UI_LOCALE: &str = "en-US";
pub const ENV_UI_LANG: &str = "SPIRIT_UI_LANG";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum TextDirection {
    #[default]
    Ltr,
    Rtl,
}

impl TextDirection {
    pub const fn is_rtl(self) -> bool {
        matches!(self, Self::Rtl)
    }

    pub const fn is_ltr(self) -> bool {
        matches!(self, Self::Ltr)
    }
}

const RTL_PRIMARY_SUBTAGS: [&str; 13] = [
    "ar", "he", "iw", "fa", "ur", "ps", "sd", "ug", "yi", "dv", "ckb", "syr", "nqo",
];

const RTL_SCRIPT_SUBTAGS: [&str; 6] = ["arab", "hebr", "syrc", "thaa", "nkoo", "adlm"];

/// Returns `true` when the given BCP 47 / POSIX locale tag uses right-to-left script direction.
/// Explicit 4-letter script subtags (e.g. `ku-Arab`, `ar-Latn`) take precedence over the primary language.
pub fn is_rtl_locale(locale: &str) -> bool {
    let cleaned = strip_posix_locale_suffix(locale);
    if cleaned.is_empty() {
        return false;
    }
    let mut subtags = cleaned
        .split(['-', '_'])
        .filter(|segment| !segment.is_empty());
    let Some(primary) = subtags.next() else {
        return false;
    };

    if let Some(script) = subtags
        .take_while(|segment| segment.len() > 1)
        .find(|segment| segment.len() == 4 && segment.bytes().all(|b| b.is_ascii_alphabetic()))
    {
        return RTL_SCRIPT_SUBTAGS
            .iter()
            .any(|candidate| script.eq_ignore_ascii_case(candidate));
    }

    RTL_PRIMARY_SUBTAGS
        .iter()
        .any(|candidate| primary.eq_ignore_ascii_case(candidate))
}

pub fn locale_direction(locale: &str) -> TextDirection {
    if is_rtl_locale(locale) {
        TextDirection::Rtl
    } else {
        TextDirection::Ltr
    }
}

pub fn current_ui_direction() -> TextDirection {
    locale_direction(rust_i18n::locale().as_ref())
}

pub const SUPPORTED_UI_LOCALES: [&str; 11] = [
    "en-US",
    "zh-Hans-CN",
    "zh-Hant-TW",
    "ja",
    "ko",
    "de",
    "fr",
    "es",
    "pt-BR",
    "ru",
    "ar",
];

pub fn product_text(key: &str) -> std::borrow::Cow<'_, str> {
    t!(
        key,
        product_name = crate::product::NAME,
        workspace_data_folder_name = crate::product::WORKSPACE_DATA_FOLDER_NAME
    )
}

pub fn apply_ui_locale(config: &AppConfig) {
    rust_i18n::set_locale(&resolve_ui_locale(config));
}

pub fn resolve_ui_locale(config: &AppConfig) -> String {
    resolve_ui_locale_with_override(config, None)
}

/// Priority: `cli_override` > `SPIRIT_UI_LANG` > config > system tags > default `en-US`.
pub fn resolve_ui_locale_with_override(config: &AppConfig, cli_override: Option<&str>) -> String {
    cli_override
        .and_then(parse_ui_locale)
        .or_else(|| {
            env::var(ENV_UI_LANG)
                .ok()
                .as_deref()
                .map(strip_posix_locale_suffix)
                .and_then(parse_ui_locale)
        })
        .or_else(|| config.ui_locale.as_deref().and_then(parse_ui_locale))
        .or_else(detect_system_ui_locale)
        .unwrap_or_else(|| DEFAULT_UI_LOCALE.to_string())
}

pub fn available_ui_locales_csv() -> String {
    SUPPORTED_UI_LOCALES.join(", ")
}

pub fn normalize_ui_locale(locale: &str) -> String {
    parse_ui_locale(locale).unwrap_or_else(|| DEFAULT_UI_LOCALE.to_string())
}

/// Accepts canonical UI locale codes and standard BCP 47 / POSIX aliases
/// (case-insensitive, `-` or `_` separated) and returns the canonical locale ID.
pub fn parse_ui_locale(locale: &str) -> Option<String> {
    match_system_locale_tag(locale)
}

/// Negotiates an external OS/POSIX/BCP 47 locale tag to a supported canonical UI locale.
pub fn match_system_locale_tag(tag: &str) -> Option<String> {
    let normalized = tag.trim().replace('_', "-");
    if normalized.is_empty() {
        return None;
    }
    let lower = normalized.to_ascii_lowercase();
    let subtags: Vec<&str> = lower.split('-').collect();
    if subtags
        .iter()
        .any(|subtag| subtag.is_empty() || !subtag.chars().all(|c| c.is_ascii_alphanumeric()))
    {
        return None;
    }
    if let Some(exact) = SUPPORTED_UI_LOCALES
        .iter()
        .find(|candidate| candidate.to_ascii_lowercase() == lower)
    {
        return Some((*exact).to_string());
    }
    let primary = *subtags.first()?;
    match primary {
        "zh" => {
            if subtags[1..].contains(&"hant") {
                Some("zh-Hant-TW".to_string())
            } else if subtags[1..].contains(&"hans") {
                Some("zh-Hans-CN".to_string())
            } else if subtags[1..]
                .iter()
                .any(|subtag| matches!(*subtag, "tw" | "hk" | "mo"))
            {
                Some("zh-Hant-TW".to_string())
            } else {
                Some("zh-Hans-CN".to_string())
            }
        }
        "en" => Some("en-US".to_string()),
        "pt" => Some("pt-BR".to_string()),
        _ => SUPPORTED_UI_LOCALES
            .iter()
            .find(|&&candidate| candidate == primary)
            .map(|candidate| (*candidate).to_string()),
    }
}

fn strip_posix_locale_suffix(raw: &str) -> &str {
    raw.trim()
        .split('@')
        .next()
        .unwrap_or("")
        .split('.')
        .next()
        .unwrap_or("")
}

fn detect_system_ui_locale() -> Option<String> {
    for key in ["LC_ALL", "LC_MESSAGES", "LANG"] {
        if let Ok(value) = env::var(key) {
            let tag = strip_posix_locale_suffix(&value);
            if let Some(locale) = match_system_locale_tag(tag) {
                return Some(locale);
            }
        }
    }
    None
}

pub fn supported_ui_locales() -> &'static [&'static str] {
    &SUPPORTED_UI_LOCALES
}

pub fn language_display_name(locale: &str) -> String {
    match normalize_ui_locale(locale).as_str() {
        "zh-Hans-CN" => t!("ui.picker.languages.zh_Hans_CN").into_owned(),
        "zh-Hant-TW" => t!("ui.picker.languages.zh_Hant_TW").into_owned(),
        "ja" => t!("ui.picker.languages.ja").into_owned(),
        "ko" => t!("ui.picker.languages.ko").into_owned(),
        "de" => t!("ui.picker.languages.de").into_owned(),
        "fr" => t!("ui.picker.languages.fr").into_owned(),
        "es" => t!("ui.picker.languages.es").into_owned(),
        "pt-BR" => t!("ui.picker.languages.pt_BR").into_owned(),
        "ru" => t!("ui.picker.languages.ru").into_owned(),
        "ar" => t!("ui.picker.languages.ar").into_owned(),
        _ => t!("ui.picker.languages.en_US").into_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::{match_system_locale_tag, parse_ui_locale, strip_posix_locale_suffix};

    #[test]
    fn match_system_locale_tag_negotiates_bcp47_tags() {
        assert_eq!(match_system_locale_tag("zh").as_deref(), Some("zh-Hans-CN"));
        assert_eq!(
            match_system_locale_tag("zh-Hans-HK").as_deref(),
            Some("zh-Hans-CN")
        );
        assert_eq!(
            match_system_locale_tag("zh-Hant").as_deref(),
            Some("zh-Hant-TW")
        );
        assert_eq!(
            match_system_locale_tag("zh-HK").as_deref(),
            Some("zh-Hant-TW")
        );
        assert_eq!(match_system_locale_tag("en-GB").as_deref(), Some("en-US"));
        assert_eq!(match_system_locale_tag("pt").as_deref(), Some("pt-BR"));
        assert_eq!(match_system_locale_tag("ja-JP").as_deref(), Some("ja"));
        assert_eq!(match_system_locale_tag("ar-SA").as_deref(), Some("ar"));
    }

    #[test]
    fn parse_ui_locale_normalizes_aliases_and_rejects_invalid_tags() {
        assert_eq!(parse_ui_locale("EN_GB").as_deref(), Some("en-US"));
        assert_eq!(parse_ui_locale("pt_pt").as_deref(), Some("pt-BR"));
        for tag in ["", "zhfoo", "en-", "en--us", "zh.TW", "en/US", "zz-ZZ"] {
            assert_eq!(parse_ui_locale(tag), None, "{tag}");
        }
    }

    #[test]
    fn strip_posix_locale_suffix_handles_charset_and_modifier() {
        assert_eq!(
            match_system_locale_tag(strip_posix_locale_suffix("zh_CN.UTF-8")).as_deref(),
            Some("zh-Hans-CN")
        );
        assert_eq!(
            match_system_locale_tag(strip_posix_locale_suffix("de_DE.UTF-8@euro")).as_deref(),
            Some("de")
        );
        assert_eq!(
            match_system_locale_tag(strip_posix_locale_suffix("zh_TW@traditional")).as_deref(),
            Some("zh-Hant-TW")
        );
    }

    #[test]
    fn explicit_script_overrides_language_but_extensions_do_not_change_direction() {
        use super::{TextDirection, locale_direction};

        for tag in [
            "ar",
            "ar_EG.UTF-8",
            "he-IL",
            "ckb",
            "az-Arab-IR",
            "ff-Adlm",
            "ar-u-nu-latn",
            "ar-x-latn",
            "ku-Arab-IQ-u-nu-latn",
        ] {
            assert_eq!(locale_direction(tag), TextDirection::Rtl, "{tag}");
        }
        for tag in ["ar-Latn", "en-u-nu-arab", "en-x-arab", "ar-Latn-u-nu-arab"] {
            assert_eq!(locale_direction(tag), TextDirection::Ltr, "{tag}");
        }
    }
}
