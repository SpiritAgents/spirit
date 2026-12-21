# @spiritagent/brand

The **Spirit Mark** is the transparent, unpadded arrow in `assets/mark-black.svg` and
`assets/mark-white.svg`. Use it on an existing surface such as the README or a menu bar.

The **Spirit Logo** adds optical padding on a square canvas. The outline is 32 units
wide at 1024. Use `assets/logo-light.svg` or `assets/logo-dark.svg` for self-contained
tiles and `SpiritLogo` for the same layout on an existing surface. Small raster icons
and favicons keep a minimum one-pixel stroke.

Edit the geometry in `src/mark.js` and run `pnpm --filter @spiritagent/brand generate`
to refresh the standalone artwork, favicons and built-in Spirit extension icon.

## Apple App Icon

Open `assets/Spirit.icon` in Icon Composer. This shared square document keeps the
same padded outline for macOS and iOS. Let the system render the glass and the
appearance-specific lighting. Desktop compiles both the named asset catalog and
the fallback ICNS with Xcode 26 or later.

## License

The MIT License covers the source code in this package. It does not cover the Spirit
artwork, including the SVG assets, mark path data and logos rendered from them.
