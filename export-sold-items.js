#!/usr/bin/env node

const fs = require("node:fs");
const path = require("node:path");
const Stripe = require("stripe");
require("dotenv").config();

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith("--")) {
      args._.push(token);
      continue;
    }
    const [rawKey, inlineValue] = token.slice(2).split("=", 2);
    const key = rawKey;
    if (!key) {
      continue;
    }
    if (inlineValue !== undefined) {
      args[key] = inlineValue;
      continue;
    }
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
  node export-sold-items.js [--to YYYY-MM-DD] [--from YYYY-MM-DD] [--format csv|json] [--out output-file] [--api-key sk_...] [--no-ids]

Rules:
  --to       Optional. Newer cutoff date. Defaults to now. Aliases: --stop, --until
  --from     Optional. Older boundary date. Alias: --start
  --since    Optional alias for --from.
  --format   Optional. csv or json. Default: json
  --out      Optional. Output path. Defaults to sold-items-<to>.<format>
  --api-key  Optional if STRIPE_SECRET_KEY env variable is set.
  --no-ids   Optional. Omit ID fields from output. Alias: --omit-ids

Examples:
  node export-sold-items.js --from 2026-01-01 --to 2026-04-30 --format csv --out sold-items.csv
  node export-sold-items.js --from 2026-01-01 --format json
  node export-sold-items.js --to 2026-04-30 --format json
  node export-sold-items.js --since 2026-04-01 --format csv --no-ids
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

function looksLikeDateInput(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function looksLikeFormatInput(value) {
  return typeof value === "string" && ["csv", "json"].includes(value.toLowerCase());
}

function looksLikeStripeApiKey(value) {
  return typeof value === "string" && value.startsWith("sk_");
}

function isTruthy(value) {
  return value === true || value === "true" || value === "1";
}

function isFalsy(value) {
  return value === false || value === "false" || value === "0";
}

function toUnixSeconds(date) {
  return Math.floor(date.getTime() / 1000);
}

function toIso(unixSeconds) {
  return new Date(unixSeconds * 1000).toISOString();
}

function formatElapsed(ms) {
  const totalSeconds = Math.floor(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  const paddedSeconds = String(seconds).padStart(2, "0");
  return `${minutes}:${paddedSeconds}`;
}

function createLogger(startedAt) {
  return (message) => {
    const elapsed = formatElapsed(Date.now() - startedAt);
    process.stdout.write(`[+${elapsed}] ${message}\n`);
  };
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

function hasAnyAddressField(address) {
  if (!address || typeof address !== "object") {
    return false;
  }

  return ["line1", "line2", "city", "state", "postal_code", "country"].some((key) => {
    const value = address[key];
    return value != null && String(value).trim() !== "";
  });
}

function pickBestAddress(...addresses) {
  for (const address of addresses) {
    if (hasAnyAddressField(address)) {
      return address;
    }
  }
  return {};
}

async function fetchAllLineItems(stripe, sessionId) {
  const items = [];
  let startingAfter;
  let pageCount = 0;

  while (true) {
    const page = await stripe.checkout.sessions.listLineItems(sessionId, {
      limit: 100,
      starting_after: startingAfter,
      expand: ["data.price.product"],
    });
    pageCount += 1;

    items.push(...page.data);
    if (!page.has_more) {
      break;
    }
    startingAfter = page.data[page.data.length - 1]?.id;
    if (!startingAfter) {
      break;
    }
  }

  return { items, pageCount };
}

function normalizeSession(session, lineItems) {
  const customer = typeof session.customer === "object" ? session.customer : null;
  const customerShipping = customer?.shipping || {};

  const shippingAddress = pickBestAddress(
    session.shipping_details?.address,
    customerShipping.address,
    session.customer_details?.address
  );
  const shippingName = session.shipping_details?.name || customerShipping.name || session.customer_details?.name || "";
  const shippingPhone =
    session.shipping_details?.phone || customerShipping.phone || customer?.phone || session.customer_details?.phone || "";
  const buyerName = session.customer_details?.name || customer?.name || shippingName || "";
  const buyerEmail = session.customer_details?.email || "";
  const buyerPhone = session.customer_details?.phone || customer?.phone || shippingPhone || "";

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

function removeIds(records) {
  return records.map((record) => ({
    ...record,
    sessionId: undefined,
    paymentIntentId: undefined,
    customerId: undefined,
    items: (record.items || []).map((item) => ({
      ...item,
      lineItemId: undefined,
      priceId: undefined,
      productId: undefined,
    })),
  }));
}

function toCsvRows(records, includeIds = true) {
  const maxItems = records.reduce((max, record) => {
    const count = Array.isArray(record.items) ? record.items.length : 0;
    return Math.max(max, count);
  }, 0);

  const baseHeader = [
    ...(includeIds ? ["session_id", "payment_intent_id", "customer_id"] : []),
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
  ];

  const perItemHeader = [];
  for (let i = 1; i <= maxItems; i += 1) {
    perItemHeader.push(
      ...(includeIds ? [`item${i}_line_item_id`] : []),
      `item${i}_description`,
      `item${i}_quantity`,
      `item${i}_currency`,
      `item${i}_unit_amount`,
      `item${i}_subtotal`,
      `item${i}_total`,
      ...(includeIds ? [`item${i}_price_id`, `item${i}_product_id`] : []),
      `item${i}_product_name`
    );
  }

  const header = [...baseHeader, ...perItemHeader];
  const lines = [header.map(csvEscape).join(",")];

  for (const record of records) {
    const row = [
      ...(includeIds ? [record.sessionId, record.paymentIntentId, record.customerId] : []),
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
    ];

    for (let i = 0; i < maxItems; i += 1) {
      const item = record.items?.[i] || {};
      row.push(
        ...(includeIds ? [item.lineItemId || ""] : []),
        item.description || "",
        item.quantity ?? "",
        (item.currency || "").toUpperCase(),
        toAmount(item.unitAmount, item.currency),
        toAmount(item.amountSubtotal, item.currency),
        toAmount(item.amountTotal, item.currency),
        ...(includeIds ? [item.priceId || "", item.productId || ""] : []),
        item.productName || ""
      );
    }

    lines.push(row.map(csvEscape).join(","));
  }

  return lines.join("\n") + "\n";
}

async function fetchPaidSessions(stripe, startUnix, stopUnix, onProgress = () => {}) {
  const records = [];
  let startingAfter;
  let pageCount = 0;
  let scannedSessions = 0;
  let paidSessionsProcessed = 0;
  let totalLineItems = 0;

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
    pageCount += 1;
    scannedSessions += page.data.length;

    const paidSessions = page.data.filter((session) => session.payment_status === "paid");
    onProgress({
      type: "page",
      pageCount,
      scannedSessions,
      fetchedThisPage: page.data.length,
      paidThisPage: paidSessions.length,
      paidSessionsProcessed,
      totalLineItems,
    });

    for (const session of paidSessions) {
      const { items: lineItems, pageCount: lineItemPageCount } = await fetchAllLineItems(stripe, session.id);
      if (lineItemPageCount > 1) {
        onProgress({
          type: "line-items-multipage",
          sessionId: session.id,
          lineItemPageCount,
          lineItemCount: lineItems.length,
        });
      }

      records.push(normalizeSession(session, lineItems));
      paidSessionsProcessed += 1;
      totalLineItems += lineItems.length;

      if (paidSessionsProcessed === 1 || paidSessionsProcessed % 10 === 0) {
        onProgress({
          type: "paid-sessions-processed",
          paidSessionsProcessed,
          totalLineItems,
        });
      }
    }

    if (!page.has_more) {
      break;
    }

    startingAfter = page.data[page.data.length - 1]?.id;
    if (!startingAfter) {
      break;
    }
  }

  return {
    records,
    stats: {
      pageCount,
      scannedSessions,
      paidSessionsProcessed,
      totalLineItems,
    },
  };
}

async function main() {
  const startedAt = Date.now();
  const log = createLogger(startedAt);
  const args = parseArgs(process.argv.slice(2));

  if (args.help || args.h) {
    printUsage();
    return;
  }

  // Preferred range naming: from (older) -> to (newer cutoff).
  // Backward-compatible aliases: start/stop and since/until.
  // npm on some versions/shells can strip unknown flags and leave only positional values.
  const positionalPool = [...args._];
  const takeFirstPositional = (predicate) => {
    const index = positionalPool.findIndex(predicate);
    if (index === -1) {
      return null;
    }
    const [value] = positionalPool.splice(index, 1);
    return value;
  };

  const explicitToInput = args.to || args.until || args.stop;
  const explicitFromInput = args.from || args.since || args.start;
  let toInput = explicitToInput;
  let fromInput = explicitFromInput;

  if (!fromInput && !toInput) {
    const firstDate = takeFirstPositional(looksLikeDateInput);
    const secondDate = takeFirstPositional(looksLikeDateInput);
    if (firstDate && secondDate) {
      fromInput = firstDate;
      toInput = secondDate;
    } else if (firstDate) {
      // Interpret a lone positional date as "since".
      fromInput = firstDate;
    }
  } else if (!fromInput) {
    fromInput = takeFirstPositional(looksLikeDateInput);
  } else if (!toInput) {
    toInput = takeFirstPositional(looksLikeDateInput);
  }

  const stopDate = toInput ? parseDate(toInput, "--to/--stop/--until") : new Date();
  const now = new Date();
  if (stopDate > now) {
    throw new Error("--to (aliases: --stop, --until) cannot be in the future");
  }

  const startDate = fromInput ? parseDate(fromInput, "--from/--start/--since") : null;
  if (startDate && startDate > stopDate) {
    throw new Error(
      `Date range is reversed: --from must be older and --to newer.\n` +
        `Try: --from ${stopDate.toISOString().slice(0, 10)} --to ${startDate.toISOString().slice(0, 10)}`
    );
  }

  const formatInput = args.format || takeFirstPositional(looksLikeFormatInput) || "json";
  const format = formatInput.toLowerCase();
  if (!["csv", "json"].includes(format)) {
    throw new Error("--format must be either csv or json");
  }

  const apiKey = args["api-key"] || takeFirstPositional(looksLikeStripeApiKey) || process.env.STRIPE_SECRET_KEY;
  if (!apiKey || typeof apiKey !== "string") {
    throw new Error("Missing Stripe API key. Set STRIPE_SECRET_KEY or pass --api-key");
  }

  const stripe = new Stripe(apiKey, {
    apiVersion: "2026-01-28.clover",
  });

  const startUnix = startDate ? toUnixSeconds(startDate) : null;
  const stopUnix = toUnixSeconds(stopDate);
  const outputInput = args.out || takeFirstPositional(() => true);
  const outputPath = outputInput ? path.resolve(process.cwd(), outputInput) : getDefaultOutputFile(stopDate, format);
  const omitIds =
    args["no-ids"] ||
    args["omit-ids"] ||
    takeFirstPositional((value) => ["no-ids", "omit-ids", "noids"].includes(String(value).toLowerCase())) ||
    isTruthy(process.env.npm_config_no_ids) ||
    isTruthy(process.env.npm_config_omit_ids) ||
    isFalsy(process.env.npm_config_ids);
  const includeIds = !omitIds;

  log(
    `Fetching paid sessions from ${startDate ? startDate.toISOString() : "account start (oldest)"} ` +
      `to ${stopDate.toISOString()} (newer cutoff)...`
  );

  const { records, stats } = await fetchPaidSessions(stripe, startUnix, stopUnix, (progress) => {
    if (progress.type === "page") {
      log(
        `Page ${progress.pageCount}: fetched ${progress.fetchedThisPage} sessions (${progress.paidThisPage} paid). ` +
          `Scanned ${progress.scannedSessions} total so far.`
      );
      return;
    }

    if (progress.type === "paid-sessions-processed") {
      log(
        `Processed ${progress.paidSessionsProcessed} paid sessions so far ` +
          `(${progress.totalLineItems} line items total).`
      );
      return;
    }

    if (progress.type === "line-items-multipage") {
      log(
        `Session ${progress.sessionId} has ${progress.lineItemCount} line items across ` +
          `${progress.lineItemPageCount} pages.`
      );
    }
  });

  log(`Writing ${format.toUpperCase()} output to ${outputPath}...`);
  if (format === "json") {
    const recordsToWrite = includeIds ? records : removeIds(records);
    fs.writeFileSync(outputPath, JSON.stringify(recordsToWrite, null, 2), "utf8");
  } else {
    fs.writeFileSync(outputPath, toCsvRows(records, includeIds), "utf8");
  }

  log(
    `Done. Exported ${records.length} paid sessions (${stats.totalLineItems} line items) ` +
      `from ${stats.pageCount} pages in ${formatElapsed(Date.now() - startedAt)}.`
  );
}

main().catch((error) => {
  process.stderr.write(`Error: ${error.message}\n`);
  process.exit(1);
});
