import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { Rings } from "./boundaries.js";
import { alertKind, KIND_COLORS, STATE_BY_FIPS, type CapMessage } from "./cap.js";
import geo from "./data/geo.json" with { type: "json" };
import { alertArea } from "./map.js";
import { SIMULATED_PREFIX } from "./monitor.js";
import { areaPopulation } from "./population.js";
import { areaTimeZone } from "./timezone.js";

/** A file shipped in the plugin folder: next to the built plugin (bin/ -> ui/), or in the plugin folder when run from source. */
function asset(relative: string): Buffer {
	const path = [`../${relative}`, `../com.alertdeck.ipaws.sdPlugin/${relative}`].map((p) => fileURLToPath(new URL(p, import.meta.url))).find(existsSync);
	if (!path) throw new Error(`${relative} is missing from the plugin`);
	return readFileSync(path);
}

function esc(value: string): string {
	return value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** Longitude and latitude to five places, about a metre, to keep the page small. */
const round = (rings: [number, number][][]) => rings.map((ring) => ring.map(([lon, lat]) => [Math.round(lon * 1e5) / 1e5, Math.round(lat * 1e5) / 1e5]));

/** State outlines by postal code, for the locator map in the alert graphic. */
const STATE_OUTLINES = JSON.stringify(Object.fromEntries(Object.entries(geo.states as unknown as Record<string, { rings: [number, number][][] }>).map(([fips, state]) => [STATE_BY_FIPS[fips] ?? fips, state.rings])));

/** What the page needs to know about one alert. */
export function alertRecord(alert: CapMessage, zoneLookup: (id: string) => Rings | undefined) {
	const kind = alertKind(alert);
	const area = alertArea(alert, zoneLookup);
	return {
		id: alert.id,
		code: alert.eventCode,
		kind,
		color: KIND_COLORS[kind],
		simulated: alert.id.startsWith(SIMULATED_PREFIX),
		msgType: alert.msgType,
		event: alert.event,
		headline: alert.headline,
		description: alert.description,
		instruction: alert.instruction,
		areaDesc: alert.areaDesc,
		sender: alert.senderName,
		senderId: alert.sender,
		sent: alert.sent.toISOString(),
		timeZone: areaTimeZone(alert.states[0], [...area.rings.flat(), ...area.dots]),
		expires: alert.expires?.toISOString() ?? null,
		states: alert.states,
		severity: alert.severity,
		urgency: alert.urgency,
		certainty: alert.certainty,
		category: alert.category,
		responseType: alert.responseType,
		web: alert.web,
		contact: alert.contact,
		weaHandling: alert.weaHandling,
		wea: alert.wea,
		easText: alert.easText,
		easOrg: alert.easOrg,
		easStation: alert.easStation,
		blocked: alert.blocked,
		resources: alert.resources,
		population: areaPopulation(alert, area),
		area: { rings: round(area.rings), dots: round([area.dots])[0]!, source: area.source },
	};
}

/**
 * A self-contained page about the active alerts, opened when a key is pressed: the message, an
 * interactive map of its area, and previews of how it reads as a wireless alert, on the Emergency
 * Alert System and on NOAA Weather Radio. Only the map libraries, map tiles and radar come from the
 * internet; the rest is in the file. The basemap is OpenFreeMap's public dark style (OpenStreetMap data).
 * `radarScript` names a file beside the page that will hold the smoothed radar image (see radar-grib.ts).
 * `mine` holds the ids of the alerts belonging to the key that was pressed, described by `scope`: the
 * page lists those first and opens on the first of them. Without it, every alert is the key's.
 */
export function detailsPage(
	alerts: CapMessage[],
	scope: string,
	updated: Date | null,
	zoneLookup: (id: string) => Rings | undefined = () => undefined,
	radarScript: string | null = null,
	mine: Set<string> | null = null,
): string {
	const data = { scope, radar: radarScript, alerts: alerts.map((a) => ({ ...alertRecord(a, zoneLookup), mine: !mine || mine.has(a.id) })) };
	// "<" is escaped so alert text can never close the script element.
	const json = JSON.stringify(data).replace(/</g, "\\u003c");
	const fonts = ([600, 700] as const)
		.map((weight) => `@font-face{font-family:Tomorrow;font-weight:${weight};src:url(data:font/woff;base64,${asset(`fonts/tomorrow-latin-${weight}-normal.woff`).toString("base64")}) format("woff")}`)
		.join("");
	const count = `${alerts.length} active IPAWS alert${alerts.length === 1 ? "" : "s"}`;
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(count)}</title>
<link rel="stylesheet" href="https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.css" integrity="sha384-MinO0mNliZ3vwppuPOUnGa+iq619pfMhLVUXfC4LHwSCvF9H+6P/KO4Q7qBOYV5V" crossorigin="anonymous">
<style>${fonts}${asset("ui/details.css").toString("utf8")}</style>
</head>
<body>
<header class="topbar">
<h1>${esc(count)}${mine ? "" : ` · ${esc(scope)}`}</h1>
<p>From FEMA's IPAWS public feed, last updated ${esc(updated ? updated.toLocaleString() : "unknown")}. This page is a snapshot; press the key again for a fresh one.</p>
</header>
<div class="layout">
<nav class="list" id="list" aria-label="Active alerts"></nav>
<main class="detail" id="detail"></main>
</div>
<script type="application/json" id="data">${json}</script>
<script type="application/json" id="states">${STATE_OUTLINES}</script>
<script src="https://unpkg.com/maplibre-gl@4.7.1/dist/maplibre-gl.js" integrity="sha384-SYKAG6cglRMN0RVvhNeBY0r3FYKNOJtznwA0v7B5Vp9tr31xAHsZC0DqkQ/pZDmj" crossorigin="anonymous"></script>
<script>${asset("ui/details.js").toString("utf8").replace(/<\/script/gi, "<\\/script")}</script>
</body>
</html>`;
}
