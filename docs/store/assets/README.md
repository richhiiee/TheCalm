# CalmSkip store artwork

The four 1280×800 PNGs show the CalmSkip 0.2.1 popup with synthetic media. The AirPlay and Discord panels show setup with sharing off. There is no show footage or poster art. Use `icon-128.png` as the store icon and `icon-1024.png` for the Discord app icon and the `calmskip` Rich Presence asset.

`icon-source.png` is the original generated artwork. `icon-512.png` remains a general-purpose export. The four runtime PNG sizes are in `extension/icons/` and are included in the extension ZIP.

Regenerate the icon exports and screenshots from this checkout with Node.js, the locked development dependencies, and Chromium:

```sh
node scripts/export-icons.js
node scripts/store-screenshots.js
```

Set `CHROMIUM_PATH` if Chromium is not installed at `/usr/bin/chromium`. These are development tools; the installed extension has no build or browser-tool dependency.
