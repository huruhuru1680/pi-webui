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
npm run backend   # Terminal 1 — disk JSON storage + optional CORS proxy for providers
npm run dev       # Terminal 2 — Vite UI (usually http://localhost:5173)
```

Persistence requires the **local backend** (`npm run backend`). Without it the app shows an error explaining how to start it.

If you enable **Settings → Proxy**, use **`http://127.0.0.1:12000`** — the same backend serves both persistence (`/api/storage`) and LLM forwarding (`/?url=`).

Optional: override the backend URL for the SPA with env **`VITE_BACKEND_ORIGIN`** (defaults to `http://127.0.0.1:12000`).

## Scripts

```bash
npm run dev      # Start the Vite dev server
npm run backend  # Local Node backend: JSON on disk + CORS proxy (listens on 127.0.0.1:12000)
npm run proxy    # Alias for `npm run backend` (same process)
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
- Disk-backed settings, API keys, and custom providers in `data/config.json` (via `npm run backend`); chat sessions as one JSON file per session in `data/session/`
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
│   └── backend.mjs
├── src/
│   ├── app.css
│   ├── custom-messages.ts
│   ├── disk-storage-backend.ts
│   └── main.ts
├── tsconfig.json
└── vite.config.ts
```

## Storage And API Keys

Settings (including proxy toggles), provider API keys, and custom providers are stored as JSON in **`data/config.json`**. Each chat session is **`data/session/<uuid>.json`** containing full session data plus lightweight metadata for the session list.

The SPA talks to the local backend over HTTP (`DiskStorageBackend` in `src/disk-storage-backend.ts`). **`data/` is gitignored** — API keys are stored **in plaintext on disk** when saved through Settings.

Provider HTTP requests still originate from the browser; only persistence goes through the backend when it is running.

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
} from "@mariozechner/pi-web-ui";
import { DiskStorageBackend } from "./disk-storage-backend";
```

Artifacts and tools are also provided by `@mariozechner/pi-web-ui`; this repo only configures and enables them in `src/main.ts`.

## Upstream Docs

For reusable component API details, use the upstream package documentation in `C:\MegaSync\Projects\Git\pi-mono\packages\web-ui\README.md` or the published `@mariozechner/pi-web-ui` package docs.
