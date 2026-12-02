// Builds the plugin's data/tracts.bin from the Census Bureau's 2020 "centers of population" file:
// every census tract's resident count and the point its residents are centred on.
// Layout, little-endian: count (uint32), then four arrays of that length, sorted west to east:
// longitude (float32), latitude (float32), residents (uint32), county FIPS as a number (uint32).
import { mkdirSync, writeFileSync } from "node:fs";

const SOURCE = "https://www2.census.gov/geo/docs/reference/cenpop2020/tract/CenPop2020_Mean_TR.txt";
const out = new URL("../com.alertdeck.ipaws.sdPlugin/data/", import.meta.url);

const response = await fetch(SOURCE);
if (!response.ok) throw new Error(`Census returned HTTP ${response.status}`);
const tracts = (await response.text())
	.split(/\r?\n/)
	.slice(1)
	.map((line) => line.split(","))
	.filter((f) => f.length === 6 && Number(f[3]) > 0)
	.map(([state, county, , pop, lat, lon]) => ({ lon: Number(lon), lat: Number(lat), pop: Number(pop), county: Number(state + county) }))
	.sort((a, b) => a.lon - b.lon);

const n = tracts.length;
const buffer = new ArrayBuffer(4 + n * 16);
new DataView(buffer).setUint32(0, n, true);
const view = new DataView(buffer, 4);
tracts.forEach((t, i) => {
	view.setFloat32(i * 4, t.lon, true);
	view.setFloat32((n + i) * 4, t.lat, true);
	view.setUint32((2 * n + i) * 4, t.pop, true);
	view.setUint32((3 * n + i) * 4, t.county, true);
});
mkdirSync(out, { recursive: true });
writeFileSync(new URL("tracts.bin", out), Buffer.from(buffer));
console.log(`${n} tracts, ${tracts.reduce((sum, t) => sum + t.pop, 0).toLocaleString()} residents, ${buffer.byteLength.toLocaleString()} bytes`);
