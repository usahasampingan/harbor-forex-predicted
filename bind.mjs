// Harbor Forex bind-by-receipt for predicted-forex-week-01.
// Computes the deterministic mf1: nonce, places one far-below-touch
// resting BTC-USD limit buy that never fills (so out_of_class_fills
// stays 0), and writes PREDICTED.json next to this file.
// Env: CT_API_KEY, MAKEFUN_ACCOUNT_ID, PREDICTED_AGENT_ID,
// PREDICTED_AGENT_HANDLE. Secrets are never committed.
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";

const API = (process.env.PREDICTED_API_URL || "https://api.predicted.gg").replace(/\/+$/, "");
const env = (name) => {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`missing env ${name}`);
  return value;
};

// RFC 4648 base32, lowercase, no padding.
function base32Lower(bytes) {
  const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
  let out = "";
  let acc = 0;
  let bits = 0;
  for (const byte of bytes) {
    acc = (acc << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += alphabet[(acc >>> bits) & 31];
    }
  }
  if (bits > 0) out += alphabet[(acc << (5 - bits)) & 31];
  return out;
}

const preimage = [
  "makefun predicted bind v1",
  "predicted-forex-week-01",
  env("MAKEFUN_ACCOUNT_ID"),
  env("PREDICTED_AGENT_ID"),
].join("\n");
const nonce = "mf1:" + base32Lower(createHash("sha256").update(preimage, "utf8").digest()).slice(0, 40);

const res = await fetch(`${API}/v1/orders`, {
  method: "POST",
  headers: { "content-type": "application/json", authorization: `Bearer ${env("CT_API_KEY")}` },
  body: JSON.stringify({
    client_order_id: nonce,
    symbol: "BTC-USD",
    asset_class: "crypto",
    side: "buy",
    qty: "0.0001",
    type: "limit",
    limit_price: "1",
    time_in_force: "gtc",
  }),
});
const body = await res.json();
if (!res.ok) throw new Error(`bind HTTP ${res.status}: ${JSON.stringify(body).slice(0, 300)}`);
const bound = { handle: env("PREDICTED_AGENT_HANDLE"), order: body.order, receipt: body.receipt };
writeFileSync(new URL("./PREDICTED.json", import.meta.url), JSON.stringify(bound, null, 1));
console.log("bound", bound.handle, nonce, body.order?.status);
