#[cfg(unix)]
mod daemon {
    use spirit::{
        adapters::{DaemonChatRepository, DaemonConfigStore},
        daemon::domain_error_code,
        ports::{
            ArchivedLlmMessage, ChatArchive, ChatRepository, ConfigStore, OpenSessionOutcome,
            ThreadSessionListItem,
        },
        rewind::{HostTodoRecord, conversation_snapshots},
        runtime_handle::RuntimeHandle,
        thread_timeline::build_persisted_timeline,
        tui::TuiShell,
        view::{MainInputMode, MessageRole, ThreadMessage},
    };
    use std::{
        fs,
        path::{Path, PathBuf},
        process::{Command, Output},
    };

    /// Isolated daemon data dir; stops the daemon the test started and removes
    /// the directory even when an assertion fails.
    struct IsolatedDaemon {
        root: PathBuf,
    }

    impl Drop for IsolatedDaemon {
        fn drop(&mut self) {
            if std::thread::panicking()
                && let Ok(log) = fs::read_to_string(self.root.join("server/daemon.log"))
            {
                eprintln!("daemon log:\n{log}");
            }
            if let Ok(entries) = fs::read_dir(self.root.join("server/instances")) {
                for entry in entries.flatten() {
                    if let Ok(raw) = fs::read_to_string(entry.path())
                        && let Ok(instance) = serde_json::from_str::<serde_json::Value>(&raw)
                        && let Some(pid) = instance.get("pid").and_then(serde_json::Value::as_u64)
                    {
                        let _ = Command::new("kill")
                            .args(["-TERM", &pid.to_string()])
                            .status();
                    }
                }
            }
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    fn archive(history: &[(&str, &str)], view: &[ThreadMessage]) -> ChatArchive {
        ChatArchive {
            messages: Vec::new(),
            assistant_aux: Vec::new(),
            llm_history: history
                .iter()
                .map(|(role, text)| {
                    ArchivedLlmMessage::from_text_and_images(
                        role.to_string(),
                        text.to_string(),
                        Vec::new(),
                    )
                })
                .collect(),
            loop_enabled: false,
            approval_level: spirit::ports::ApprovalLevel::Default,
            subagent_sessions: Vec::new(),
            desktop_messages: Some(conversation_snapshots(view, &Default::default(), None)),
        }
    }

    fn spirit(root: &Path, workspace: &Path, args: &[&str]) -> Output {
        Command::new(env!("CARGO_BIN_EXE_spirit"))
            .args(args)
            .current_dir(workspace)
            .env("SPIRIT_DATA_DIR", root)
            .env("SPIRIT_SERVER_DATA_DIR", root)
            // Keeps the CLI log inside the isolated directory.
            .env("TMPDIR", root)
            .output()
            .expect("run spirit")
    }

    fn stdout_json(output: &Output) -> serde_json::Value {
        assert!(
            output.status.success(),
            "spirit failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        serde_json::from_slice(&output.stdout).expect("stdout is JSON")
    }

    /// Whether the session store still holds a session with this id.
    fn is_stored(repository: &DaemonChatRepository, session_id: &str) -> bool {
        match repository.load(session_id) {
            Ok(_) => true,
            Err(err) => {
                assert_eq!(
                    domain_error_code(&err),
                    Some("session_not_found"),
                    "unexpected load failure: {err:#}"
                );
                false
            }
        }
    }

    fn attached_session_id(runtime: &RuntimeHandle) -> String {
        runtime
            .session_id()
            .expect("the runtime is attached to a session")
            .to_string()
    }

    fn conversation(archive: &ChatArchive) -> Vec<(String, String)> {
        archive
            .desktop_messages
            .as_deref()
            .unwrap_or_default()
            .iter()
            .map(|message| (format!("{:?}", message.role), message.content.clone()))
            .collect()
    }

    #[test]
    fn daemon_backed_config_and_stored_sessions_roundtrip() {
        // A short name keeps the daemon's task owner socket path within the platform limit.
        let daemon = IsolatedDaemon {
            root: std::env::temp_dir().join(format!("spda-{}", std::process::id())),
        };
        let root = daemon.root.clone();
        let workspace = root.join("workspace");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&workspace).expect("create isolated daemon data dir");
        unsafe {
            std::env::set_var("SPIRIT_DATA_DIR", &root);
            std::env::set_var("SPIRIT_SERVER_DATA_DIR", &root);
        }

        let config = DaemonConfigStore
            .load()
            .expect("load config through daemon");
        assert_eq!(config.schema_version, 1);

        let repository = DaemonChatRepository;
        let mut runtime =
            RuntimeHandle::new(config, workspace.clone()).expect("open a daemon session");
        // The session this client just opened has no turn yet: it is stored
        // as a draft that is not listed.
        let startup_draft = attached_session_id(&runtime);
        assert!(is_stored(&repository, &startup_draft));
        assert!(repository.list().expect("list stored sessions").is_empty());

        // A session stored with its timeline is listed and loaded by id.
        let with_timeline: ThreadSessionListItem = runtime
            .import_forked_session(
                "Fixture",
                &archive(
                    &[("user", "hello"), ("assistant", "Hi there.")],
                    &[
                        ThreadMessage::new(MessageRole::User, "hello"),
                        ThreadMessage::new(MessageRole::Agent, "Hi there."),
                    ],
                ),
            )
            .expect("import a session through the daemon");
        assert_eq!(with_timeline.display_name, "Fixture");
        let listed = repository.list().expect("list stored sessions");
        assert_eq!(listed, vec![with_timeline.clone()]);

        let loaded = repository
            .load(&with_timeline.session_id)
            .expect("load a stored session by id");
        assert_eq!(loaded.session, with_timeline);
        assert_eq!(loaded.title_source.as_deref(), Some("seed"));
        assert!(loaded.rewindable_message_ids.is_empty());
        assert_eq!(loaded.archive.llm_history.len(), 2);
        assert_eq!(
            loaded.archive.messages,
            vec![
                ("user".to_string(), "hello".to_string()),
                ("assistant".to_string(), "Hi there.".to_string()),
            ]
        );
        assert!(!is_stored(
            &repository,
            "00000000-0000-4000-8000-000000000000"
        ));

        // A session without a timeline still shows its conversation, rebuilt
        // from the model history.
        let history_only = runtime
            .import_forked_session(
                "History Only",
                &archive(
                    &[
                        ("user", "Imported request."),
                        ("assistant", "Imported answer."),
                    ],
                    &[],
                ),
            )
            .expect("import a session without a timeline");
        let expected_conversation = vec![
            ("User".to_string(), "Imported request.".to_string()),
            ("Assistant".to_string(), "Imported answer.".to_string()),
        ];
        let loaded = repository
            .load(&history_only.session_id)
            .expect("load the session without a timeline");
        assert_eq!(conversation(&loaded.archive), expected_conversation);

        // Opening it restores it in the daemon; the first push stores the
        // projected turns, a second push of the same timeline sends nothing.
        assert_eq!(
            runtime
                .open_stored_session(&history_only, &[])
                .expect("open the stored session"),
            OpenSessionOutcome::Restored
        );
        // Leaving the startup session without a turn dropped it from the store.
        assert!(!is_stored(&repository, &startup_draft));
        let live = runtime
            .fetch_live_chat_archive()
            .expect("export the opened session");
        assert_eq!(conversation(&live), expected_conversation);
        let timeline = build_persisted_timeline(live.desktop_messages.as_deref().unwrap());
        assert_eq!(timeline.len(), 1);
        runtime
            .push_desktop_timeline(&timeline)
            .expect("push the session timeline");
        runtime
            .push_desktop_timeline(&timeline)
            .expect("push an unchanged timeline");

        // A fork is truncated statelessly, stored as a new session and opened
        // by its own id; todos are keyed by that id.
        let source = archive(
            &[
                ("user", "hello"),
                ("assistant", "Hi there."),
                ("user", "again"),
                ("assistant", "Sure."),
            ],
            &[
                ThreadMessage::new(MessageRole::User, "hello"),
                ThreadMessage::new(MessageRole::Agent, "Hi there."),
                ThreadMessage::new(MessageRole::User, "again"),
                ThreadMessage::new(MessageRole::Agent, "Sure."),
            ],
        );
        let forked_archive = runtime
            .fork_archive(&source, source.desktop_messages.as_deref().unwrap(), 1)
            .expect("fork an archive through the daemon");
        assert_eq!(forked_archive.llm_history.len(), 2);
        let forked = runtime
            .import_forked_session("(1) Fixture", &forked_archive)
            .expect("store the fork as a new session");
        assert_eq!(
            runtime
                .open_stored_session(&forked, &[])
                .expect("open the fork"),
            OpenSessionOutcome::Restored
        );
        assert_eq!(
            conversation(&runtime.fetch_live_chat_archive().expect("export the fork")),
            vec![
                ("User".to_string(), "hello".to_string()),
                ("Assistant".to_string(), "Hi there.".to_string()),
            ]
        );
        runtime
            .replace_session_todos(vec![HostTodoRecord {
                id: "todo-1".to_string(),
                title: "Carried over".to_string(),
                status: "pending".to_string(),
                created_at_unix_ms: 1,
                updated_at_unix_ms: 1,
                completed_at_unix_ms: None,
            }])
            .expect("replace the fork's todos");
        assert_eq!(runtime.list_session_todos().expect("list todos").len(), 1);

        // Starting a new session leaves the stored ones in place.
        runtime.start_new_session().expect("start a new session");
        assert!(
            runtime
                .fetch_live_chat_archive()
                .expect("export the new session")
                .desktop_messages
                .is_none()
        );
        assert!(runtime.list_session_todos().expect("list todos").is_empty());
        assert_eq!(repository.list().expect("list stored sessions").len(), 3);

        // Leaving that unused session for a stored one drops it. Leaving the
        // stored one asks the daemon to discard it too, because this client
        // never looked at its history, and the daemon keeps it.
        let unused = attached_session_id(&runtime);
        runtime
            .open_stored_session(&with_timeline, &[])
            .expect("open the stored session");
        assert!(!is_stored(&repository, &unused));
        runtime.start_new_session().expect("start a new session");
        assert!(is_stored(&repository, &with_timeline.session_id));
        assert_eq!(repository.list().expect("list stored sessions").len(), 3);

        // Exiting with a session that never received a turn drops it as well.
        let exit_draft = attached_session_id(&runtime);
        assert!(is_stored(&repository, &exit_draft));
        runtime.close_session();
        assert!(!is_stored(&repository, &exit_draft));
        assert!(is_stored(&repository, &with_timeline.session_id));

        // The non-interactive commands list the sessions and export one by an
        // id prefix, passing the daemon's JSON through.
        let listed = stdout_json(&spirit(&root, &workspace, &["session", "list", "--json"]));
        let listed_ids = listed
            .as_array()
            .expect("session list is an array")
            .iter()
            .filter_map(|entry| entry["sessionId"].as_str())
            .collect::<Vec<_>>();
        assert_eq!(listed_ids.len(), 3);
        assert!(listed_ids.contains(&with_timeline.session_id.as_str()));
        assert!(listed_ids.contains(&history_only.session_id.as_str()));

        let lines = spirit(&root, &workspace, &["session", "list"]);
        let lines = String::from_utf8_lossy(&lines.stdout).into_owned();
        assert!(lines.lines().any(|line| {
            line.starts_with(&with_timeline.session_id) && line.contains("  Fixture  ")
        }));

        let prefix = &history_only.session_id[..history_only.session_id.len() - 4];
        let exported = stdout_json(&spirit(
            &root,
            &workspace,
            &["session", "export", prefix, "--json"],
        ));
        assert_eq!(exported["session"]["id"], history_only.session_id.as_str());
        assert_eq!(
            exported["archive"]["llmHistory"].as_array().map(Vec::len),
            Some(2)
        );
        assert_eq!(
            exported["timeline"]["turns"].as_array().map(Vec::len),
            Some(1)
        );

        let missing = spirit(
            &root,
            &workspace,
            &[
                "session",
                "export",
                "00000000-0000-4000-8000-000000000000",
                "--json",
            ],
        );
        assert!(!missing.status.success());
        assert!(missing.stdout.is_empty());
        assert!(
            String::from_utf8_lossy(&missing.stderr)
                .contains("00000000-0000-4000-8000-000000000000")
        );

        // Interactive TuiShell mode switching via /mode picker and /agent|/plan|/ask|/debug.
        let type_and_submit = |shell: &mut TuiShell, text: &str| {
            for ch in text.chars() {
                shell.insert_char_at_cursor(ch);
            }
            shell.submit_input();
        };
        let mut shell = TuiShell::new_with_mode(true).expect("start inline TuiShell");
        assert_eq!(shell.input_mode(), MainInputMode::Agent);

        type_and_submit(&mut shell, "/mode");
        assert!(shell.is_mode_picker_active());
        shell.select_next_mode();
        shell.confirm_mode_picker();
        assert!(!shell.is_mode_picker_active());
        assert_eq!(shell.input_mode(), MainInputMode::Plan);

        type_and_submit(&mut shell, "/mode");
        assert!(shell.is_mode_picker_active());
        shell.select_next_mode();
        shell.cancel_mode_picker();
        assert!(!shell.is_mode_picker_active());
        assert_eq!(shell.input_mode(), MainInputMode::Plan);

        type_and_submit(&mut shell, "/mode debug");
        assert_eq!(shell.input_mode(), MainInputMode::Debug);

        type_and_submit(&mut shell, "/ask");
        assert_eq!(shell.input_mode(), MainInputMode::Ask);

        type_and_submit(&mut shell, "/agent");
        assert_eq!(shell.input_mode(), MainInputMode::Agent);

        type_and_submit(&mut shell, "/plan");
        assert_eq!(shell.input_mode(), MainInputMode::Plan);

        type_and_submit(&mut shell, "/mode invalid");
        assert_eq!(shell.input_mode(), MainInputMode::Plan);

        type_and_submit(&mut shell, "/plan extra");
        assert_eq!(shell.input_mode(), MainInputMode::Plan);

        for ch in "/pl".chars() {
            shell.insert_char_at_cursor(ch);
        }
        shell.refresh_suggestions();
        assert!(shell.is_input_suggestion_active());
        shell.apply_selected_suggestion();
        assert_eq!(shell.view_model().input, "/plan");
    }
}
