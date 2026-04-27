# Pi Web UI

Standalone Vite web app built on the published Pi packages:

- `@mariozechner/pi-web-ui`
- `@mariozechner/pi-agent-core`
- `@mariozechner/pi-ai`

This repo was created from `pi-mono/packages/web-ui`, but it is now an application repo. The reusable web UI implementation is consumed from npm instead of maintained locally in this repository.

There is no separate `example/` app in this repo anymore. The former example app has been promoted to the root app.

## Requirements

- Node.js 20 or newer
- npm

## Setup

```bash
npm install
npm run dev
```

Open the Vite URL shown in the terminal, usually `http://localhost:5173`.

To use providers that need a browser CORS proxy, start the local proxy in a second terminal:

```bash
npm run proxy
```

Then enable Settings → Proxy in the app and use `http://127.0.0.1:12000` as the proxy URL.

## Scripts

```bash
npm run dev      # Start the Vite dev server
npm run proxy    # Start the local provider-agnostic CORS proxy on 127.0.0.1:12000
npm run build    # Typecheck and create a production build
npm run preview  # Preview the production build
npm run check    # Run Biome and TypeScript checks
npm run format   # Format app source with Biome
npm run clean    # Remove dist
```

## Included Functionality

The root app keeps the important behavior from the upstream `packages/web-ui` README and example, while importing the implementation from published npm packages:

- Chat UI through `ChatPanel`
- Agent state through `@mariozechner/pi-agent-core`
- Model lookup through `@mariozechner/pi-ai`
- Provider/model settings through `ProvidersModelsTab`
- Proxy settings through `ProxyTab`
- API-key prompt flow through `ApiKeyPromptDialog`
- Custom providers through `CustomProvidersStore`
- IndexedDB-backed settings, API keys, providers, sessions, and session metadata
- Session history, URL session restore, new session flow, and editable generated session titles
- Attachment-capable chat UI from `@mariozechner/pi-web-ui`
- JavaScript REPL tool with access to attachments and artifacts
- Artifacts support for generated HTML, SVG, Markdown, text, images, documents, and downloads as provided by `@mariozechner/pi-web-ui`
- Custom message renderer demo through the header notification button
- Theme toggle from `@mariozechner/mini-lit`

The local `src` folder contains only app wiring. Components, dialogs, tools, artifacts, storage helpers, and styles are imported from `@mariozechner/pi-web-ui`.

## Project Structure

```text
pi-webui/
├── .gitignore
├── biome.json
├── index.html
├── package-lock.json
├── package.json
├── scripts/
│   └── cors-proxy.mjs
├── src/
│   ├── app.css
│   ├── custom-messages.ts
│   └── main.ts
├── tsconfig.json
└── vite.config.ts
```

## Storage And API Keys

The app stores UI settings, custom providers, API keys, and sessions in browser storage through the storage APIs exported by `@mariozechner/pi-web-ui`. Provider API calls are made from the browser according to the selected provider and proxy settings.

## Where The UI Comes From

The app imports the published package directly:

```ts
import {
	ChatPanel,
	SettingsDialog,
	ProvidersModelsTab,
	ProxyTab,
	SessionListDialog,
	createJavaScriptReplTool,
	IndexedDBStorageBackend,
} from "@mariozechner/pi-web-ui";
```

Artifacts and tools are also provided by `@mariozechner/pi-web-ui`; this repo only configures and enables them in `src/main.ts`.

## Upstream Docs

For reusable component API details, use the upstream package documentation in `C:\MegaSync\Projects\Git\pi-mono\packages\web-ui\README.md` or the published `@mariozechner/pi-web-ui` package docs.
