import logoDarkUrl from "@spiritagent/brand/assets/logo-dark.svg?url";
import logoLightUrl from "@spiritagent/brand/assets/logo-light.svg?url";

export function spiritAgentBrandIconSrc(dark: boolean): string {
  return dark ? logoDarkUrl : logoLightUrl;
}
