import { expect, test } from "vitest";

import { groupDials, type GroupDial } from "../src/ticker-groups.js";

const dial = (column: number, custom = false, deviceId = "d"): GroupDial => ({ deviceId, column, custom });
const shape = (dials: GroupDial[]) => groupDials(dials).map((g) => `${g.dials.map((d) => d.column).join("")}>${g.lead.column}`);

test("neighbouring dials are one ticker even when their settings differ", () => {
	// Before, a dial with its own settings ran a separate ticker, drifting past its neighbours.
	expect(shape([dial(0), dial(1, true), dial(2), dial(3)])).toEqual(["0123>1"]);
	expect(shape([dial(3), dial(1), dial(0), dial(2)])).toEqual(["0123>0"]);
});

test("the ticker uses the leftmost dial that has been set, else the leftmost dial", () => {
	expect(shape([dial(0), dial(1, true), dial(2, true)])).toEqual(["012>1"]);
	expect(shape([dial(0, true), dial(1, true)])).toEqual(["01>0"]);
});

test("dials with a gap between them, or on different devices, are separate tickers", () => {
	expect(shape([dial(0), dial(1), dial(3)])).toEqual(["01>0", "3>3"]);
	expect(groupDials([dial(0, false, "a"), dial(1, false, "b")])).toHaveLength(2);
});

test("a ticker keeps its identity when a setting changes, and loses it when a dial is added", () => {
	const key = (dials: GroupDial[]) => groupDials(dials)[0]!.key;
	expect(key([dial(0), dial(1)])).toBe(key([dial(0, true), dial(1)]));
	expect(key([dial(0), dial(1)])).not.toBe(key([dial(0), dial(1), dial(2)]));
});
