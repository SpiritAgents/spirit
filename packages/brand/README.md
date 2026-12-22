# @spiritagent/brand

The **Spirit Mark** is the transparent, unpadded arrow in `assets/mark-black.svg` and
`assets/mark-white.svg`. Use it on an existing surface such as a menu bar.

The **Spirit Logo** adds optical padding on a square canvas. The outline is 32 units
wide at 1024. Use `assets/logo-light.svg` or `assets/logo-dark.svg` for self-contained
tiles and `SpiritLogo` for the same layout on an existing surface.

Edit the geometry in `src/mark.js` and run `pnpm --filter @spiritagent/brand generate`
to refresh the standalone artwork, favicons and built-in Spirit extension icon.

## App Icons

Open `assets/Spirit.icon` in Icon Composer. This shared square document keeps the
same padded outline for macOS and iOS. Let the system render the glass and the
appearance-specific lighting. Desktop compiles both the named asset catalog and
the fallback ICNS with Xcode 26 or later.

Export the Default and Dark macOS appearances at 1024 × 1024 from Icon Composer
as `assets/app-icon-light.png` and `assets/app-icon-dark.png`. These exports supply the
README headers and Windows and Linux window icons. The fixed Windows and Linux
launcher icons use the dark export.

After exporting, run `pnpm --filter @spiritagent/brand generate` to update the small
PNGs shared by the Site and Web Host favicons and the Windows title bar.

## License

The MIT License covers the source code in this package. It does not cover the Spirit
artwork, including the SVG assets, mark path data and logos rendered from them.
