# OpenRouter Provider

Built-in Spirit provider extension for OpenRouter supporting OpenAI Chat Completions, OpenAI Responses, and Anthropic Messages protocols, unified Anthropic reasoning middleware, image and video generation, and live model catalog discovery.

## Capabilities

- Chat streaming via OpenAI Chat Completions, OpenAI Responses, or Anthropic Messages (`chat`)
- Structured JSON Schema output (`jsonSchema`)
- Image generation via `/chat/completions` (`imageGeneration`), including reference images on models with image input
- Video generation via `/videos` (`videoGeneration`)
- Model catalog discovery via `/models` (`catalog`)

The selected protocol applies to language requests. Media requests use the endpoint for the requested capability. Models that support both text and image output can be used for chat or selected explicitly by the image generation tool.
