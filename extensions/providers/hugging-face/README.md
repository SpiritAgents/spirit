# Hugging Face Provider

Built-in Spirit provider extension for Hugging Face Inference Providers using `@ai-sdk/huggingface`, `@huggingface/inference` for image and video generation, and router/Hub model catalog discovery.

## Capabilities

- Chat streaming via Hugging Face Router Responses API (`chat`)
- Structured JSON Schema output (`jsonSchema`)
- Image generation via `@huggingface/inference` (`imageGeneration`)
- Video generation via `@huggingface/inference` (`videoGeneration`)
- Model catalog discovery via `/models` with 15-minute TTL (`catalog`)
