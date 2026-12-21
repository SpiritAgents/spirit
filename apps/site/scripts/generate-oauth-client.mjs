/**
 * Publishes Spirit's OAuth Client ID Metadata Document (CIMD) and the logo it references:
 * - public/oauth/client-metadata.json — checked in for review; its URL is Spirit's OAuth client_id
 * - public/oauth/logo.png (512) — not checked in; rendered from logo-dark.svg like the desktop packaging icon
 *
 * The client_id URL is a permanent identity: authorization servers treat a changed URL as a new client,
 * so every grant would need fresh user consent. Contents are pinned to the stable product and never
 * derive from deployment or request input (preview origins must not leak into the document).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { readProduct } from "../../../packages/product/scripts/generate.mjs";
import { writeFileIfChanged } from "./write-if-changed.mjs";

export const OAUTH_CLIENT_METADATA_PATH = "/oauth/client-metadata.json";
export const OAUTH_LOGO_PATH = "/oauth/logo.png";
const LOGO_SIZE = 512;

const publicDir = new URL("../public/", import.meta.url);

export function renderOAuthClientMetadata(product) {
  const origin = product.websiteOrigin;
  const metadata = {
    client_id: `${origin}${OAUTH_CLIENT_METADATA_PATH}`,
    client_name: product.name,
    client_uri: origin,
    logo_uri: `${origin}${OAUTH_LOGO_PATH}`,
    application_type: "native",
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    redirect_uris: ["http://127.0.0.1/callback"],
    token_endpoint_auth_method: "none",
    token_endpoint_auth_methods_supported: ["none"],
  };
  return `${JSON.stringify(metadata, null, 2)}\n`;
}

async function renderLogoPng() {
  const { default: sharp } = await import("sharp");
  const source = readFileSync(
    new URL("../../../packages/brand/assets/logo-dark.svg", import.meta.url),
    "utf8",
  );
  return sharp(Buffer.from(source)).resize(LOGO_SIZE).png().toBuffer();
}

export async function generateOAuthClient() {
  const [product, logoPng] = await Promise.all([readProduct("stable"), renderLogoPng()]);
  const metadataChanged = writeFileIfChanged(
    fileURLToPath(new URL(`.${OAUTH_CLIENT_METADATA_PATH}`, publicDir)),
    renderOAuthClientMetadata(product),
    "utf8",
  );
  const logoChanged = writeFileIfChanged(
    fileURLToPath(new URL(`.${OAUTH_LOGO_PATH}`, publicDir)),
    logoPng,
  );
  if (metadataChanged || logoChanged) {
    console.log(
      `Generated public${OAUTH_CLIENT_METADATA_PATH} and public${OAUTH_LOGO_PATH} (${LOGO_SIZE}x${LOGO_SIZE})`,
    );
  } else {
    console.log(`OAuth client metadata and logo up to date`);
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  await generateOAuthClient();
}
