# SiliconFlow Provider

Built-in Spirit provider extension for SiliconFlow supporting International (`.com`) and China (`.cn`) endpoints, OpenAI Chat Completions and Anthropic Messages protocols, image and video generation, and 3-query merged model catalog discovery.

## Capabilities

- Chat streaming via OpenAI Chat Completions or Anthropic Messages (`chat`)
- Structured JSON Schema output (`jsonSchema`)
- Image generation via `/images/generations` (`imageGeneration`)
- Video generation via `/video/submit` and `/video/status` (`videoGeneration`)
- Merged chat, image, and video catalog discovery via `/models` (`catalog`)
