import { product } from "@spiritagent/product";

export const MANAGED_GENERATED_ASSET_PROTOCOL_PREFIX = `${product.urlProtocol}://generated/`;

export function isManagedGeneratedImageRef(value: string): boolean {
  return value.trim().toLowerCase().startsWith(`${MANAGED_GENERATED_ASSET_PROTOCOL_PREFIX}image/`);
}

export function isManagedGeneratedVideoRef(value: string): boolean {
  return value.trim().toLowerCase().startsWith(`${MANAGED_GENERATED_ASSET_PROTOCOL_PREFIX}video/`);
}
