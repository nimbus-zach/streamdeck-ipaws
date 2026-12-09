import { expect, test } from "vitest";

import { groupTiles, type BlockTile } from "../src/map-blocks.js";

const tile = (column: number, row: number, zoom: string[] = [], choice = "", deviceId = "d"): BlockTile => ({ deviceId, column, row, zoom, choice });
const shape = (tiles: BlockTile[]) => groupTiles(tiles).map((b) => `${b.zoom.join("+") || "US"} ${b.columns}x${b.rows}@${b.column},${b.row}`).sort();

test("touching keys set to different states are separate maps", () => {
	expect(shape([tile(0, 0, ["OK"]), tile(1, 0, ["NC"])])).toEqual(["NC 1x1@1,0", "OK 1x1@0,0"]);
});

test("keys apart from each other are separate maps, even with the same settings", () => {
	expect(shape([tile(0, 0, ["MI"]), tile(3, 1, ["MI"])])).toEqual(["MI 1x1@0,0", "MI 1x1@3,1"]);
	// A plain country key elsewhere on the page is not pulled into the zoomed one.
	expect(shape([tile(0, 0, ["MI"]), tile(2, 0)])).toEqual(["MI 1x1@0,0", "US 1x1@2,0"]);
});

test("a block with one setting among its keys is one map with that setting", () => {
	const page = [tile(1, 0), tile(0, 0, ["MI"], "nws"), tile(0, 1), tile(1, 1)];
	const [block] = groupTiles(page);
	expect(shape(page)).toEqual(["MI 2x2@0,0"]);
	expect(block!.chosen).toBe(page[1]);
	expect(block!.tiles.map((t) => `${t.column},${t.row}`)).toEqual(["0,0", "1,0", "0,1", "1,1"]);
});

test("a block with no settings is one country map that leaves the alert choice to the page", () => {
	const [block] = groupTiles([tile(0, 0), tile(1, 0), tile(2, 0)]);
	expect(block!.columns).toBe(3);
	expect(block!.zoom).toEqual([]);
	expect(block!.chosen).toBeNull();
});

test("where touching keys ask for different areas, keys without settings show the country", () => {
	expect(shape([tile(0, 0, ["OK"]), tile(1, 0), tile(2, 0, ["NC"])])).toEqual(["NC 1x1@2,0", "OK 1x1@0,0", "US 1x1@1,0"]);
});

test("keys on different devices never join, and a map keeps its identity while nothing about it changes", () => {
	expect(groupTiles([tile(0, 0, [], "", "a"), tile(1, 0, [], "", "b")])).toHaveLength(2);
	const id = (tiles: BlockTile[]) => groupTiles(tiles)[0]!.id;
	expect(id([tile(0, 0, ["OK"]), tile(1, 0)])).toBe(id([tile(1, 0), tile(0, 0, ["OK"])]));
	expect(id([tile(0, 0, ["OK"])])).not.toBe(id([tile(0, 0, ["NC"])]));
	expect(id([tile(0, 0, ["OK"])])).not.toBe(id([tile(0, 0, ["OK"]), tile(1, 0)]));
});

test("touching keys that ask for different alerts are separate maps too", () => {
	expect(groupTiles([tile(0, 0, [], "wea"), tile(1, 0, [], "tests")])).toHaveLength(2);
});
