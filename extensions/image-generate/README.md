# Image Generation

Contributes the `imageGeneration` model capability, localized activity cards and `tools.image.generate`.
Use `tools.spirit.models` to find an exact model ID and inspect the available options.
The daemon validates the original call, resolves the selected provider and stores generated artifacts.

Provider extensions declare `"imageGeneration": {"extensionId": "built-in/image-generate", "options": []}` in their provider's
`modelCapabilities` map. Return `modelCapabilities.imageGeneration` from the provider instance
using `bindImageGeneration` from `@spiritagent/image-generate/provider`. Implement the network
request in the provider and save results with the instance's asset accessor.
