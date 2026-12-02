import { rename, writeFile } from "node:fs/promises";
import { gunzipSync, inflateSync } from "node:zlib";
import { PNG } from "pngjs";

// The details page's radar: NOAA's MRMS composite reflectivity, read as numbers from the GRIB files
// in NOAA's public bucket, smoothed, and drawn as one image of the lower 48.

const BUCKET = "https://noaa-mrms-pds.s3.amazonaws.com/";
const PRODUCT = "CONUS/MergedReflectivityQCComposite_00.50/";
const FILE = "MRMS_MergedReflectivityQCComposite_00.50_";

/** Reflectivity in dBZ on a latitude/longitude grid, rows north to south. Zero means no echo or no coverage. */
export interface RadarGrid {
	width: number;
	height: number;
	/** Outer edges of the grid, in degrees. */
	west: number;
	east: number;
	north: number;
	south: number;
	dbz: Float32Array;
}

/** Lets timers and key events run between the heavy steps. */
const breathe = () => new Promise<void>((resolve) => setImmediate(resolve));

const stamp = (d: Date) => d.toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-");

/** The newest file in the bucket and the time of its scan. Files arrive every two minutes. */
export async function latestRadarKey(now = new Date()): Promise<{ key: string; time: Date }> {
	const from = new Date(now.getTime() - 20 * 60_000);
	// Just after midnight UTC today's folder may still be empty, so yesterday's is tried too.
	for (const day of new Set([stamp(now).slice(0, 8), stamp(from).slice(0, 8)])) {
		const prefix = `${PRODUCT}${day}/`;
		const after = day === stamp(from).slice(0, 8) ? `&start-after=${prefix}${FILE}${stamp(from)}.grib2.gz` : "";
		const response = await fetch(`${BUCKET}?list-type=2&prefix=${prefix}${after}`, { signal: AbortSignal.timeout(20_000) });
		if (!response.ok) throw new Error(`Radar file list returned HTTP ${response.status}`);
		const key = [...(await response.text()).matchAll(/<Key>([^<]+\.grib2\.gz)<\/Key>/g)].at(-1)?.[1];
		const t = key && /_(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)\.grib2\.gz$/.exec(key);
		if (key && t) return { key, time: new Date(Date.UTC(+t[1]!, +t[2]! - 1, +t[3]!, +t[4]!, +t[5]!, +t[6]!)) };
	}
	throw new Error("No recent radar file in NOAA's bucket");
}

/**
 * Reads one MRMS GRIB2 message into a grid, averaging blocks of `factor` x `factor` cells. MRMS packs
 * the field as a single 16-bit greyscale PNG (data template 5.41); nothing else is understood.
 */
export function decodeGrib(grib: Buffer, factor = 2): RadarGrid {
	if (grib.toString("latin1", 0, 4) !== "GRIB" || grib[7] !== 2) throw new Error("Not a GRIB2 file");
	const signed = (offset: number) => (grib[offset]! & 0x80 ? -(grib.readUInt16BE(offset) & 0x7fff) : grib.readUInt16BE(offset));
	let grid: { nx: number; ny: number; la1: number; lo1: number; la2: number; lo2: number } | null = null;
	let packing: { template: number; reference: number; binary: number; decimal: number } | null = null;
	let data: Buffer | null = null;
	for (let pos = 16; pos + 5 <= grib.length && grib.toString("latin1", pos, pos + 4) !== "7777"; ) {
		const length = grib.readUInt32BE(pos);
		const section = grib[pos + 4];
		if (section === 3) {
			grid = { nx: grib.readUInt32BE(pos + 30), ny: grib.readUInt32BE(pos + 34), la1: grib.readInt32BE(pos + 46) / 1e6, lo1: grib.readInt32BE(pos + 50) / 1e6, la2: grib.readInt32BE(pos + 55) / 1e6, lo2: grib.readInt32BE(pos + 59) / 1e6 };
		} else if (section === 5) {
			packing = { template: grib.readUInt16BE(pos + 9), reference: grib.readFloatBE(pos + 11), binary: signed(pos + 15), decimal: signed(pos + 17) };
		} else if (section === 7) {
			data = grib.subarray(pos + 5, pos + length);
		}
		if (length < 5) break;
		pos += length;
	}
	if (!grid || !packing || !data) throw new Error("GRIB file is missing its grid or data");
	if (packing.template !== 41) throw new Error(`GRIB data template 5.${packing.template} is not supported`);
	if (grid.la1 <= grid.la2) throw new Error("GRIB grid does not run north to south");

	// The PNG: gather its compressed chunks, inflate, then undo each row's filter.
	const chunks: Buffer[] = [];
	let depth = 0;
	for (let p = 8; p + 8 <= data.length; ) {
		const length = data.readUInt32BE(p);
		const type = data.toString("latin1", p + 4, p + 8);
		if (type === "IHDR") {
			depth = data[p + 16]!;
			if (data.readUInt32BE(p + 8) !== grid.nx || data.readUInt32BE(p + 12) !== grid.ny || data[p + 17] !== 0 || (depth !== 8 && depth !== 16)) throw new Error("Unexpected PNG inside the GRIB file");
		}
		if (type === "IDAT") chunks.push(data.subarray(p + 8, p + 8 + length));
		p += 12 + length;
	}
	const raw = inflateSync(Buffer.concat(chunks));
	const bpp = depth / 8;
	const stride = grid.nx * bpp;
	if (raw.length < (stride + 1) * grid.ny) throw new Error("PNG inside the GRIB file is cut short");

	const width = Math.floor(grid.nx / factor);
	const height = Math.floor(grid.ny / factor);
	const dbz = new Float32Array(width * height);
	const scale = 2 ** packing.binary / 10 ** packing.decimal;
	const offset = packing.reference / 10 ** packing.decimal;
	let row = new Uint8Array(stride);
	let above = new Uint8Array(stride);
	for (let y = 0; y < height * factor; y++) {
		const filter = raw[y * (stride + 1)];
		const src = y * (stride + 1) + 1;
		for (let x = 0; x < stride; x++) {
			const a = x >= bpp ? row[x - bpp]! : 0;
			const b = above[x]!;
			let v = raw[src + x]!;
			if (filter === 1) v += a;
			else if (filter === 2) v += b;
			else if (filter === 3) v += (a + b) >> 1;
			else if (filter === 4) {
				const c = x >= bpp ? above[x - bpp]! : 0;
				const p = a + b - c;
				const pa = Math.abs(p - a);
				const pb = Math.abs(p - b);
				const pc = Math.abs(p - c);
				v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
			}
			row[x] = v;
		}
		const out = Math.floor(y / factor) * width;
		for (let x = 0; x < width * factor; x++) {
			const value = offset + (bpp === 2 ? (row[x * 2]! << 8) | row[x * 2 + 1]! : row[x]!) * scale;
			// Negative values are MRMS's codes for no echo and no coverage.
			if (value > 0) dbz[out + Math.floor(x / factor)]! += value;
		}
		[row, above] = [above, row];
	}
	for (let i = 0; i < dbz.length; i++) dbz[i]! /= factor * factor;

	const dLon = (grid.lo2 - grid.lo1) / (grid.nx - 1);
	const dLat = (grid.la1 - grid.la2) / (grid.ny - 1);
	const west = (grid.lo1 > 180 ? grid.lo1 - 360 : grid.lo1) - dLon / 2;
	const north = grid.la1 + dLat / 2;
	return { width, height, west, east: west + width * factor * dLon, north, south: north - height * factor * dLat, dbz };
}

/** Blurs the grid in place: three passes of a three-cell average each way, close to a Gaussian about 1.4 cells wide. */
export function smooth(grid: RadarGrid): void {
	const { width, height, dbz } = grid;
	const other = new Float32Array(dbz.length);
	for (let pass = 0; pass < 3; pass++) {
		for (let y = 0; y < height; y++) {
			const start = y * width;
			for (let x = 0; x < width; x++) {
				const i = start + x;
				other[i] = (dbz[x > 0 ? i - 1 : i]! + dbz[i]! + dbz[x < width - 1 ? i + 1 : i]!) / 3;
			}
		}
		for (let y = 0; y < height; y++) {
			const up = y > 0 ? -width : 0;
			const down = y < height - 1 ? width : 0;
			for (let i = y * width; i < (y + 1) * width; i++) dbz[i] = (other[i + up]! + other[i]! + other[i + down]!) / 3;
		}
	}
}

/** The usual weather radar colours, by dBZ. Colours between the steps are blended. */
const RAMP: [number, number, number, number][] = [
	[5, 0x04, 0xe9, 0xe7], [10, 0x01, 0x9f, 0xf4], [15, 0x03, 0x00, 0xf4], [20, 0x02, 0xfd, 0x02], [25, 0x01, 0xc5, 0x01],
	[30, 0x00, 0x8e, 0x00], [35, 0xfd, 0xf8, 0x02], [40, 0xe5, 0xbc, 0x00], [45, 0xfd, 0x95, 0x00], [50, 0xfd, 0x00, 0x00],
	[55, 0xd4, 0x00, 0x00], [60, 0xbc, 0x00, 0x00], [65, 0xf8, 0x00, 0xfd], [70, 0x98, 0x54, 0xc6],
];
/** Echoes weaker than this are not drawn; from here they fade in over ten dBZ. */
const FAINTEST = 2;
const STEPS_PER_DBZ = 4;

/** Red, green, blue and opacity for every quarter dBZ from 0 to 75. */
const COLOURS = (() => {
	const table = new Uint8Array(75 * STEPS_PER_DBZ * 4 + 4);
	for (let i = 0; i * 4 < table.length; i++) {
		const v = i / STEPS_PER_DBZ;
		if (v < FAINTEST) continue;
		let k = 0;
		while (k < RAMP.length - 2 && v > RAMP[k + 1]![0]) k++;
		const [v0, ...from] = RAMP[k]!;
		const [v1, ...to] = RAMP[k + 1]!;
		const f = Math.min(1, Math.max(0, (v - v0) / (v1 - v0)));
		for (let c = 0; c < 3; c++) table[i * 4 + c] = from[c]! + (to[c]! - from[c]!) * f;
		table[i * 4 + 3] = 255 * Math.min(1, (v - FAINTEST) / 10);
	}
	return table;
})();

const mercY = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));

/**
 * Draws the grid as a transparent PNG in Web Mercator, so a map can stretch it between the grid's
 * corners. Each image row takes its values from the two grid rows either side of its latitude.
 */
export function drawRadar(grid: RadarGrid): Buffer {
	const { width, north, south, dbz } = grid;
	const top = mercY(north);
	const bottom = mercY(south);
	const height = Math.round((width * (top - bottom)) / (((grid.east - grid.west) * Math.PI) / 180));
	const png = new PNG({ width, height });
	const last = COLOURS.length / 4 - 1;
	for (let y = 0; y < height; y++) {
		const lat = (Math.atan(Math.exp(top - ((y + 0.5) / height) * (top - bottom))) * 360) / Math.PI - 90;
		const at = Math.min(grid.height - 1, Math.max(0, ((north - lat) / (north - south)) * grid.height - 0.5));
		const r0 = Math.floor(at);
		const r1 = Math.min(grid.height - 1, r0 + 1);
		const f = at - r0;
		for (let x = 0; x < width; x++) {
			const v = dbz[r0 * width + x]! * (1 - f) + dbz[r1 * width + x]! * f;
			if (v < FAINTEST) continue;
			const c = Math.min(last, Math.round(v * STEPS_PER_DBZ)) * 4;
			png.data.set(COLOURS.subarray(c, c + 4), (y * width + x) * 4);
		}
	}
	// Light compression: the file is read once from the same disk, so speed matters more than size.
	return PNG.sync.write(png, { deflateLevel: 1, filterType: 0 });
}

/** The newest radar scan, smoothed and drawn. */
export async function latestRadar(): Promise<{ time: Date; bounds: { west: number; east: number; north: number; south: number }; png: Buffer }> {
	const { key, time } = await latestRadarKey();
	const response = await fetch(BUCKET + key, { signal: AbortSignal.timeout(30_000) });
	if (!response.ok) throw new Error(`Radar file returned HTTP ${response.status}`);
	const grib = gunzipSync(Buffer.from(await response.arrayBuffer()));
	await breathe();
	const grid = decodeGrib(grib);
	await breathe();
	smooth(grid);
	await breathe();
	const { west, east, north, south } = grid;
	return { time, bounds: { west, east, north, south }, png: drawRadar(grid) };
}

/**
 * Writes the newest radar as a script the details page loads: a call to ipawsRadar() carrying the
 * image, its corners and the scan time. A script, because a page opened from disk may load one from
 * its own folder but may not hand an image file from disk to the map.
 */
export async function writeRadarScript(path: string): Promise<Date> {
	const { time, bounds, png } = await latestRadar();
	const body = `ipawsRadar(${JSON.stringify({ time: time.toISOString(), ...bounds, image: "data:image/png;base64," + png.toString("base64") })});\n`;
	// Written beside its final name and then renamed, so the page never reads half a file.
	await writeFile(path + ".part", body, "utf8");
	await rename(path + ".part", path);
	return time;
}
