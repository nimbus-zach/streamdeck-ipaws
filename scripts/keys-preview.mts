// Writes the key faces side by side as one SVG, for checking by eye.
import { writeFileSync } from "node:fs";
import { backImage, countImage, flashImage, latestImage, mapInfoImage } from "../src/render.js";
const faces = [
	countImage(0, "US", false), countImage(12, "OK TX", false), countImage(null, "US", false), countImage(3, "US", true),
	flashImage("EVI", "OK", false), flashImage("EVI", "OK+2", true), flashImage("RWT", "OK", false, "test"), flashImage("CEM", "TX", false, "safety"), flashImage("CAE", "TX", false, "amber"), flashImage("EAN", "US", false, "national"),
	latestImage({ eventCode: "CAE", sent: new Date(Date.now() - 42 * 60000) } as any, "TX", new Date(), false), latestImage(null, "", new Date(), false),
	backImage(), mapInfoImage(new Date(), 3, ["AK", "HI"], false), mapInfoImage(null, 0, [], true),
];
const inner = faces.map((uri, i) => `<svg x='${(i % 6) * 152 + 4}' y='${Math.floor(i / 6) * 152 + 4}' width='144' height='144'>${decodeURIComponent(uri.split(",")[1]!).replace(/^<svg[^>]*>|<\/svg>$/g, "")}</svg>`).join("");
writeFileSync(process.argv[2]!, `<svg xmlns='http://www.w3.org/2000/svg' width='916' height='460'><rect width='916' height='460' fill='#444'/>${inner}</svg>`);
