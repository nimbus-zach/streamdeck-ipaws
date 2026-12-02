// Builds src/data/geo.json: simplified state outlines and county centre points, from us-atlas.
import { readFileSync, writeFileSync } from "node:fs";
import { feature } from "topojson-client";

const load = (name) => JSON.parse(readFileSync(new URL(`../node_modules/us-atlas/${name}`, import.meta.url)));
const round = (n) => Math.round(n * 100) / 100;

/** Area-weighted centre of a ring, and the ring's area. */
function centroid(ring) {
	let a = 0, cx = 0, cy = 0;
	for (let i = 0; i < ring.length - 1; i++) {
		const [x0, y0] = ring[i], [x1, y1] = ring[i + 1];
		const f = x0 * y1 - x1 * y0;
		a += f; cx += (x0 + x1) * f; cy += (y0 + y1) * f;
	}
	return a === 0 ? { c: ring[0], area: 0 } : { c: [cx / (3 * a), cy / (3 * a)], area: Math.abs(a / 2) };
}

/** Outer rings of a Polygon or MultiPolygon. */
const rings = (g) => (g.type === "Polygon" ? [g.coordinates[0]] : g.coordinates.map((p) => p[0]));
const largest = (g) => rings(g).map(centroid).sort((a, b) => b.area - a.area)[0].c.map(round);

const statesTopo = load("states-10m.json");
const states = {};
for (const f of feature(statesTopo, statesTopo.objects.states).features) {
	const simplified = rings(f.geometry)
		.map((ring) => ring.map(([x, y]) => [round(x), round(y)]).filter((p, i, all) => i === 0 || p[0] !== all[i - 1][0] || p[1] !== all[i - 1][1]))
		.filter((ring) => ring.length >= 4);
	states[f.id] = { rings: simplified, c: largest(f.geometry) };
}

const countiesTopo = load("counties-10m.json");
const counties = {};
for (const f of feature(countiesTopo, countiesTopo.objects.counties).features) counties[f.id] = largest(f.geometry);

writeFileSync(new URL("../src/data/geo.json", import.meta.url), JSON.stringify({ states, counties }));
console.log(Object.keys(states).length, "states,", Object.keys(counties).length, "counties");
