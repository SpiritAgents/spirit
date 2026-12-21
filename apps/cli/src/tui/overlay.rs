use crate::{
    ports::ThreadSessionListItem,
    view::{MessageRole, ModelPickerItemView},
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct RewindCacheKey {
    pub(crate) conversation_revision: u64,
    pub(crate) rewind_checkpoint_revision: u64,
    pub(crate) messages_len: usize,
    pub(crate) session_notices_len: usize,
    pub(crate) last_message_role: Option<MessageRole>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct ForkCacheKey {
    pub(crate) conversation_revision: u64,
    pub(crate) messages_len: usize,
    pub(crate) pending_assistant_msg_index: Option<usize>,
    pub(crate) last_message_role: Option<MessageRole>,
}

/// Only one picker may be active. Replacing Rewind returns its saved `show_aux_details`.
#[derive(Debug, Default)]
pub(crate) enum ActiveOverlay {
    #[default]
    None,
    Rewind {
        index: usize,
        aux_details_before_picker: Option<bool>,
        cached_targets: Option<(RewindCacheKey, Vec<usize>)>,
    },
    Fork {
        index: usize,
        cached_targets: Option<(ForkCacheKey, Vec<usize>)>,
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
            Self::Fork { index, .. } => Some(*index),
            _ => None,
        }
    }

    /// Caches rewind target message IDs for `cache_key` on an active Rewind overlay.
    pub(crate) fn attach_rewind_targets(
        &mut self,
        target_message_ids: Vec<usize>,
        cache_key: RewindCacheKey,
    ) {
        if let Self::Rewind { cached_targets, .. } = self {
            *cached_targets = Some((cache_key, target_message_ids));
        }
    }

    /// Caches fork target message IDs for `cache_key` on an active Fork overlay.
    pub(crate) fn attach_fork_targets(
        &mut self,
        target_message_ids: Vec<usize>,
        cache_key: ForkCacheKey,
    ) {
        if let Self::Fork { cached_targets, .. } = self {
            *cached_targets = Some((cache_key, target_message_ids));
        }
    }

    pub(crate) fn cached_rewind_targets(&self, expected_key: RewindCacheKey) -> Option<&[usize]> {
        match self {
            Self::Rewind {
                cached_targets: Some((cache_key, target_message_ids)),
                ..
            } if *cache_key == expected_key => Some(target_message_ids.as_slice()),
            _ => None,
        }
    }

    pub(crate) fn cached_fork_targets(&self, expected_key: ForkCacheKey) -> Option<&[usize]> {
        match self {
            Self::Fork {
                cached_targets: Some((cache_key, target_message_ids)),
                ..
            } if *cache_key == expected_key => Some(target_message_ids.as_slice()),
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
        match self {
            Self::Rewind { index, .. } => {
                let prev = (*index).min(total.saturating_sub(1));
                *index = if forward {
                    step_index_next(prev, total)
                } else {
                    step_index_prev(prev, total)
                };
                Some((prev, *index))
            }
            _ => None,
        }
    }

    pub(crate) fn step_fork(&mut self, total: usize, forward: bool) -> Option<(usize, usize)> {
        if total == 0 {
            return None;
        }
        match self {
            Self::Fork { index, .. } => {
                let prev = (*index).min(total.saturating_sub(1));
                *index = if forward {
                    step_index_next(prev, total)
                } else {
                    step_index_prev(prev, total)
                };
                Some((prev, *index))
            }
            _ => None,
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
    fn step_helpers_wrap_around_and_handle_empty_lists() {
        let mut overlay = ActiveOverlay::Model {
            index: 0,
            items: vec![sample_model("m1"), sample_model("m2"), sample_model("m3")],
        };

        overlay.step_model(false);
        assert_eq!(overlay.model_index(), 2);
        overlay.step_model(true);
        assert_eq!(overlay.model_index(), 0);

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

        overlay.update_model_items(vec![model_with_provider("p2", "other")]);
        assert_eq!(overlay.model_index(), 0);
        let selected = overlay.selected_model_item().expect("selected model");
        assert_eq!(
            (selected.provider_id.as_str(), selected.name.as_str()),
            ("p2", "other")
        );
    }

    #[test]
    fn cached_history_picker_targets_invalidate_on_state_change_and_preserve_aux_restore() {
        let mut overlay = ActiveOverlay::Rewind {
            index: 1,
            aux_details_before_picker: Some(true),
            cached_targets: None,
        };
        let rewind_key = RewindCacheKey {
            conversation_revision: 3,
            rewind_checkpoint_revision: 2,
            messages_len: 6,
            session_notices_len: 0,
            last_message_role: Some(MessageRole::Agent),
        };
        overlay.attach_rewind_targets(vec![1, 3, 5], rewind_key);
        assert!(overlay.is_rewind());
        assert_eq!(overlay.rewind_index(), Some(1));
        assert_eq!(
            overlay.cached_rewind_targets(rewind_key),
            Some(&[1, 3, 5][..])
        );
        // Same-length conversation replacement or checkpoint update must invalidate.
        assert_eq!(
            overlay.cached_rewind_targets(RewindCacheKey {
                conversation_revision: 4,
                ..rewind_key
            }),
            None
        );
        assert_eq!(
            overlay.cached_rewind_targets(RewindCacheKey {
                rewind_checkpoint_revision: 3,
                ..rewind_key
            }),
            None
        );
        assert_eq!(
            overlay.cached_rewind_targets(RewindCacheKey {
                session_notices_len: 1,
                ..rewind_key
            }),
            None
        );
        assert_eq!(overlay.step_rewind(3, true), Some((1, 2)));
        assert_eq!(overlay.close(), Some(true));

        let mut fork = ActiveOverlay::Fork {
            index: 0,
            cached_targets: None,
        };
        let fork_key = ForkCacheKey {
            conversation_revision: 3,
            messages_len: 4,
            pending_assistant_msg_index: Some(3),
            last_message_role: Some(MessageRole::Agent),
        };
        fork.attach_fork_targets(vec![2], fork_key);
        assert!(fork.is_fork());
        assert_eq!(fork.cached_fork_targets(fork_key), Some(&[2][..]));
        // Same-length conversation replacement or clearing pending_assistant_msg_index must invalidate.
        assert_eq!(
            fork.cached_fork_targets(ForkCacheKey {
                conversation_revision: 4,
                ..fork_key
            }),
            None
        );
        assert_eq!(
            fork.cached_fork_targets(ForkCacheKey {
                pending_assistant_msg_index: None,
                ..fork_key
            }),
            None
        );
        assert_eq!(fork.step_fork(1, false), Some((0, 0)));
    }
}
