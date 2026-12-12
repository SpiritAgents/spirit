# Hugging Face Provider

Built-in Spirit provider extension for Hugging Face Inference Providers using `@ai-sdk/huggingface`, `@huggingface/inference` for image and video generation, and router/Hub model catalog discovery.

## Capabilities

- Chat streaming via Hugging Face Router Responses API (`chat`)
- Structured JSON Schema output (`jsonSchema`)
- Image generation via `@huggingface/inference` (`imageGeneration`)
- Video generation via `@huggingface/inference` (`videoGeneration`)
- Model catalog discovery via `/models` (`catalog`, host-managed TTL defaulting to 24h)

## License

MIT — see [LICENSE](LICENSE). The Hugging Face logo identifies the integration and is used
unmodified from Hugging Face's official brand assets at https://huggingface.co/brand;
**Spirit** is the extension author, not the owner of Hugging Face.

Hugging Face, the Hugging Face logo, and related marks are trademarks or registered trademarks
of Hugging Face, Inc. or its affiliates.
