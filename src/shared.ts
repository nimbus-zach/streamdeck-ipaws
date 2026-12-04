import streamDeck from "@elgato/streamdeck";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { ZoneStore } from "./boundaries.js";
import { activeAlerts, type AlertFilter, type CapMessage } from "./cap.js";
import { Monitor } from "./monitor.js";
import { detailsPage } from "./details.js";
import { zonesNeeded } from "./map.js";
import { writeRadarScript } from "./radar-grib.js";

export const logger = streamDeck.logger.createScope("ipaws");

const dataDir =
	process.platform === "win32"
		? join(process.env.APPDATA ?? homedir(), "ipaws-streamdeck")
		: join(homedir(), "Library", "Application Support", "ipaws-streamdeck");

export const monitor = new Monitor((message) => logger.warn(message), join(dataDir, "alert-log.json"));

export const zones = new ZoneStore(join(dataDir, "nws-zones.json"), (message) => logger.warn(message));

/** The map page layout bundled with the plugin, for the 8 x 4 Stream Deck XL. */
export const MAP_PROFILE = "profiles/IPAWS Map XL";

/** Which alerts the map shows. Set by the key that opened the map. */
export const mapView: { filter: AlertFilter } = { filter: { states: [], includeNws: false } };

/** The radar image the details page loads from its own folder. */
const RADAR_SCRIPT = "ipaws-radar.js";
/** NOAA publishes a scan every two minutes, so a radar image this fresh is not fetched again. */
const RADAR_FRESH_MS = 150_000;
let radarMade = 0;
let radarJob: Promise<void> | null = null;

/**
 * Makes sure a current radar image is on its way to the details page, without holding the page up:
 * the page shows NOAA's radar tiles until the image appears, and keeps them if it never does.
 */
async function refreshRadar(): Promise<void> {
	const path = join(tmpdir(), RADAR_SCRIPT);
	if (Date.now() - radarMade < RADAR_FRESH_MS && existsSync(path)) return;
	if (!radarJob) {
		// Clear the last image first, so the page cannot pick up an old one while the new one is made.
		// The job is recorded before anything is awaited, so two quick presses cannot both start one.
		radarJob = rm(path, { force: true })
			.then(() => writeRadarScript(path))
			.then(() => void (radarMade = Date.now()))
			.catch((error) => void logger.warn(`Could not make the radar image: ${error}`))
			.finally(() => (radarJob = null));
	}
}

/**
 * Writes every active alert to a page and opens it in the browser on the first of `mine`, the alerts
 * of the key that was pressed. Those are listed first, under `scope`; the rest follow.
 */
export async function openDetails(mine: CapMessage[], scope: string): Promise<void> {
	const everything = activeAlerts(monitor.messages.values(), new Date(), { states: [], includeNws: true });
	const ids = new Set(mine.map((a) => a.id));
	const alerts = [...mine, ...everything.filter((a) => !ids.has(a.id))];
	const path = join(tmpdir(), "ipaws-active-alerts.html");
	await refreshRadar().catch((error) => logger.warn(`Could not clear the old radar image: ${error}`));
	// Give missing zone boundaries a few seconds to arrive; the page falls back to counties without them.
	// Only the key's own alerts are waited for; the others use whatever boundaries are already known.
	await Promise.race([zones.ensure(zonesNeeded(mine)), new Promise((resolve) => setTimeout(resolve, 4000))]);
	await writeFile(path, detailsPage(alerts, scope, monitor.lastSuccess, (id) => zones.get(id), RADAR_SCRIPT, ids), "utf8");
	const done = (error: Error | null) => error && logger.error(`Could not open details page: ${error.message}`);
	if (process.platform === "win32") execFile("cmd", ["/c", "start", "", path], done);
	else execFile("open", [path], done);
}
