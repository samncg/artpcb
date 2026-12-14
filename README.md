# ArtPCB

Turn any image into a printed circuit board you can order. ArtPCB splits the picture into soldermask, copper and silkscreen, renders the finished board in 3D, and exports the Gerber and drill files a board house needs.

Live at [ncgg.dev/artpcb](https://ncgg.dev/artpcb/). Everything runs in your browser; images never leave your device.

## Art styles

- **Tonal:** the image is split into two to five brightness bands, and each band gets a physical finish (bare FR-4, soldermask, soldermask over copper, exposed copper, silkscreen). Drag the band markers on the histogram or let it balance them to the image.
- **Halftone:** dots sized by brightness, in any finish over any background.
- **Lines:** parallel, wave, spiral or ring lines whose width follows the image.
- **Circuit:** parallel traces that follow the shapes in the picture with 45° bends. Every trace end joins another trace or finishes on a via or pad.

Plus image controls (drag-to-crop, zoom and position, rotate, mirror, tone channel, local contrast, brightness and contrast), board outlines (rectangle, rounded, pill, circle, oval, polygon, star, heart, shield, tag, or cut out around the subject) at any size and aspect ratio, areas with no metal for an NFC tag or antenna, mounting holes, a keyring hole on a tab or inside the board, plated with a metal ring, soldermask colours, ENIG, HASL or bare copper, full-colour silkscreen from the image, exposed-metal outlines along the art, board edge and holes, and a text label or frame.

## Preview

- A 3D render with physically based materials: glossy or matte soldermask over copper, metal finishes, FR-4 edges and plated holes, with adjustable lighting, camera presets and a turntable.
- A layers view of each side, with a cross-section legend to show or hide each layer.
- Manufacturing checks against typical minimums: track width, spacing, silkscreen width, drill size and annular ring.

## Export

- **Gerber and drill files:** a .zip in RS-274X X2 and Excellon, named the way KiCad names them, with a README for the fab. When the silkscreen follows the image, a 600 dpi colour PNG is included for fabs that print colour silkscreen.
- **Render image:** a PNG of the current 3D view.
- **Layer artwork:** an SVG for each layer, plus a colour preview.
- **Settings:** save and load your settings as .json.

## Run locally

```sh
npm install
npm run dev
```

`npm test` runs the engine on sample images and checks the geometry (trace spacing, via clearance, no loose trace ends) and writes Gerbers to `test-output/`. `npm run build` writes a static site to `dist/`; it uses relative paths, so it can be served from any folder.

## Built with

Vanilla JavaScript and [Vite](https://vite.dev), [three.js](https://threejs.org) for the 3D preview, and [JSZip](https://stuk.github.io/jszip/) for the exports. The board is generated in a Web Worker.
