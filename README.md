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
npm run export -- --stop YYYY-MM-DD [--start YYYY-MM-DD] [--format csv|json] [--out output-file] [--api-key sk_...]
```

Or directly:

```bash
node export-sold-items.js --stop YYYY-MM-DD [--start YYYY-MM-DD] [--format csv|json] [--out output-file] [--api-key sk_...]
```

### Arguments

- `--stop` (required): End date (must be in the past).
- `--start` (optional): Start date. If omitted, export starts at the beginning of account history.
- `--format` (optional): `json` (default) or `csv`.
- `--out` (optional): Output file path. Defaults to `sold-items-<stop-date>.<format>`.
- `--api-key` (optional): Stripe secret key. Overrides `STRIPE_SECRET_KEY`.

### Examples

```bash
# JSON export up to a stop date
npm run export -- --stop 2026-04-30 --format json

# CSV export for a date window
npm run export -- --start 2026-01-01 --stop 2026-04-30 --format csv --out sold-items.csv
```

## Output

- Includes only Checkout sessions where `payment_status` is `paid`.
- Includes buyer details (when available), shipping details, totals, and expanded line-item product info.
- JSON output is an array of session records with nested line items.
- CSV output is flattened to one row per line item.

## Notes

- The script uses Stripe API version `2026-01-28.clover`.
- `--stop` must be earlier than the current date.
- If both `--start` and `--stop` are provided, `--start` must be before or equal to `--stop`.
