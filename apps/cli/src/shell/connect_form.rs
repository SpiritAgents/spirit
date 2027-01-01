//! Provider connection and authorization forms follow the daemon-supplied field schema.

use std::collections::{BTreeMap, HashMap};

use rust_i18n::t;
use serde_json::{Map, Number, Value};

use crate::{
    host_protocol::{
        ConnectFormField, ConnectFormFieldKind, ConnectFormFieldTarget, ProviderAuthorizationStep,
        ProviderContributionSummary, is_connect_form_field_visible,
    },
    view::{
        BottomFormFieldEditorView, BottomFormFieldView, BottomFormKind, BottomFormView,
        ModelAddFieldBinding,
    },
};

/// Resolved layout of a `ModelAdd` bottom form computed purely from the selected
/// provider contribution's `connectForm`, `models`, and `authorization` declarations.
#[derive(Debug)]
pub(crate) struct ModelAddFormPlan<'a> {
    pub effective_values: Map<String, Value>,
    pub visible_fields: Vec<&'a ConnectFormField>,
    pub supports_catalog: bool,
    pub manual_single: bool,
    pub supports_manual: bool,
    pub has_authorization: bool,
}

impl<'a> ModelAddFormPlan<'a> {
    pub(crate) fn resolve(
        contribution: &'a ProviderContributionSummary,
        stored_values: &HashMap<String, Value>,
    ) -> Self {
        let mut effective_values = Map::new();
        let mut visible_fields = Vec::new();
        for field in &contribution.connect_form.fields {
            if !is_connect_form_field_visible(field, &effective_values) {
                continue;
            }
            if let Some(val) = stored_values.get(&field.key) {
                effective_values.insert(field.key.clone(), val.clone());
            } else if let Some(default) = field.default.as_ref() {
                effective_values.insert(field.key.clone(), default.clone());
            } else if field.kind == ConnectFormFieldKind::Select
                && let Some(first) = field.options.first()
            {
                effective_values.insert(field.key.clone(), Value::String(first.value.clone()));
            } else if field.kind == ConnectFormFieldKind::Boolean {
                effective_values.insert(field.key.clone(), Value::Bool(false));
            }
            visible_fields.push(field);
        }

        let supports_catalog = contribution.models.catalog;
        let supports_manual = contribution.models.manual;
        let manual_single = !supports_catalog && supports_manual;
        let has_authorization = contribution.authorization.is_some();

        Self {
            effective_values,
            visible_fields,
            supports_catalog,
            manual_single,
            supports_manual,
            has_authorization,
        }
    }
}

/// Parsed, vendor-agnostic payload produced by `parse_model_add_connection`.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ParsedModelAddForm {
    pub extension_id: String,
    pub provider_id: String,
    pub display_name: String,
    pub has_authorization: bool,
    pub supports_manual: bool,
    pub supports_catalog: bool,
    pub config: Map<String, Value>,
    pub credentials: BTreeMap<String, String>,
    pub model_name: Option<String>,
    pub context_length: Option<u64>,
}

/// Parsed payload from the follow-up manual model form (`ModelAddManual`) opened when a
/// hybrid provider's catalog refresh fails or returns no models.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ParsedManualModelAdd {
    pub instance_id: String,
    pub model_name: String,
    pub context_length: Option<u64>,
}

fn value_as_display_string(value: Option<&Value>) -> String {
    match value {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Number(n)) => n.to_string(),
        Some(Value::Bool(b)) => b.to_string(),
        _ => String::new(),
    }
}

fn format_field_help(field: &ConnectFormField) -> String {
    let mut parts = Vec::new();
    if let Some(desc) = field
        .description
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        parts.push(desc.to_string());
    }
    if let Some(env_hint) = field
        .env_hint
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        parts.push(format!("Env: {env_hint}"));
    }
    if let Some(url) = field
        .help_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        parts.push(url.to_string());
    }
    parts.join("  ")
}

fn build_text_field(
    label: String,
    help: String,
    placeholder: String,
    value: String,
    secret: bool,
) -> BottomFormFieldView {
    let cursor = value.chars().count();
    BottomFormFieldView {
        label,
        help,
        editor: BottomFormFieldEditorView::Text {
            value,
            placeholder,
            cursor,
            disabled: false,
            secret,
        },
    }
}

fn build_choice_field(
    label: String,
    help: String,
    options: Vec<String>,
    selected: usize,
) -> BottomFormFieldView {
    let clamped = if options.is_empty() {
        0
    } else {
        selected.min(options.len() - 1)
    };
    BottomFormFieldView {
        label,
        help,
        editor: BottomFormFieldEditorView::Choice {
            options,
            selected: clamped,
        },
    }
}

fn initial_values_for_contribution(
    contribution: &ProviderContributionSummary,
) -> HashMap<String, Value> {
    let mut values = HashMap::new();
    for field in &contribution.connect_form.fields {
        if let Some(default) = field.default.as_ref() {
            values.insert(field.key.clone(), default.clone());
        } else if field.kind == ConnectFormFieldKind::Select
            && let Some(first) = field.options.first()
        {
            values.insert(field.key.clone(), Value::String(first.value.clone()));
        } else if field.kind == ConnectFormFieldKind::Boolean {
            values.insert(field.key.clone(), Value::Bool(false));
        }
    }
    values
}

pub(crate) fn new_model_add_form(catalog: Vec<ProviderContributionSummary>) -> BottomFormView {
    let initial_values = catalog
        .first()
        .map(initial_values_for_contribution)
        .unwrap_or_default();

    let mut form = BottomFormView {
        kind: BottomFormKind::ModelAdd {
            catalog,
            provider_index: 0,
            values: initial_values,
            manual_model_name: String::new(),
            manual_context_length: String::new(),
            bindings: Vec::new(),
        },
        title: t!("form.model.title").into_owned(),
        fields: Vec::new(),
        selected_field: 0,
        scroll_offset: 0,
        footer_hint: t!("form.model.footer_hint").into_owned(),
        error_message: None,
    };
    rebuild_model_add_fields(&mut form, None);
    form
}

pub(crate) fn new_manual_model_add_form(
    instance_id: String,
    provider_display_name: &str,
) -> BottomFormView {
    BottomFormView {
        kind: BottomFormKind::ModelAddManual { instance_id },
        title: format!("{} · {}", t!("form.model.title"), provider_display_name),
        fields: vec![
            build_text_field(
                t!("form.model.field.model_name.label").into_owned(),
                String::new(),
                t!("form.model.field.model_name.placeholder").into_owned(),
                String::new(),
                false,
            ),
            build_text_field(
                t!("form.model.field.context_length.label").into_owned(),
                t!("form.model.field.context_length.help").into_owned(),
                t!("form.model.field.context_length.placeholder").into_owned(),
                String::new(),
                false,
            ),
        ],
        selected_field: 0,
        scroll_offset: 0,
        footer_hint: t!("form.model.footer_hint").into_owned(),
        error_message: None,
    }
}

fn capture_current_editors_into_state(form: &mut BottomFormView) -> bool {
    let BottomFormKind::ModelAdd {
        catalog,
        provider_index,
        values,
        manual_model_name,
        manual_context_length,
        bindings,
    } = &mut form.kind
    else {
        return false;
    };

    let mut provider_changed = false;
    for (idx, binding) in bindings.iter().enumerate() {
        let Some(field) = form.fields.get(idx) else {
            continue;
        };
        match binding {
            ModelAddFieldBinding::ProviderSelect => {
                if let BottomFormFieldEditorView::Choice { selected, .. } = &field.editor {
                    let clamped = (*selected).min(catalog.len().saturating_sub(1));
                    if clamped != *provider_index {
                        *provider_index = clamped;
                        provider_changed = true;
                    }
                }
            }
            ModelAddFieldBinding::ConnectField { key, kind, .. } => {
                let contribution = catalog.get(*provider_index);
                match (&field.editor, kind) {
                    (
                        BottomFormFieldEditorView::Choice { selected, .. },
                        ConnectFormFieldKind::Select,
                    ) => {
                        if let Some(opt) = contribution
                            .and_then(|c| c.connect_form.fields.iter().find(|f| f.key == *key))
                            .and_then(|f| f.options.get(*selected))
                        {
                            values.insert(key.clone(), Value::String(opt.value.clone()));
                        }
                    }
                    (
                        BottomFormFieldEditorView::Checkbox { checked, .. },
                        ConnectFormFieldKind::Boolean,
                    ) => {
                        values.insert(key.clone(), Value::Bool(*checked));
                    }
                    (BottomFormFieldEditorView::Text { value, .. }, _) => {
                        values.insert(key.clone(), Value::String(value.clone()));
                    }
                    _ => {}
                }
            }
            ModelAddFieldBinding::ManualModelName => {
                if let BottomFormFieldEditorView::Text { value, .. } = &field.editor {
                    *manual_model_name = value.clone();
                }
            }
            ModelAddFieldBinding::ManualContextLength => {
                if let BottomFormFieldEditorView::Text { value, .. } = &field.editor {
                    *manual_context_length = value.clone();
                }
            }
            ModelAddFieldBinding::AuthNotice => {}
        }
    }

    if provider_changed && let Some(contribution) = catalog.get(*provider_index) {
        *values = initial_values_for_contribution(contribution);
    }

    provider_changed
}

fn rebuild_model_add_fields(
    form: &mut BottomFormView,
    preserve_binding: Option<ModelAddFieldBinding>,
) {
    let BottomFormKind::ModelAdd {
        catalog,
        provider_index,
        values,
        manual_model_name,
        manual_context_length,
        bindings,
    } = &mut form.kind
    else {
        return;
    };

    if catalog.is_empty() {
        form.fields = vec![BottomFormFieldView {
            label: String::new(),
            help: String::new(),
            editor: BottomFormFieldEditorView::Section {
                text: t!("form.model.no_providers").into_owned(),
            },
        }];
        *bindings = Vec::new();
        form.selected_field = 0;
        return;
    }

    let clamped_provider = (*provider_index).min(catalog.len() - 1);
    *provider_index = clamped_provider;
    let contribution = &catalog[clamped_provider];
    let plan = ModelAddFormPlan::resolve(contribution, values);

    let mut next_fields = Vec::new();
    let mut next_bindings = Vec::new();

    let provider_labels = catalog
        .iter()
        .map(|entry| entry.display_name.clone())
        .collect::<Vec<_>>();
    next_fields.push(build_choice_field(
        t!("form.model.field.provider.label").into_owned(),
        String::new(),
        provider_labels,
        clamped_provider,
    ));
    next_bindings.push(ModelAddFieldBinding::ProviderSelect);

    if plan.has_authorization {
        next_fields.push(BottomFormFieldView {
            label: String::new(),
            help: String::new(),
            editor: BottomFormFieldEditorView::Section {
                text: t!("form.model.auth.notice").into_owned(),
            },
        });
        next_bindings.push(ModelAddFieldBinding::AuthNotice);
    }

    for field in &plan.visible_fields {
        let help = format_field_help(field);
        let placeholder = field.placeholder.clone().unwrap_or_default();
        let current = plan.effective_values.get(&field.key);
        let view = match field.kind {
            ConnectFormFieldKind::Select => {
                let options = field
                    .options
                    .iter()
                    .map(|opt| opt.label.clone())
                    .collect::<Vec<_>>();
                let current_str = current.and_then(Value::as_str).unwrap_or("");
                let selected = field
                    .options
                    .iter()
                    .position(|opt| opt.value == current_str)
                    .unwrap_or(0);
                build_choice_field(field.label.clone(), help, options, selected)
            }
            ConnectFormFieldKind::Boolean => {
                let checked = current.and_then(Value::as_bool).unwrap_or(false);
                BottomFormFieldView {
                    label: field.label.clone(),
                    help,
                    editor: BottomFormFieldEditorView::Checkbox {
                        id: field.key.clone(),
                        checked,
                        disabled: false,
                        path: None,
                    },
                }
            }
            ConnectFormFieldKind::Secret
            | ConnectFormFieldKind::String
            | ConnectFormFieldKind::Number
            | ConnectFormFieldKind::Url
            | ConnectFormFieldKind::Text => build_text_field(
                field.label.clone(),
                help,
                placeholder,
                value_as_display_string(current),
                field.kind == ConnectFormFieldKind::Secret,
            ),
        };
        next_fields.push(view);
        next_bindings.push(ModelAddFieldBinding::ConnectField {
            key: field.key.clone(),
            kind: field.kind,
            target: field.target,
        });
    }

    if plan.manual_single {
        next_fields.push(build_text_field(
            t!("form.model.field.model_name.label").into_owned(),
            String::new(),
            t!("form.model.field.model_name.placeholder").into_owned(),
            manual_model_name.clone(),
            false,
        ));
        next_bindings.push(ModelAddFieldBinding::ManualModelName);

        next_fields.push(build_text_field(
            t!("form.model.field.context_length.label").into_owned(),
            t!("form.model.field.context_length.help").into_owned(),
            t!("form.model.field.context_length.placeholder").into_owned(),
            manual_context_length.clone(),
            false,
        ));
        next_bindings.push(ModelAddFieldBinding::ManualContextLength);
    }

    let restored_index = preserve_binding.and_then(|target| {
        next_bindings
            .iter()
            .position(|candidate| candidate == &target)
    });

    form.fields = next_fields;
    *bindings = next_bindings;
    if let Some(idx) = restored_index {
        form.selected_field = idx;
    } else {
        form.selected_field = form.selected_field.min(form.fields.len().saturating_sub(1));
    }
}

pub(crate) fn sync_model_add_form_fields(form: &mut BottomFormView) {
    if !matches!(form.kind, BottomFormKind::ModelAdd { .. }) {
        return;
    }
    let active_binding = match &form.kind {
        BottomFormKind::ModelAdd { bindings, .. } => bindings.get(form.selected_field).cloned(),
        _ => None,
    };
    let provider_changed = capture_current_editors_into_state(form);
    rebuild_model_add_fields(
        form,
        if provider_changed {
            Some(ModelAddFieldBinding::ProviderSelect)
        } else {
            active_binding
        },
    );
}

/// Called after editing a text field in `ModelAdd` so `values` stay current without
/// resetting the text cursor unless a `visibleWhen` condition actually toggled visibility.
pub(crate) fn sync_model_add_text_edit(form: &mut BottomFormView) {
    if !matches!(form.kind, BottomFormKind::ModelAdd { .. }) {
        return;
    }
    let (active_binding, prev_visible_keys) = match &form.kind {
        BottomFormKind::ModelAdd { bindings, .. } => {
            let keys = bindings
                .iter()
                .filter_map(|b| match b {
                    ModelAddFieldBinding::ConnectField { key, .. } => Some(key.clone()),
                    _ => None,
                })
                .collect::<Vec<_>>();
            (bindings.get(form.selected_field).cloned(), keys)
        }
        _ => return,
    };
    capture_current_editors_into_state(form);

    let visibility_changed = match &form.kind {
        BottomFormKind::ModelAdd {
            catalog,
            provider_index,
            values,
            ..
        } => catalog.get(*provider_index).is_some_and(|contribution| {
            let plan = ModelAddFormPlan::resolve(contribution, values);
            let next_keys = plan
                .visible_fields
                .iter()
                .map(|field| field.key.as_str())
                .collect::<Vec<_>>();
            prev_visible_keys.len() != next_keys.len()
                || prev_visible_keys
                    .iter()
                    .zip(next_keys.iter())
                    .any(|(a, b)| a.as_str() != *b)
        }),
        _ => false,
    };

    if visibility_changed {
        rebuild_model_add_fields(form, active_binding);
    }
}

pub(crate) fn model_add_form_enter_toggles_checkbox(form: &BottomFormView) -> bool {
    if !matches!(form.kind, BottomFormKind::ModelAdd { .. }) {
        return false;
    }
    let selected = form.selected_field.min(form.fields.len().saturating_sub(1));
    matches!(
        form.fields.get(selected).map(|field| &field.editor),
        Some(BottomFormFieldEditorView::Checkbox { disabled, .. }) if !*disabled
    )
}

pub(crate) fn model_add_selected_field_preserves_newline(form: &BottomFormView) -> bool {
    let BottomFormKind::ModelAdd { bindings, .. } = &form.kind else {
        return false;
    };
    matches!(
        bindings.get(form.selected_field),
        Some(ModelAddFieldBinding::ConnectField {
            kind: ConnectFormFieldKind::Text,
            ..
        })
    )
}

fn parse_manual_model_name(raw: &str) -> Result<String, String> {
    let name = raw.trim().to_string();
    if name.is_empty() {
        return Err(t!("form.model.validation.name_empty").into_owned());
    }
    if name.chars().any(char::is_whitespace) {
        return Err(t!("form.model.validation.name_whitespace").into_owned());
    }
    Ok(name)
}

fn parse_context_length(raw: &str) -> Result<Option<u64>, String> {
    let raw = raw.trim();
    if raw.is_empty() {
        return Ok(None);
    }
    let parsed = raw
        .parse::<u64>()
        .map_err(|_| t!("form.model.validation.context_length_invalid").into_owned())?;
    if parsed == 0 {
        return Err(t!("form.model.validation.context_length_invalid").into_owned());
    }
    Ok(Some(parsed))
}

fn parse_number_value(raw: &str, label: &str) -> Result<Value, String> {
    let trimmed = raw.trim();
    if let Ok(i) = trimmed.parse::<i64>() {
        return Ok(Value::Number(Number::from(i)));
    }
    let f = trimmed
        .parse::<f64>()
        .map_err(|_| t!("form.model.validation.number_invalid", label = label).into_owned())?;
    Number::from_f64(f)
        .map(Value::Number)
        .ok_or_else(|| t!("form.model.validation.number_invalid", label = label).into_owned())
}

pub(crate) fn parse_model_add_connection(
    form: &BottomFormView,
) -> std::result::Result<ParsedModelAddForm, String> {
    let mut cloned = form.clone();
    if !matches!(cloned.kind, BottomFormKind::ModelAdd { .. }) {
        return Err(t!("form.model.validation.invalid_form_kind").into_owned());
    }
    capture_current_editors_into_state(&mut cloned);

    let BottomFormKind::ModelAdd {
        catalog,
        provider_index,
        values,
        manual_model_name,
        manual_context_length,
        ..
    } = &cloned.kind
    else {
        return Err(t!("form.model.validation.invalid_form_kind").into_owned());
    };

    let Some(contribution) = catalog.get(*provider_index) else {
        return Err(t!("form.model.validation.provider_invalid").into_owned());
    };

    let plan = ModelAddFormPlan::resolve(contribution, values);
    let mut config = Map::new();
    let mut credentials = BTreeMap::new();

    for field in &plan.visible_fields {
        let raw = plan.effective_values.get(&field.key);
        match field.target {
            ConnectFormFieldTarget::Config => match field.kind {
                ConnectFormFieldKind::Boolean => {
                    let b = raw.and_then(Value::as_bool).unwrap_or(false);
                    config.insert(field.key.clone(), Value::Bool(b));
                }
                ConnectFormFieldKind::Number => {
                    let text = value_as_display_string(raw);
                    let trimmed = text.trim();
                    if trimmed.is_empty() {
                        if field.required {
                            return Err(t!(
                                "form.model.validation.field_required",
                                label = field.label
                            )
                            .into_owned());
                        }
                    } else {
                        config.insert(
                            field.key.clone(),
                            parse_number_value(trimmed, &field.label)?,
                        );
                    }
                }
                ConnectFormFieldKind::Url => {
                    let text = value_as_display_string(raw);
                    let trimmed = text.trim();
                    if trimmed.is_empty() {
                        if field.required {
                            return Err(t!(
                                "form.model.validation.field_required",
                                label = field.label
                            )
                            .into_owned());
                        }
                    } else {
                        if !(trimmed.starts_with("http://") || trimmed.starts_with("https://")) {
                            return Err(t!(
                                "form.model.validation.url_invalid",
                                label = field.label
                            )
                            .into_owned());
                        }
                        config.insert(field.key.clone(), Value::String(trimmed.to_string()));
                    }
                }
                ConnectFormFieldKind::Select
                | ConnectFormFieldKind::String
                | ConnectFormFieldKind::Text
                | ConnectFormFieldKind::Secret => {
                    let text = value_as_display_string(raw);
                    let trimmed = text.trim();
                    if trimmed.is_empty() {
                        if field.required {
                            return Err(t!(
                                "form.model.validation.field_required",
                                label = field.label
                            )
                            .into_owned());
                        }
                    } else {
                        let stored = if field.kind == ConnectFormFieldKind::Text {
                            text
                        } else {
                            trimmed.to_string()
                        };
                        config.insert(field.key.clone(), Value::String(stored));
                    }
                }
            },
            ConnectFormFieldTarget::Credential => {
                let text = value_as_display_string(raw);
                let trimmed = text.trim();
                if trimmed.is_empty() {
                    if field.required && !plan.has_authorization {
                        return Err(t!(
                            "form.model.validation.field_required",
                            label = field.label
                        )
                        .into_owned());
                    }
                } else {
                    let stored = if field.kind == ConnectFormFieldKind::Text {
                        text
                    } else {
                        trimmed.to_string()
                    };
                    credentials.insert(field.key.clone(), stored);
                }
            }
        }
    }

    let model_name = if plan.manual_single {
        Some(parse_manual_model_name(manual_model_name)?)
    } else {
        None
    };

    let context_length = if plan.manual_single {
        parse_context_length(manual_context_length)?
    } else {
        None
    };

    Ok(ParsedModelAddForm {
        extension_id: contribution.extension_id.clone(),
        provider_id: contribution.provider_id.clone(),
        display_name: contribution.display_name.clone(),
        has_authorization: plan.has_authorization,
        supports_manual: plan.supports_manual,
        supports_catalog: plan.supports_catalog,
        config,
        credentials,
        model_name,
        context_length,
    })
}

pub(crate) fn parse_manual_model_add(
    form: &BottomFormView,
) -> std::result::Result<ParsedManualModelAdd, String> {
    let BottomFormKind::ModelAddManual { instance_id } = &form.kind else {
        return Err(t!("form.model.validation.invalid_form_kind").into_owned());
    };
    let raw_name = match form.fields.first().map(|f| &f.editor) {
        Some(BottomFormFieldEditorView::Text { value, .. }) => value.as_str(),
        _ => "",
    };
    let raw_ctx = match form.fields.get(1).map(|f| &f.editor) {
        Some(BottomFormFieldEditorView::Text { value, .. }) => value.as_str(),
        _ => "",
    };

    let model_name = parse_manual_model_name(raw_name)?;
    let context_length = parse_context_length(raw_ctx)?;

    Ok(ParsedManualModelAdd {
        instance_id: instance_id.clone(),
        model_name,
        context_length,
    })
}

pub(crate) fn new_provider_auth_form(
    session_id: String,
    provider_display_name: String,
    step: Option<&ProviderAuthorizationStep>,
) -> BottomFormView {
    let mut form = BottomFormView {
        kind: BottomFormKind::ProviderAuth {
            session_id,
            install_request: None,
            url: None,
        },
        title: format!(
            "{} · {}",
            t!("form.model.auth.title"),
            provider_display_name
        ),
        fields: vec![BottomFormFieldView {
            label: String::new(),
            help: String::new(),
            editor: BottomFormFieldEditorView::Section {
                text: t!("form.model.auth.waiting").into_owned(),
            },
        }],
        selected_field: 0,
        scroll_offset: 0,
        footer_hint: t!("form.model.auth.footer").into_owned(),
        error_message: None,
    };
    if let Some(step) = step {
        provider_auth_form_apply_step(&mut form, step);
    }
    form
}

pub(crate) fn provider_auth_form_apply_step(
    form: &mut BottomFormView,
    step: &ProviderAuthorizationStep,
) {
    let BottomFormKind::ProviderAuth {
        url,
        install_request,
        ..
    } = &mut form.kind
    else {
        return;
    };
    *install_request = None;
    *url = match step {
        ProviderAuthorizationStep::AuthorizationCode { url, .. }
        | ProviderAuthorizationStep::OpenUrl { url, .. } => Some(url.clone()),
        ProviderAuthorizationStep::DeviceCode {
            verification_url, ..
        } => Some(verification_url.clone()),
        _ => None,
    };
    form.footer_hint = t!("form.model.auth.footer").into_owned();
    if url.is_some() {
        let submit = if matches!(step, ProviderAuthorizationStep::AuthorizationCode { .. }) {
            format!("  Enter {}", t!("form.ask_questions.submit_tab"))
        } else {
            String::new()
        };
        form.footer_hint = format!(
            "{}{submit}  {}",
            t!("form.model.auth.url_hint"),
            form.footer_hint
        );
    }
    form.selected_field = 0;
    form.scroll_offset = 0;
    form.error_message = None;
    let mut sections = Vec::new();
    match step {
        ProviderAuthorizationStep::InstallRequired {
            request_id,
            name,
            command,
            error,
        } => {
            *install_request = Some(request_id.clone());
            if let Some(reason) = error {
                sections.push(reason.clone());
            }
            sections.push(
                t!(
                    "form.model.auth.install_prompt",
                    name = name,
                    command = command
                )
                .into_owned(),
            );
            form.footer_hint = format!(
                "Enter {}  {}",
                t!("form.model.auth.install"),
                form.footer_hint
            );
        }
        ProviderAuthorizationStep::Installing { name } => {
            sections.push(t!("form.model.auth.installing", name = name).into_owned());
        }
        ProviderAuthorizationStep::Waiting { message } => {
            sections.push(
                message
                    .clone()
                    .unwrap_or_else(|| t!("form.model.auth.waiting").into_owned()),
            );
        }
        ProviderAuthorizationStep::AuthorizationCode { url, message } => {
            if let Some(message) = message {
                sections.push(message.clone());
            }
            sections.push(t!("form.model.auth.open_url", url = url).into_owned());
        }
        ProviderAuthorizationStep::OpenUrl { url, message, .. } => {
            if let Some(msg) = message.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                sections.push(msg.to_string());
            }
            sections.push(t!("form.model.auth.open_url", url = url).into_owned());
            sections.push(t!("form.model.auth.waiting").into_owned());
        }
        ProviderAuthorizationStep::DeviceCode {
            verification_url,
            user_code,
            message,
            ..
        } => {
            if let Some(msg) = message.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                sections.push(msg.to_string());
            }
            sections.push(
                t!(
                    "form.model.auth.device_code",
                    url = verification_url,
                    code = user_code
                )
                .into_owned(),
            );
            sections.push(t!("form.model.auth.waiting").into_owned());
        }
        ProviderAuthorizationStep::Completed { .. } | ProviderAuthorizationStep::Failed { .. } => {}
    }
    if !sections.is_empty() {
        form.fields = vec![BottomFormFieldView {
            label: String::new(),
            help: String::new(),
            editor: BottomFormFieldEditorView::Section {
                text: sections.join("\n\n"),
            },
        }];
        if matches!(step, ProviderAuthorizationStep::AuthorizationCode { .. }) {
            form.fields.push(build_text_field(
                t!("form.model.auth.code").into_owned(),
                String::new(),
                String::new(),
                String::new(),
                true,
            ));
            form.selected_field = 1;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::host_protocol::{
        ConnectFormDefinition, ConnectFormSelectOption, ConnectFormVisibleWhen,
        ProviderModelsSupport,
    };
    use crate::shell::bottom_form::{activate, insert_text, move_right};
    use serde_json::json;

    #[test]
    fn install_confirmation_belongs_to_the_current_prompt_only() {
        let mut form = new_provider_auth_form(
            "session".into(),
            "Studio".into(),
            Some(&ProviderAuthorizationStep::InstallRequired {
                request_id: "one".into(),
                name: "Model CLI".into(),
                command: "model".into(),
                error: None,
            }),
        );
        assert!(
            matches!(&form.kind, BottomFormKind::ProviderAuth { install_request: Some(id), .. } if id == "one")
        );
        provider_auth_form_apply_step(
            &mut form,
            &ProviderAuthorizationStep::Installing {
                name: "Model CLI".into(),
            },
        );
        assert!(matches!(
            &form.kind,
            BottomFormKind::ProviderAuth {
                install_request: None,
                ..
            }
        ));
    }

    #[test]
    fn code_challenge_selects_a_masked_field_and_drops_it_while_waiting() {
        let mut form = new_provider_auth_form(
            "session".into(),
            "Studio".into(),
            Some(&ProviderAuthorizationStep::AuthorizationCode {
                url: "https://studio.invalid/sign-in".into(),
                message: None,
            }),
        );
        insert_text(&mut form, "masked-code");
        assert!(matches!(&form.fields[form.selected_field].editor,
            BottomFormFieldEditorView::Text { value, secret: true, .. } if value == "masked-code"
        ));
        provider_auth_form_apply_step(
            &mut form,
            &ProviderAuthorizationStep::Waiting { message: None },
        );
        assert!(
            form.fields
                .iter()
                .all(|field| !matches!(field.editor, BottomFormFieldEditorView::Text { .. }))
        );
        assert!(form.fields.get(form.selected_field).is_some());
    }

    fn sample_catalog() -> Vec<ProviderContributionSummary> {
        vec![
            ProviderContributionSummary {
                extension_id: "built-in/sample-cloud".to_string(),
                provider_id: "sample-cloud".to_string(),
                display_name: "Sample Cloud".to_string(),
                default_display_name: "Sample Cloud".to_string(),
                icon_data_url: None,
                icon_monochrome: true,
                featured: true,
                capabilities: vec!["chat".to_string(), "catalog".to_string()],
                model_capabilities: Vec::new(),
                models: ProviderModelsSupport {
                    catalog: true,
                    manual: false,
                },
                credential_slots: Vec::new(),
                config_schema: None,
                connect_form: ConnectFormDefinition {
                    fields: vec![
                        ConnectFormField {
                            key: "region".to_string(),
                            kind: ConnectFormFieldKind::Select,
                            target: ConnectFormFieldTarget::Config,
                            label: "Region".to_string(),
                            description: None,
                            placeholder: None,
                            required: true,
                            default: Some(json!("us")),
                            options: vec![
                                ConnectFormSelectOption {
                                    value: "us".to_string(),
                                    label: "US".to_string(),
                                    description: None,
                                },
                                ConnectFormSelectOption {
                                    value: "eu".to_string(),
                                    label: "EU".to_string(),
                                    description: None,
                                },
                            ],
                            help_url: None,
                            visible_when: None,
                            env_hint: None,
                        },
                        ConnectFormField {
                            key: "tenantId".to_string(),
                            kind: ConnectFormFieldKind::String,
                            target: ConnectFormFieldTarget::Config,
                            label: "Tenant ID".to_string(),
                            description: Some("EU tenant identifier".to_string()),
                            placeholder: Some("tenant-123".to_string()),
                            required: true,
                            default: None,
                            options: Vec::new(),
                            help_url: None,
                            visible_when: Some(ConnectFormVisibleWhen {
                                field: "region".to_string(),
                                equals: Some(json!("eu")),
                                in_values: None,
                            }),
                            env_hint: None,
                        },
                        ConnectFormField {
                            key: "useProxy".to_string(),
                            kind: ConnectFormFieldKind::Boolean,
                            target: ConnectFormFieldTarget::Config,
                            label: "Use Proxy".to_string(),
                            description: None,
                            placeholder: None,
                            required: false,
                            default: Some(json!(false)),
                            options: Vec::new(),
                            help_url: None,
                            visible_when: None,
                            env_hint: None,
                        },
                        ConnectFormField {
                            key: "proxyUrl".to_string(),
                            kind: ConnectFormFieldKind::Url,
                            target: ConnectFormFieldTarget::Config,
                            label: "Proxy URL".to_string(),
                            description: None,
                            placeholder: Some("https://proxy.example.invalid".to_string()),
                            required: true,
                            default: None,
                            options: Vec::new(),
                            help_url: None,
                            visible_when: Some(ConnectFormVisibleWhen {
                                field: "useProxy".to_string(),
                                equals: Some(json!(true)),
                                in_values: None,
                            }),
                            env_hint: None,
                        },
                        ConnectFormField {
                            key: "maxRetries".to_string(),
                            kind: ConnectFormFieldKind::Number,
                            target: ConnectFormFieldTarget::Config,
                            label: "Max Retries".to_string(),
                            description: None,
                            placeholder: None,
                            required: false,
                            default: Some(json!(3)),
                            options: Vec::new(),
                            help_url: None,
                            visible_when: None,
                            env_hint: None,
                        },
                        ConnectFormField {
                            key: "apiKey".to_string(),
                            kind: ConnectFormFieldKind::Secret,
                            target: ConnectFormFieldTarget::Credential,
                            label: "API Key".to_string(),
                            description: None,
                            placeholder: Some("secret".to_string()),
                            required: true,
                            default: None,
                            options: Vec::new(),
                            help_url: None,
                            visible_when: None,
                            env_hint: Some("SAMPLE_API_KEY".to_string()),
                        },
                        ConnectFormField {
                            key: "extraPem".to_string(),
                            kind: ConnectFormFieldKind::Text,
                            target: ConnectFormFieldTarget::Config,
                            label: "Extra Notes".to_string(),
                            description: None,
                            placeholder: None,
                            required: false,
                            default: None,
                            options: Vec::new(),
                            help_url: None,
                            visible_when: None,
                            env_hint: None,
                        },
                    ],
                },
                authorization: None,
                setup_view: None,
                catalog_ttl_ms: None,
            },
            ProviderContributionSummary {
                extension_id: "built-in/sample-manual".to_string(),
                provider_id: "sample-manual".to_string(),
                display_name: "Sample Manual".to_string(),
                default_display_name: "Sample Manual".to_string(),
                icon_data_url: None,
                icon_monochrome: true,
                featured: false,
                capabilities: vec!["chat".to_string()],
                model_capabilities: Vec::new(),
                models: ProviderModelsSupport {
                    catalog: false,
                    manual: true,
                },
                credential_slots: Vec::new(),
                config_schema: None,
                connect_form: ConnectFormDefinition {
                    fields: vec![ConnectFormField {
                        key: "endpoint".to_string(),
                        kind: ConnectFormFieldKind::Url,
                        target: ConnectFormFieldTarget::Config,
                        label: "Endpoint".to_string(),
                        description: None,
                        placeholder: None,
                        required: true,
                        default: None,
                        options: Vec::new(),
                        help_url: None,
                        visible_when: None,
                        env_hint: None,
                    }],
                },
                authorization: Some("oauth".to_string()),
                setup_view: None,
                catalog_ttl_ms: None,
            },
        ]
    }

    fn field_index_by_label(form: &BottomFormView, label: &str) -> usize {
        form.fields
            .iter()
            .position(|f| f.label == label)
            .unwrap_or_else(|| panic!("missing field with label {label:?}"))
    }

    fn field_labels(form: &BottomFormView) -> Vec<String> {
        form.fields.iter().map(|f| f.label.clone()).collect()
    }

    #[test]
    fn connect_form_renders_defaults_and_toggles_visible_when_fields() {
        rust_i18n::set_locale("en-US");
        let mut form = new_model_add_form(sample_catalog());

        assert!(!field_labels(&form).contains(&"Tenant ID".to_string()));
        assert!(!field_labels(&form).contains(&"Proxy URL".to_string()));
        assert!(field_labels(&form).contains(&"Max Retries".to_string()));
        assert!(field_labels(&form).contains(&"API Key".to_string()));

        form.selected_field = field_index_by_label(&form, "Region");
        move_right(&mut form);
        assert!(field_labels(&form).contains(&"Tenant ID".to_string()));
        assert!(!field_labels(&form).contains(&"Proxy URL".to_string()));

        form.selected_field = field_index_by_label(&form, "Use Proxy");
        assert!(model_add_form_enter_toggles_checkbox(&form));
        activate(&mut form);
        assert!(field_labels(&form).contains(&"Proxy URL".to_string()));

        form.selected_field = field_index_by_label(&form, "Tenant ID");
        insert_text(&mut form, "tenant-eu-1");
        form.selected_field = field_index_by_label(&form, "Proxy URL");
        insert_text(&mut form, "https://proxy.example.invalid");
        form.selected_field = field_index_by_label(&form, "API Key");
        insert_text(&mut form, "sk-test-token");
        form.selected_field = field_index_by_label(&form, "Extra Notes");
        assert!(model_add_selected_field_preserves_newline(&form));
        insert_text(&mut form, "line1\nline2");

        let parsed = parse_model_add_connection(&form).expect("parse connectForm");
        assert_eq!(parsed.extension_id, "built-in/sample-cloud");
        assert_eq!(parsed.provider_id, "sample-cloud");
        assert!(parsed.supports_catalog);
        assert_eq!(parsed.config.get("region"), Some(&json!("eu")));
        assert_eq!(parsed.config.get("tenantId"), Some(&json!("tenant-eu-1")));
        assert_eq!(parsed.config.get("useProxy"), Some(&json!(true)));
        assert_eq!(
            parsed.config.get("proxyUrl"),
            Some(&json!("https://proxy.example.invalid"))
        );
        assert_eq!(parsed.config.get("maxRetries"), Some(&json!(3)));
        assert_eq!(parsed.config.get("extraPem"), Some(&json!("line1\nline2")));
        assert_eq!(
            parsed.credentials.get("apiKey").map(String::as_str),
            Some("sk-test-token")
        );
    }

    #[test]
    fn connect_form_validates_required_url_number_and_manual_model() {
        rust_i18n::set_locale("en-US");
        let mut form = new_model_add_form(sample_catalog());

        let err = parse_model_add_connection(&form).expect_err("missing API Key");
        assert!(err.contains("API Key"), "got: {err}");

        form.selected_field = 0;
        move_right(&mut form);

        form.selected_field = field_index_by_label(&form, "Endpoint");
        insert_text(&mut form, "not-a-url");
        let err = parse_model_add_connection(&form).expect_err("invalid url");
        assert!(err.contains("http://"), "got: {err}");

        let endpoint_idx = field_index_by_label(&form, "Endpoint");
        if let BottomFormFieldEditorView::Text { value, cursor, .. } =
            &mut form.fields[endpoint_idx].editor
        {
            *value = "https://manual.example.invalid/v1".to_string();
            *cursor = value.chars().count();
        }
        form.selected_field = field_index_by_label(&form, &t!("form.model.field.model_name.label"));
        insert_text(&mut form, "custom-model-1");
        form.selected_field =
            field_index_by_label(&form, &t!("form.model.field.context_length.label"));
        insert_text(&mut form, "65536");

        let parsed = parse_model_add_connection(&form).expect("parse manual provider");
        assert_eq!(parsed.provider_id, "sample-manual");
        assert!(parsed.has_authorization);
        assert!(!parsed.supports_catalog);
        assert_eq!(parsed.model_name.as_deref(), Some("custom-model-1"));
        assert_eq!(parsed.context_length, Some(65536));
        assert_eq!(
            parsed.config.get("endpoint"),
            Some(&json!("https://manual.example.invalid/v1"))
        );
    }

    #[test]
    fn chained_visible_when_hides_downstream_fields_when_parent_is_hidden() {
        rust_i18n::set_locale("en-US");
        let chained = ProviderContributionSummary {
            extension_id: "built-in/sample-chained".to_string(),
            provider_id: "sample-chained".to_string(),
            display_name: "Sample Chained".to_string(),
            default_display_name: "Sample Chained".to_string(),
            icon_data_url: None,
            icon_monochrome: false,
            featured: false,
            capabilities: vec!["chat".to_string()],
            model_capabilities: Vec::new(),
            models: ProviderModelsSupport {
                catalog: true,
                manual: false,
            },
            credential_slots: Vec::new(),
            config_schema: None,
            connect_form: ConnectFormDefinition {
                fields: vec![
                    ConnectFormField {
                        key: "billingPlan".to_string(),
                        kind: ConnectFormFieldKind::Select,
                        target: ConnectFormFieldTarget::Config,
                        label: "Billing Plan".to_string(),
                        description: None,
                        placeholder: None,
                        required: true,
                        default: Some(json!("standard")),
                        options: vec![
                            ConnectFormSelectOption {
                                value: "standard".to_string(),
                                label: "Standard".to_string(),
                                description: None,
                            },
                            ConnectFormSelectOption {
                                value: "token-plan".to_string(),
                                label: "Token Plan".to_string(),
                                description: None,
                            },
                        ],
                        help_url: None,
                        visible_when: None,
                        env_hint: None,
                    },
                    ConnectFormField {
                        key: "site".to_string(),
                        kind: ConnectFormFieldKind::Select,
                        target: ConnectFormFieldTarget::Config,
                        label: "Site".to_string(),
                        description: None,
                        placeholder: None,
                        required: true,
                        default: Some(json!("cn-beijing")),
                        options: vec![ConnectFormSelectOption {
                            value: "cn-beijing".to_string(),
                            label: "Beijing".to_string(),
                            description: None,
                        }],
                        help_url: None,
                        visible_when: Some(ConnectFormVisibleWhen {
                            field: "billingPlan".to_string(),
                            equals: Some(json!("standard")),
                            in_values: None,
                        }),
                        env_hint: None,
                    },
                    ConnectFormField {
                        key: "workspaceId".to_string(),
                        kind: ConnectFormFieldKind::String,
                        target: ConnectFormFieldTarget::Config,
                        label: "Workspace ID".to_string(),
                        description: None,
                        placeholder: None,
                        required: true,
                        default: None,
                        options: Vec::new(),
                        help_url: None,
                        visible_when: Some(ConnectFormVisibleWhen {
                            field: "site".to_string(),
                            equals: None,
                            in_values: Some(vec![json!("cn-beijing")]),
                        }),
                        env_hint: None,
                    },
                ],
            },
            authorization: None,
            setup_view: None,
            catalog_ttl_ms: None,
        };

        let mut stored = HashMap::new();
        stored.insert("billingPlan".to_string(), json!("standard"));
        let standard_plan = ModelAddFormPlan::resolve(&chained, &stored);
        let standard_keys = standard_plan
            .visible_fields
            .iter()
            .map(|f| f.key.as_str())
            .collect::<Vec<_>>();
        assert_eq!(standard_keys, vec!["billingPlan", "site", "workspaceId"]);

        stored.insert("billingPlan".to_string(), json!("token-plan"));
        stored.insert("site".to_string(), json!("cn-beijing"));
        stored.insert("workspaceId".to_string(), json!("ws-123"));
        let token_plan = ModelAddFormPlan::resolve(&chained, &stored);
        let token_keys = token_plan
            .visible_fields
            .iter()
            .map(|f| f.key.as_str())
            .collect::<Vec<_>>();
        assert_eq!(token_keys, vec!["billingPlan"]);
        assert!(!token_plan.effective_values.contains_key("site"));
        assert!(!token_plan.effective_values.contains_key("workspaceId"));

        // Switching to token-plan in a live form must not fail on required grandchild workspaceId
        // and must not submit site or workspaceId.
        let mut form = new_model_add_form(vec![chained]);
        form.selected_field = field_index_by_label(&form, "Billing Plan");
        move_right(&mut form);
        let parsed = parse_model_add_connection(&form).expect("token-plan should parse cleanly");
        assert_eq!(parsed.config.get("billingPlan"), Some(&json!("token-plan")));
        assert!(!parsed.config.contains_key("site"));
        assert!(!parsed.config.contains_key("workspaceId"));
    }

    #[test]
    fn hybrid_provider_omits_add_mode_and_manual_fields_from_connect_form() {
        rust_i18n::set_locale("en-US");
        let hybrid = ProviderContributionSummary {
            extension_id: "built-in/sample-hybrid".to_string(),
            provider_id: "sample-hybrid".to_string(),
            display_name: "Sample Hybrid".to_string(),
            default_display_name: "Sample Hybrid".to_string(),
            icon_data_url: None,
            icon_monochrome: false,
            featured: false,
            capabilities: vec!["chat".to_string(), "catalog".to_string()],
            model_capabilities: Vec::new(),
            models: ProviderModelsSupport {
                catalog: true,
                manual: true,
            },
            credential_slots: Vec::new(),
            config_schema: None,
            connect_form: ConnectFormDefinition {
                fields: vec![ConnectFormField {
                    key: "region".to_string(),
                    kind: ConnectFormFieldKind::String,
                    target: ConnectFormFieldTarget::Config,
                    label: "Region".to_string(),
                    description: None,
                    placeholder: None,
                    required: true,
                    default: Some(json!("us-east-1")),
                    options: Vec::new(),
                    help_url: None,
                    visible_when: None,
                    env_hint: None,
                }],
            },
            authorization: None,
            setup_view: None,
            catalog_ttl_ms: None,
        };

        let form = new_model_add_form(vec![hybrid]);
        let labels = field_labels(&form);
        assert_eq!(
            labels,
            vec![
                t!("form.model.field.provider.label").into_owned(),
                "Region".to_string(),
            ]
        );
        assert!(!labels.contains(&t!("form.model.field.model_name.label").into_owned()));

        let parsed = parse_model_add_connection(&form).expect("parse hybrid provider");
        assert!(parsed.supports_catalog);
        assert!(parsed.supports_manual);
        assert_eq!(parsed.model_name, None);
        assert_eq!(parsed.context_length, None);
        assert_eq!(parsed.config.get("region"), Some(&json!("us-east-1")));
    }

    #[test]
    fn manual_model_add_followup_form_parses_and_validates() {
        rust_i18n::set_locale("en-US");
        let mut form = new_manual_model_add_form("sample-hybrid".to_string(), "Sample Hybrid");
        assert_eq!(
            field_labels(&form),
            vec![
                t!("form.model.field.model_name.label").into_owned(),
                t!("form.model.field.context_length.label").into_owned(),
            ]
        );

        let empty_err = parse_manual_model_add(&form).expect_err("empty model name fails");
        assert!(empty_err.contains("empty"), "got: {empty_err}");

        form.selected_field = 0;
        insert_text(&mut form, "hybrid-model-1");
        form.selected_field = 1;
        insert_text(&mut form, "131072");

        let parsed = parse_manual_model_add(&form).expect("parse follow-up manual model");
        assert_eq!(
            parsed,
            ParsedManualModelAdd {
                instance_id: "sample-hybrid".to_string(),
                model_name: "hybrid-model-1".to_string(),
                context_length: Some(131072),
            }
        );
    }

    #[test]
    fn secret_connect_field_maps_to_masked_text_editor() {
        rust_i18n::set_locale("en-US");
        let provider = ProviderContributionSummary {
            extension_id: "built-in/sample-secret".to_string(),
            provider_id: "sample-secret".to_string(),
            display_name: "Sample Secret".to_string(),
            default_display_name: "Sample Secret".to_string(),
            icon_data_url: None,
            icon_monochrome: false,
            featured: false,
            capabilities: vec!["chat".to_string()],
            model_capabilities: Vec::new(),
            models: ProviderModelsSupport {
                catalog: true,
                manual: false,
            },
            credential_slots: Vec::new(),
            config_schema: None,
            connect_form: ConnectFormDefinition {
                fields: vec![
                    ConnectFormField {
                        key: "apiKey".to_string(),
                        kind: ConnectFormFieldKind::Secret,
                        target: ConnectFormFieldTarget::Credential,
                        label: "API Key".to_string(),
                        description: None,
                        placeholder: Some("sk-...".to_string()),
                        required: true,
                        default: None,
                        options: Vec::new(),
                        help_url: None,
                        visible_when: None,
                        env_hint: None,
                    },
                    ConnectFormField {
                        key: "baseUrl".to_string(),
                        kind: ConnectFormFieldKind::Url,
                        target: ConnectFormFieldTarget::Config,
                        label: "Base URL".to_string(),
                        description: None,
                        placeholder: None,
                        required: false,
                        default: None,
                        options: Vec::new(),
                        help_url: None,
                        visible_when: None,
                        env_hint: None,
                    },
                ],
            },
            authorization: None,
            setup_view: None,
            catalog_ttl_ms: None,
        };

        let form = new_model_add_form(vec![provider]);
        assert!(matches!(
            form.fields[1].editor,
            BottomFormFieldEditorView::Text { secret: true, .. }
        ));
        assert!(matches!(
            form.fields[2].editor,
            BottomFormFieldEditorView::Text { secret: false, .. }
        ));
    }
}
