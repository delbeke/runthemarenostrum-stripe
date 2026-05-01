#!/usr/bin/env node

const fs = require("node:fs");
const path = require("node:path");
const Stripe = require("stripe");
require("dotenv").config();

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith("--")) {
      continue;
    }
    const key = token.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith("--")) {
      args[key] = true;
    } else {
      args[key] = next;
      i += 1;
    }
  }
  return args;
}

function printUsage() {
  const usage = `
Usage:
  node export-sold-items.js --stop YYYY-MM-DD [--start YYYY-MM-DD] [--format csv|json] [--out output-file] [--api-key sk_...]

Rules:
  --stop     Required. Must be a date in the past.
  --start    Optional. If omitted, export starts from Stripe account history start.
  --format   Optional. csv or json. Default: json
  --out      Optional. Output path. Defaults to sold-items-<stop>.<format>
  --api-key  Optional if STRIPE_SECRET_KEY env variable is set.

Examples:
  node export-sold-items.js --start 2026-01-01 --stop 2026-04-30 --format csv --out sold-items.csv
  node export-sold-items.js --stop 2026-04-30 --format json
`;

  process.stdout.write(usage);
}

function parseDate(value, label) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`${label} is not a valid date: ${value}`);
  }
  return date;
}

function toUnixSeconds(date) {
  return Math.floor(date.getTime() / 1000);
}

function toIso(unixSeconds) {
  return new Date(unixSeconds * 1000).toISOString();
}

function toAmount(minorUnits, currency) {
  if (minorUnits == null) {
    return "";
  }
  const value = (Number(minorUnits) / 100).toFixed(2);
  const code = String(currency || "").toUpperCase();
  return code ? `${value} ${code}` : value;
}

function csvEscape(value) {
  const text = value == null ? "" : String(value);
  if (text.includes('"') || text.includes(",") || text.includes("\n")) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

function getDefaultOutputFile(stopDate, format) {
  const datePart = stopDate.toISOString().slice(0, 10);
  return path.resolve(process.cwd(), `sold-items-${datePart}.${format}`);
}

async function fetchAllLineItems(stripe, sessionId) {
  const items = [];
  let startingAfter;

  while (true) {
    const page = await stripe.checkout.sessions.listLineItems(sessionId, {
      limit: 100,
      starting_after: startingAfter,
      expand: ["data.price.product"],
    });

    items.push(...page.data);
    if (!page.has_more) {
      break;
    }
    startingAfter = page.data[page.data.length - 1]?.id;
    if (!startingAfter) {
      break;
    }
  }

  return items;
}

function normalizeSession(session, lineItems) {
  const shippingAddress = session.shipping_details?.address || {};
  const shippingName = session.shipping_details?.name || "";
  const shippingPhone = session.shipping_details?.phone || "";
  const buyerName = session.customer_details?.name || shippingName || "";
  const buyerEmail = session.customer_details?.email || "";
  const buyerPhone = session.customer_details?.phone || shippingPhone || "";

  const items = lineItems.map((lineItem) => {
    const price = lineItem.price || {};
    const product = typeof price.product === "object" ? price.product : null;
    return {
      lineItemId: lineItem.id,
      description: lineItem.description || "",
      quantity: lineItem.quantity || 0,
      unitAmount: price.unit_amount ?? null,
      unitAmountDecimal: price.unit_amount_decimal || "",
      currency: price.currency || session.currency || "",
      amountSubtotal: lineItem.amount_subtotal ?? null,
      amountTotal: lineItem.amount_total ?? null,
      priceId: price.id || "",
      productId: product?.id || (typeof price.product === "string" ? price.product : ""),
      productName: product?.name || "",
      metadata: lineItem.metadata || {},
    };
  });

  return {
    sessionId: session.id,
    paymentIntentId:
      typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id || "",
    customerId: typeof session.customer === "string" ? session.customer : session.customer?.id || "",
    purchasedAt: toIso(session.created),
    currency: (session.currency || "").toUpperCase(),
    amountSubtotal: session.amount_subtotal ?? null,
    amountTotal: session.amount_total ?? null,
    customerDetails: {
      name: buyerName,
      email: buyerEmail,
      phone: buyerPhone,
      taxExempt: session.customer_details?.tax_exempt || "",
      taxIds: session.customer_details?.tax_ids || [],
    },
    shipping: {
      name: shippingName,
      phone: shippingPhone,
      address: {
        line1: shippingAddress.line1 || "",
        line2: shippingAddress.line2 || "",
        city: shippingAddress.city || "",
        state: shippingAddress.state || "",
        postalCode: shippingAddress.postal_code || "",
        country: shippingAddress.country || "",
      },
    },
    items,
  };
}

function toCsvRows(records) {
  const header = [
    "session_id",
    "payment_intent_id",
    "customer_id",
    "purchased_at",
    "buyer_name",
    "buyer_email",
    "buyer_phone",
    "shipping_name",
    "shipping_phone",
    "ship_line1",
    "ship_line2",
    "ship_city",
    "ship_state",
    "ship_postal_code",
    "ship_country",
    "session_currency",
    "session_amount_subtotal",
    "session_amount_total",
    "line_item_id",
    "item_description",
    "item_quantity",
    "item_currency",
    "item_unit_amount",
    "item_subtotal",
    "item_total",
    "price_id",
    "product_id",
    "product_name",
  ];

  const lines = [header.map(csvEscape).join(",")];

  for (const record of records) {
    const items = record.items.length > 0 ? record.items : [{}];
    for (const item of items) {
      const row = [
        record.sessionId,
        record.paymentIntentId,
        record.customerId,
        record.purchasedAt,
        record.customerDetails?.name || "",
        record.customerDetails?.email || "",
        record.customerDetails?.phone || "",
        record.shipping?.name || "",
        record.shipping?.phone || "",
        record.shipping?.address?.line1 || "",
        record.shipping?.address?.line2 || "",
        record.shipping?.address?.city || "",
        record.shipping?.address?.state || "",
        record.shipping?.address?.postalCode || "",
        record.shipping?.address?.country || "",
        record.currency,
        toAmount(record.amountSubtotal, record.currency),
        toAmount(record.amountTotal, record.currency),
        item.lineItemId || "",
        item.description || "",
        item.quantity ?? "",
        (item.currency || "").toUpperCase(),
        toAmount(item.unitAmount, item.currency),
        toAmount(item.amountSubtotal, item.currency),
        toAmount(item.amountTotal, item.currency),
        item.priceId || "",
        item.productId || "",
        item.productName || "",
      ];
      lines.push(row.map(csvEscape).join(","));
    }
  }

  return lines.join("\n") + "\n";
}

async function fetchPaidSessions(stripe, startUnix, stopUnix) {
  const records = [];
  let startingAfter;

  while (true) {
    const page = await stripe.checkout.sessions.list({
      limit: 100,
      starting_after: startingAfter,
      created: {
        ...(startUnix != null ? { gte: startUnix } : {}),
        lte: stopUnix,
      },
      expand: ["data.customer"],
    });

    const paidSessions = page.data.filter((session) => session.payment_status === "paid");
    for (const session of paidSessions) {
      const lineItems = await fetchAllLineItems(stripe, session.id);
      records.push(normalizeSession(session, lineItems));
    }

    if (!page.has_more) {
      break;
    }

    startingAfter = page.data[page.data.length - 1]?.id;
    if (!startingAfter) {
      break;
    }
  }

  return records;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.help || args.h) {
    printUsage();
    return;
  }

  const stopInput = args.stop;
  if (!stopInput || typeof stopInput !== "string") {
    throw new Error("Missing required --stop date (YYYY-MM-DD)");
  }

  const stopDate = parseDate(stopInput, "--stop");
  const now = new Date();
  if (stopDate >= now) {
    throw new Error("--stop must be in the past");
  }

  const startDate = args.start ? parseDate(args.start, "--start") : null;
  if (startDate && startDate > stopDate) {
    throw new Error("--start must be before or equal to --stop");
  }

  const format = (args.format || "json").toLowerCase();
  if (!["csv", "json"].includes(format)) {
    throw new Error("--format must be either csv or json");
  }

  const apiKey = args["api-key"] || process.env.STRIPE_SECRET_KEY;
  if (!apiKey || typeof apiKey !== "string") {
    throw new Error("Missing Stripe API key. Set STRIPE_SECRET_KEY or pass --api-key");
  }

  const stripe = new Stripe(apiKey, {
    apiVersion: "2026-01-28.clover",
  });

  const startUnix = startDate ? toUnixSeconds(startDate) : null;
  const stopUnix = toUnixSeconds(stopDate);
  const outputPath = args.out ? path.resolve(process.cwd(), args.out) : getDefaultOutputFile(stopDate, format);

  process.stdout.write(
    `Fetching paid sessions from ${startDate ? startDate.toISOString() : "account start"} to ${stopDate.toISOString()}...\n`
  );

  const records = await fetchPaidSessions(stripe, startUnix, stopUnix);

  if (format === "json") {
    fs.writeFileSync(outputPath, JSON.stringify(records, null, 2), "utf8");
  } else {
    fs.writeFileSync(outputPath, toCsvRows(records), "utf8");
  }

  process.stdout.write(`Done. Exported ${records.length} paid sessions to ${outputPath}\n`);
}

main().catch((error) => {
  process.stderr.write(`Error: ${error.message}\n`);
  process.exit(1);
});
