use crate::{ports::ThreadSessionListItem, view::ModelPickerItemView};

/// Single mutually-exclusive modal picker overlay on `TuiShell`.
///
/// Storing all picker state in one enum makes overlapping picker states
/// unrepresentable at compile time and guarantees that closing or replacing an
/// overlay cleans up all associated state (including rewind's saved
/// `show_aux_details` preference).
#[derive(Debug, Default)]
pub(crate) enum ActiveOverlay {
    #[default]
    None,
    Rewind {
        index: usize,
        aux_details_before_picker: Option<bool>,
    },
    Fork {
        index: usize,
    },
    Model {
        index: usize,
        items: Vec<ModelPickerItemView>,
    },
    Language {
        index: usize,
    },
    Approval {
        index: usize,
    },
    TuiMode {
        index: usize,
    },
    Mode {
        index: usize,
    },
    Thread {
        index: usize,
        sessions: Vec<ThreadSessionListItem>,
    },
    Subagent {
        index: usize,
    },
    Image {
        index: usize,
        files: Vec<String>,
    },
}

#[inline]
pub(crate) fn step_index_next(current: usize, total: usize) -> usize {
    if total == 0 { 0 } else { (current + 1) % total }
}

#[inline]
pub(crate) fn step_index_prev(current: usize, total: usize) -> usize {
    if total == 0 {
        0
    } else if current == 0 {
        total - 1
    } else {
        current - 1
    }
}

impl ActiveOverlay {
    pub(crate) fn is_active(&self) -> bool {
        !matches!(self, Self::None)
    }

    pub(crate) fn is_rewind(&self) -> bool {
        matches!(self, Self::Rewind { .. })
    }

    pub(crate) fn is_fork(&self) -> bool {
        matches!(self, Self::Fork { .. })
    }

    pub(crate) fn is_model(&self) -> bool {
        matches!(self, Self::Model { .. })
    }

    pub(crate) fn is_language(&self) -> bool {
        matches!(self, Self::Language { .. })
    }

    pub(crate) fn is_approval(&self) -> bool {
        matches!(self, Self::Approval { .. })
    }

    pub(crate) fn is_tui_mode(&self) -> bool {
        matches!(self, Self::TuiMode { .. })
    }

    pub(crate) fn is_mode(&self) -> bool {
        matches!(self, Self::Mode { .. })
    }

    pub(crate) fn is_thread(&self) -> bool {
        matches!(self, Self::Thread { .. })
    }

    pub(crate) fn is_subagent(&self) -> bool {
        matches!(self, Self::Subagent { .. })
    }

    pub(crate) fn is_image(&self) -> bool {
        matches!(self, Self::Image { .. })
    }

    /// Replaces the current overlay with `ActiveOverlay::None`, returning the
    /// saved `show_aux_details` value if leaving `Rewind`.
    pub(crate) fn close(&mut self) -> Option<bool> {
        match std::mem::take(self) {
            Self::Rewind {
                aux_details_before_picker,
                ..
            } => aux_details_before_picker,
            _ => None,
        }
    }

    /// Replaces the current overlay with `next`, returning any saved
    /// `show_aux_details` value if leaving `Rewind`.
    pub(crate) fn replace(&mut self, next: Self) -> Option<bool> {
        match std::mem::replace(self, next) {
            Self::Rewind {
                aux_details_before_picker,
                ..
            } => aux_details_before_picker,
            _ => None,
        }
    }

    pub(crate) fn rewind_index(&self) -> Option<usize> {
        match self {
            Self::Rewind { index, .. } => Some(*index),
            _ => None,
        }
    }

    pub(crate) fn fork_index(&self) -> Option<usize> {
        match self {
            Self::Fork { index } => Some(*index),
            _ => None,
        }
    }

    pub(crate) fn model_index(&self) -> usize {
        match self {
            Self::Model { index, .. } => *index,
            _ => 0,
        }
    }

    pub(crate) fn model_items(&self) -> &[ModelPickerItemView] {
        match self {
            Self::Model { items, .. } => items.as_slice(),
            _ => &[],
        }
    }

    pub(crate) fn selected_model_item(&self) -> Option<&ModelPickerItemView> {
        match self {
            Self::Model { index, items } => items.get(*index),
            _ => None,
        }
    }

    pub(crate) fn update_model_items(&mut self, new_items: Vec<ModelPickerItemView>) {
        if let Self::Model { index, items } = self {
            let selected = items
                .get(*index)
                .map(|item| (item.provider_id.clone(), item.name.clone()));
            *items = new_items;
            if items.is_empty() {
                *index = 0;
            } else if let Some((provider_id, name)) = selected
                && let Some(pos) = items
                    .iter()
                    .position(|item| item.provider_id == provider_id && item.name == name)
            {
                *index = pos;
            } else if *index >= items.len() {
                *index = items.len() - 1;
            }
        }
    }

    pub(crate) fn language_index(&self) -> usize {
        match self {
            Self::Language { index } => *index,
            _ => 0,
        }
    }

    pub(crate) fn approval_index(&self) -> usize {
        match self {
            Self::Approval { index } => *index,
            _ => 0,
        }
    }

    pub(crate) fn tui_mode_index(&self) -> usize {
        match self {
            Self::TuiMode { index } => *index,
            _ => 0,
        }
    }

    pub(crate) fn mode_index(&self) -> usize {
        match self {
            Self::Mode { index } => *index,
            _ => 0,
        }
    }

    pub(crate) fn thread_index(&self) -> usize {
        match self {
            Self::Thread { index, .. } => *index,
            _ => 0,
        }
    }

    pub(crate) fn thread_sessions(&self) -> &[ThreadSessionListItem] {
        match self {
            Self::Thread { sessions, .. } => sessions.as_slice(),
            _ => &[],
        }
    }

    pub(crate) fn selected_thread(&self) -> Option<&ThreadSessionListItem> {
        match self {
            Self::Thread { index, sessions } => sessions.get(*index),
            _ => None,
        }
    }

    pub(crate) fn subagent_index(&self) -> usize {
        match self {
            Self::Subagent { index } => *index,
            _ => 0,
        }
    }

    pub(crate) fn image_index(&self) -> usize {
        match self {
            Self::Image { index, .. } => *index,
            _ => 0,
        }
    }

    pub(crate) fn image_files(&self) -> &[String] {
        match self {
            Self::Image { files, .. } => files.as_slice(),
            _ => &[],
        }
    }

    pub(crate) fn selected_image(&self) -> Option<&str> {
        match self {
            Self::Image { index, files } => files.get(*index).map(String::as_str),
            _ => None,
        }
    }

    pub(crate) fn step_rewind(&mut self, total: usize, forward: bool) -> Option<(usize, usize)> {
        if total == 0 {
            return None;
        }
        if let Self::Rewind { index, .. } = self {
            let prev = (*index).min(total.saturating_sub(1));
            *index = if forward {
                step_index_next(prev, total)
            } else {
                step_index_prev(prev, total)
            };
            Some((prev, *index))
        } else {
            None
        }
    }

    pub(crate) fn step_fork(&mut self, total: usize, forward: bool) -> Option<(usize, usize)> {
        if total == 0 {
            return None;
        }
        if let Self::Fork { index } = self {
            let prev = (*index).min(total.saturating_sub(1));
            *index = if forward {
                step_index_next(prev, total)
            } else {
                step_index_prev(prev, total)
            };
            Some((prev, *index))
        } else {
            None
        }
    }

    pub(crate) fn step_model(&mut self, forward: bool) {
        if let Self::Model { index, items } = self
            && !items.is_empty()
        {
            *index = if forward {
                step_index_next(*index, items.len())
            } else {
                step_index_prev(*index, items.len())
            };
        }
    }

    pub(crate) fn step_language(&mut self, total: usize, forward: bool) {
        if let Self::Language { index } = self
            && total > 0
        {
            *index = if forward {
                step_index_next(*index, total)
            } else {
                step_index_prev(*index, total)
            };
        }
    }

    pub(crate) fn step_approval(&mut self, total: usize, forward: bool) {
        if let Self::Approval { index } = self
            && total > 0
        {
            *index = if forward {
                step_index_next(*index, total)
            } else {
                step_index_prev(*index, total)
            };
        }
    }

    pub(crate) fn step_tui_mode(&mut self, total: usize, forward: bool) {
        if let Self::TuiMode { index } = self
            && total > 0
        {
            *index = if forward {
                step_index_next(*index, total)
            } else {
                step_index_prev(*index, total)
            };
        }
    }

    pub(crate) fn step_mode(&mut self, total: usize, forward: bool) {
        if let Self::Mode { index } = self
            && total > 0
        {
            *index = if forward {
                step_index_next(*index, total)
            } else {
                step_index_prev(*index, total)
            };
        }
    }

    pub(crate) fn step_thread(&mut self, forward: bool) {
        if let Self::Thread { index, sessions } = self
            && !sessions.is_empty()
        {
            *index = if forward {
                step_index_next(*index, sessions.len())
            } else {
                step_index_prev(*index, sessions.len())
            };
        }
    }

    pub(crate) fn step_subagent(&mut self, total: usize, forward: bool) {
        if let Self::Subagent { index } = self
            && total > 0
        {
            *index = if forward {
                step_index_next(*index, total)
            } else {
                step_index_prev(*index, total)
            };
        }
    }

    pub(crate) fn step_image(&mut self, forward: bool) {
        if let Self::Image { index, files } = self
            && !files.is_empty()
        {
            *index = if forward {
                step_index_next(*index, files.len())
            } else {
                step_index_prev(*index, files.len())
            };
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_model(name: &str) -> ModelPickerItemView {
        ModelPickerItemView {
            provider_id: "p1".to_string(),
            provider_label: "Provider 1".to_string(),
            name: name.to_string(),
            display_title: name.to_string(),
            instance_status: "ready".to_string(),
            unavailable_reason: None,
            profile_source: "catalog".to_string(),
            effort: None,
            supported_efforts: vec![],
            thinking_enabled: None,
            thinking_switchable: false,
            thinking_default_on: false,
            service_tier: None,
            supported_service_tiers: vec![],
            mode: None,
            supported_modes: vec![],
            knobs_error: None,
        }
    }

    #[test]
    fn active_overlay_enforces_mutual_exclusivity_and_returns_saved_rewind_aux_state() {
        let mut overlay = ActiveOverlay::default();
        assert!(!overlay.is_active());
        assert!(overlay.model_items().is_empty());
        assert!(overlay.thread_sessions().is_empty());
        assert!(overlay.image_files().is_empty());

        let prev = overlay.replace(ActiveOverlay::Rewind {
            index: 2,
            aux_details_before_picker: Some(true),
        });
        assert_eq!(prev, None);
        assert!(overlay.is_active());
        assert!(overlay.is_rewind());
        assert!(!overlay.is_fork());
        assert_eq!(overlay.rewind_index(), Some(2));

        // Switching directly from Rewind to Fork returns the saved aux state
        // and deactivates Rewind atomically.
        let prev = overlay.replace(ActiveOverlay::Fork { index: 1 });
        assert_eq!(prev, Some(true));
        assert!(!overlay.is_rewind());
        assert!(overlay.is_fork());
        assert_eq!(overlay.rewind_index(), None);
        assert_eq!(overlay.fork_index(), Some(1));

        // Closing Fork returns None and leaves no active overlay.
        assert_eq!(overlay.close(), None);
        assert!(!overlay.is_active());
        assert!(!overlay.is_fork());
    }

    #[test]
    fn step_helpers_wrap_around_and_handle_empty_lists() {
        let mut overlay = ActiveOverlay::Model {
            index: 0,
            items: vec![sample_model("m1"), sample_model("m2"), sample_model("m3")],
        };
        assert_eq!(overlay.model_items().len(), 3);
        assert_eq!(
            overlay.selected_model_item().map(|m| m.name.as_str()),
            Some("m1")
        );

        overlay.step_model(false);
        assert_eq!(overlay.model_index(), 2);
        overlay.step_model(true);
        assert_eq!(overlay.model_index(), 0);
        overlay.step_model(true);
        assert_eq!(overlay.model_index(), 1);

        // Shrinking model list clamps index instead of going out of bounds.
        overlay.update_model_items(vec![sample_model("only")]);
        assert_eq!(overlay.model_index(), 0);
        assert_eq!(
            overlay.selected_model_item().map(|m| m.name.as_str()),
            Some("only")
        );

        // Empty list steps are safe no-ops.
        let mut empty_images = ActiveOverlay::Image {
            index: 0,
            files: vec![],
        };
        empty_images.step_image(true);
        empty_images.step_image(false);
        assert_eq!(empty_images.image_index(), 0);
        assert_eq!(empty_images.selected_image(), None);
    }

    #[test]
    fn rewind_and_fork_step_return_previous_and_next_indices() {
        let mut rewind = ActiveOverlay::Rewind {
            index: 0,
            aux_details_before_picker: Some(false),
        };
        assert_eq!(rewind.step_rewind(3, false), Some((0, 2)));
        assert_eq!(rewind.step_rewind(3, true), Some((2, 0)));
        assert_eq!(rewind.step_rewind(0, true), None);

        let mut fork = ActiveOverlay::Fork { index: 1 };
        assert_eq!(fork.step_fork(2, true), Some((1, 0)));
        assert_eq!(fork.step_fork(2, false), Some((0, 1)));
    }

    #[test]
    fn update_model_items_preserves_selected_model_when_earlier_items_change() {
        let model_with_provider = |provider_id: &str, name: &str| {
            let mut item = sample_model(name);
            item.provider_id = provider_id.to_string();
            item
        };

        let mut overlay = ActiveOverlay::Model {
            index: 1,
            items: vec![
                model_with_provider("p1", "shared"),
                model_with_provider("p2", "shared"),
                model_with_provider("p2", "other"),
            ],
        };

        // Inserting earlier items keeps selection pinned to (p2, shared).
        overlay.update_model_items(vec![
            model_with_provider("p0", "first"),
            model_with_provider("p1", "shared"),
            model_with_provider("p2", "shared"),
            model_with_provider("p2", "other"),
        ]);
        assert_eq!(overlay.model_index(), 2);
        let selected = overlay.selected_model_item().expect("selected model");
        assert_eq!(
            (selected.provider_id.as_str(), selected.name.as_str()),
            ("p2", "shared")
        );

        // Removing earlier items shifts the index down to stay on (p2, shared).
        overlay.update_model_items(vec![
            model_with_provider("p2", "shared"),
            model_with_provider("p2", "other"),
        ]);
        assert_eq!(overlay.model_index(), 0);
        let selected = overlay.selected_model_item().expect("selected model");
        assert_eq!(
            (selected.provider_id.as_str(), selected.name.as_str()),
            ("p2", "shared")
        );

        // Removing the selected item falls back to clamping the index.
        overlay.update_model_items(vec![model_with_provider("p2", "other")]);
        assert_eq!(overlay.model_index(), 0);
        let selected = overlay.selected_model_item().expect("selected model");
        assert_eq!(
            (selected.provider_id.as_str(), selected.name.as_str()),
            ("p2", "other")
        );
    }
}
