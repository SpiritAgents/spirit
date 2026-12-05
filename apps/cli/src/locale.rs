use std::env;

use rust_i18n::t;

use crate::model_registry::AppConfig;

pub const DEFAULT_UI_LOCALE: &str = "en-US";
pub const ENV_UI_LANG: &str = "SPIRIT_UI_LANG";
pub const SUPPORTED_UI_LOCALES: [&str; 10] = [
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

/// Strictly accepts one of the canonical BCP 47 identifiers in `SUPPORTED_UI_LOCALES`.
pub fn parse_ui_locale(locale: &str) -> Option<String> {
    let trimmed = locale.trim();
    SUPPORTED_UI_LOCALES
        .iter()
        .find(|&&candidate| candidate == trimmed)
        .map(|candidate| (*candidate).to_string())
}

/// Negotiates an external OS/POSIX/BCP 47 locale tag to a supported canonical UI locale.
pub fn match_system_locale_tag(tag: &str) -> Option<String> {
    let normalized = tag.trim().replace('_', "-");
    if normalized.is_empty() {
        return None;
    }
    let lower = normalized.to_ascii_lowercase();
    if let Some(exact) = SUPPORTED_UI_LOCALES
        .iter()
        .find(|candidate| candidate.to_ascii_lowercase() == lower)
    {
        return Some((*exact).to_string());
    }
    if lower.starts_with("zh-hant")
        || lower.starts_with("zh-tw")
        || lower.starts_with("zh-hk")
        || lower.starts_with("zh-mo")
    {
        return Some("zh-Hant-TW".to_string());
    }
    if lower.starts_with("zh") {
        return Some("zh-Hans-CN".to_string());
    }
    if lower == "en" || lower.starts_with("en-") {
        return Some("en-US".to_string());
    }
    if lower == "pt" || lower.starts_with("pt-") {
        return Some("pt-BR".to_string());
    }
    let primary = lower.split('-').next()?;
    SUPPORTED_UI_LOCALES
        .iter()
        .find(|&&candidate| candidate == primary)
        .map(|candidate| (*candidate).to_string())
}

fn detect_system_ui_locale() -> Option<String> {
    for key in ["LC_ALL", "LC_MESSAGES", "LANG"] {
        if let Ok(value) = env::var(key) {
            let tag = value
                .trim()
                .split('.')
                .next()
                .unwrap_or("")
                .replace('_', "-");
            if let Some(locale) = match_system_locale_tag(&tag) {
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
        _ => t!("ui.picker.languages.en_US").into_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model_registry::AppConfig;

    #[test]
    fn product_labels_resolve_for_every_locale() {
        for locale in SUPPORTED_UI_LOCALES {
            let name = t!(
                "ui.brand.title",
                locale = locale,
                product_name = crate::product::NAME
            );
            assert_eq!(name, crate::product::NAME);
            let path = t!(
                "form.rules.short.spirit",
                locale = locale,
                workspace_data_folder_name = crate::product::WORKSPACE_DATA_FOLDER_NAME
            );
            assert_eq!(
                path,
                format!("{}/AGENTS.md", crate::product::WORKSPACE_DATA_FOLDER_NAME)
            );
        }
        assert_eq!(product_text("ui.brand.title"), crate::product::NAME);
    }

    #[test]
    fn rust_i18n_loads_multi_subtag_bcp47_catalogs() {
        assert_eq!(
            t!("ui.picker.languages.current_suffix", locale = "en-US"),
            "  (current)"
        );
        assert_eq!(
            t!("ui.picker.languages.current_suffix", locale = "zh-Hans-CN"),
            "  （当前）"
        );
        assert_eq!(
            t!("ui.picker.languages.current_suffix", locale = "zh-Hant-TW"),
            "（目前）"
        );
        assert_eq!(language_display_name("en-US"), "English (United States)");
        assert_eq!(language_display_name("zh-Hans-CN"), "简体中文（中国）");
        assert_eq!(language_display_name("zh-Hant-TW"), "繁體中文（台灣）");
        assert_eq!(language_display_name("pt-BR"), "Português (Brasil)");
    }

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
    }

    #[test]
    fn parse_ui_locale_accepts_canonical_and_rejects_unknown() {
        for locale in SUPPORTED_UI_LOCALES {
            assert_eq!(parse_ui_locale(locale).as_deref(), Some(locale));
        }
        assert_eq!(parse_ui_locale("xx"), None);
    }

    #[test]
    fn available_ui_locales_csv_uses_comma_space() {
        assert_eq!(
            available_ui_locales_csv(),
            "en-US, zh-Hans-CN, zh-Hant-TW, ja, ko, de, fr, es, pt-BR, ru"
        );
    }

    #[test]
    fn resolve_ui_locale_with_override_prefers_cli_flag() {
        let config = AppConfig {
            ui_locale: Some("en-US".to_string()),
            ..AppConfig::default()
        };
        assert_eq!(
            resolve_ui_locale_with_override(&config, Some("zh-Hans-CN")),
            "zh-Hans-CN"
        );
    }
}
