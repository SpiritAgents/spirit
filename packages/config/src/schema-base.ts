export const SPIRIT_CONFIG_SCHEMA_VERSION = 1 as const;

export class SpiritConfigSchemaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SpiritConfigSchemaError";
  }
}

export interface ModelRef {
  providerId: string;
  name: string;
}

export interface ProviderKeyringReference {
  service: string;
  account: string;
}
