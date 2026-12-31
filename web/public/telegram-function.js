// Node-RED function node: turns icharger/events into Telegram messages.
// Wire it as: mqtt in (icharger/events, output "a parsed JSON object") -> function -> telegram sender.
const CHAT_ID = "YOUR_CHAT_ID";
const TIME_ZONE = "Europe/Athens";

const e = msg.payload;
const when = new Date(e.time || Date.now()).toLocaleString("en-GB", { timeZone: TIME_ZONE });

const send = (text) => ({
  payload: { chatId: CHAT_ID, type: "message", content: `${text} (${when})` }
});

// Charger connection
const chargerTexts = {
  charger_connected: "[🔌] Charger connected",
  charger_disconnected: "[❌] Charger disconnected",
  no_answer: "[⚠] Charger stopped answering",
  answering_again: "[✅] Charger is answering again"
};
if (chargerTexts[e.type]) return send(chargerTexts[e.type]);

// Channel changes
if (e.type !== "state") return null;

const mAh = e.capacity_mAh | 0; // negative for a discharge
const run = e.from === "discharging" || mAh < 0 ? "discharge" : e.from === "charging" ? "charge" : "run";
const min = Math.floor(e.time_s / 60);
const sec = String(e.time_s % 60).padStart(2, "0");
const done = `${mAh} mAh in ${min}:${sec}`;

const texts = {
  charging: "[⚡] started charging",
  discharging: "[📉] started discharging",
  balancing: "[⚖] is balancing",
  stopped: `[⏹] ${run} stopped: ${done}`,
  finished: `[🔋] ${run} finished: ${done}`,
  error: `[⚠] error: ${e.text || e.error}`,
  question: `[❓] is asking something on its screen (${e.question})`
};

// A quick double stop goes straight to ready
const wasRunning = ["charging", "discharging", "balancing"].includes(e.from);
const to = e.to === "ready" && wasRunning ? "stopped" : e.to;

const text = texts[to];
if (!text) return null;
return send(`Channel ${e.channel} ${text}`);
