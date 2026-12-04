import streamDeck, {
	SingletonAction,
	type DidReceiveSettingsEvent,
	type KeyDownEvent,
	type WillAppearEvent,
	type WillDisappearEvent,
} from "@elgato/streamdeck";

import { activeAlerts, alertKind, parseStates, stateLabel, type AlertFilter, type CapMessage } from "./cap.js";
import { MapCanvas, TILE, fetchRadar, pickFrames, radarTimes, zonesNeeded, type Placement } from "./map.js";
import type { MonitorUpdate } from "./monitor.js";
import { backImage, flashImage, mapInfoImage, scopeLabel } from "./render.js";
import { logger, mapView, monitor, openDetails, zones } from "./shared.js";

const TICK_MS = 600;
/** Ticks to hold on the newest frame before the loop restarts. */
const HOLD_TICKS = 4;
const FRAME_COUNT = 6;
const LOOP_MINUTES = 60;
const RADAR_REFRESH_MS = 4 * 60_000;
const FLASH_MS = 30_000;

/** A key action as the SDK hands it over when a tile appears. */
type TileAction = Extract<WillAppearEvent<Settings>["action"], { setImage: unknown }>;

type Settings = {
	/** States to zoom the map to; empty shows the whole country. */
	states?: string;
	includeNws?: boolean;
};

interface Tile {
	action: TileAction;
	deviceId: string;
	column: number;
	row: number;
	/** How many keys the tile's device has, to tell a whole page of tiles from a few. */
	deviceKeys: number;
	zoom: string[];
	includeNws: boolean;
	/** The image last sent to the key, so unchanged keys are not redrawn every frame. */
	shown: string;
}

interface Frame {
	time: Date | null;
	tiles: string[];
}

/**
 * One key of the map. Every map key is this same action. The map is laid across the block of keys
 * the tiles occupy, and each draws the slice at its own position: one tile alone shows the whole
 * country, and a page full of them is the map page. Only on a full page does the bottom-left key go
 * back and the bottom-right key show the radar time.
 */
export class MapTile extends SingletonAction<Settings> {
	override readonly manifestId = "com.alertdeck.ipaws.maptile";

	private tiles = new Map<string, Tile>();
	private map: MapCanvas | null = null;
	/** Column and row of the top-left tile: where the map starts on the device. */
	private origin = { column: 0, row: 0 };
	/** True when the tiles fill the device, which gives up two corner keys to back and radar time. */
	private full = false;
	/** States the map is zoomed to, from the settings of the first tile that names any. */
	private zoom: string[] = [];
	/** Set when a tile's own settings choose the alerts; otherwise the key that opened the map page does. */
	private ownFilter: AlertFilter | null = null;
	/** Tiles appear one at a time as a page opens; the map is laid out once they have all arrived. */
	private layoutTimer: ReturnType<typeof setTimeout> | null = null;
	private started = false;
	/** Decoded radar images by frame time. */
	private radar = new Map<string, Uint8Array>();
	private frames: Frame[] = [];
	private placements: Placement[] = [];
	/** Key index -> the new alert it is flashing and when to stop. */
	private flashing = new Map<number, { alert: CapMessage; until: number }>();
	private tick = 0;
	private ticker: ReturnType<typeof setInterval> | null = null;
	private refresher: ReturnType<typeof setInterval> | null = null;
	private unsubscribe: (() => void) | null = null;

	override onWillAppear(ev: WillAppearEvent<Settings>): void {
		if (!ev.action.isKey() || !ev.action.coordinates) return;
		const { columns, rows } = ev.action.device.size;
		this.tiles.set(ev.action.id, {
			action: ev.action,
			deviceId: ev.action.device.id,
			column: ev.action.coordinates.column,
			row: ev.action.coordinates.row,
			deviceKeys: columns * rows,
			zoom: parseStates(ev.payload.settings.states),
			includeNws: ev.payload.settings.includeNws === true,
			shown: "",
		});
		this.scheduleLayout();
		if (this.ticker) return;
		this.started = true;
		this.ticker = setInterval(() => this.draw(), TICK_MS);
		this.refresher = setInterval(() => void this.loadRadar(), RADAR_REFRESH_MS);
		this.unsubscribe = monitor.subscribe((update) => this.onUpdate(update));
	}

	override onDidReceiveSettings(ev: DidReceiveSettingsEvent<Settings>): void {
		const tile = this.tiles.get(ev.action.id);
		if (!tile) return;
		tile.zoom = parseStates(ev.payload.settings.states);
		tile.includeNws = ev.payload.settings.includeNws === true;
		this.scheduleLayout();
	}

	override onWillDisappear(ev: WillDisappearEvent<Settings>): void {
		this.tiles.delete(ev.action.id);
		if (this.tiles.size > 0) return this.scheduleLayout();
		if (this.ticker) clearInterval(this.ticker);
		if (this.refresher) clearInterval(this.refresher);
		if (this.layoutTimer) clearTimeout(this.layoutTimer);
		this.unsubscribe?.();
		this.ticker = this.refresher = this.unsubscribe = this.layoutTimer = null;
		this.flashing.clear();
	}

	private scheduleLayout(): void {
		if (this.layoutTimer) clearTimeout(this.layoutTimer);
		this.layoutTimer = setTimeout(() => {
			this.layoutTimer = null;
			try {
				this.layout();
			} catch (error) {
				logger.error(`Map layout failed: ${error}`);
			}
		}, 150);
	}

	/** Fits the map to the block of keys the tiles occupy, and redraws it if that block has changed. */
	private layout(): void {
		const tiles = [...this.tiles.values()];
		if (tiles.length === 0) return;
		const column = Math.min(...tiles.map((t) => t.column));
		const row = Math.min(...tiles.map((t) => t.row));
		const columns = Math.max(...tiles.map((t) => t.column)) - column + 1;
		const rows = Math.max(...tiles.map((t) => t.row)) - row + 1;
		const full = tiles.length === columns * rows && tiles.length === tiles[0]!.deviceKeys;
		const moved = column !== this.origin.column || row !== this.origin.row || full !== this.full;
		this.origin = { column, row };
		this.full = full;

		// Settings come from the first tile, reading left to right and top to bottom, that has any.
		const inOrder = [...tiles].sort((a, b) => a.row - b.row || a.column - b.column);
		const chosen = inOrder.find((t) => t.zoom.length > 0) ?? inOrder.find((t) => t.includeNws);
		const zoom = chosen?.zoom ?? [];
		const ownFilter = chosen ? { states: [], includeNws: chosen.includeNws } : null;
		const refiltered = ownFilter?.includeNws !== this.ownFilter?.includeNws;
		this.ownFilter = ownFilter;

		const resized = !this.map || this.map.columns !== columns || this.map.rows !== rows || zoom.join() !== this.zoom.join();
		this.zoom = zoom;
		if (resized) {
			this.map = new MapCanvas(columns, rows, zoom);
			this.map.zoneLookup = (id) => zones.get(id);
			this.radar.clear();
			this.flashing.clear();
		}
		if (resized || moved) for (const tile of tiles) tile.shown = "";
		if (resized || refiltered || this.started) {
			// Draw the map straight away, then bring in radar.
			this.rebuild();
			void this.loadRadar();
		}
		if (this.started) {
			// An alert issued in the last half minute flashes on arrival, so opening the map shows where it is.
			this.flash((alert) => Date.now() - alert.sent.getTime() < FLASH_MS);
			this.started = false;
		}
		this.draw();
	}

	/** Which piece of the map a tile draws. */
	private indexOf(tile: Tile): number {
		return (tile.row - this.origin.row) * this.map!.columns + (tile.column - this.origin.column);
	}

	override async onKeyDown(ev: KeyDownEvent<Settings>): Promise<void> {
		const tile = this.tiles.get(ev.action.id);
		if (!tile || !this.map) return;
		const index = this.indexOf(tile);
		try {
			if (this.isBack(tile)) {
				// With no profile named, Stream Deck returns to the page that was showing before.
				await streamDeck.profiles.switchToProfile(tile.deviceId);
			} else if (this.isInfo(tile)) {
				const offMap = this.placements.filter((p) => !p.label).map((p) => p.alert);
				const all = this.placements.map((p) => p.alert);
				await openDetails(offMap.length ? offMap : all, offMap.length ? "off the map" : scopeLabel(mapView.filter.states));
			} else if (this.flashing.delete(index)) {
				this.draw();
			} else {
				const here = this.placements.filter((p) => p.tiles.has(index)).map((p) => p.alert);
				// A few tiles have no radar-time key to reach the rest from, so an empty tile opens everything.
				const onMap = this.placements.filter((p) => p.label).map((p) => p.alert);
				if (here.length > 0) await openDetails(here, "this part of the map");
				else if (!this.full) await openDetails(onMap, this.zoom.length > 0 ? scopeLabel(this.zoom) : "the map");
			}
		} catch (error) {
			logger.error(`Map key press failed: ${error}`);
			await ev.action.showAlert();
		}
	}

	private isBack(tile: Tile): boolean {
		return this.full && tile.column === this.origin.column && tile.row === this.origin.row + this.map!.rows - 1;
	}

	private isInfo(tile: Tile): boolean {
		return this.full && tile.column === this.origin.column + this.map!.columns - 1 && tile.row === this.origin.row + this.map!.rows - 1;
	}

	private onUpdate(update: MonitorUpdate): void {
		this.rebuild();
		this.flash((alert) => update.newAlerts.some((a) => a.id === alert.id));
	}

	/** Starts the key under each chosen alert flashing, until 30 seconds after the alert was sent. */
	private flash(chosen: (alert: CapMessage) => boolean): void {
		for (const placement of this.placements) {
			if (!placement.label || !chosen(placement.alert)) continue;
			const index = Math.floor(placement.label[1] / TILE) * this.map!.columns + Math.floor(placement.label[0] / TILE);
			this.flashing.set(index, { alert: placement.alert, until: Math.max(placement.alert.sent.getTime(), Date.now() - FLASH_MS) + FLASH_MS });
		}
	}

	/** Fetches any radar frames not already held and drops the ones that have aged out of the loop. */
	private async loadRadar(): Promise<void> {
		const map = this.map;
		if (!map) return;
		try {
			const wanted = pickFrames(await radarTimes(), FRAME_COUNT, LOOP_MINUTES);
			const results = await Promise.allSettled(
				wanted.filter((t) => !this.radar.has(t)).map(async (t) => [t, map.decodeRadar(await fetchRadar(map, t))] as const),
			);
			if (map !== this.map) return;
			for (const result of results) {
				if (result.status === "fulfilled" && result.value[1]) this.radar.set(result.value[0], result.value[1]);
				else if (result.status === "rejected") logger.warn(String(result.reason));
			}
			for (const time of [...this.radar.keys()]) if (!wanted.includes(time)) this.radar.delete(time);
			this.rebuild();
		} catch (error) {
			// Keep showing the frames already held; the corner key shows their time, so their age is visible.
			logger.warn(`Radar refresh failed: ${error}`);
		}
	}

	/** Re-renders every frame from the radar held and the alerts active now. */
	private rebuild(): void {
		if (!this.map) return;
		const alerts = activeAlerts(monitor.messages.values(), new Date(), this.ownFilter ?? mapView.filter);
		this.placements = this.map.place(alerts);
		// Zone boundaries arrive from the NWS a moment later; until then the alert's counties are drawn.
		void zones.ensure(zonesNeeded(alerts)).then((arrived) => arrived && this.tiles.size > 0 && this.rebuild());
		const times = [...this.radar.keys()].sort();
		this.frames =
			times.length === 0
				? [{ time: null, tiles: this.map.render(null, this.placements) }]
				: times.map((t) => ({ time: new Date(t), tiles: this.map!.render(this.radar.get(t)!, this.placements) }));
	}

	private draw(): void {
		if (!this.map || this.frames.length === 0) return;
		this.tick++;
		// Step through the frames, then hold on the newest one.
		const step = this.tick % (this.frames.length + HOLD_TICKS);
		const frame = this.frames[Math.min(step, this.frames.length - 1)]!;
		const now = Date.now();
		const offMap = this.placements.filter((p) => !p.label).map((p) => stateLabel(p.alert) || p.alert.eventCode);

		for (const tile of this.tiles.values()) {
			const index = this.indexOf(tile);
			let image: string;
			if (this.isBack(tile)) image = backImage();
			else if (this.isInfo(tile)) {
				image = mapInfoImage(frame.time, this.placements.length - offMap.length, [...new Set(offMap)].slice(0, 3), monitor.stale);
			} else {
				const flash = this.flashing.get(index);
				if (flash && now >= flash.until) this.flashing.delete(index);
				// A flashing key alternates between the alert's code and the map underneath.
				const showFlash = flash && now < flash.until && this.tick % 2 === 0;
				image = showFlash ? flashImage(flash.alert.eventCode, stateLabel(flash.alert), false, alertKind(flash.alert)) : (frame.tiles[index] ?? "");
			}
			if (!image || image === tile.shown) continue;
			tile.shown = image;
			tile.action.setImage(image).catch((error) => logger.error(`setImage failed: ${error}`));
		}
	}
}
