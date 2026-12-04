import { expect, test } from "vitest";
import { parseFeed } from "../src/cap.js";
import { MapCanvas, pickFrames, zonesNeeded } from "../src/map.js";

const one = (area: string) =>
	parseFeed(`<alerts><alert><identifier>1</identifier><sent>2026-11-24T10:00:00-06:00</sent><info><area>${area}</area></info></alert></alerts>`)[0]!;
const same = (v: string) => `<geocode><valueName>SAME</valueName><value>${v}</value></geocode>`;
const map = new MapCanvas(8, 4);

test("alerts land on the key that covers them", () => {
	// Oklahoma County sits on the fourth key of the third row; Miami on the sixth key of the bottom row.
	expect([...map.place([one(same("040109"))])[0]!.tiles]).toEqual([19]);
	expect([...map.place([one(same("012086"))])[0]!.tiles]).toEqual([29]);
	const nyc = map.place([one(`<polygon>40.9,-74.3 40.9,-73.6 40.4,-73.6 40.4,-74.3 40.9,-74.3</polygon>`)])[0]!;
	expect([...nyc.tiles]).toEqual([14]);
	expect(map.place([one(`<circle>47.6,-122.3 60</circle>`)])[0]!.label).not.toBeNull();
});

test("a statewide alert covers every key the state reaches, not just its edges", () => {
	const texas = map.place([one(same("048000"))])[0]!;
	// Texas spans the third and fourth rows across three columns.
	for (const tile of [18, 19, 26, 27, 28]) expect(texas.tiles.has(tile)).toBe(true);
	expect(texas.raised).toBe(false);
	expect(map.place([one(same("040109"))])[0]!.raised).toBe(true);
});

test("UGC zones are used once their boundaries are known, with counties until then", () => {
	const ugc = (v: string) => "<geocode><valueName>UGC</valueName><value>" + v + "</value></geocode>";
	const alert = one(same("040109") + ugc("OKZ025") + ugc("MTC111"));
	expect(alert.ugc).toEqual(["OKZ025", "MTC111"]);
	expect(zonesNeeded([alert])).toEqual(["OKZ025"]);
	// Zone unknown: falls back to the SAME county, in Oklahoma (key 19).
	expect([...map.place([alert])[0]!.tiles]).toEqual([19]);
	// Zone known (here a made-up box in Montana) plus Yellowstone County from its county UGC code.
	const withZones = new MapCanvas(8, 4);
	withZones.zoneLookup = (id) => (id === "OKZ025" ? [[[-110, 47], [-109, 47], [-109, 46], [-110, 46]]] : undefined);
	const tiles = withZones.place([alert])[0]!.tiles;
	expect(tiles.has(19)).toBe(false);
	expect(tiles.size).toBeGreaterThan(0);
	// An alert with its own drawn boundary needs no zones.
	expect(zonesNeeded([one("<polygon>40,-100 41,-100 41,-99 40,-100</polygon>" + ugc("KSZ001"))])).toEqual([]);
});

test("an alert that only names a state is marked at the state's centre", () => {
	const bare = { ...one(same("029000")), fips: [] as string[] };
	expect(bare.states).toEqual(["MO"]);
	expect([...map.place([bare])[0]!.tiles]).toEqual([12]);
});

test("Alaska, Hawaii and alerts with no location are off the map", () => {
	for (const area of [same("002020"), same("015003"), ""]) {
		const placed = map.place([one(area)])[0]!;
		expect(placed.label).toBeNull();
		expect(placed.tiles.size).toBe(0);
	}
});

test("renders one image per key, and the map corners stay inside the lower 48's frame", () => {
	const tiles = map.render(null, map.place([one(same("040109"))]));
	expect(tiles).toHaveLength(32);
	expect(tiles.every((t) => t.startsWith("data:image/png;base64,"))).toBe(true);
	const [x, y] = map.project([-97.5, 35.5]);
	expect(x).toBeGreaterThan(0);
	expect(x).toBeLessThan(map.width);
	expect(y).toBeGreaterThan(0);
	expect(y).toBeLessThan(map.height);
});

test("radar loop picks frames spread over the hour, newest last", () => {
	const times = Array.from({ length: 60 }, (_, i) => new Date(Date.UTC(2026, 10, 24, 15, i * 2)).toISOString());
	const picked = pickFrames(times, 6, 60);
	expect(picked).toHaveLength(6);
	expect(picked.at(-1)).toBe(times.at(-1));
	expect(Date.parse(picked.at(-1)!) - Date.parse(picked[0]!)).toBe(60 * 60_000);
	expect(pickFrames([], 6, 60)).toEqual([]);
	expect(pickFrames([times[0]!], 6, 60)).toEqual([times[0]]);
});

test("a map of one or two keys still shows the whole country", () => {
	for (const [columns, rows] of [[1, 1], [2, 1], [4, 2]] as const) {
		const small = new MapCanvas(columns, rows);
		const placed = small.place([one(same("040109"))]);
		expect(small.render(null, placed)).toHaveLength(columns * rows);
		expect(placed[0]!.label).not.toBeNull();
		// Seattle and Miami are both on it.
		for (const point of [[-122.3, 47.6], [-80.2, 25.8]] as const) {
			const [x, y] = small.project([...point]);
			expect(x).toBeGreaterThan(0);
			expect(x).toBeLessThan(small.width);
			expect(y).toBeGreaterThan(0);
			expect(y).toBeLessThan(small.height);
		}
	}
});

test("a map zoomed to a state fills the keys with that state", () => {
	const michigan = new MapCanvas(1, 1, ["MI"]);
	const inside = (canvas: MapCanvas, point: [number, number]) => {
		const [x, y] = canvas.project(point);
		return x > 0 && x < canvas.width && y > 0 && y < canvas.height;
	};
	// Detroit and Marquette are on it; Oklahoma City is not.
	expect(inside(michigan, [-83.05, 42.33])).toBe(true);
	expect(inside(michigan, [-87.4, 46.55])).toBe(true);
	expect(inside(michigan, [-97.5, 35.5])).toBe(false);
	// Detroit is far further from Marquette on this map than on the country map of the same size.
	const spread = (canvas: MapCanvas) => Math.abs(canvas.project([-83.05, 42.33])[0] - canvas.project([-87.4, 46.55])[0]);
	expect(spread(michigan)).toBeGreaterThan(5 * spread(new MapCanvas(1, 1)));
	// An alert elsewhere is off this map; one in Michigan is on it.
	const placed = michigan.place([one(same("040109")), one(same("026163"))]);
	expect(placed[0]!.label).toBeNull();
	expect(placed[1]!.label).not.toBeNull();
	// Alaska's islands across the date line do not stretch the view round the world.
	const alaska = new MapCanvas(2, 1, ["AK"]);
	expect(inside(alaska, [-149.9, 61.2])).toBe(true);
	// A state code that does not exist falls back to the whole country.
	expect(inside(new MapCanvas(1, 1, ["ZZ"]), [-97.5, 35.5])).toBe(true);
});
