import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { Rings } from "./boundaries.js";
import { STATE_BY_FIPS, type CapMessage } from "./cap.js";
import type { AreaSource } from "./map.js";

type Point = [number, number];

/** Census tracts, west to east: where each one's residents are centred, how many there are, and its county. */
interface Tracts {
	n: number;
	lon: Float32Array;
	lat: Float32Array;
	pop: Uint32Array;
	county: Uint32Array;
}

let tracts: Tracts | null | undefined;

/** The tract table shipped in the plugin's data folder (built by scripts/popdata.mjs), or null if it is missing. */
function load(): Tracts | null {
	if (tracts !== undefined) return tracts;
	const path = ["../data/tracts.bin", "../com.alertdeck.ipaws.sdPlugin/data/tracts.bin"].map((p) => fileURLToPath(new URL(p, import.meta.url))).find(existsSync);
	if (!path) return (tracts = null);
	const file = readFileSync(path);
	const n = file.readUInt32LE(0);
	// Copied out so the arrays start on a four-byte boundary.
	const part = (i: number) => file.buffer.slice(file.byteOffset + 4 + i * n * 4, file.byteOffset + 4 + (i + 1) * n * 4);
	return (tracts = { n, lon: new Float32Array(part(0)), lat: new Float32Array(part(1)), pop: new Uint32Array(part(2)), county: new Uint32Array(part(3)) });
}

function within(ring: Point[], x: number, y: number): boolean {
	let inside = false;
	for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
		const [xi, yi] = ring[i]!;
		const [xj, yj] = ring[j]!;
		if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
	}
	return inside;
}

/** Tracts found inside each ring, remembered because zone boundaries are reused by every alert that names the zone. */
const found = new WeakMap<Point[], number[]>();

/** Indexes of the tracts whose centre lies inside the ring. */
function tractsIn(t: Tracts, ring: Point[]): number[] {
	const known = found.get(ring);
	if (known) return known;
	let [west, east, south, north] = [Infinity, -Infinity, Infinity, -Infinity];
	for (const [x, y] of ring) {
		west = Math.min(west, x);
		east = Math.max(east, x);
		south = Math.min(south, y);
		north = Math.max(north, y);
	}
	// The first tract at or east of the ring's western edge.
	let low = 0;
	let high = t.n;
	while (low < high) {
		const mid = (low + high) >> 1;
		if (t.lon[mid]! < west) low = mid + 1;
		else high = mid;
	}
	const inside: number[] = [];
	for (let i = low; i < t.n && t.lon[i]! <= east; i++) {
		if (t.lat[i]! >= south && t.lat[i]! <= north && within(ring, t.lon[i]!, t.lat[i]!)) inside.push(i);
	}
	found.set(ring, inside);
	return inside;
}

const FIPS_BY_STATE = Object.fromEntries(Object.entries(STATE_BY_FIPS).map(([fips, postal]) => [postal, fips]));

/**
 * About how many people live in an alert's area, from 2020 Census tracts. Counties and states the
 * alert names are counted exactly; a drawn boundary or forecast zone counts the tracts whose centre
 * of population falls inside it, so areas smaller than a tract can come out as zero. Null when the
 * tract table is missing.
 */
export function areaPopulation(alert: Pick<CapMessage, "fips" | "states">, area: { rings: Rings; source: AreaSource }): number | null {
	const t = load();
	if (!t) return null;
	let total = 0;
	if (area.source === "sender" || area.source === "zones") {
		const inside = new Set<number>();
		for (const ring of area.rings) for (const i of tractsIn(t, ring)) inside.add(i);
		for (const i of inside) total += t.pop[i]!;
		return total;
	}
	// A county code ending 000 means the whole state.
	const named = area.source === "counties" ? (alert.fips ?? []) : (alert.states ?? []).map((postal) => (FIPS_BY_STATE[postal] ?? "") + "000");
	const counties = new Set<number>();
	const states = new Set<number>();
	for (const fips of named) (fips.endsWith("000") ? states : counties).add(fips.endsWith("000") ? Number(fips.slice(0, 2)) : Number(fips));
	for (let i = 0; i < t.n; i++) if (counties.has(t.county[i]!) || states.has(Math.floor(t.county[i]! / 1000))) total += t.pop[i]!;
	return total;
}
