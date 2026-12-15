# Dashboard template

The order tracker's dashboard lives in a template Google Sheet:

**[Ecomm Sync – Order Tracker Template](https://docs.google.com/spreadsheets/d/1ZKncSU_FuhUMVHsUrYnpyvWBGt8Yqd03jcVDPaW-Lac/edit)** (id `1ZKncSU_FuhUMVHsUrYnpyvWBGt8Yqd03jcVDPaW-Lac`)

| Tab | What it holds |
|---|---|
| Dashboard | Key numbers, Ship next, orders by status / courier, product types, best sellers, Fix in the sheet, returns and claims; Firm filter in C5; two charts |
| Shanthiboutique Meesho Sync, Key2Global Meesho Sync | The firm tabs the sync server writes to (headers only in the template) |
| Combined Orders | One formula that stacks both firm tabs; shows just the header when they are empty |
| Dashboard Helper | Product type and claim money per row, used by the dashboard |

The template has no order data. Don't edit it for day-to-day use; change it only to change the dashboard design.

**Flipkart and Amazon:** the order tracker also has a `… Flipkart Sync` and `… Amazon Sync` tab per firm, stacked into Combined Orders. The template doesn't have them yet, so restoring from it puts back a Meesho-only Combined Orders formula.

## Restore a broken dashboard

If the dashboard in a sheet gets damaged (formulas overwritten, a tab deleted, `#REF!` errors), rebuild it from the template:

```bash
node sheets/restore-dashboard.mjs "https://docs.google.com/spreadsheets/d/<sheet id>/edit" --dry-run
node sheets/restore-dashboard.mjs "https://docs.google.com/spreadsheets/d/<sheet id>/edit"
```

The dry run lists what would change. The real run:

1. adds any firm tab the sheet is missing (headers only; existing firm tabs and their orders are never touched),
2. renames the current Combined Orders, Dashboard Helper and Dashboard to "… (old <date time>)" and copies fresh ones from the template, in an order that keeps every formula linked,
3. puts Dashboard first.

Nothing is deleted. Check the new dashboard, then delete the "(old …)" tabs yourself.

It signs in with the service account key in `server/.dev.vars` (or `--key <file>`). That account must be an **Editor** of the sheet you restore and a **Viewer** of the template (already set).

## Without the script

In Google Sheets you can copy tabs by hand: open the template, right-click a tab, **Copy to → Existing spreadsheet**. Copy **Combined Orders** first, then **Dashboard Helper**, then **Dashboard**, and remove "Copy of" from each name right after copying it. If the order is wrong, formulas show `#REF!`.

## Changing the dashboard

Edit the template, then run the restore script on each sheet that should get the change.
