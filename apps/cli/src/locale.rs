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
            assert_ne!(en.as_ref(), key, "missing en-US translation for {key}");
            assert_ne!(zh.as_ref(), key, "missing zh-Hans-CN translation for {key}");
            assert_ne!(
                en.as_ref(),
                zh.as_ref(),
                "expected localized zh-Hans-CN string for {key}"
            );
        }
    }
}
