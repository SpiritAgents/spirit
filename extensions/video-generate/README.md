# Video Generation

Contributes the `videoGeneration` model capability, localized activity cards and `tools.video.generate`.
Use `tools.spirit.models` to find an exact model ID and inspect the available options.
The daemon validates the original call, resolves the selected provider and stores generated artifacts.

Provider extensions declare `"videoGeneration": {"extensionId": "built-in/video-generate", "options": []}` in their provider's
`modelCapabilities` map. Return `modelCapabilities.videoGeneration` from the provider instance
using `bindVideoGeneration` from `@spiritagent/video-generate/provider`. Implement the network
request in the provider and save results with the instance's asset accessor.
