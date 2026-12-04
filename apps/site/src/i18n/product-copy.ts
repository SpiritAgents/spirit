import { product } from "@spiritagent/product";
import { interpolateWithCjkSpacing } from "@spiritagent/ui/cjk";

const PRODUCT_PLACEHOLDER_PATTERN = /\{\{product\.([^}]+)\}\}/gu;

export function interpolateProductCopy(template: string): string {
  return interpolateWithCjkSpacing(
    template,
    (field) => {
      if (!Object.hasOwn(product, field)) {
        throw new Error(`Unknown product copy field: ${field}`);
      }
      return product[field as keyof typeof product];
    },
    PRODUCT_PLACEHOLDER_PATTERN,
  );
}

export function hydrateProductCopy(value: unknown): unknown {
  if (typeof value === "string") return interpolateProductCopy(value);
  if (Array.isArray(value)) return value.map(hydrateProductCopy);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, hydrateProductCopy(item)]),
    );
  }
  return value;
}
