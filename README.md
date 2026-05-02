# Stripe Sold Items Export

Export paid Stripe Checkout sessions and their line items to JSON or CSV.

## Requirements

- Node.js 18+
- A Stripe secret key with access to Checkout sessions

## Install

```bash
npm install
```

## Configuration

Create a `.env` file in the project root:

```env
STRIPE_SECRET_KEY=sk_live_...or_sk_test_...
```

You can also provide the key at runtime with `--api-key`.

## Usage

Run with npm:

```bash
npm run export -- [--to YYYY-MM-DD] [--from YYYY-MM-DD] [--format csv|json] [--out output-file] [--api-key sk_...] [--no-ids]
```

If your npm/shell strips unknown `--flag` arguments, use:

```bash
npm run export -- -- [--to YYYY-MM-DD] [--from YYYY-MM-DD] [--format csv|json] [--out output-file] [--api-key sk_...] [--no-ids]
```

Or directly:

```bash
node export-sold-items.js [--to YYYY-MM-DD] [--from YYYY-MM-DD] [--format csv|json] [--out output-file] [--api-key sk_...] [--no-ids]
```

### Arguments

- `--to` (optional): Newer cutoff date. Defaults to now. Aliases: `--stop`, `--until`.
- `--from` (optional): Older boundary date. If omitted, export starts at the beginning of account history. Aliases: `--start`, `--since`.
- `--format` (optional): `json` (default) or `csv`.
- `--out` (optional): Output file path. Defaults to `sold-items-<to-date>.<format>`.
- `--api-key` (optional): Stripe secret key. Overrides `STRIPE_SECRET_KEY`.
- `--no-ids` (optional): Omit ID fields from output. Alias: `--omit-ids`.

### Examples

```bash
# JSON export up to a stop date
npm run export -- --to 2026-04-30 --format json

# Alternative for npm/shell setups that strip unknown flags
npm run export -- -- --to 2026-04-30 --format json

# CSV export for a date window
npm run export -- --from 2026-01-01 --to 2026-04-30 --format csv --out sold-items.csv

# JSON export from a date until now
npm run export -- --from 2026-04-01 --format json

# CSV export without IDs (session/payment/customer/line-item/price/product IDs removed)
npm run export -- --from 2026-04-01 --format csv --no-ids
```

## Output

- Includes only Checkout sessions where `payment_status` is `paid`.
- Includes buyer details (when available), shipping details, totals, and expanded line-item product info.
- JSON output is an array of session records with nested line items.
- CSV output is flattened to one row per line item.

## Notes

- The script uses Stripe API version `2026-01-28.clover`.
- `--to` defaults to the current date/time when omitted.
- If both `--from` and `--to` are provided, `--from` must be older or equal to `--to`.
