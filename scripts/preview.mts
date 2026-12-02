// Renders the whole map with live radar and sample alerts to a PNG, for checking by eye.
import { writeFileSync } from "node:fs";
import { PNG } from "pngjs";
import { parseFeed } from "../src/cap.js";
import { ZoneStore } from "../src/boundaries.js";
import { MapCanvas, TILE, fetchRadar, pickFrames, radarTimes, zonesNeeded } from "../src/map.js";

const alert = (id: string, code: string, area: string, wea = "") => `<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2"><identifier>${id}</identifier><sender>x@example.gov</sender><sent>2026-11-24T10:00:00-06:00</sent><status>Actual</status><msgType>Alert</msgType><info><event>e</event><eventCode><valueName>SAME</valueName><value>${code}</value></eventCode>${wea ? `<parameter><valueName>WEAHandling</valueName><value>${wea}</value></parameter>` : ""}<expires>2026-11-25T10:00:00-06:00</expires><area><areaDesc>a</areaDesc>${area}</area></info></alert>`;
const same = (...v: string[]) => v.map((s) => `<geocode><valueName>SAME</valueName><value>${s}</value></geocode>`).join("");
const alerts = parseFeed(`<alerts>${[
	alert("1", "EVI", same("040109") + ["OKZ025", "OKZ024", "OKZ029", "OKZ030"].map((u) => `<geocode><valueName>UGC</valueName><value>${u}</value></geocode>`).join("")),
	alert("8", "RWT", same("029000")),
	alert("2", "CAE", same("048000"), "Child Abduction Emergency"),
	alert("3", "CEM", `<polygon>40.9,-74.3 40.9,-73.6 40.4,-73.6 40.4,-74.3 40.9,-74.3</polygon>`, "Public Safety"),
	alert("4", "LAE", `<circle>47.6,-122.3 60</circle>`),
	alert("5", "RWT", same("006037")),
	alert("6", "CDW", same("002020")),
	alert("7", "EAN", same("012086"), "Presidential"),
].join("")}</alerts>`);

const map = new MapCanvas(8, 4);
const zones = new ZoneStore(null, console.error);
console.log("zones fetched:", await zones.ensure(zonesNeeded(alerts)));
map.zoneLookup = (id) => zones.get(id);
const times = pickFrames(await radarTimes(), 6, 60);
console.log("frames:", times.join(" "));
const t0 = Date.now();
const radar = map.decodeRadar(await fetchRadar(map, times.at(-1)!));
const placements = map.place(alerts);
console.log(placements.map((p) => `${p.alert.eventCode}:${p.label ? [...p.tiles].join("/") : "off-map"}`).join("  "));
const t1 = Date.now();
const tiles = map.render(radar, placements);
console.log(`fetch+decode ${t1 - t0}ms, render ${Date.now() - t1}ms, avg tile ${Math.round(tiles.join("").length / tiles.length / 1024)}KB`);

// Stitch the tiles back together with gaps, the way they sit on the deck.
const GAP = 14;
const out = new PNG({ width: 8 * (TILE + GAP), height: 4 * (TILE + GAP) });
tiles.forEach((uri, i) => {
	const tile = PNG.sync.read(Buffer.from(uri.split(",")[1]!, "base64"));
	PNG.bitblt(tile, out, 0, 0, TILE, TILE, (i % 8) * (TILE + GAP) + GAP / 2, Math.floor(i / 8) * (TILE + GAP) + GAP / 2);
});
writeFileSync(process.argv[2]!, PNG.sync.write(out));
