# Model-Visible Copy (System Message / Tool Description)

Follow these rules when authoring or modifying model-visible text (system messages, tool descriptions, and prompt sections) in `packages/agent-core`.

Tool definitions (name, description, and schema) and the system message share the same context. When a capability is already declared in the request's `tools` (or tool catalog / schema), do not re-list, paraphrase, or re-explain it in the system message.

**Principle**: the system message only carries host policies that **tool definitions cannot express**; capability usage goes into **tool descriptions** or **request-level `tools` injection**. Write short English sentences, delete when in doubt, and run an eval after larger changes.

Structured context sections use lowercase XML tags; they are **not** a second set of capability declarations outside the tool contract. Prefer plain copy or turn-scoped message metadata over adding new persistent system sections.

## When to Write System / When Not To

| Scenario                                                | Where it goes                        | Repeat in system?                         |
| ------------------------------------------------------- | ------------------------------------ | ----------------------------------------- |
| Tool name, parameters, and usage                        | The tool's own description / schema  | No (unless it is a transport-wide policy) |
| Provider-native or request-level built-in capabilities  | Request `tools` / request parameters | No                                        |
| Global safety or host-wide policy                       | System message (stated once)         | —                                         |
| Behavioral mode constraints (e.g. read-only / planning) | Mode section in system               | Yes, but **do not enumerate tools**       |
| Single-turn or user-triggered context                   | Turn-level message metadata          | No (keep out of persistent system)        |

## Bad / Good Examples

### 1. Mode constraints: listing tool capabilities in system

**Bad** — the model already sees available tools; repeating them in system distracts:

```text
Help read-only: explain, read and search the repo, and fetch web pages.
Do not edit files, run shell commands, or generate images.
You may use subagent; delegated agents stay read-only.
```

**Good** — constrain only the mode and its boundary:

```text
Help read-only. Only call tools that are available in this request.
If the user wants edits or execution, ask them to switch modes.
```

### 2. Request-level built-in tools: re-explaining them in system

**Bad** — a built-in search or execution capability is already injected in request `tools`, yet system adds a dedicated paragraph explaining when and how to invoke it.

**Good** — rely on the request `tools` declaration and the single host rule that only declared tools are available; do not append an extra system section for it.

### 3. Enumerating tool names or repeating schema tutorials in system

**Bad** — listing tool names (`You have read_file, write_file, grep, glob, shell…`) or retelling parameter formats already documented in the tool schema, or naming and banning undeclared tools.

**Good** — keep tool names, argument rules, and examples in each tool's description; if a transport-specific constraint cannot fit in the schema, state it in a single short line.

### 4. Repeating "do not use undeclared tools"

**Bad** — multiple tautological paragraphs across different prompt sections warning against inventing tools.

**Good** — state it **once** in the base host prompt.

### 5. Metadata catalogs written as user manuals

**Bad** — multiple paragraphs of activation instructions and usage tutorials inside a catalog section.

**Good** — keep the catalog to lightweight index metadata (such as id, name, path, and short description) so the model pulls details on demand.

## Self-Check List

1. Is this capability already visible in the request's `tools` or tool schema?
2. If visible, is the system message still paraphrasing it? → Delete the system section or move the guidance into the tool description.
3. Is it written only "just in case"? → Delete it.
4. Is it in English, and can it be shortened by half?
