# Meesho Sheet Sync

Keeps the Shanthi Tex & Key2Global order tracker Google Sheet up to date from the Meesho supplier panel.

| Folder | What it is |
|---|---|
| [`server/`](server/) | Cloudflare Worker + D1. Stores orders, writes them to the Google Sheet, and serves the admin page where every setting lives. |
| [`extension/`](extension/) | Chrome extension, one install per Chrome profile (Meesho account). Reads the data the panel loads and sends it to the server. Holds only the server address and its pairing. |

Setup, deployment and how to fix a page that reads wrong are all in [server/README.md](server/README.md).

## Quick start (local)

```bash
cd server
pnpm install
cp .dev.vars.example .dev.vars    # set ADMIN_TOKEN, and your Google key to test sheet writes
pnpm db:migrate:local
pnpm dev                          # http://localhost:8787/admin
```

Then load `extension/` in Chrome (`chrome://extensions` → Developer mode → Load unpacked) and pair it with `http://localhost:8787`.
