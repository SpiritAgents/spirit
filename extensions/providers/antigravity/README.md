# Antigravity

Use Gemini and other models with Google AI plans. Install [Antigravity CLI](https://antigravity.google/docs/cli/) on the machine running Spirit. Spirit checks PATH and the standard user installation directories.

Connect Antigravity in Settings. Spirit reuses the CLI's current sign-in. On an unsigned-in machine the CLI handles Google sign-in, with a code entry flow for remote clients. Disconnecting the provider leaves your CLI sign-in intact.

Choose a model and reasoning effort in the model picker. Use Spirit’s approval control to review operations. Spirit opens CLI sessions in the default mode and applies its rules to requests from the CLI and to tools served by Spirit. Operations already allowed by the CLI can run without sending a request.

Use a CLI version that supports appending system instructions over ACP. Spirit supplies the host identity, workspace context, and enabled instructions when starting or resuming a session. Antigravity keeps its own tools and context management.
