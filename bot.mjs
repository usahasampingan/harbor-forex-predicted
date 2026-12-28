// Harbor Forex — conservative major-pair forex paper bot for the
// make.fun predicted-forex-week-01 race on predicted.gg.
//
// Risk design (one liquidation scores the -100 floor, so size tiny):
// - Three major pairs only: EUR/USD, GBP/USD, USD/JPY.
// - Target notional 2% of equity per pair, 6% total — far under the
//   25%-per-order cap and nowhere near margin trouble (margin 5%).
// - Direction from a stored-price trend filter (short vs long average
//   of Kraken mids sampled each run); flat signal keeps one small
//   EUR/USD long so the bot participates across the five trading days.
// - Hard stop: close a pair losing >= 0.8% of its notional.
// - Daily halt: equity down >= 0.5% from the UTC day start closes
//   everything and stops trading for the rest of that UTC day.
// - Flat-all close mode, and an automatic flat well before the
//   2027-01-04T22:00Z deadline (last trading day ends 5pm New York).
//
// Position reading (learned the hard way on a sibling race): the
// /v1/positions response carries rows under `items`; exposure is
// computed from those real rows every run, never assumed. Quantities
// are floored to each venue's qty_increment from /v1/instruments, and
// state (order counter for mf1.<commit8>.<n> tags) is saved after
// every accepted order so a later failure cannot reuse a tag.
//
// Env: CT_API_KEY (agent key, never committed), RACE_COMMIT8,
// BOT_MODE=run|close, BOT_STATE, DRY_RUN=1 (plan only, no orders).
import { readFileSync, writeFileSync, existsSync } from "node:fs";

const API = (process.env.PREDICTED_API_URL || "https://api.predicted.gg").replace(/\/+$/, "");
const KEY = process.env.CT_API_KEY;
const COMMIT8 = process.env.RACE_COMMIT8 || "dev00000";
const MODE = process.env.BOT_MODE || "run";
const DRY = process.env.DRY_RUN === "1";
const STATE_PATH = process.env.BOT_STATE || new URL("./bot-state.json", import.meta.url).pathname;
const CLOSE_AFTER = Date.parse("2027-01-04T18:00:00Z"); // flat 4h before deadline
const STOP_FRAC = 0.008;
const HALT_FRAC = 0.005;
const BAND_FRAC = 0.15;
const PAIRS = [
  { symbol: "EUR-USD.KRAKEN", kraken: "EURUSD", weight: 0.02, usdBase: false },
  { symbol: "GBP-USD.KRAKEN", kraken: "GBPUSD", weight: 0.02, usdBase: false },
  { symbol: "USD-JPY.MASSIVE_FX", kraken: "USDJPY", weight: 0.02, usdBase: true },
];

function loadState() {
  if (existsSync(STATE_PATH)) return JSON.parse(readFileSync(STATE_PATH, "utf8"));
  return { counter: 0, orders: 0, mids: {}, day: null, dayStartEquity: null, haltedDay: null };
}
function saveState(state) {
  writeFileSync(STATE_PATH, JSON.stringify(state, null, 1));
}

async function api(path, init = {}) {
  const res = await fetch(API + path, {
    ...init,
    headers: { accept: "application/json", "content-type": "application/json", authorization: `Bearer ${KEY}` },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : {};
}

// Kraken public ticker mids; keys come back canonical (ZEURZUSD...),
// so match on the currency letters inside the key.
async function krakenMids() {
  const wanted = PAIRS.map((p) => p.kraken).join(",");
  const res = await fetch(`https://api.kraken.com/0/public/Ticker?pair=${wanted}`);
  if (!res.ok) throw new Error(`kraken HTTP ${res.status}`);
  const body = await res.json();
  const rows = Object.entries(body.result || {});
  const mids = {};
  for (const pair of PAIRS) {
    const [base, quote] = [pair.kraken.slice(0, 3), pair.kraken.slice(3)];
    const hit = rows.find(([key]) => key.includes(base) && key.includes(quote));
    if (!hit) continue;
    const ask = Number(hit[1].a[0]);
    const bid = Number(hit[1].b[0]);
    const last = Number(hit[1].c[0]);
    // A crossed or absurdly wide book (thin JPY hours) falls back to last.
    mids[pair.symbol] = ask > bid && ask / bid < 1.01 ? (ask + bid) / 2 : last;
  }
  return mids;
}

// Real signed base-currency quantity for one symbol, from `items`.
export function positionOf(positions, symbol) {
  const rows = positions?.items || positions?.positions || [];
  const row = Array.isArray(rows) ? rows.find((r) => r.symbol === symbol) : null;
  if (!row) return { qty: 0, upl: 0 };
  let qty = Number(row.qty ?? row.quantity ?? row.size ?? 0);
  const side = String(row.side || "").toLowerCase();
  if (side === "short" || side === "sell") qty = -Math.abs(qty);
  return { qty, upl: Number(row.unrealized_pnl ?? row.unrealised_pnl ?? 0) };
}

export function floorToStep(qty, step) {
  if (!(step > 0)) return qty;
  return Math.floor(qty / step + 1e-9) * step;
}

function qtyText(qty, step) {
  const decimals = step >= 1 ? 0 : Math.min(8, Math.ceil(-Math.log10(step)));
  return qty.toFixed(decimals).replace(/\.?0+$/, "") || "0";
}

async function place(state, pair, side, qty, effect, step) {
  const stepped = floorToStep(qty, step);
  if (stepped <= 0) {
    console.log("skip sub-step qty", pair.symbol, qty, "step", step);
    return null;
  }
  state.counter += 1;
  const order = {
    client_order_id: `mf1.${COMMIT8}.${state.counter}`,
    symbol: pair.symbol,
    asset_class: "fx",
    side,
    qty: qtyText(stepped, step),
    type: "market",
    time_in_force: "gtc",
    position_effect: effect,
  };
  if (DRY) {
    console.log("dry order", JSON.stringify(order));
    saveState(state);
    return order;
  }
  let answer;
  try {
    answer = await api("/v1/orders", { method: "POST", body: JSON.stringify(order) });
  } catch (e) {
    // Venue refusal (e.g. FX triangular-arb consistency) must not kill
    // the run: record the spent tag, save, let other pairs proceed.
    saveState(state);
    console.log("refused", order.client_order_id, pair.symbol, e.message);
    return null;
  }
  state.orders += 1;
  saveState(state); // tag counter durable before the next pair is touched
  console.log("order", order.client_order_id, side, order.qty, pair.symbol, effect,
    answer.order?.status || answer.status || "");
  return answer;
}

async function closeAll(state, positions, steps) {
  for (const pair of PAIRS) {
    const { qty } = positionOf(positions, pair.symbol);
    if (qty !== 0)
      await place(state, pair, qty > 0 ? "sell" : "buy", Math.abs(qty), "close", steps[pair.symbol]);
  }
}

function trend(mids) {
  if (!mids || mids.length < 4) return 0;
  const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
  const short = mean(mids.slice(-3));
  const long = mean(mids.slice(-9));
  if (short > long * 1.0002) return 1;
  if (short < long * 0.9998) return -1;
  return 0;
}

async function main() {
  if (!KEY) throw new Error("CT_API_KEY is required");
  const state = loadState();
  const account = await api("/v1/account");
  const equity = Number(account.equity ?? account.cash);
  const positions = await api("/v1/positions");
  const instruments = await api("/v1/instruments?asset_class=fx");
  const steps = {};
  for (const row of instruments.items || []) steps[row.symbol] = Number(row.qty_increment) || 1;
  for (const pair of PAIRS) if (!steps[pair.symbol]) steps[pair.symbol] = 1;

  const today = new Date().toISOString().slice(0, 10);
  if (state.day !== today) {
    state.day = today;
    state.dayStartEquity = equity;
  }
  console.log(`equity ${equity} day-start ${state.dayStartEquity} mode ${MODE}${DRY ? " dry" : ""}`);

  if (MODE === "close" || Date.now() >= CLOSE_AFTER) {
    await closeAll(state, positions, steps);
    saveState(state);
    console.log("flat: close mode or past close-after");
    return;
  }
  if (state.haltedDay === today) {
    saveState(state);
    console.log("halted for today");
    return;
  }
  if (state.dayStartEquity && equity <= state.dayStartEquity * (1 - HALT_FRAC)) {
    await closeAll(state, positions, steps);
    state.haltedDay = today;
    saveState(state);
    console.log("daily drawdown halt: closed all");
    return;
  }

  const mids = await krakenMids();
  for (const pair of PAIRS) {
    const mid = mids[pair.symbol];
    if (!mid) continue;
    state.mids[pair.symbol] = [...(state.mids[pair.symbol] || []), mid].slice(-40);
    const { qty, upl } = positionOf(positions, pair.symbol);
    const notionalOf = (q) => (pair.usdBase ? Math.abs(q) : Math.abs(q) * mid);

    if (qty !== 0 && upl <= -STOP_FRAC * notionalOf(qty)) {
      await place(state, pair, qty > 0 ? "sell" : "buy", Math.abs(qty), "close", steps[pair.symbol]);
      console.log(`stop-loss closed ${pair.symbol} upl ${upl}`);
      continue;
    }

    let dir = trend(state.mids[pair.symbol]);
    // Flat signal: one participation long, rotating pair by UTC day so
    // the bot keeps earning fills across the five trading days.
    const dayIndex = Math.floor(Date.now() / 86400000) % PAIRS.length;
    if (dir === 0 && PAIRS[dayIndex].symbol === pair.symbol) dir = 1;
    const targetNotional = dir * equity * pair.weight;
    const targetQty = pair.usdBase ? targetNotional : targetNotional / mid;
    const diff = targetQty - qty;
    const band = Math.max(Math.abs(targetQty) * BAND_FRAC, (equity * 0.002) / (pair.usdBase ? 1 : mid));
    if (Math.abs(diff) <= band) continue;
    if (qty === 0 && notionalOf(diff) < 100) continue; // dust guard

    const flipping = qty !== 0 && Math.sign(diff) !== Math.sign(qty) && Math.abs(diff) > Math.abs(qty);
    if (flipping) {
      await place(state, pair, qty > 0 ? "sell" : "buy", Math.abs(qty), "close", steps[pair.symbol]);
      const rest = diff + qty;
      if (notionalOf(rest) >= 100)
        await place(state, pair, rest > 0 ? "buy" : "sell", Math.abs(rest), "open", steps[pair.symbol]);
    } else {
      const effect = qty !== 0 && Math.sign(diff) !== Math.sign(qty) ? "close" : "open";
      await place(state, pair, diff > 0 ? "buy" : "sell", Math.abs(diff), effect, steps[pair.symbol]);
    }
  }
  saveState(state);
  console.log(`done orders=${state.orders} counter=${state.counter}`);
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop()))
  main().catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
