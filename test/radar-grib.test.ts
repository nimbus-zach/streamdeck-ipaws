import { deflateSync } from "node:zlib";
import { PNG } from "pngjs";
import { expect, test } from "vitest";

import { decodeGrib, drawRadar, smooth } from "../src/radar-grib.js";

/** A GRIB2 message laid out like MRMS's: a 16-bit greyscale PNG of tenths of a dBZ above -999. */
function grib(nx: number, ny: number, dbz: number[], filter = 0): Buffer {
	const section = (number: number, length: number) => {
		const s = Buffer.alloc(length);
		s.writeUInt32BE(length, 0);
		s[4] = number;
		return s;
	};
	const head = Buffer.alloc(16);
	head.write("GRIB");
	head[7] = 2;
	const s3 = section(3, 72);
	s3.writeUInt32BE(nx, 30);
	s3.writeUInt32BE(ny, 34);
	s3.writeInt32BE(54_995_000, 46);
	s3.writeInt32BE(230_005_000, 50);
	s3.writeInt32BE(54_995_000 - (ny - 1) * 10_000, 55);
	s3.writeInt32BE(230_005_000 + (nx - 1) * 10_000, 59);
	const s5 = section(5, 21);
	s5.writeUInt16BE(41, 9);
	s5.writeFloatBE(-9990, 11);
	s5.writeUInt16BE(1, 17);
	s5[19] = 16;

	// Rows of big-endian samples, each behind a filter byte; filter 1 stores differences from the pixel to the left.
	const rows = Buffer.alloc((nx * 2 + 1) * ny);
	for (let y = 0; y < ny; y++) {
		const at = y * (nx * 2 + 1);
		rows[at] = filter;
		for (let x = 0; x < nx; x++) rows.writeUInt16BE(Math.round((dbz[y * nx + x]! + 999) * 10), at + 1 + x * 2);
		if (filter === 1) for (let i = nx * 2 - 1; i >= 2; i--) rows[at + 1 + i] = (rows[at + 1 + i]! - rows[at - 1 + i]!) & 255;
	}
	const chunk = (type: string, body: Buffer) => {
		const c = Buffer.alloc(12 + body.length);
		c.writeUInt32BE(body.length, 0);
		c.write(type, 4, "latin1");
		body.copy(c, 8);
		return c;
	};
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(nx, 0);
	ihdr.writeUInt32BE(ny, 4);
	ihdr[8] = 16;
	const png = Buffer.concat([Buffer.alloc(8), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
	const s7 = Buffer.concat([section(7, 5), png]);
	s7.writeUInt32BE(s7.length, 0);
	return Buffer.concat([head, s3, s5, s7, Buffer.from("7777")]);
}

const FIELD = [
	20, 30, -99, -99,
	40, 50, -99, -999,
	0.5, 0.5, 60, 60,
	0.5, 0.5, 60, 60,
];

test("a GRIB message decodes to dBZ, averaged in blocks, with no-echo cells as zero", () => {
	for (const filter of [0, 1]) {
		const grid = decodeGrib(grib(4, 4, FIELD, filter), 2);
		expect([grid.width, grid.height]).toEqual([2, 2]);
		expect([...grid.dbz].map((v) => Math.round(v * 10) / 10)).toEqual([35, 0, 0.5, 60]);
		// Cell centres run from 129.995W and 54.995N in hundredths of a degree, so the edges are round numbers.
		expect([grid.west, grid.east, grid.north, grid.south].map((v) => Math.round(v * 1000) / 1000)).toEqual([-130, -129.96, 55, 54.96]);
	}
	expect([...decodeGrib(grib(4, 4, FIELD), 1).dbz.slice(0, 4)]).toEqual([20, 30, 0, 0]);
});

test("anything but MRMS's PNG packing is refused", () => {
	const other = grib(4, 4, FIELD);
	other.writeUInt16BE(0, 16 + 72 + 9);
	expect(() => decodeGrib(other)).toThrow("5.0 is not supported");
	expect(() => decodeGrib(Buffer.from("not a grib file"))).toThrow("Not a GRIB2 file");
});

test("smoothing spreads an echo without changing its total, and the image is clear where there is none", () => {
	const dbz = new Float32Array(81);
	dbz[40] = 54;
	const grid = { width: 9, height: 9, west: -100, east: -99, north: 40, south: 39, dbz };
	smooth(grid);
	expect(dbz[40]!).toBeLessThan(54 / 4);
	expect(dbz[41]!).toBeGreaterThan(0);
	expect(dbz.reduce((a, b) => a + b, 0)).toBeCloseTo(54, 3);

	const image = PNG.sync.read(drawRadar(grid));
	expect(image.width).toBe(9);
	// Mercator stretches north-south: at 40N a square degree is about 1.3 times taller than wide.
	expect(image.height).toBe(12);
	expect(image.data[3]).toBe(0);
	const centre = (6 * 9 + 4) * 4;
	expect(image.data[centre + 3]).toBeGreaterThan(0);
});
