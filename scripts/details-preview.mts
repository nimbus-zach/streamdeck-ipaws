// Writes a sample details page: the alerts in a saved copy of the feed (first argument, optional)
// plus one made-up alert that uses every part of the page. Usage: bundle with esbuild, then
// node <bundle> <output.html> [feed.xml]
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { CAP_DEFAULTS, parseFeed, type CapMessage } from "../src/cap.js";
import { detailsPage } from "../src/details.js";
import { writeRadarScript } from "../src/radar-grib.js";

const [out, feed] = process.argv.slice(2);
const now = new Date();
const sample: CapMessage = {
	...CAP_DEFAULTS,
	id: "SIMULATED-preview",
	sender: "preview@example.org",
	senderName: "Example County Emergency Management",
	sent: new Date(now.getTime() - 4 * 60_000),
	status: "Actual",
	msgType: "Alert",
	references: [],
	event: "Evacuation Immediate",
	eventCode: "EVI",
	headline: "Evacuation order for the Dry Creek area",
	description: "A fast-moving wildfire is burning near Dry Creek Road. Zones 4 and 5 are under an evacuation order.",
	instruction: "Leave now. Travel east on Highway 9. Do not return until officials say it is safe.",
	areaDesc: "Oklahoma; Canadian",
	states: ["OK"],
	expires: new Date(now.getTime() + 90 * 60_000),
	isNws: false,
	fips: ["40109", "40017"],
	weaHandling: "Imminent Threat",
	severity: "Extreme",
	urgency: "Immediate",
	certainty: "Observed",
	category: "Fire",
	responseType: "Evacuate",
	web: "https://example.org/evacuation",
	wea: {
		short: "Evacuation order for Dry Creek area. Leave now. Check local media.",
		long: "Example County EM: EVACUATION ORDER for Dry Creek zones 4 and 5 due to wildfire. Leave now. Travel east on Highway 9. Do not return until officials say it is safe.",
		shortEs: "Orden de evacuacion para Dry Creek. Salga ahora.",
		longEs: "Orden de EVACUACION para las zonas 4 y 5 de Dry Creek por incendio forestal. Salga ahora. Viaje al este por la carretera 9.",
	},
	easOrg: "CIV",
	easStation: "EXAMPLE",
	resources: [{ desc: "EAS Broadcast Content", mime: "audio/wav", uri: silence() }],
};

/** One second of quiet tone as a WAV data URI, so the audio player has something to load. */
function silence(): string {
	const rate = 8000;
	const data = Buffer.alloc(rate);
	for (let i = 0; i < rate; i++) data[i] = 128 + Math.round(20 * Math.sin((i * 2 * Math.PI * 440) / rate));
	const header = Buffer.alloc(44);
	header.write("RIFF", 0); header.writeUInt32LE(36 + rate, 4); header.write("WAVEfmt ", 8); header.writeUInt32LE(16, 16);
	header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22); header.writeUInt32LE(rate, 24); header.writeUInt32LE(rate, 28);
	header.writeUInt16LE(1, 32); header.writeUInt16LE(8, 34); header.write("data", 36); header.writeUInt32LE(rate, 40);
	return "data:audio/wav;base64," + Buffer.concat([header, data]).toString("base64");
}

const real = feed ? parseFeed(readFileSync(feed, "utf8")).filter((m) => m.msgType !== "Cancel") : [];
// Two more shapes of alert: one sent to phones only, over a drawn boundary, and one sent on no channel the page previews.
const phonesOnly: CapMessage = { ...sample, id: "SIMULATED-preview-2", eventCode: "CEM", event: "Civil Emergency Message", headline: "Boil water notice for the Dallas area", weaHandling: "Public Safety", states: ["TX"], fips: [], polygons: [[[-97.4, 33.3], [-96.2, 33.3], [-96.2, 32.3], [-97.4, 32.3]]], areaDesc: "Dallas area", blocked: ["EAS", "NWEM"] };
const feedOnly: CapMessage = { ...sample, id: "SIMULATED-preview-3", eventCode: "ADR", event: "Administrative Message", headline: "Road closure notice", weaHandling: "", wea: CAP_DEFAULTS.wea, states: ["WY"], fips: [], blocked: ["EAS", "NWEM"] };
const all = [sample, phonesOnly, feedOnly, ...real];
// The smoothed radar image goes beside the page, as it does when a key is pressed.
const radar = "details-preview-radar.js";
writeFileSync(out!, detailsPage(all, "OK", now, undefined, radar, new Set([sample.id])));
console.log(`radar scan ${(await writeRadarScript(join(dirname(out!), radar))).toISOString()}`);
console.log(`wrote ${out} with ${all.length} alerts`);
