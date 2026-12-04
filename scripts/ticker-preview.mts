// Writes a page that plays the ticker as four dial segments side by side, at the plugin's own
// frame rate and speed, for checking by eye without a Stream Deck +.
import { writeFileSync } from "node:fs";
import { CAP_DEFAULTS, type CapMessage } from "../src/cap.js";
import { SEGMENT, TickerBand } from "../src/ticker.js";

const now = new Date();
const alert = (id: string, minutes: number, fields: Partial<CapMessage>): CapMessage =>
	({ ...CAP_DEFAULTS, id, sender: "x", senderName: "x", sent: new Date(now.getTime() - minutes * 60_000), status: "Actual", msgType: "Alert", references: [], headline: "", description: "", instruction: "", states: [], expires: null, isNws: false, ...fields }) as CapMessage;

const alerts = [
	alert("a", 3, { event: "Evacuation Immediate", eventCode: "EVI", weaHandling: "Imminent Threat", areaDesc: "Oklahoma County, OK", wea: { ...CAP_DEFAULTS.wea, short: "Wildfire near Lake Hefner. Evacuate north on Portland Ave now." } }),
	alert("b", 42, { event: "Civil Emergency Message", eventCode: "CEM", weaHandling: "Public Safety", areaDesc: "Dallas County, TX", headline: "Boil water notice for east Dallas" }),
	alert("c", 190, { event: "Child Abduction Emergency", eventCode: "CAE", weaHandling: "Child Abduction Emergency", areaDesc: "Georgia" }),
	alert("d", 600, { event: "Required Weekly Test", eventCode: "RWT", areaDesc: "Los Angeles, Orange, Riverside and San Bernardino Counties, CA" }),
];

const DIALS = 4, FPS = 10, SPEED = 70, SECONDS = 30;
const band = TickerBand.ofAlerts(alerts, now);
const frames: string[][] = [];
for (let f = 0; f < SECONDS * FPS; f++) {
	const offset = -DIALS * SEGMENT + (f * SPEED) / FPS;
	frames.push(Array.from({ length: DIALS }, (_, d) => band.slice(offset + d * SEGMENT)));
}
const still = (b: TickerBand, paused = false) => Array.from({ length: DIALS }, (_, d) => b.slice((b.scrolls ? 700 : 0) + d * SEGMENT, paused && d === 0));
const stills = {
	"Paused": still(band, true),
	"No alerts": still(TickerBand.ofMessage("No active alerts - US", "#94a3b8", DIALS * SEGMENT)),
	"Feed down": still(TickerBand.ofMessage("IPAWS - NO DATA", "#fca5a5", DIALS * SEGMENT)),
};
const row = (id: string) => `<div class="strip" id="${id}">${"<img width=200 height=100>".repeat(DIALS)}</div>`;
writeFileSync(
	process.argv[2]!,
	`<!doctype html><meta charset="utf-8"><title>Ticker preview</title>
<style>body{background:#222;color:#ddd;font:14px sans-serif;padding:24px}.strip{display:flex;width:${DIALS * SEGMENT}px;border:6px solid #000;border-radius:8px;margin:6px 0 22px}img{display:block}</style>
<p>Band ${band.width}px, ${SPEED}px a second, ${FPS} frames a second, first ${SECONDS} seconds.</p>${row("live")}
${Object.keys(stills).map((name, i) => `<p>${name}</p>${row("s" + i)}`).join("")}
<script>const frames=${JSON.stringify(frames)},stills=${JSON.stringify(Object.values(stills))};
const put=(id,f)=>document.querySelectorAll('#'+id+' img').forEach((img,i)=>img.src=f[i]);
stills.forEach((f,i)=>put('s'+i,f));let n=0;window.show=(i)=>put('live',frames[n=i]);setInterval(()=>{if(!window.hold)put('live',frames[n++%frames.length])},${1000 / FPS});</script>`,
);
console.log(`band ${band.width}px, avg segment ${Math.round(frames.flat().join("").length / frames.flat().length)} chars`);
