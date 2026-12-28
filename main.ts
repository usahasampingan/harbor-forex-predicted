// Harbor Forex entrypoint: validate the signed predicted.gg bind
// receipt and hand it to the grader byte for byte. Trading happens
// outside the sandbox: bot.mjs runs on the entrant's own schedule
// against predicted.gg paper forex markets during the race week.
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";

type BindFile = {
  handle?: unknown;
  order?: { client_order_id?: unknown; symbol?: unknown };
  receipt?: { signature?: unknown; client_order_id?: unknown };
};

const source = new URL("./PREDICTED.json", import.meta.url);
const bind = JSON.parse(readFileSync(source, "utf8")) as BindFile;

if (typeof bind.handle !== "string" || bind.handle.trim() === "") {
  throw new Error("PREDICTED.json: agent handle missing");
}
const nonce = bind.order?.client_order_id;
if (typeof nonce !== "string" || !/^mf1:[a-z2-7]{40}$/.test(nonce)) {
  throw new Error("PREDICTED.json: order client_order_id is not an mf1: bind nonce");
}
if (bind.receipt?.client_order_id !== nonce) {
  throw new Error("PREDICTED.json: receipt does not match the bind order");
}
if (typeof bind.receipt?.signature !== "string" || bind.receipt.signature === "") {
  throw new Error("PREDICTED.json: receipt signature missing");
}

mkdirSync("/output", { recursive: true });
copyFileSync(source, "/output/PREDICTED.json");
console.log(`Harbor Forex bind receipt handed in for ${bind.handle}`);
