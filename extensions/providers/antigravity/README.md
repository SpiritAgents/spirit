# Antigravity

Use Gemini and other models with Google AI plans. If [Antigravity CLI](https://antigravity.google/docs/cli/) is missing on macOS, Linux, or Windows, choose Install during connection to run Google's installer for the current user on the machine running Spirit. The installer may update your shell configuration. You can also install the CLI yourself. Spirit checks PATH and the standard user installation directories. Spirit disables telemetry for ACP sessions and leaves terminal sandboxing to the CLI.

Connect Antigravity in Settings. Spirit reuses the CLI's current sign-in. On an unsigned-in machine the CLI handles Google sign-in, with a code entry flow for remote clients. Disconnecting the provider leaves the CLI and your sign-in intact.

Choose a model and reasoning effort in the model picker. Use Spirit’s approval control to review operations. Spirit opens CLI sessions in the default mode and applies its rules to requests from the CLI and to tools served by Spirit. Operations already allowed by the CLI can run without sending a request.

Use a CLI version that supports appending system instructions over ACP. Spirit supplies the host identity, Spirit thread ID, workspace context, and enabled instructions once per native session. When those instructions change, Spirit starts a fresh session with the conversation history. Spirit disables default CLI customizations, but the CLI may still read workspace files independently.

The CLI limits the text of a single request separately from the model context window. When switching agents or rebuilding a session, Spirit reserves space for the current request and fits the most recent complete history records in the remaining bytes. It marks omitted history when space permits. The stored Spirit thread stays intact. If the current request alone exceeds the limit, shorten it before sending.

Spirit can keep up to four idle workers per provider instance for five minutes. Each follow-up rebinds the thread’s MCP access. Native background tasks can stop on eviction, shutdown or a session change.

Supported question forms use Spirit’s question panel. Permission requests with several one-time options require a specific choice. Spirit never grants a persistent CLI permission through this flow.

Rewind can restore approved native file changes when Spirit verifies the original and resulting contents. Shell side effects, unreported changes and files outside the workspace are outside this guarantee.

Native tools use localized cards when the ACP input identifies the operation. Ambiguous calls keep their original title. Card labels never grant access or turn native subagents into Spirit threads. Calls through the Spirit MCP bridge appear once under the corresponding Spirit tool.

Workspace file links such as `[tools.ts](file:///workspace/src/tools.ts#L10-L20)` open in the file panel. Line references select the source range, including for Markdown files.

## License

The [MIT License](LICENSE) covers the extension code. It excludes the Google Antigravity
icons in `icon.svg` and `provider-icon.svg`.

**Spirit** developed this extension independently. It uses the full-color, one-color, and
white icons from [Google Antigravity Press](https://antigravity.google/press/) solely to
identify compatibility with the Antigravity CLI. Google does not sponsor or endorse this extension.

Google, Google AI, Gemini, Google Antigravity, and the Google Antigravity logo are trademarks
of Google LLC.
