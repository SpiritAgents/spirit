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
    let cleaned = strip_posix_locale_suffix(locale).replace('_', "-");
    if cleaned.is_empty() {
        return false;
    }
    let lower = cleaned.to_ascii_lowercase();
    let subtags: Vec<&str> = lower.split('-').filter(|s| !s.is_empty()).collect();
    let Some(&primary) = subtags.first() else {
        return false;
    };

    if let Some(&script) = subtags[1..]
        .iter()
        .take_while(|s| s.len() > 1)
        .find(|s| s.len() == 4 && s.bytes().all(|b| b.is_ascii_alphabetic()))
    {
        return RTL_SCRIPT_SUBTAGS.contains(&script);
    }

    RTL_PRIMARY_SUBTAGS.contains(&primary)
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
            match_system_locale_tag("zh_CN").as_deref(),
            Some("zh-Hans-CN")
        );
        assert_eq!(
            match_system_locale_tag("zh-Hans").as_deref(),
            Some("zh-Hans-CN")
        );
        assert_eq!(
            match_system_locale_tag("zh-Hans-HK").as_deref(),
            Some("zh-Hans-CN")
        );
        assert_eq!(
            match_system_locale_tag("zh-Hant").as_deref(),
            Some("zh-Hant-TW")
        );
        assert_eq!(
            match_system_locale_tag("zh-TW").as_deref(),
            Some("zh-Hant-TW")
        );
        assert_eq!(
            match_system_locale_tag("zh-HK").as_deref(),
            Some("zh-Hant-TW")
        );
        assert_eq!(
            match_system_locale_tag("zh-MO").as_deref(),
            Some("zh-Hant-TW")
        );
        assert_eq!(match_system_locale_tag("en").as_deref(), Some("en-US"));
        assert_eq!(match_system_locale_tag("en-GB").as_deref(), Some("en-US"));
        assert_eq!(match_system_locale_tag("en-US").as_deref(), Some("en-US"));
        assert_eq!(match_system_locale_tag("pt").as_deref(), Some("pt-BR"));
        assert_eq!(match_system_locale_tag("pt-BR").as_deref(), Some("pt-BR"));
        assert_eq!(match_system_locale_tag("ja-JP").as_deref(), Some("ja"));
        assert_eq!(match_system_locale_tag("ko-KR").as_deref(), Some("ko"));
        assert_eq!(match_system_locale_tag("de-DE").as_deref(), Some("de"));
        assert_eq!(match_system_locale_tag("fr-CA").as_deref(), Some("fr"));
        assert_eq!(match_system_locale_tag("es-ES").as_deref(), Some("es"));
        assert_eq!(match_system_locale_tag("ru-RU").as_deref(), Some("ru"));
        assert_eq!(match_system_locale_tag("ar").as_deref(), Some("ar"));
        assert_eq!(match_system_locale_tag("ar-SA").as_deref(), Some("ar"));
        assert_eq!(match_system_locale_tag("ar_EG").as_deref(), Some("ar"));
    }

    #[test]
    fn parse_ui_locale_accepts_standard_aliases_and_rejects_invalid_tags() {
        assert_eq!(parse_ui_locale("zh").as_deref(), Some("zh-Hans-CN"));
        assert_eq!(parse_ui_locale("zh-CN").as_deref(), Some("zh-Hans-CN"));
        assert_eq!(parse_ui_locale("zh_cn").as_deref(), Some("zh-Hans-CN"));
        assert_eq!(parse_ui_locale("zh-TW").as_deref(), Some("zh-Hant-TW"));
        assert_eq!(parse_ui_locale("zh-hk").as_deref(), Some("zh-Hant-TW"));
        assert_eq!(parse_ui_locale("en").as_deref(), Some("en-US"));
        assert_eq!(parse_ui_locale("en-us").as_deref(), Some("en-US"));
        assert_eq!(parse_ui_locale("EN_GB").as_deref(), Some("en-US"));
        assert_eq!(parse_ui_locale("pt").as_deref(), Some("pt-BR"));
        assert_eq!(parse_ui_locale("pt_pt").as_deref(), Some("pt-BR"));
        assert_eq!(parse_ui_locale("JA").as_deref(), Some("ja"));
        assert_eq!(parse_ui_locale("de-AT").as_deref(), Some("de"));
        assert_eq!(parse_ui_locale("ar").as_deref(), Some("ar"));
        assert_eq!(parse_ui_locale("ar-SA").as_deref(), Some("ar"));
        assert_eq!(parse_ui_locale("AR_eg").as_deref(), Some("ar"));

        // Reject non-matching prefixes, malformed subtags, and unknown languages.
        assert_eq!(parse_ui_locale(""), None);
        assert_eq!(parse_ui_locale("   "), None);
        assert_eq!(parse_ui_locale("zhfoo"), None);
        assert_eq!(parse_ui_locale("en-"), None);
        assert_eq!(parse_ui_locale("en--us"), None);
        assert_eq!(parse_ui_locale("zh.TW"), None);
        assert_eq!(parse_ui_locale("en/US"), None);
        assert_eq!(parse_ui_locale("klingon"), None);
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
        assert_eq!(
            match_system_locale_tag(strip_posix_locale_suffix("ar_EG.UTF-8")).as_deref(),
            Some("ar")
        );
    }

    #[test]
    fn arabic_locale_is_supported_negotiated_rtl_and_named() {
        use super::{TextDirection, language_display_name, locale_direction};

        assert!(super::supported_ui_locales().contains(&"ar"));
        assert_eq!(super::supported_ui_locales().len(), 11);
        assert_eq!(match_system_locale_tag("ar").as_deref(), Some("ar"));
        assert_eq!(match_system_locale_tag("ar-SA").as_deref(), Some("ar"));
        assert_eq!(
            match_system_locale_tag(strip_posix_locale_suffix("ar_EG.UTF-8")).as_deref(),
            Some("ar")
        );
        assert_eq!(locale_direction("ar"), TextDirection::Rtl);
        assert_eq!(language_display_name("ar"), "العربية");
        for &loc in super::supported_ui_locales() {
            assert_eq!(
                rust_i18n::t!("ui.picker.languages.ar", locale = loc).as_ref(),
                "العربية",
                "locale {loc} must expose العربية in ui.picker.languages.ar"
            );
        }
    }

    #[test]
    fn subagent_input_footer_and_mouse_help_copy_match_runtime_behavior_in_all_locales() {
        for &loc in super::supported_ui_locales() {
            let footer_input = rust_i18n::t!("tui.subagents.view.footer_input", locale = loc);
            assert!(
                !footer_input.contains("|  Y ")
                    && !footer_input.contains("|  N ")
                    && !footer_input.contains("|  T "),
                "locale {loc} footer_input must not advertise disabled Y/N/T hotkeys: {footer_input:?}"
            );
            assert!(
                footer_input.contains("Ctrl+O"),
                "locale {loc} footer_input should keep Ctrl+O hint: {footer_input:?}"
            );

            let mouse_help = rust_i18n::t!("tui.help.mouse", locale = loc);
            let fullscreen_term = rust_i18n::t!("ui.picker.tui.fullscreen", locale = loc);
            let inline_term = rust_i18n::t!("ui.picker.tui.inline", locale = loc);
            // Russian inflects adjectives in prepositional case ("полноэкранном" / "встроенном")
            if loc == "ru" {
                assert!(
                    mouse_help.contains("полноэкранном") && mouse_help.contains("встроенном"),
                    "locale ru mouse help must scope Fullscreen vs Inline: {mouse_help:?}"
                );
            } else {
                assert!(
                    mouse_help
                        .to_lowercase()
                        .contains(&fullscreen_term.to_lowercase()),
                    "locale {loc} mouse help must scope to fullscreen ({fullscreen_term}): {mouse_help:?}"
                );
                assert!(
                    mouse_help
                        .to_lowercase()
                        .contains(&inline_term.to_lowercase()),
                    "locale {loc} mouse help must mention inline mode ({inline_term}): {mouse_help:?}"
                );
            }
        }
    }

    #[test]
    fn cli_localization_keys_translate_in_non_english_locales() {
        let keys = [
            "ui.aux.thinking_progress",
            "ui.aux.compacting_progress",
            "tui.daemon.connection_failed",
            "tui.daemon.execution_failed",
            "tui.daemon.reconnected",
            "cli.remote.status_header",
            "cli.remote.devices_count",
            "cli.remote.pair_confirm_prompt",
            "cli.remote.pair_approved",
            "cli.skill.detail.name",
            "cli.git.branch_header",
            "cli.git.worktree",
            "cli.session.export.session",
        ];
        for key in keys {
            let en = rust_i18n::t!(key, locale = "en-US");
            let zh = rust_i18n::t!(key, locale = "zh-Hans-CN");
            let ar = rust_i18n::t!(key, locale = "ar");
            assert_ne!(en.as_ref(), key, "missing en-US translation for {key}");
            assert_ne!(zh.as_ref(), key, "missing zh-Hans-CN translation for {key}");
            assert_ne!(ar.as_ref(), key, "missing ar translation for {key}");
            assert_ne!(
                en.as_ref(),
                zh.as_ref(),
                "expected localized zh-Hans-CN string for {key}"
            );
            // `Worktree` stays canonical in Arabic per glossary, so check `ar != en` for all other keys.
            if key != "cli.git.worktree" {
                assert_ne!(
                    en.as_ref(),
                    ar.as_ref(),
                    "expected localized ar string for {key}"
                );
            }
        }
        assert_ne!(
            rust_i18n::t!("cli.git.worktree_with_primary", locale = "en-US").as_ref(),
            rust_i18n::t!("cli.git.worktree_with_primary", locale = "ar").as_ref(),
            "expected localized ar string for cli.git.worktree_with_primary"
        );
    }

    #[test]
    fn rtl_locale_detection_handles_languages_scripts_and_explicit_overrides() {
        use super::{TextDirection, is_rtl_locale, locale_direction};
        for tag in [
            "ar",
            "ar-SA",
            "ar_EG.UTF-8",
            "AR-001",
            "he",
            "he-IL",
            "iw",
            "fa",
            "fa-IR",
            "ur",
            "ur-PK",
            "ps",
            "sd",
            "ug",
            "yi",
            "dv",
            "ckb",
            "syr",
            "nqo",
        ] {
            assert!(is_rtl_locale(tag), "expected RTL language tag: {tag}");
            assert_eq!(locale_direction(tag), TextDirection::Rtl);
        }

        for tag in [
            "ku-Arab",
            "az-Arab-IR",
            "ms-Arab",
            "ug-Arab-CN",
            "ff-Adlm",
            "xx-Hebr",
            "xx-Syrc",
            "xx-Thaa",
            "xx-Nkoo",
        ] {
            assert!(is_rtl_locale(tag), "expected RTL script tag: {tag}");
            assert_eq!(locale_direction(tag), TextDirection::Rtl);
        }

        // Explicit non-RTL 4-letter script subtag overrides RTL primary language.
        for tag in ["ar-Latn", "fa-Latn", "ug-Latn", "ur-Latn", "ku-Latn"] {
            assert!(
                !is_rtl_locale(tag),
                "explicit Latin script must override RTL language: {tag}"
            );
            assert_eq!(locale_direction(tag), TextDirection::Ltr);
        }

        // BCP 47 extensions / private-use subtags after a singleton (-u-, -t-, -x-) must not be
        // mistaken for a script subtag.
        for tag in [
            "ar-u-nu-latn",
            "fa-u-ca-gregory-nu-latn",
            "ar-x-latn",
            "ku-Arab-IQ-u-nu-latn",
        ] {
            assert!(
                is_rtl_locale(tag),
                "BCP 47 extension subtag must not override RTL direction: {tag}"
            );
            assert_eq!(locale_direction(tag), TextDirection::Rtl);
        }
        for tag in [
            "en-u-nu-arab",
            "fr-u-nu-hebr",
            "en-x-arab",
            "ar-Latn-u-nu-arab",
        ] {
            assert!(
                !is_rtl_locale(tag),
                "BCP 47 extension subtag must not force RTL on LTR/Latin locale: {tag}"
            );
            assert_eq!(locale_direction(tag), TextDirection::Ltr);
        }

        // Supported locales map to their expected direction: Arabic is RTL, all others remain LTR.
        for &loc in super::supported_ui_locales() {
            let expected = if loc == "ar" {
                TextDirection::Rtl
            } else {
                TextDirection::Ltr
            };
            assert_eq!(
                locale_direction(loc),
                expected,
                "supported locale {loc} should resolve to {expected:?}"
            );
        }
    }
}
