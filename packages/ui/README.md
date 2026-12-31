# @spiritagent/ui

Shared React primitives for Spirit desktop and the marketing site. Apps supply theme tokens; this package supplies controls, overlays, and motion.

## Requirements

- Node.js 26.13.0
- React and React DOM 19+
- Matching versions of `@ui-sdk/core` and `@ui-sdk/react` from the peer dependencies
- Tailwind CSS v4 (scan `src` with `@source` and import `theme.css`)

Import `@ui-sdk/core/layer.css` first in each host stylesheet so that the
host's utilities take precedence over the primitives' layout defaults. This
also applies to independent extension pages.

## Lists and Pickers

Use [SelectField](src/virtual-select.tsx) for a data-backed form field or
`VirtualSelect` for a custom trigger, searchable options and grouped rows.
Give each option a stable value and a text label. The SDK navigates the
full data set while [useVirtualList](src/hooks/use-virtual-list.ts) keeps
the visible rows and the active option mounted. Keep the item array stable
until the results change.

For a picker with prefiltered results, pass the same items to
`Command` and [useVirtualCommandList](src/hooks/use-virtual-list.ts). Connect
the returned `controller` and `onValueChange` to `Command` so async results,
keyboard navigation and the visible rows stay in sync.

## Native Interaction Policy

Workbench and Native extension pages import `@spiritagent/ui/native-interactions.css`
alongside their own Tailwind stylesheet. This keeps chrome unselectable by default
and keeps clickable controls on the native default arrow cursor instead of utility
or browser hand-pointer defaults. Disabled controls retain their default cursor;
drag and resize cursors remain independent.

Editable fields, Markdown, and diff code remain selectable. Other copyable content
opts in with `data-spirit-selectable="text"`. Do not mark entire pages or UI panels
selectable. The extension page bridge already synchronizes Host document classes;
extensions must compile these shared rules into their own packaged CSS.

## Model Picker

Hosts supply `ModelPickerLabelsProvider` and `ModelPickerRuntimeProvider` around their pickers. The shared tooltip host may sit above these providers; [`ModelPickerMenu`](src/model-picker/model-picker-menu.tsx) carries each picker's current labels and runtime into its registered inspector content so hover details retain the same context as the menu.

## Markdown and Diff Rendering

The `@spiritagent/ui/rendering` entry point supplies native Markdown, Mermaid,
highlighted unified diffs, and text-selection actions. Import
`@spiritagent/ui/rendering/styles.css` alongside the host's Tailwind stylesheet.
These components use the same rendering implementation in the workbench and
extension pages; they do not import workbench state, navigation controllers, or
filesystem services.

Pass the resolved theme to `SpiritStreamdownMarkdown`, provide link handling
through `WorkspaceMarkdownLinkProvider`, and supply host readers explicitly for
local image and video previews. Relative paths resolve against the document or
workspace directory; media paths need not be inside the workspace. Only URLs
returned by those readers are used for playback. Localization comes from the
caller's React i18next provider. Rendering-specific dependencies are optional
peers for consumers that only use the basic controls.

## License

MIT — see [LICENSE](LICENSE) and the [Spirit repository](https://github.com/SpiritAgents/spirit).
