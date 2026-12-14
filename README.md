# Kaira

A fast, installable streaming web app and 10-foot TV interface featuring an Apple TV-style HLS player, dynamic catalog discovery, offline-ready PWA shell, Cloudflare Worker CORS proxy, and optional Electron / Linux TV appliance targets.

- **GitHub Pages:** `https://1amkrs.github.io/kaira/`
- **Firebase Hosting Project:** `kaira-18941`

---

## Screenshots

| Home & Hero Carousel | Discover & Filters |
| --- | --- |
| ![Kaira Home](docs/screenshots/home.png) | ![Kaira Discover](docs/screenshots/discover.png) |

| Title Details & Metadata | Apple TV-Style 4K Player |
| --- | --- |
| ![Inception Details](docs/screenshots/detail.png) | ![Kaira Video Player](docs/screenshots/player.png) |

---

## Features

### Playback, Failover & Adaptive Streaming
- **Fast-Start HLS Engine (`hls.js` + Native iOS/Safari HLS):** Preconnects to streaming CDNs at route entry, preloads `hls.min.js` asynchronously, starts playback on the lightest variant with `startFragPrefetch` for fast first-frame startup, and automatically scales up to `1080p` / `4K` via ABR.
- **Zero-Block Dedicated Launch & Deep Preflight:** Begins playing dedicated/steady streams (`Kaira`) immediately with `0 ms` preflight blocking while verifying backup star servers (`Vega`, `Sirius`, `Deneb`, `Polaris`, etc.) in the background across master playlists, variant playlists, and 64-byte `Range` segment probes to filter out `404`/`503` or HTML error payloads.
- **Automatic Embed Fallbacks:** Falls back cleanly to `VidLink`, `VidFast`, and `2Embed` if HLS servers are unavailable.
- **Keyboard, Touch & TV Gestures:** Space/K play-pause, Left/Right seek (`±10s`), double-tap left/right ripple seeking, hold-for-2× speed boost, Picture-in-Picture (`P`), fullscreen (`F`), and inline/popover volume controls.
- **Automatic Best Audio & Web Audio Mastering:**
  - Automatically selects the highest-fidelity supported HLS audio track (`ec-3` / `ac-4` / `ac-3` / `flac` / `opus` / `mp4a.40.2`, multi-channel priority, skipping audio-description and commentary tracks) without extra manual menus.
  - Routes `<video>` through a single-shot Web Audio mastering chain (sub-rumble high-pass, warmth low-shelf, dialogue clarity peak, air shelf, dynamic compression, and brickwall peak limiter) supporting both **Full Dynamic Range** and **Reduce Loud Sounds** night compression.
- **Subtitles, Chapters & Extras:** WebVTT/SRT subtitle parsing, local `.srt`/`.vtt` upload, OpenSubtitles lookup, chapter drawers, **Skip Intro** (IntroDB / AniSkip), TV **Up Next** auto-advance, **Continue Watching** persistence, Chromecast / AirPlay / VLC / Infuse handoff, and interactive trailer modal.

### Catalog, SPA Navigation & Performance
- **Curated & Dynamic Catalog:** Home hero carousel, Movies, TV Shows, Malayalam Cinema (`public/malayalam-movies.json`), Anime (`/anime`, `/anime/:id`), 4K, Just Added, Awards, Collections, Genres, Discover filters, and Search with Cinemeta fallback resolution.
- **Optimized Static Build (`scripts/prepare-gh-pages.mjs`):**
  - Strips unused Next.js App Router hydration payloads (`self.__next_f`, `self.__next_s`, `TURBOPACK`) from static HTML pages.
  - Minifies `public/flicx-interactive.js` with `esbuild` and injects content-hashed `?v=` cache-busting tags.
  - Splits lightweight title metadata (`public/catalog-titles.json`) from fallback stream lists (`public/catalog-index.json`).
  - Uses direct `0 ms` dynamic document construction for `/watch/*` and non-local detail/anime routes, hover/pointer route prefetching, idle primary-tab warming, and `content-visibility: auto` on below-the-fold rails.

### Installable PWA & Multi-Target Shell
- **PWA (`vite-plugin-pwa`):** Standalone installable web app (`public/manifest.webmanifest`) with `autoUpdate` service worker registration and dynamic base-path rewriting for both root (`/`) and subpath (`/kaira/`) deployments.
- **Desktop & TV OS Targets:** Includes React 19 UI screens (`src/`), a companion mobile remote (`src/remote/`), an Electron wrapper (`electron/`), and Linux Wayland kiosk appliance build configs (`os/`, `docs/`).

---

## Project Structure

```text
Kaira X Flicx/
├── .github/workflows/
│   ├── deploy.yml                     # Build & deploy static bundle to GitHub Pages
│   ├── firebase-hosting-merge.yml     # Build & deploy to Firebase Hosting (kaira-18941)
│   └── release-desktop.yml            # Package Windows .exe installer & publish GitHub Release
├── desktop/                           # Standalone Kaira Electron desktop app + Self-Debrid (:8081)
│   ├── build/                         # Windows app icon & packaging resources
│   ├── electron/                      # Electron main & preload scripts (main.cjs, preload.cjs)
│   ├── server/                        # Embedded WebTorrent Self-Debrid server & unit tests
│   └── package.json                   # Isolated desktop dependencies & electron-builder config
├── docs/                              # TV OS architecture, OS build, screenshots, & recovery docs
│   └── screenshots/                   # README showcase captures (home, discover, detail, player)
├── os/                                # Linux systemd, Cage/Wayland kiosk, & ISO/Pi build scripts
├── public/
│   ├── brand/                         # PWA icons, animated SVG mark, OG preview assets
│   ├── flicx-interactive.js           # Client runtime: SPA router, player, DSP audio, catalog UI
│   ├── flicx-pillar-engine.js         # Search visual backdrop shader / effect engine
│   ├── hls.min.js                     # Bundled hls.js player engine
│   ├── catalog-titles.json            # Lightweight build-time title index
│   ├── catalog-index.json             # Build-time fallback stream & metadata cache
│   ├── malayalam-movies.json          # Curated Malayalam Cinema catalog
│   └── manifest.webmanifest           # PWA web app manifest
├── scripts/
│   └── prepare-gh-pages.mjs           # Post-build minifier, HTML stripper, & static hydrator
├── src/
│   ├── components/                    # React 19 UI components (FlicxPlayer, Navigation, etc.)
│   ├── platform/                      # Platform abstraction adapters (Android, Linux, Windows)
│   ├── remote/                        # Mobile companion remote web app
│   ├── screens/                       # React launcher & media screens
│   ├── services/                      # Addons, media, playback, audio, profile, & spatial nav
│   └── utils/                         # Shared helpers & unit tests (subtitles, cast, middleware)
├── tests/
│   └── player.test.js                 # Node test suite for player & service workflows
├── workers/
│   ├── kaira-api-proxy.js             # Cloudflare Worker CORS proxy for /api/* and /s/*
│   └── wrangler.toml                  # Cloudflare Worker configuration
├── firebase.json                      # Firebase Hosting rewrites & SW cache headers
├── package.json                       # Scripts and dependencies
└── vite.config.ts                     # Vite config, local API/asset proxy middleware, & VitePWA
```

---

## Prerequisites

- **Node.js** `20+` (CI uses Node 20 for GitHub Pages and Node 22 for Firebase Hosting)
- **npm**

---

## Quick Start

1. **Install dependencies:**
   ```bash
   npm install
   ```

2. **Start the local development server** (runs Vite with built-in `/api/*`, `/s/*`, and image proxy middleware at `http://localhost:3000`):
   ```bash
   npm run dev
   ```

3. **Build and preview the production static bundle locally:**
   ```bash
   npm run build:pages
   npm run preview
   ```

---

## Available Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Start Vite dev server on `0.0.0.0:3000` with local proxy middleware |
| `npm run build` | Build Vite production bundle and run `scripts/prepare-gh-pages.mjs` |
| `npm run build:pages` | Alias for `vite build && node scripts/prepare-gh-pages.mjs` |
| `npm run preview` | Serve built `dist/` locally on `0.0.0.0:3000` via Vite preview |
| `npm run self-debrid` | Start the standalone WebTorrent Self-Debrid server (`:8081`) from `desktop/server/` |
| `npm run lint` | Run TypeScript type-checking (`tsc --noEmit`) |
| `npm test` | Run `tests/player.test.js` and all TypeScript `.test.ts` suites via `tsx` |
| `npm run test:desktop` | Run `desktop/server/selfDebrid.test.mjs` inside `desktop/` |
| `npm run electron:dev` | Launch Vite + Electron together with embedded Self-Debrid (`:8081`) in development mode |
| `npm run electron:build` | Build static assets and launch Electron desktop app with built-in Self-Debrid (`:8081`) |
| `npm run desktop:dist` | Build web assets and package Windows NSIS & portable `.exe` installers into `desktop/release/` |
| `npm start` | Start Electron desktop app with built-in Self-Debrid (`:8081`) in production mode |
| `npm run build:x86_64` / `build:iso` | Build x86_64 TV OS image (`./os/build/build-iso.py`) |
| `npm run build:arm64` / `build:pi` | Build Raspberry Pi ARM64 image (`./os/build/build-arm64-pi.sh`) |
| `npm run run:vm` | Boot/test built OS image in VM (`./os/build/build-vm.sh`) |

---

## Environment Variables & Worker Proxy

| Variable | Purpose |
| --- | --- |
| `VITE_BASE_PATH` / `BASE_PATH` | Base URL path for assets, manifest, and SPA routing (`/` default, `/kaira/` for GitHub Pages) |
| `VITE_API_PROXY_URL` / `KAIRA_API_PROXY_URL` | Public HTTPS origin of the Cloudflare Worker (`workers/kaira-api-proxy.js`) used by static builds (`window.__KAIRA_API_PROXY__`) |
| `VITE_SELF_DEBRID_URL` / `KAIRA_SELF_DEBRID_URL` | Optional origin of your Self-Debrid WebTorrent server (`desktop/server/self-debrid.mjs` on `:8081` or VPS HTTPS domain) for automatic Torrentio playback (`window.__KAIRA_SELF_DEBRID__`) |
| `VITE_ADSENSE_CLIENT` / `VITE_ADSENSE_RAIL_SLOT` / `VITE_ADSENSE_FEED_SLOT` | Optional Google AdSense publisher ID and numeric slot IDs for below-the-fold home/movies/TV rail banners and browse/search in-feed units (strictly disabled on `/watch/*` player pages and auto-collapsed if unfilled) |
| `ELECTRON_SKIP_BINARY_DOWNLOAD` | Set to `1` in headless CI environments to skip downloading Electron binaries |

The Cloudflare Worker in [workers/kaira-api-proxy.js](workers/kaira-api-proxy.js) proxies `/api/introdb`, `/api/*`, and `/s/*` requests with upstream `Referer` headers and permissive CORS headers so static deployments on GitHub Pages and Firebase Hosting can resolve stream sources, subtitles, and intro timestamps cleanly.

---

## Testing & Verification

Run the full check suite locally before pushing:

```bash
node --check public/flicx-interactive.js
npm run lint
npm test
```

The test suite validates:
- Node playback state, continue watching, episode navigation, seek/scrubbing, music queue, and addon fallback logic in [tests/player.test.js](tests/player.test.js)
- Subtitle parsing, Apple TV player utilities (including `selectBestAudioTrackIndex`), continue watching migration, cast URL filtering, middleware HTML sanitization (`prepareServedHtml`), player HUD helpers, Stremio/addon fallback protocols, and platform adapters in `src/**/*.test.ts`

---

## Deployment

Pushing to `main` automatically triggers two GitHub Actions workflows:
1. **GitHub Pages (`.github/workflows/deploy.yml`):** Builds with `VITE_BASE_PATH=/kaira/` and `VITE_API_PROXY_URL=${{ vars.KAIRA_API_PROXY_URL }}`, runs `scripts/prepare-gh-pages.mjs` (which also emits `.nojekyll` and `404.html` SPA deep-link recovery), and publishes `./dist`.
2. **Firebase Hosting (`.github/workflows/firebase-hosting-merge.yml`):** Builds root-based static assets (`firebase.json` configures clean URLs, `no-cache` for `sw.js`/`registerSW.js`, and SPA rewrites) and deploys to the `live` channel on project `kaira-18941`.

---

## Additional Documentation

- [TV OS System Architecture](docs/ARCHITECTURE.md)
- [OS Build Guide](docs/OS_BUILD.md)
- [Hardware Validation](docs/HARDWARE_VALIDATION.md)
- [VM Testing](docs/VM_TESTING.md)
- [Recovery Guide](docs/RECOVERY.md)
