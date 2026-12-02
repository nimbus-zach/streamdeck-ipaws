// Polls the real FEMA feed once and prints what each key would show.
import { activeAlerts, stateLabel } from "../src/cap.js";
import { Monitor } from "../src/monitor.js";
const m = new Monitor(console.error);
await m.poll();
console.log("ok:", m.lastSuccess !== null, "error:", m.lastError, "messages:", m.messages.size);
for (const includeNws of [false, true]) {
	const a = activeAlerts(m.messages.values(), new Date(), { states: [], includeNws });
	console.log(`active (weather ${includeNws ? "in" : "out"}):`, a.length, a.slice(0, 8).map((x) => `${x.eventCode} - ${stateLabel(x)}`));
}
