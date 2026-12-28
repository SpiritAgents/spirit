# Custom Provider

Built-in Spirit provider extension for connecting any OpenAI Chat Completions, OpenAI Responses, or Anthropic Messages endpoint with optional API key authentication and custom HTTP headers.

## Capabilities

- Chat streaming (`chat`)
- Structured JSON Schema output (`jsonSchema`)
- Direct image and video output through enabled capability extensions. The endpoint must support OpenAI-compatible image generation (`POST /images/generations`) or video jobs (`POST /videos`, `GET /videos/{id}`, `GET /videos/{id}/content`) at the configured base URL. Both accept text prompts without reference files and use optional bearer authentication and custom headers. The protocol selector applies only to language models.
- Manual model registration with automatic capability hints from Spirit model knowledge
- Each model starts with the connection protocol and can use a different protocol for both chat and structured output.
- Leave the effort list empty to hide the selector and omit effort from requests. Chat Completions and Responses control thinking through effort. Messages supports Low through Max and an independent Thinking checkbox that enables a switch in the model picker.
- Best-effort model suggestions from a single OpenAI-compatible `GET /models` on connect. An unavailable or invalid listing leaves manual entry available. Only confirmed models are added, with listing metadata limited to object type, creation time, and owner.
