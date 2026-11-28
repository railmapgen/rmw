# Rail Map World

Rail Map World (RMW) is an open-source, browser-based geographic map editor in the [Rail Map Toolkit](https://railmapgen.org) family. Design custom cities and regions with roads, railways, rivers, terrain, buildings, and place labels, then export your world as a background map for [Rail Map Painter](https://github.com/railmapgen/rmp) or save it as an editable project.

## Features

- **Interactive Vector Canvas**: Draw roads, railways, rivers, terrain, buildings, and labels using smooth curves, straight segments, freeform strokes, and polygon tools.
- **Editing & Organization**: Refine shapes with snapping, polygon add/subtract operations, multi-selection, undo/redo, customizable sublayers, and an expandable canvas.
- **Local Autosave & Projects**: Start from scratch or from the built-in example map, with automatic local saving in your browser.
- **Export & Integration**: Save editable `.rmw` project files or export `.rmpmap` map packages for Rail Map Painter.
- **Multi-language & Themes**: Supports multiple languages as well as light and dark themes.

## Getting Started

### Online Website

Visit [Rail Map World](https://railmapgen.org/?app=rmw) in the Rail Map Toolkit to start drawing directly in your browser.

### Offline Applications

Download the offline application from the Rail Map Toolkit [releases page](https://github.com/railmapgen/railmapgen.github.io/releases).

### Local Development

Requires Node.js 22.12+ (Node 24+ recommended) and npm.

```sh
npm ci
npm run dev
```

Open the printed URL at `/rmw/`. Run `npm run build` to create a production build in `dist/`, and `npm test` to run the test suite.

## License

Rail Map World is released under the [GPL-3.0 License](LICENCE).
