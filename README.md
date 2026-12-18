# WindyFlight

WindyFlight is a Windy plugin project for visual flight rules (VFR) flight planning. Its goal is to show vertical weather and cloud cross-sections along a planned route.

The plugin is in development. The current scaffold opens a WindyFlight panel in Windy developer mode.

## Local development

1. Install [Node.js LTS](https://nodejs.org/en/download), open a new terminal, and run `npm ci`.
2. Run `npm start` to watch for changes and serve the plugin locally.
3. Open [Windy developer mode](https://www.windy.com/developer-mode) and load `https://localhost:9999/plugin.js`.

Run `npm run build` to write the plugin bundles and package metadata to `dist/`.

In Windows PowerShell, run `npm.cmd ci`, `npm.cmd start`, and `npm.cmd run build` to use npm's Windows command launcher.

The scaffold comes from the [official Windy plugin template](https://github.com/windycom/windy-plugin-template/tree/20e4a4ddb8b4ce15ef2bc4e0f306d6cec2c8aa09).
