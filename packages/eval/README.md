# Prompt cache eval

Run the provider extension against a synthetic Spirit prefix. The default run is offline and uses fixture counts. Add `--live` to send four billable model requests through the selected adapter.

```sh
pnpm run eval -- cache --model chatgpt:gpt-6.3-astra@high
pnpm run eval -- cache --model chatgpt:gpt-6.3-astra@high --live
```

The ChatGPT adapter uses one managed Spirit login, with optional `--instance <id>` for a named instance. It can refresh that login under the existing credential lock. It disables interactive macOS Keychain prompts. If access requires the signed Spirit runtime, build with the offline command first, then use the trusted development executable in Node mode.

```sh
ELECTRON_RUN_AS_NODE=1 apps/desktop/.dev-electron/Spirit.app/Contents/MacOS/Electron packages/eval/dist/cli.js cache --model chatgpt:gpt-6.3-astra@high --live
```

Each run generates a new session and sends a first request, an exact repeat, an appended turn and a Composer Prediction. The transcript uses fixed assistant turns to keep comparisons deterministic. It uses Spirit's host prompt, built-in tool schemas and prediction sampler without reading session history or running a tool executor. Agent requests include provider search when available. Predictions require disabled tool selection.

Each JSON line reports token counts and a fractional hit rate (cache reads divided by total input). Missing counts are null. A reported zero write count does not establish whether a service populated its cache. Compare the warm steps separately from the first request, which can already share a cached prefix. Wire observations compare serialized tool definitions with the first request and the completed response key with the sent session key. No result files are written.

## Adding an adapter

Implement `createCacheEvalTarget({ instanceId, effort, live, transport })` in `extensions/providers/<provider>/scripts/eval-cache.mjs`. Return the `CacheEvalTarget` from [cache.ts](src/cache.ts). Keep protocol details and credential selection in the extension. Use the provided transport only in live mode and restrict it to the provider's endpoints. Offline fixtures must avoid credential access and network traffic. Compare sensitive fields in memory and expose only boolean observations. The adapter must reject any prediction that could execute hosted tools.
