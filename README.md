# ecomm-sync

Keeps the Shanthi Tex & Key2Global order tracker Google Sheet up to date from the Meesho supplier panel.

| Folder | What it is |
|---|---|
| [`server/`](server/) | Cloudflare Worker + D1. Stores orders, writes them to the Google Sheet, and serves the admin page where every setting lives. |
| [`extension/`](extension/) | Chrome extension, one install per Chrome profile (Meesho account). Reads the data the panel loads and sends it to the server. For order lists (and Meesho prices) it repeats the panel's own read requests instead of opening each page. Holds only the server address and its pairing. |
| [`sheets/`](sheets/) | The dashboard template (a Google Sheet) and `restore-dashboard.mjs`, which rebuilds a sheet's Dashboard, Combined Orders and Dashboard Helper from it if they break. |

Setup, deployment and how to fix a page that reads wrong are all in [server/README.md](server/README.md).

## Quick start (local)

One-time setup:

```bash
cd server
cp .dev.vars.example .dev.vars              # set ADMIN_TOKEN
pnpm dev:key path/to/service-account.json   # Google key, to test sheet writes
```

Then run the server from the repo root:

| Command | What it does |
|---|---|
| `./scripts/server.sh start` | Installs packages if needed, updates the local database, starts the server in the background at http://localhost:8787/admin |
| `./scripts/server.sh stop` | Stops the server and every process it started (wrangler, workerd, esbuild, anything on port 8787) |
| `./scripts/server.sh restart` | Stop, then start; use after changing `.dev.vars` or server code |
| `./scripts/server.sh status` | Says whether it's running, and its processes |
| `./scripts/server.sh logs` | Follows the server log (`.run/server.log`); Ctrl+C to leave |

Orders, settings and paired browsers live in `server/.wrangler/state` and survive restarts. `PORT=8788 ./scripts/server.sh start` uses another port.

Then load `extension/` in Chrome (`chrome://extensions` → Developer mode → Load unpacked) and pair it with `http://localhost:8787`. After that, update it with the ↻ reload button on its card: removing and re-adding it clears its pairing.
