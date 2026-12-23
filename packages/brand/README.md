# @spiritagent/brand

The **Spirit Mark** is the transparent, unpadded arrow in `assets/mark-black.svg` and
`assets/mark-white.svg`. Use it on an existing surface such as a menu bar.

The **Spirit Logo** adds optical padding on a square canvas. The outline is 32 units
wide at 1024. Use `assets/logo-light.svg` or `assets/logo-dark.svg` for self-contained
tiles and `SpiritLogo` for the same layout on an existing surface.

Edit the geometry in `src/mark.js` and run `pnpm --filter @spiritagent/brand generate`
to refresh the standalone artwork, favicons and built-in Spirit extension icon.

## App Icons

Open `assets/Spirit.icon` for Stable or `assets/dev/Spirit.icon` for Dev in Icon
Composer. Both documents use the same padded outline and glass lighting. The Dev
grid stops at the outer edge of the mark. Keep both documents named `Spirit.icon`
so Xcode emits the catalog name and fallback ICNS that both macOS bundles use. The iOS
app compiles the same documents and picks one per build configuration.

Export the Default and Dark macOS appearances at 1024 × 1024 from Icon Composer
as `app-icon-light.png` and `app-icon-dark.png` next to the corresponding document.
Windows and Linux windows follow the selected appearance. Their fixed launcher
icons use the dark export.

After exporting, run `pnpm --filter @spiritagent/brand generate` to update the 64 px
PNGs shared by the Web Host favicon and Windows title bar. Vite selects
`apps/web/public` or `apps/web/public-dev` by product quality. The Site and README
headers always use the Stable artwork.

## License

The MIT License covers the source code in this package. It does not cover the Spirit
artwork, including the SVG assets, mark path data and logos rendered from them.
