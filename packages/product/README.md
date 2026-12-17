# Product

`product.json` at the repository root is the only editable source of product
identity. Build scripts validate it using this package's schema and generate
static JavaScript, TypeScript declarations, and Rust code from the same result.
The runtime export has no dependencies, filesystem access, or environment lookup.

`SPIRIT_PRODUCT_QUALITY=stable|dev` selects the build; the default is `stable`.
Development entry points default to `dev` but honor an explicitly set
`SPIRIT_PRODUCT_QUALITY`. Invalid values are rejected. The release workflow
explicitly selects `stable`; release version channels do not select product
quality. Changing an environment variable after a build does not change its
product.

```sh
pnpm exec turbo run build --filter=@spiritagent/product
SPIRIT_PRODUCT_QUALITY=dev pnpm exec turbo run build --filter=@spiritagent/server
SPIRIT_PRODUCT_QUALITY=stable pnpm dev:desktop
```

VS Code's `Dev Desktop`, `Dev Site`, and `Dev CLI` tasks prompt for product
quality, defaulting to Dev. `Build` defaults to Stable. `Run Built Desktop`
starts existing outputs without rebuilding or changing their quality.
Stable quality in a development loop still enables development tooling and
uses the regular `~/.spirit` data; it is not a release build. Dev uses
`~/.spirit-dev`. Both qualities share build output directories, so stop running
development tasks before switching quality in the same checkout.

Cargo invokes the same generator during a native build. For cross containers
without Node, generate first on the build host and pass
`SPIRIT_PRODUCT_ARTIFACT_DIR` pointing to that output (and
`SPIRIT_CLI_I18N_ARTIFACT_DIR` pointing to `packages/i18n/dist/rust-locales`
for pre-generated CLI locales). Cargo verifies the quality, source-input
fingerprint, and artifact hashes before including them. Relative artifact
directories resolve from the repository root. `Cross.toml` forwards the product
and CLI i18n environment variables into cross containers. Desktop release jobs
use native Linux ARM runners for their C++ native modules.

Consumers import `product` and `PRODUCT_BUILD_ID` from `@spiritagent/product`.
Hosts own path resolution; this package only supplies directory names.
Generated files under `dist/` are not editable sources.

Daemon health includes the baked build identity. Clients reject missing or
different identities before using daemon capabilities; discovery does not
silently spawn a replacement after a product mismatch.

Desktop packaging loads `apps/desktop/electron-builder.config.mjs` over its
platform-only YAML settings. Both the packaged app and the development app
bundle declare the baked URL scheme. CLI packaging deploys the complete Workbench
production dependency graph, including the shared server and Web static application,
rather than copying selected workspace packages.
For offline packaging, pass `--node-runtime-dir <distribution>` and
`--node-version <version>` to `scripts/release/bundle-cli.mjs`, together with
`--offline`. `--binary` and `--output-dir` select controlled local inputs and
outputs. `--ignore-scripts` is available when the target's native binaries
already ship prebuilt; it must not replace building missing native modules.
Publishing jobs consume the validated product artifact without installing
dependencies in the credential-bearing publishing job.

Site documentation and bundled resources keep a single source at their original
`.mdx`, `.md`, or `.json` path. `pnpm product:content` renders Site content into
`apps/site/.generated/product/docs` and bundled resources into
`packages/extensions/dist/resources/built-in`. These outputs are ignored by
Git; Site compilation and host packaging consume only the rendered resources.
The Site development command watches the documentation sources and regenerates
changed content.

Documents read directly on GitHub (READMEs, contribution, privacy, and security
guidance) are maintained directly as Markdown, without duplicate templates.
They intentionally retain literal product names and links and are not rewritten
when product identity changes. `pnpm product:content:check` checks only generated
Site and bundled resources. Neither command reads or validates the separately
generated Site installers.

Templates use explicit `{{product.name}}`, `{{product.websiteOrigin}}`, and
other field references. `product.stable` and `product.dev` references describe
both builds in the same document. Optional `html`, `mdx`, `json`, and `host`
filters adapt values to their output context. Quote frontmatter placeholders
as YAML strings; the generator resolves their values structurally before MDX
compilation, so rendered pages and processed Markdown receive the same text.
Generation does not add banners or reformat unrelated content.

## Verification and Scope

Build the server dependencies and Desktop TypeScript first. Run
`pnpm product:verify` to check the schema, generated TypeScript and Rust values,
templates, release artifacts, and host integration. The runner creates a
temporary home, uses offline package managers, and starts loopback daemons.

The integration suite runs real consumers with the repository manifest and
a second manifest that changes the origins, directory names, and protocols.
Stable and development builds share a workspace but use separate data roots.
They must agree on the workspace rules, skills, tasks, hooks, and MCP servers
while keeping trust decisions, configuration, and stored chats independent.
The tests write the same session ID in both builds, read back the transcripts,
timelines, and todos, and reject clients with the other build's token or
identity. They also check extension settings, marketplace data, automations,
and dreams.

Electron derives its private directory from the product name. Provider keyring
accounts use the instance ID and credential slot, so both builds can share them.
The application does not discover or migrate data from other roots automatically.
