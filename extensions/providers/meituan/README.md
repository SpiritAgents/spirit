# Meituan Provider

Built-in Spirit provider extension for Meituan LongCat APIs using OpenAI Chat Completions, `thinking` toggle encoding, and per-model catalog metadata enrichment.

## Capabilities

- Chat streaming via OpenAI Chat Completions (`chat`)
- Structured JSON Schema output (`jsonSchema`)
- Thinking switch wire encoding (`{ thinking: { type: "enabled" | "disabled" } }`)
- Model catalog discovery via `/models` and `/models/{id}` (`catalog`)
