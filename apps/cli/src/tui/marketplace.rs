use super::*;
use std::{
    borrow::Cow,
    cell::{Ref, RefCell},
};

/// Reserved id of the UI-level "All" pseudo source: a merged, display-only
/// catalog over every added source, resolved by the daemon's catalog RPC.
const ALL_MARKETPLACE_SOURCE_ID: &str = "all";

/// The All pseudo source pinned first in the source bar; kind/locator are
/// placeholders — the TUI only reads the id, and the daemon resolves it.
fn all_marketplace_source() -> CliMarketplaceSource {
    CliMarketplaceSource {
        id: ALL_MARKETPLACE_SOURCE_ID.into(),
        name: ALL_MARKETPLACE_SOURCE_ID.into(),
        display_name: ALL_MARKETPLACE_SOURCE_ID.into(),
        kind: ALL_MARKETPLACE_SOURCE_ID.into(),
        locator: String::new(),
        git_ref: None,
        added_at_unix_ms: 0,
        internal: true,
    }
}

/// Hide empty internal sources, keeping user-added sources visible even when empty.
fn visible_marketplace_sources(
    sources: Vec<CliMarketplaceSource>,
    built_in_empty: bool,
    personal_empty: bool,
) -> Vec<CliMarketplaceSource> {
    sources
        .into_iter()
        .filter(|source| match source.id.as_str() {
            "built-in" => !built_in_empty,
            "personal" => !personal_empty,
            _ => true,
        })
        .collect()
}

#[derive(Debug, Default)]
pub(crate) struct MarketplaceFilterCache {
    catalog_rev: u64,
    catalog_ptr: usize,
    catalog_len: usize,
    haystacks: Vec<String>,
    haystacks_valid: bool,
    cached_query_raw: String,
    filtered_indices: Vec<usize>,
    filtered_valid: bool,
    #[cfg(test)]
    haystack_builds: usize,
    #[cfg(test)]
    filter_rebuilds: usize,
}

fn build_catalog_haystack(item: &CliMarketplaceCatalogEntry) -> String {
    let mut haystack = String::with_capacity(
        item.display_name.len() + item.description.len() + item.name.len() + item.id.len() + 32,
    );
    haystack.push_str(&item.display_name);
    haystack.push(' ');
    haystack.push_str(&item.description);
    haystack.push(' ');
    haystack.push_str(&item.name);
    haystack.push(' ');
    haystack.push_str(&item.id);
    if let Some(author) = item.author.as_ref()
        && !author.name.is_empty()
    {
        haystack.push(' ');
        haystack.push_str(&author.name);
    }
    if let Some(category) = item.category.as_deref()
        && !category.is_empty()
    {
        haystack.push(' ');
        haystack.push_str(category);
    }
    if let Some(keywords) = item.keywords.as_deref() {
        for keyword in keywords {
            haystack.push(' ');
            haystack.push_str(keyword);
        }
    }
    haystack.to_lowercase()
}

/// Source switches keep focus on the list. Entries pin exact extension versions.
#[derive(Debug, Default)]
pub(crate) struct MarketplaceState {
    pub(crate) sources: Vec<CliMarketplaceSource>,
    pub(crate) active_source_index: usize,
    pub(crate) catalog: Vec<CliMarketplaceCatalogEntry>,
    pub(crate) catalog_rev: u64,
    pub(crate) filter_cache: RefCell<MarketplaceFilterCache>,
    pub(crate) open: bool,
    pub(crate) step_stack: Vec<MarketplaceFlowStep>,
    pub(crate) catalog_filter: String,
    pub(crate) catalog_selected_index: usize,
    pub(crate) detail_action_selected_index: usize,
    /// Composite id (`<sourceId>/<name>`) of the extension open in detail.
    pub(crate) current_extension_id: Option<String>,
    pub(crate) error: Option<String>,
    /// Guards against double-submitting an install/update while the RPC is in flight.
    pub(crate) install_guard: Option<String>,
}

impl MarketplaceState {
    pub(crate) fn set_catalog(&mut self, items: Vec<CliMarketplaceCatalogEntry>) {
        self.catalog = items;
        self.catalog_rev = self.catalog_rev.wrapping_add(1);
        let mut cache = self.filter_cache.borrow_mut();
        cache.haystacks_valid = false;
        cache.filtered_valid = false;
    }

    pub(crate) fn invalidate_filter_cache(&self) {
        self.filter_cache.borrow_mut().filtered_valid = false;
    }

    pub(crate) fn filtered_indices(&self) -> Ref<'_, [usize]> {
        {
            let mut cache = self.filter_cache.borrow_mut();
            let ptr = self.catalog.as_ptr() as usize;
            let len = self.catalog.len();
            let catalog_changed = !cache.haystacks_valid
                || cache.catalog_rev != self.catalog_rev
                || cache.catalog_ptr != ptr
                || cache.catalog_len != len;
            if catalog_changed {
                cache.haystacks = self.catalog.iter().map(build_catalog_haystack).collect();
                cache.catalog_rev = self.catalog_rev;
                cache.catalog_ptr = ptr;
                cache.catalog_len = len;
                cache.haystacks_valid = true;
                cache.filtered_valid = false;
                #[cfg(test)]
                {
                    cache.haystack_builds += 1;
                }
            }

            let raw_query = self.catalog_filter.trim();
            if !cache.filtered_valid || cache.cached_query_raw != raw_query {
                cache.cached_query_raw.clear();
                cache.cached_query_raw.push_str(raw_query);
                cache.filtered_indices.clear();
                if raw_query.is_empty() {
                    cache.filtered_indices.extend(0..self.catalog.len());
                } else {
                    let query = raw_query.to_lowercase();
                    let cache = &mut *cache;
                    for (index, haystack) in cache.haystacks.iter().enumerate() {
                        if haystack.contains(&query) {
                            cache.filtered_indices.push(index);
                        }
                    }
                }
                cache.filtered_valid = true;
                #[cfg(test)]
                {
                    cache.filter_rebuilds += 1;
                }
            }
        }
        Ref::map(self.filter_cache.borrow(), |cache| {
            cache.filtered_indices.as_slice()
        })
    }

    pub(crate) fn close(&mut self) {
        self.open = false;
        self.step_stack.clear();
        self.current_extension_id = None;
        self.install_guard = None;
        self.error = None;
    }
}

impl TuiShell {
    pub fn refresh_marketplace_catalog(&mut self) -> Result<()> {
        let all_sources = self
            .runtime
            .list_marketplace_sources()
            .context(t!("tui.marketplace.catalog_read_failed").into_owned())?;
        // The merged catalog doubles as the tab-visibility signal: internal
        // sources hide while they contribute no entries for this host.
        let merged = self
            .runtime
            .list_marketplace_catalog(ALL_MARKETPLACE_SOURCE_ID)
            .context(t!("tui.marketplace.catalog_read_failed").into_owned())?;
        let has_entries =
            |source_id: &str| merged.items.iter().any(|item| item.source_id == source_id);
        let mut visible = visible_marketplace_sources(
            all_sources,
            !has_entries("built-in"),
            !has_entries("personal"),
        );
        if !visible.is_empty() {
            visible.insert(0, all_marketplace_source());
        }
        self.marketplace.sources = visible;
        if self.marketplace.sources.is_empty() {
            self.marketplace.set_catalog(Vec::new());
        } else {
            if self.marketplace.active_source_index >= self.marketplace.sources.len() {
                self.marketplace.active_source_index = 0;
            }
            let active_is_all = self
                .marketplace
                .sources
                .get(self.marketplace.active_source_index)
                .is_some_and(|source| source.id == ALL_MARKETPLACE_SOURCE_ID);
            if active_is_all {
                if let Some(warning) = merged.warning.as_deref() {
                    self.push_marketplace_warning(warning);
                }
                self.marketplace.set_catalog(merged.items);
            } else {
                let items = self.load_active_source_catalog()?;
                self.marketplace.set_catalog(items);
            }
        }
        logging::log_event(&format!(
            "[marketplace] refreshed sources={} items={}",
            self.marketplace.sources.len(),
            self.marketplace.catalog.len()
        ));
        self.marketplace.error = None;
        self.marketplace_sync_current_step_selection();
        Ok(())
    }

    fn load_active_source_catalog(&mut self) -> Result<Vec<CliMarketplaceCatalogEntry>> {
        let Some(source) = self
            .marketplace
            .sources
            .get(self.marketplace.active_source_index)
        else {
            return Ok(Vec::new());
        };
        let response = self
            .runtime
            .list_marketplace_catalog(&source.id)
            .with_context(|| {
                t!(
                    "tui.marketplace.catalog_read_failed_source",
                    name = source.display_name.clone()
                )
                .into_owned()
            })?;
        if let Some(warning) = response.warning.as_deref() {
            self.push_marketplace_warning(warning);
        }
        Ok(response.items)
    }

    fn push_marketplace_warning(&mut self, warning: &str) {
        self.messages.push(ThreadMessage {
            role: MessageRole::Agent,
            content: warning.to_string(),
            sender: None,
            tool_block: None,
        });
    }

    /// Left/Right switches the source directly; the list keeps focus.
    pub fn marketplace_switch_source(&mut self, delta: isize) {
        if !matches!(
            self.marketplace_current_step(),
            Some(MarketplaceFlowStep::CatalogPicker)
        ) {
            return;
        }
        let len = self.marketplace.sources.len();
        if len == 0 {
            return;
        }
        let current = self.marketplace.active_source_index as isize;
        self.marketplace.active_source_index = (current + delta).rem_euclid(len as isize) as usize;
        self.marketplace.catalog_selected_index = 0;
        self.marketplace.current_extension_id = None;
        match self.load_active_source_catalog() {
            Ok(items) => {
                self.marketplace.set_catalog(items);
                self.marketplace.error = None;
            }
            Err(err) => {
                self.marketplace.set_catalog(Vec::new());
                self.marketplace.error = Some(err.to_string());
            }
        }
        self.marketplace_sync_current_step_selection();
    }

    pub fn marketplace_selected_catalog_item(&self) -> Option<&CliMarketplaceCatalogEntry> {
        let index = self
            .marketplace
            .filtered_indices()
            .get(self.marketplace.catalog_selected_index)
            .copied()?;
        self.marketplace.catalog.get(index)
    }

    pub fn marketplace_current_step(&self) -> Option<MarketplaceFlowStep> {
        self.marketplace.step_stack.last().copied()
    }

    pub fn marketplace_filter_accepts_input(&self) -> bool {
        matches!(
            self.marketplace_current_step(),
            Some(MarketplaceFlowStep::CatalogPicker)
        )
    }

    pub fn marketplace_move_selection_next(&mut self) {
        let len = self.marketplace_current_items_len();
        if len == 0 {
            return;
        }
        let selected = self.marketplace_selected_index_mut();
        *selected = (*selected + 1) % len;
        self.marketplace.install_guard = None;
    }

    pub fn marketplace_move_selection_prev(&mut self) {
        let len = self.marketplace_current_items_len();
        if len == 0 {
            return;
        }
        let selected = self.marketplace_selected_index_mut();
        *selected = if *selected == 0 {
            len - 1
        } else {
            *selected - 1
        };
        self.marketplace.install_guard = None;
    }

    pub fn marketplace_clear_filter(&mut self) {
        self.marketplace.catalog_filter.clear();
        self.marketplace.invalidate_filter_cache();
        self.marketplace_sync_current_step_selection();
    }

    pub fn marketplace_insert_filter_char(&mut self, ch: char) {
        if !self.marketplace_filter_accepts_input() || ch == '\n' || ch == '\r' {
            return;
        }
        self.marketplace.catalog_filter.push(ch);
        self.marketplace.invalidate_filter_cache();
        self.marketplace_sync_current_step_selection();
    }

    pub fn marketplace_insert_filter_text(&mut self, text: &str) {
        if !self.marketplace_filter_accepts_input() {
            return;
        }
        let mut changed = false;
        for ch in text.chars() {
            if ch == '\n' || ch == '\r' {
                continue;
            }
            self.marketplace.catalog_filter.push(ch);
            changed = true;
        }
        if changed {
            self.marketplace.invalidate_filter_cache();
            self.marketplace_sync_current_step_selection();
        }
    }

    pub fn marketplace_backspace_filter(&mut self) {
        crate::bidi::pop_last_grapheme(&mut self.marketplace.catalog_filter);
        self.marketplace.invalidate_filter_cache();
        self.marketplace_sync_current_step_selection();
    }

    pub fn marketplace_submit_selection(&mut self) {
        match self.marketplace_current_step() {
            Some(MarketplaceFlowStep::CatalogPicker) => self.marketplace_open_selected_detail(),
            Some(MarketplaceFlowStep::DetailActions) => self.marketplace_run_selected_action(),
            None => {}
        }
    }

    pub fn marketplace_go_back(&mut self) {
        match self.marketplace_current_step() {
            Some(MarketplaceFlowStep::CatalogPicker) | None => self.close_marketplace_view(),
            Some(MarketplaceFlowStep::DetailActions) => {
                self.marketplace.step_stack.pop();
            }
        }
        self.marketplace.error = None;
        self.marketplace_sync_current_step_selection();
    }

    fn marketplace_current_items_len(&self) -> usize {
        match self.marketplace_current_step() {
            Some(MarketplaceFlowStep::CatalogPicker) => self.marketplace.filtered_indices().len(),
            Some(MarketplaceFlowStep::DetailActions) => {
                self.marketplace_detail_action_items().len()
            }
            None => 0,
        }
    }

    fn marketplace_selected_index_mut(&mut self) -> &mut usize {
        match self
            .marketplace_current_step()
            .unwrap_or(MarketplaceFlowStep::CatalogPicker)
        {
            MarketplaceFlowStep::CatalogPicker => &mut self.marketplace.catalog_selected_index,
            MarketplaceFlowStep::DetailActions => {
                &mut self.marketplace.detail_action_selected_index
            }
        }
    }

    fn marketplace_sync_current_step_selection(&mut self) {
        match self.marketplace_current_step() {
            Some(MarketplaceFlowStep::CatalogPicker) => {
                let len = self.marketplace.filtered_indices().len();
                if len == 0 {
                    self.marketplace.catalog_selected_index = 0;
                } else if self.marketplace.catalog_selected_index >= len {
                    self.marketplace.catalog_selected_index = len - 1;
                }
            }
            Some(MarketplaceFlowStep::DetailActions) => {
                let len = self.marketplace_detail_action_items().len();
                if len == 0 {
                    self.marketplace.detail_action_selected_index = 0;
                } else if self.marketplace.detail_action_selected_index >= len {
                    self.marketplace.detail_action_selected_index = len - 1;
                }
            }
            None => {}
        }
    }

    fn marketplace_detail_action_items(&self) -> Vec<String> {
        Self::marketplace_detail_action_items_for_item(
            self.marketplace_selected_catalog_item_or_current(),
        )
    }

    fn marketplace_detail_action_items_for_item(
        item: Option<&CliMarketplaceCatalogEntry>,
    ) -> Vec<String> {
        let Some(item) = item else {
            return Vec::new();
        };
        if !item.installed {
            return vec![t!("tui.marketplace.install_action").into_owned()];
        }
        if item.update_available {
            return vec![t!("tui.marketplace.update_action").into_owned()];
        }
        Vec::new()
    }

    fn marketplace_selected_catalog_item_or_current(&self) -> Option<&CliMarketplaceCatalogEntry> {
        if let Some(current_id) = self.marketplace.current_extension_id.as_deref()
            && let Some(item) = self
                .marketplace
                .catalog
                .iter()
                .find(|item| item.id == current_id)
        {
            return Some(item);
        }
        self.marketplace_selected_catalog_item()
    }

    fn marketplace_open_selected_detail(&mut self) {
        let Some(extension_id) = self
            .marketplace_selected_catalog_item()
            .map(|item| item.id.clone())
        else {
            return;
        };
        self.marketplace.current_extension_id = Some(extension_id);
        if self.marketplace.step_stack.last().copied() == Some(MarketplaceFlowStep::CatalogPicker) {
            self.marketplace
                .step_stack
                .push(MarketplaceFlowStep::DetailActions);
        }
        self.marketplace.detail_action_selected_index = 0;
        self.marketplace_sync_current_step_selection();
    }

    fn marketplace_run_selected_action(&mut self) {
        let Some(item) = self.marketplace_selected_catalog_item_or_current() else {
            return;
        };
        let action = self
            .marketplace_detail_action_items()
            .get(self.marketplace.detail_action_selected_index)
            .cloned();
        let Some(action) = action else {
            return;
        };

        let install_label = t!("tui.marketplace.install_action").into_owned();
        let update_label = t!("tui.marketplace.update_action").into_owned();
        let (name, source_name, update_id) = if action == install_label {
            (
                Some(item.name.clone()),
                Some(item.source_name.clone()),
                None,
            )
        } else if action == update_label {
            (None, None, Some(item.id.clone()))
        } else {
            return;
        };

        self.marketplace_execute_action(name, source_name, update_id);
    }

    fn marketplace_execute_action(
        &mut self,
        name: Option<String>,
        source_name: Option<String>,
        update_id: Option<String>,
    ) {
        let guard_key = name
            .as_deref()
            .map(|value| format!("install:{value}"))
            .or_else(|| update_id.as_deref().map(|value| format!("update:{value}")));
        if let Some(guard_key) = guard_key.as_deref() {
            if self
                .marketplace
                .install_guard
                .as_deref()
                .is_some_and(|current| current == guard_key)
            {
                return;
            }
            self.marketplace.install_guard = Some(guard_key.to_string());
        }

        let result = if let Some(id) = update_id.as_deref() {
            self.runtime.update_extension(id)
        } else if let Some(name) = name.as_deref() {
            self.runtime
                .install_marketplace_extension(name, source_name.as_deref())
        } else {
            return;
        };

        match result {
            Ok(outcome) => {
                let installed_name = outcome
                    .extension
                    .as_ref()
                    .map(|extension| extension.display_name.clone());
                if let Err(err) = self.refresh_extensions_from_disk() {
                    self.marketplace.error = Some(err.to_string());
                }
                if let Err(err) = self.refresh_marketplace_catalog() {
                    self.marketplace.error = Some(err.to_string());
                }
                self.marketplace.install_guard = None;
                self.messages.push(ThreadMessage {
                    role: MessageRole::Agent,
                    content: t!(
                        "tui.marketplace.installed",
                        name = installed_name.unwrap_or_default()
                    )
                    .into_owned(),
                    sender: None,
                    tool_block: None,
                });
                self.marketplace_sync_current_step_selection();
            }
            Err(err) => {
                self.marketplace.install_guard = None;
                self.marketplace.error = Some(err.to_string());
            }
        }
    }

    pub(super) fn build_marketplace_view_model(&self) -> Option<MarketplaceViewModel<'_>> {
        if !self.marketplace.open {
            return None;
        }

        let filtered_indices = self.marketplace.filtered_indices();
        let selected_item =
            self.marketplace_selected_catalog_item_or_current_with_indices(&filtered_indices);
        let detail = selected_item.map(Self::marketplace_detail_view);

        let slash = self.build_marketplace_slash_view(&filtered_indices, selected_item);

        Some(MarketplaceViewModel {
            step: self
                .marketplace_current_step()
                .unwrap_or(MarketplaceFlowStep::CatalogPicker),
            error: self.marketplace.error.as_deref().map(Cow::Borrowed),
            sources: self
                .marketplace
                .sources
                .iter()
                .map(|source| MarketplaceSourceTabView {
                    label: marketplace_source_tab_label(source),
                })
                .collect(),
            active_source_index: self.marketplace.active_source_index,
            detail,
            slash,
        })
    }

    fn marketplace_selected_catalog_item_or_current_with_indices(
        &self,
        filtered_indices: &[usize],
    ) -> Option<&CliMarketplaceCatalogEntry> {
        if let Some(current_id) = self.marketplace.current_extension_id.as_deref()
            && let Some(item) = self
                .marketplace
                .catalog
                .iter()
                .find(|item| item.id == current_id)
        {
            return Some(item);
        }
        let index = filtered_indices
            .get(self.marketplace.catalog_selected_index)
            .copied()?;
        self.marketplace.catalog.get(index)
    }

    fn marketplace_detail_view(item: &CliMarketplaceCatalogEntry) -> MarketplaceDetailView<'_> {
        MarketplaceDetailView {
            display_name: Cow::Borrowed(item.display_name.as_str()),
            description: Cow::Borrowed(item.description.as_str()),
            author: item
                .author
                .as_ref()
                .map(|author| Cow::Borrowed(author.name.as_str())),
            email: item
                .author
                .as_ref()
                .and_then(|author| author.email.as_deref())
                .map(Cow::Borrowed),
            version: Cow::Borrowed(item.version.as_str()),
            installed_version: item.installed_version.as_deref().map(Cow::Borrowed),
            supported_hosts: Cow::Borrowed(item.supported_hosts.as_slice()),
            requested_capabilities: Cow::Borrowed(
                item.requested_capabilities.as_deref().unwrap_or(&[]),
            ),
        }
    }

    fn build_marketplace_slash_view<'a>(
        &'a self,
        filtered_indices: &[usize],
        selected_item: Option<&'a CliMarketplaceCatalogEntry>,
    ) -> SlashFlowView<'a> {
        match self
            .marketplace_current_step()
            .unwrap_or(MarketplaceFlowStep::CatalogPicker)
        {
            MarketplaceFlowStep::CatalogPicker => SlashFlowView {
                search: Some(crate::view::SlashFlowSearchView {
                    value: Cow::Borrowed(self.marketplace.catalog_filter.as_str()),
                    placeholder: t!("tui.marketplace.search_placeholder"),
                }),
                empty_text: t!("tui.marketplace.no_matching_extensions"),
                selected_index: self
                    .marketplace
                    .catalog_selected_index
                    .min(filtered_indices.len().saturating_sub(1)),
                items: filtered_indices
                    .iter()
                    .filter_map(|index| self.marketplace.catalog.get(*index))
                    .map(|item| SlashFlowItemView {
                        label: Cow::Borrowed(item.display_name.as_str()),
                        summary: Cow::Borrowed(item.description.as_str()),
                        details: Cow::Borrowed(&[]),
                        disabled: false,
                        muted: false,
                    })
                    .collect(),
                compact_items: true,
            },
            MarketplaceFlowStep::DetailActions => SlashFlowView {
                search: None,
                empty_text: t!("tui.marketplace.no_matching_actions"),
                selected_index: self.marketplace.detail_action_selected_index,
                items: Self::marketplace_detail_action_items_for_item(selected_item)
                    .into_iter()
                    .map(|item| SlashFlowItemView {
                        label: Cow::Owned(item),
                        summary: Cow::Borrowed(""),
                        details: Cow::Borrowed(&[]),
                        disabled: selected_item.is_none(),
                        muted: false,
                    })
                    .collect(),
                compact_items: false,
            },
        }
    }

    pub fn open_marketplace_view(&mut self, query: Option<&str>) {
        self.forms.active = None;
        self.close_active_overlay();
        self.close_subagent_view();
        self.marketplace.open = true;
        self.marketplace.step_stack = vec![MarketplaceFlowStep::CatalogPicker];
        self.marketplace.active_source_index = 0;
        self.marketplace.catalog_filter = query.unwrap_or("").trim().to_string();
        self.marketplace.invalidate_filter_cache();
        self.marketplace.catalog_selected_index = 0;
        self.marketplace.detail_action_selected_index = 0;
        self.marketplace.current_extension_id = None;
        self.marketplace.error = None;
        self.marketplace.install_guard = None;

        if let Err(err) = self.refresh_marketplace_catalog() {
            self.marketplace.error = Some(err.to_string());
            self.messages.push(ThreadMessage {
                role: MessageRole::Agent,
                content: t!("tui.marketplace.read_failed", err = err).into_owned(),
                sender: None,
                tool_block: None,
            });
            return;
        }

        self.marketplace_sync_current_step_selection();
        self.set_input(String::new());
        self.refresh_suggestions();
    }

    pub fn close_marketplace_view(&mut self) {
        self.marketplace.close();
    }
}

/// Tab label: internal sources are localized; user registries show their displayName.
fn marketplace_source_tab_label(source: &CliMarketplaceSource) -> Cow<'_, str> {
    if source.id == ALL_MARKETPLACE_SOURCE_ID {
        return t!("tui.marketplace.source_all");
    }
    if source.id == "built-in" {
        return t!("tui.marketplace.source_built_in");
    }
    if source.id == "personal" {
        return t!("tui.marketplace.source_personal");
    }
    Cow::Borrowed(source.display_name.as_str())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::daemon::{
        client::DaemonClient,
        ws::test_support::{
            SERVER_OPCODE_CLOSE, SERVER_OPCODE_TEXT, accept_ws_handshake, read_client_frame,
            write_server_frame,
        },
    };
    use crate::host_protocol::CliExtensionAuthor;
    use serde_json::{Value, json};
    use std::net::TcpListener;
    use std::thread;

    fn sample_source(id: &str, display_name: &str, internal: bool) -> CliMarketplaceSource {
        CliMarketplaceSource {
            id: id.to_string(),
            name: id.to_string(),
            display_name: display_name.to_string(),
            kind: if internal { "internal" } else { "git" }.to_string(),
            locator: String::new(),
            git_ref: None,
            added_at_unix_ms: 0,
            internal,
        }
    }

    fn sample_catalog_entry(
        source_id: &str,
        name: &str,
        installed: bool,
        update_available: bool,
    ) -> CliMarketplaceCatalogEntry {
        CliMarketplaceCatalogEntry {
            id: format!("{source_id}/{name}"),
            source_id: source_id.to_string(),
            source_name: source_id.to_string(),
            name: name.to_string(),
            display_name: format!("{name} Display"),
            description: format!("Helper plugin for {name}"),
            version: "1.0.0".to_string(),
            author: Some(CliExtensionAuthor {
                name: "Spirit".to_string(),
                email: None,
                url: None,
            }),
            category: Some("tools".to_string()),
            keywords: Some(vec!["productivity".to_string(), name.to_string()]),
            homepage: None,
            featured: None,
            icon_url: None,
            supported_hosts: vec!["cli".to_string()],
            activation_events: None,
            requested_capabilities: None,
            contributes: None,
            installed,
            enabled: installed.then_some(true),
            installed_version: installed.then(|| "0.9.0".to_string()),
            update_available,
        }
    }

    fn spawn_marketplace_shell<F>(
        handler: F,
    ) -> (TuiShell, thread::JoinHandle<Vec<(String, Value)>>)
    where
        F: Fn(&str, &Value) -> Value + Send + 'static,
    {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            accept_ws_handshake(&mut socket).unwrap();
            let mut calls = Vec::new();
            loop {
                let Ok(frame) = read_client_frame(&mut socket) else {
                    break;
                };
                if frame.opcode == SERVER_OPCODE_CLOSE {
                    break;
                }
                let req: Value = serde_json::from_slice(&frame.payload).unwrap();
                let id = req["id"].as_u64().unwrap();
                let method = req["method"].as_str().unwrap_or("").to_string();
                let params = req["params"].clone();
                calls.push((method.clone(), params.clone()));
                let result = handler(&method, &params);
                let resp = json!({ "jsonrpc": "2.0", "id": id, "result": result }).to_string();
                write_server_frame(&mut socket, SERVER_OPCODE_TEXT, resp.as_bytes(), true).unwrap();
            }
            calls
        });
        let client = DaemonClient::connect("127.0.0.1", port, "token").unwrap();
        (TuiShell::test_over_client(client, "sess-mkt-test"), server)
    }

    #[test]
    fn visible_marketplace_sources_hides_empty_internal_tabs_but_keeps_user_sources() {
        let sources = vec![
            sample_source("built-in", "Built-in", true),
            sample_source("personal", "Personal", true),
            sample_source("team-reg", "Team Registry", false),
        ];

        let only_user = visible_marketplace_sources(sources.clone(), true, true);
        let ids: Vec<&str> = only_user.iter().map(|s| s.id.as_str()).collect();
        assert_eq!(ids, vec!["team-reg"]);

        let built_in_and_user = visible_marketplace_sources(sources, false, true);
        let ids: Vec<&str> = built_in_and_user.iter().map(|s| s.id.as_str()).collect();
        assert_eq!(ids, vec!["built-in", "team-reg"]);
    }

    #[test]
    fn marketplace_state_close_clears_transient_flow_fields() {
        let mut state = MarketplaceState {
            open: true,
            step_stack: vec![
                MarketplaceFlowStep::CatalogPicker,
                MarketplaceFlowStep::DetailActions,
            ],
            current_extension_id: Some("built-in/alpha".to_string()),
            install_guard: Some("built-in/alpha".to_string()),
            error: Some("network error".to_string()),
            ..MarketplaceState::default()
        };
        state.close();
        assert!(!state.open);
        assert!(state.step_stack.is_empty());
        assert!(state.current_extension_id.is_none());
        assert!(state.install_guard.is_none());
        assert!(state.error.is_none());
    }

    #[test]
    fn filter_and_selection_wrap_and_clamp_cleanly() {
        let (mut shell, server) = spawn_marketplace_shell(|_, _| json!({}));
        shell.marketplace.open = true;
        shell.marketplace.step_stack = vec![MarketplaceFlowStep::CatalogPicker];
        shell.marketplace.catalog = vec![
            sample_catalog_entry("built-in", "alpha", false, false),
            sample_catalog_entry("built-in", "beta", true, true),
            sample_catalog_entry("custom", "gamma", true, false),
        ];

        shell.marketplace_move_selection_prev();
        assert_eq!(shell.marketplace.catalog_selected_index, 2);
        shell.marketplace_move_selection_next();
        assert_eq!(shell.marketplace.catalog_selected_index, 0);

        shell.marketplace.catalog_selected_index = 2;
        for ch in "beta".chars() {
            shell.marketplace_insert_filter_char(ch);
        }
        assert_eq!(shell.marketplace.catalog_selected_index, 0);
        assert_eq!(
            shell
                .marketplace_selected_catalog_item()
                .map(|item| item.name.as_str()),
            Some("beta")
        );

        shell.marketplace_insert_filter_char('\n');
        assert_eq!(shell.marketplace.catalog_filter, "beta");

        shell.marketplace_backspace_filter();
        assert_eq!(shell.marketplace.catalog_filter, "bet");
        shell.marketplace_clear_filter();
        assert!(shell.marketplace.catalog_filter.is_empty());

        drop(shell);
        assert!(server.join().unwrap().is_empty());
    }

    #[test]
    fn detail_actions_match_install_and_update_state_and_go_back_unwinds_stack() {
        rust_i18n::set_locale("en-US");
        let (mut shell, server) = spawn_marketplace_shell(|_, _| json!({}));
        shell.marketplace.open = true;
        shell.marketplace.step_stack = vec![MarketplaceFlowStep::CatalogPicker];
        shell.marketplace.catalog = vec![
            sample_catalog_entry("built-in", "uninstalled", false, false),
            sample_catalog_entry("built-in", "updatable", true, true),
            sample_catalog_entry("built-in", "current", true, false),
        ];

        shell.marketplace.catalog_selected_index = 0;
        assert_eq!(shell.marketplace_detail_action_items().len(), 1);
        assert!(shell.marketplace_detail_action_items()[0].contains("Install"));

        shell.marketplace.catalog_selected_index = 1;
        assert_eq!(shell.marketplace_detail_action_items().len(), 1);
        assert!(shell.marketplace_detail_action_items()[0].contains("Update"));

        shell.marketplace.catalog_selected_index = 2;
        assert!(shell.marketplace_detail_action_items().is_empty());

        shell
            .marketplace
            .step_stack
            .push(MarketplaceFlowStep::DetailActions);
        assert!(!shell.marketplace_filter_accepts_input());
        shell.marketplace_go_back();
        assert_eq!(
            shell.marketplace_current_step(),
            Some(MarketplaceFlowStep::CatalogPicker)
        );
        assert!(shell.marketplace_filter_accepts_input());
        shell.marketplace_go_back();
        assert!(!shell.is_marketplace_view_active());

        drop(shell);
        assert!(server.join().unwrap().is_empty());
    }

    #[test]
    fn refresh_marketplace_catalog_pins_all_tab_and_switches_sources_via_rpc() {
        rust_i18n::set_locale("en-US");
        let (mut shell, server) = spawn_marketplace_shell(|method, params| match method {
            "host.listMarketplaceSources" => json!([
                {
                    "id": "built-in",
                    "name": "built-in",
                    "displayName": "Built-in",
                    "kind": "internal",
                    "locator": "",
                    "addedAtUnixMs": 0,
                    "internal": true
                },
                {
                    "id": "personal",
                    "name": "personal",
                    "displayName": "Personal",
                    "kind": "internal",
                    "locator": "",
                    "addedAtUnixMs": 0,
                    "internal": true
                },
                {
                    "id": "community",
                    "name": "community",
                    "displayName": "Community",
                    "kind": "git",
                    "locator": "https://example.invalid/catalog",
                    "addedAtUnixMs": 1,
                    "internal": false
                }
            ]),
            "host.listMarketplaceCatalog" => {
                let source = params["sourceId"].as_str().unwrap_or("all");
                if source == "all" {
                    json!({
                        "items": [{
                            "id": "built-in/helper",
                            "sourceId": "built-in",
                            "sourceName": "Built-in",
                            "name": "helper",
                            "displayName": "Helper",
                            "description": "Built-in helper",
                            "version": "1.0.0",
                            "installed": false,
                            "updateAvailable": false,
                            "builtIn": true
                        }]
                    })
                } else {
                    json!({
                        "items": [{
                            "id": format!("{source}/ext"),
                            "sourceId": source,
                            "sourceName": source,
                            "name": "ext",
                            "displayName": "Source Ext",
                            "description": "Scoped entry",
                            "version": "2.0.0",
                            "installed": false,
                            "updateAvailable": false,
                            "builtIn": false
                        }]
                    })
                }
            }
            other => panic!("unexpected RPC: {other}"),
        });

        shell.open_marketplace_view(None);
        assert!(shell.is_marketplace_view_active());
        let source_ids: Vec<&str> = shell
            .marketplace
            .sources
            .iter()
            .map(|s| s.id.as_str())
            .collect();
        assert_eq!(source_ids, vec!["all", "built-in", "community"]);
        assert_eq!(shell.marketplace.catalog.len(), 1);
        assert_eq!(shell.marketplace.catalog[0].id, "built-in/helper");

        shell.marketplace_switch_source(1);
        assert_eq!(shell.marketplace.active_source_index, 1);
        assert_eq!(shell.marketplace.catalog[0].id, "built-in/ext");

        drop(shell);
        let calls = server.join().unwrap();
        assert_eq!(calls[0].0, "host.listMarketplaceSources");
        assert_eq!(calls[1].0, "host.listMarketplaceCatalog");
        assert_eq!(calls[1].1["sourceId"], "all");
        assert_eq!(calls[2].0, "host.listMarketplaceCatalog");
        assert_eq!(calls[2].1["sourceId"], "built-in");
    }

    #[test]
    fn refresh_marketplace_catalog_hides_source_bar_when_all_internal_sources_are_empty() {
        rust_i18n::set_locale("en-US");
        let (mut shell, server) = spawn_marketplace_shell(|method, _| match method {
            "host.listMarketplaceSources" => json!([
                {
                    "id": "built-in",
                    "name": "built-in",
                    "displayName": "Built-in",
                    "kind": "internal",
                    "locator": "",
                    "addedAtUnixMs": 0,
                    "internal": true
                }
            ]),
            "host.listMarketplaceCatalog" => json!({ "items": [] }),
            other => panic!("unexpected RPC: {other}"),
        });

        shell.refresh_marketplace_catalog().unwrap();
        assert!(shell.marketplace.sources.is_empty());
        assert!(shell.marketplace.catalog.is_empty());

        drop(shell);
        let calls = server.join().unwrap();
        assert_eq!(calls.len(), 2);
    }

    #[test]
    fn switch_source_is_noop_on_detail_actions_and_filter_paste_strips_newlines() {
        rust_i18n::set_locale("en-US");
        let (mut shell, server) = spawn_marketplace_shell(|method, params| match method {
            "host.listMarketplaceSources" => json!([
                {
                    "id": "built-in",
                    "name": "built-in",
                    "displayName": "Built-in",
                    "kind": "internal",
                    "locator": "",
                    "addedAtUnixMs": 0,
                    "internal": true
                },
                {
                    "id": "community",
                    "name": "community",
                    "displayName": "Community",
                    "kind": "git",
                    "locator": "https://example.invalid/community",
                    "addedAtUnixMs": 1,
                    "internal": false
                }
            ]),
            "host.listMarketplaceCatalog" => {
                let source = params["sourceId"].as_str().unwrap_or("");
                json!({
                    "items": [{
                        "id": format!("{source}/helper"),
                        "sourceId": "built-in",
                        "sourceName": "Built-in",
                        "name": "helper",
                        "displayName": "Helper",
                        "description": "Utility extension",
                        "version": "1.0.0",
                        "installed": false,
                        "updateAvailable": false,
                        "builtIn": true
                    }]
                })
            }
            other => panic!("unexpected RPC: {other}"),
        });

        shell.open_marketplace_view(None);
        assert_eq!(
            shell.marketplace_current_step(),
            Some(MarketplaceFlowStep::CatalogPicker)
        );
        shell.marketplace_insert_filter_text("hel\r\nper");
        assert_eq!(shell.marketplace.catalog_filter, "helper");

        shell.marketplace_submit_selection();
        assert_eq!(
            shell.marketplace_current_step(),
            Some(MarketplaceFlowStep::DetailActions)
        );
        let active_source = shell.marketplace.active_source_index;
        let current_ext = shell.marketplace.current_extension_id.clone();
        assert!(current_ext.is_some());

        shell.marketplace_switch_source(1);
        shell.marketplace_switch_source(-1);
        assert_eq!(shell.marketplace.active_source_index, active_source);
        assert_eq!(shell.marketplace.current_extension_id, current_ext);

        shell.marketplace_insert_filter_text("ignored");
        assert_eq!(shell.marketplace.catalog_filter, "helper");

        drop(shell);
        let calls = server.join().unwrap();
        assert_eq!(calls.len(), 2);
    }

    #[test]
    fn marketplace_filter_cache_reuses_haystacks_and_filtered_indices() {
        let mut state = MarketplaceState::default();
        state.set_catalog(vec![
            sample_catalog_entry("built-in", "alpha", false, false),
            sample_catalog_entry("built-in", "beta", true, true),
            sample_catalog_entry("custom", "gamma", true, false),
        ]);

        assert_eq!(&*state.filtered_indices(), &[0, 1, 2]);
        assert_eq!(state.filter_cache.borrow().haystack_builds, 1);
        assert_eq!(state.filter_cache.borrow().filter_rebuilds, 1);

        // Repeated reads with unchanged query hit the filtered index cache.
        assert_eq!(&*state.filtered_indices(), &[0, 1, 2]);
        assert_eq!(state.filter_cache.borrow().haystack_builds, 1);
        assert_eq!(state.filter_cache.borrow().filter_rebuilds, 1);

        // Updating filter rebuilds filtered indices but reuses precomputed haystacks.
        state.catalog_filter = "BETA".to_string();
        state.invalidate_filter_cache();
        assert_eq!(&*state.filtered_indices(), &[1]);
        assert_eq!(state.filter_cache.borrow().haystack_builds, 1);
        assert_eq!(state.filter_cache.borrow().filter_rebuilds, 2);

        // Replacing catalog rebuilds haystacks and filtered indices.
        state.set_catalog(vec![sample_catalog_entry(
            "custom", "beta-two", false, false,
        )]);
        assert_eq!(&*state.filtered_indices(), &[0]);
        assert_eq!(state.filter_cache.borrow().haystack_builds, 2);
        assert_eq!(state.filter_cache.borrow().filter_rebuilds, 3);
    }

    #[test]
    fn build_marketplace_view_model_detail_actions_without_current_id_does_not_double_borrow() {
        let (mut shell, server) = spawn_marketplace_shell(|_, _| json!({}));
        shell.marketplace.open = true;
        shell.marketplace.step_stack = vec![
            MarketplaceFlowStep::CatalogPicker,
            MarketplaceFlowStep::DetailActions,
        ];
        shell.marketplace.set_catalog(vec![sample_catalog_entry(
            "built-in", "alpha", false, false,
        )]);
        shell.marketplace.current_extension_id = None;
        let vm = shell
            .build_marketplace_view_model()
            .expect("marketplace view");
        assert_eq!(vm.slash.items.len(), 1);

        shell.marketplace.current_extension_id = Some("built-in/removed".to_string());
        let vm2 = shell
            .build_marketplace_view_model()
            .expect("marketplace view with stale id");
        assert_eq!(vm2.slash.items.len(), 1);

        drop(shell);
        let _ = server.join().unwrap();
    }
}
