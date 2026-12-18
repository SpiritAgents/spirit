## Repository & Workspace

- Host: GitHub (`github.com`)
- Slug: `SpiritAgents/spirit`
- URL: https://github.com/SpiritAgents/spirit
- npm scope: `@spiritagent`

Use this exact `owner/name` for `gh`, GitHub search, clone URLs, and issue/PR links; do not invent nearby slugs.

Use `@spiritagent` for `pnpm --filter`, `pnpm --filter ... exec`, and any package reference; do not invent nearby scopes. Before filtering or executing against a package, read its `name` field from that package's `package.json` instead of guessing.

Run repo-local tools (`tsx`, `tsc`, `oxfmt`, `oxlint`, etc.) via `pnpm exec`, never `npx` — `npx` may hit the network; `pnpm exec` resolves from workspace `node_modules/.bin`.

## Specs

- Capability and host boundaries (`agent-core` model semantics, `@spiritagent/provider` contracts and `@spiritagent/provider-host` registry, focused TypeScript domain packages, single-daemon extension/provider hosting, Desktop/Web Host UI parity, browser-safe entry points, and the zero-SDK / no-extension-or-provider-identity branching rules): [`specs/host-boundaries.md`](specs/host-boundaries.md)
- Model-visible copy: [`specs/model-visible-copy.md`](specs/model-visible-copy.md)

## Git Workflow

### Branch Names

- When the change is scoped to a **single** app or package, the branch name **must** be `{type}/{scope}/{description}` (three slash-separated segments).
- Do **not** write `{type}/{scope}-{description}` (hyphen joining scope and description).
- `type`: Conventional Commits type (`feat`, `fix`, `refactor`, `style`, `chore`, `ci`, …).
- `scope`: the app or package (`desktop`, `cli`, `site`, `agent-core`, …), matching commit `scope`.
- `description`: short kebab-case summary.

✅ `fix/desktop/align-message-bubble-chips`

❌ `fix/desktop-align-message-bubble-chips`

Cross-cutting changes that touch multiple apps or packages omit the scope segment: `{type}/{description}`.

### Commit Messages

- Conventional Commits: `type` and optional `scope` are in English; **subject and body must be in English** (except code identifiers, paths, API names, etc.).
- `subject`: one-line summary in English, no trailing period.
- `body`: optional; describe **the content and impact of this change** (user-visible behavior, external semantics, compatibility, etc.) in English.
- **`body` format**: pick the format that fits the change. Both `-` bullet points (one item per line, no trailing period per item) and continuous prose paragraphs are acceptable — bullets suit summary-style lists of what changed; when a difficult fix needs its rationale explained, write a prose paragraph instead.
- `scope`: English, optional; represents a module, package, or subsystem, e.g. `cli`, `agent-core`, `desktop`, `tui`, `site`. Omit the parenthesis segment if no suitable scope.
- Multiple scopes: only use when the change cannot be split into multiple commits. Separate multiple scopes with a comma followed by a space, e.g. `(desktop, agent-core)`.
- Do not use multiple scopes to summarize "changed a lot of files" or as a substitute for splitting commits; multiple scopes are allowed only when multiple independent modules are genuinely modified and cannot be separated.
- If there are too many scopes, either reduce to the single most relevant scope or remove all scopes; do not stack a long list of scopes.

Example (`body`, bullet points):

```
feat(desktop): pin sidebar toggle button to the right of traffic lights

- Fixed-position the sidebar toggle button to the right edge of hiddenInset traffic lights in non-fullscreen mode
- Fall back to inline top-bar layout in fullscreen mode, reusing spirit-desktop-darwin-fullscreen styles
```

Example (`body`, prose — for fixes where the rationale needs a paragraph):

```
fix(desktop): recognize image and file clipboards as pasteable in the Edit menu

The contextual Edit menu gated Paste on clipboard.readText(), which is empty
for image-only and Finder file clipboards, so Paste stayed disabled and Cmd+V
never reached the composer. The probe now reads clipboard.availableFormats(),
and composer paste dispatches through Chromium's native paste so the existing
paste-event pipeline (image attachments, rich segments) runs unchanged.
```

### Pull Requests That Close Issues

- Apply this only when the PR is intended to close an Issue. Do not add a closer on unrelated PRs.
- After the description body (Summary, Test plan, and any other sections), end the PR description with a standalone last line: `Closed #N` or `Fixed #N`, where `N` is the Issue number. Leave a blank line above it.
- Do not embed the closing keyword in the title, Summary, or Test plan.

## Engineering Standards

- This project is in very early development, but **early stage does not mean MVP or lowered quality** — hold architecture, naming, edge cases, and tests to production coding-agent standards. If a change alters user configuration structure, persistence format, extension APIs, or runtime behavior, avoid stacking compatibility fallbacks or leaving legacy naming/organization behind: rename and restructure outdated identifiers (config fields, APIs, constants, functions, components, i18n keys, etc.) cleanly instead of accumulating slop, and clearly communicate breaking impacts and rationale. Note that "early stage" only means fewer compatibility fallbacks are needed; **it does not mean avoiding significant changes** — restructure directly when necessary, rather than bypassing necessary refactoring for the sake of stability.
- Unless explicitly required by the test target, avoid adding third-party products, services, models, or brand strings in unit tests, snapshots, fixtures, example inputs, etc.; prefer in-project semantics or neutral descriptions.
- When referencing existing implementations, prefer linking to source paths instead of repeating long explanations here.

### Tests and Comments

- Verify each change. Add or update a test only when it protects meaningful behavior, a non-trivial invariant, or a realistic failure mode that existing tests miss.
- When removing a feature, limit, field, or implementation detail, delete obsolete tests. Do not replace them with assertions that the old behavior or identifier is absent. Use neutral invalid inputs for generic validation.
- Avoid testing source text, CSS classes, static copy, trivial wrappers, or implementation details unless they are the contract under test.
- Explain current constraints, non-obvious behavior, and the reasons behind decisions in comments. Leave change history to Git.

## UI & Copy

### Icons

- Call sites rendering an icon component from `@spiritagent/icons` or `lucide-react` must pass `strokeWidth={1.75}` explicitly (JSX or `createElement` alike).
- An icon that needs a different weight must declare that value explicitly at the call site, which marks it as intentional; never rely on the library default (2).
- Do not override icon stroke width via CSS — a CSS rule beats the `stroke-width` presentation attribute and would clobber intentional per-call-site values.

### Copy & Typography

- User-visible UI copy uses Title Case for short label-style text (labels, buttons, dialog titles, settings entries, menu items, etc.): capitalize the first and last word and all major words; short words (≤3 letters) are capitalized when they are content words (verbs, nouns, adverbs — e.g. `Log In`, `Sign Out`) and kept lowercase when they are function words (such as `at` / `in` / `for` / `of` / `to` / `on`) in the middle.
- Full sentences (confirmation prompts, descriptions, toast/notification messages, etc.) use Sentence case: capitalize only the first word and proper nouns.
- Brand names and proper nouns keep their canonical casing (e.g. `GitHub`, `macOS`, `GLM Coding Plan`) under both rules above.
- User-visible UI copy and natural-language comments use the Unicode ellipsis … (U+2026), not three ASCII periods; this does not apply to language syntax, path or API placeholders, or machine-readable truncation markers.
- Input placeholder copy does not end with an ellipsis: a placeholder marks a field awaiting user input, not an in-progress state, so a trailing … reads as if the UI is still loading. Loading or other ongoing-state hints may keep the trailing ellipsis.

## Agent / Model Conventions

- Model-visible text should default to English, including but not limited to system messages, tool definition summaries, tool descriptions, and evaluation copy; unless a mechanism explicitly requires another language, avoid mixing Chinese and English to minimize output quality fluctuations.
- **Model-visible copy details** (when to write system prompts, when to use only tool definitions / API `tools`, bad/good examples): see [`specs/model-visible-copy.md`](specs/model-visible-copy.md).
- When modifying model-visible behavior in `packages/agent-core`, such as large additions/deletions/changes to system messages, adding a new tool, or significant adjustments to tool summaries or descriptions, run an eval after implementation to observe the actual effect before deciding whether further tuning is needed.
- Only run additional evals for large changes; small wording fixes, spelling fixes, non-model-visible refactoring, or pure host implementation adjustments usually do not require extra evals.
- Do not over-design System Prompts, Tool Descriptions, or similar text; avoid verbosity. **Especially do not repeat capabilities already declared in the request `tools` field inside the system prompt** (it distracts and wastes context). Short, focused content that helps the model understand usually works better.

## Context Pre-loading (Push) vs On-Demand Pulling (Pull)

When the host injects facts into the model context (cwd, git status, open files, directory tree, etc.), default to **pushing less**; longer context dilutes effective attention, and irrelevant tokens are not "harmless to leave there". The goal is to place the **smallest set with the highest signal density** where the model will actually read it.

### When to Push (Pre-load)

Must satisfy all of the following:

- **High signal**: used by most tasks
- **Low token cost**: usually a few to a few dozen tokens
- **Pull is not worthwhile**: the model usually will not ask for it, or a single tool round-trip costs far more than the fact itself

### When to Pull (On Demand)

- Large, task-variable, and unused in most turns
- Can be indexed by lightweight identifiers (paths, queries, URLs); the path/name itself is a relevance signal
- Content changes: pulling gets the latest; **a stale pre-loaded snapshot is worse than not pre-loading**

### Common Items in This Repo

- ✅ push: git branch, dirty state, project type, test commands (written to system by `buildBasicInfoSystemMessage`, wrapped in `<basic_info>` block)
- ✅ push (only when the user explicitly references a Skill this turn): full Skill text written to the `<active_skill>` meta of that user message, not into system
- ❌ push: full directory tree; pull on demand with `glob` / `grep`
- Open files: push only a **reference** (path + cursor/selection), not the full text; `read_file` when relevant

### Validation and Evolution

- The right balance moves with model capability, latency budget, and whether content is static or dynamic; **do not decide intuitively** whether a piece of context should be pushed.
- After changing model-visible context, run `pnpm run eval` on baseline and candidate revisions and compare them with `pnpm run eval:diff` to verify whether it translates into accuracy.
- Make "what to push" a tunable, measurable knob rather than a hardcoded fallback.
