/**
 * Works out which map keys belong together. Keys that touch form one map, laid across the block they
 * occupy. Touching keys that ask for different areas are separate maps.
 */

/** What the grouping needs to know about one map key. */
export interface BlockTile {
	deviceId: string;
	column: number;
	row: number;
	/** States the key asks the map to zoom to; empty for none. */
	zoom: string[];
	/** Which alerts the key asks for, as text; empty when it asks for nothing in particular. */
	choice: string;
}

/** One map: the keys that draw it and the area of the device it covers. */
export interface Block<T extends BlockTile> {
	/** Stable for as long as the same keys show the same map, so its radar can be kept. */
	id: string;
	tiles: T[];
	/** Column and row of the block's top-left corner. */
	column: number;
	row: number;
	columns: number;
	rows: number;
	zoom: string[];
	/** The key whose settings the block uses; null when no key in it has any. */
	chosen: T | null;
}

/** A key's own settings as text, or "" when it has none. */
const settingsOf = (tile: BlockTile) => (tile.zoom.length > 0 || tile.choice ? `${tile.zoom.join(",")}|${tile.choice}` : "");

/** Splits keys into sets of keys that touch side to side or top to bottom. */
function touching<T extends BlockTile>(tiles: T[]): T[][] {
	const left = new Set(tiles);
	const sets: T[][] = [];
	for (const start of tiles) {
		if (!left.delete(start)) continue;
		const set = [start];
		for (let i = 0; i < set.length; i++) {
			const at = set[i]!;
			for (const other of [...left]) {
				if (other.deviceId !== at.deviceId || Math.abs(other.column - at.column) + Math.abs(other.row - at.row) !== 1) continue;
				left.delete(other);
				set.push(other);
			}
		}
		sets.push(set);
	}
	return sets;
}

export function groupTiles<T extends BlockTile>(tiles: T[]): Block<T>[] {
	const blocks: Block<T>[] = [];
	for (const set of touching(tiles)) {
		const asked = new Set(set.map(settingsOf).filter(Boolean));
		// Keys that touch and ask for one area, or none, are one map: set it on any one key of the block.
		// Where they ask for different areas, each area is its own map, and keys with no settings show the country.
		const parts = asked.size <= 1 ? [set] : [...new Set(set.map(settingsOf))].flatMap((s) => touching(set.filter((t) => settingsOf(t) === s)));
		for (const part of parts) {
			const inOrder = [...part].sort((a, b) => a.row - b.row || a.column - b.column);
			const chosen = inOrder.find((t) => settingsOf(t) !== "");
			const column = Math.min(...part.map((t) => t.column));
			const row = Math.min(...part.map((t) => t.row));
			blocks.push({
				id: [inOrder[0]!.deviceId, chosen ? settingsOf(chosen) : "", ...inOrder.map((t) => `${t.column}.${t.row}`)].join(" "),
				tiles: inOrder,
				column,
				row,
				columns: Math.max(...part.map((t) => t.column)) - column + 1,
				rows: Math.max(...part.map((t) => t.row)) - row + 1,
				zoom: chosen?.zoom ?? [],
				chosen: chosen ?? null,
			});
		}
	}
	return blocks;
}
