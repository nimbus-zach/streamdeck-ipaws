import { expect, test } from "vitest";

import { areaTimeZone } from "../src/timezone.js";

test("an alert's time zone comes from its state and where in the state it is", () => {
	expect(areaTimeZone("OK", [[-97.5, 35.5]])).toBe("America/Chicago");
	expect(areaTimeZone("WY", [])).toBe("America/Denver");
	expect(areaTimeZone("AZ", [[-112, 33.4]])).toBe("America/Phoenix");
	// El Paso is on Mountain time; the rest of Texas is Central.
	expect(areaTimeZone("TX", [[-106.4, 31.8]])).toBe("America/Denver");
	expect(areaTimeZone("TX", [[-96.8, 32.8]])).toBe("America/Chicago");
	// Pensacola against Miami, and the area's centre is what counts.
	expect(areaTimeZone("FL", [[-87.3, 30.4], [-87.1, 30.6]])).toBe("America/Chicago");
	expect(areaTimeZone("FL", [[-80.2, 25.8]])).toBe("America/New_York");
	// A split state with no drawn area falls back to the zone most of it keeps.
	expect(areaTimeZone("FL", [])).toBe("America/New_York");
	expect(areaTimeZone("ID", [[-116.8, 47.7]])).toBe("America/Los_Angeles");
});

test("an alert with no single state has no time zone", () => {
	expect(areaTimeZone("US", [])).toBeNull();
	expect(areaTimeZone(undefined, [[-97, 35]])).toBeNull();
});
