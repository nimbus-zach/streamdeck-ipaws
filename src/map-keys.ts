import streamDeck, {
	SingletonAction,
	type DidReceiveSettingsEvent,
	type KeyDownEvent,
	type WillAppearEvent,
	type WillDisappearEvent,
} from "@elgato/streamdeck";

import { activeAlerts, alertKind, parseStates, readFilter, stateLabel, type AlertFilter, type CapMessage, type FilterSettings } from "./cap.js";
import { groupTiles, type Block } from "./map-blocks.js";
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

/** `states` here is the states to zoom the map to; empty shows the whole country. */
type Settings = FilterSettings;

/** What a tile's settings ask for: where to zoom, and which alerts to show. */
function readTile(settings: Settings): Pick<Tile, "zoom" | "filter" | "choice"> {
	// The map shows every alert in view, whatever states it is zoomed to.
	const filter = { ...readFilter(settings), states: [] };
	const asked = filter.includeNws || filter.weaOnly || filter.hideTests;
	return { zoom: parseStates(settings.states), filter, choice: asked ? JSON.stringify(filter) : "" };
}

interface Tile {
	action: TileAction;
	deviceId: string;
	column: number;
	row: number;
	/** How many keys the tile's device has, to tell a whole page of tiles from a few. */
	deviceKeys: number;
	zoom: string[];
	filter: AlertFilter;
	choice: string;
	/** The image last sent to the key, so unchanged keys are not redrawn every frame. */
	shown: string;
}

interface Frame {
	time: Date | null;
	tiles: string[];
}

/** One map on the deck: the keys that draw it, and what it is showing. */
interface View {
	block: Block<Tile>;
	map: MapCanvas;
	/** True when the map fills the device, which gives up two corner keys to back and radar time. */
	full: boolean;
	/** Decoded radar images by frame time. */
	radar: Map<string, Uint8Array>;
	frames: Frame[];
	placements: Placement[];
	/** Key index -> the new alert it is flashing and when to stop. */
	flashing: Map<number, { alert: CapMessage; until: number }>;
}

/**
 * One key of a map. Every map key is this same action. Keys that touch form one map, laid across the
 * block they occupy, and each draws the slice at its own position: one tile alone shows the whole
 * map, and a page full of them is the map page. Touching keys set to different areas are separate
 * maps. Only on a full page does the bottom-left key go back and the bottom-right key show the radar time.
 */
export class MapTile extends SingletonAction<Settings> {
	override readonly manifestId = "com.alertdeck.ipaws.maptile";

	private tiles = new Map<string, Tile>();
	private views = new Map<string, View>();
	/** Tiles appear one at a time as a page opens; the maps are laid out once they have all arrived. */
	private layoutTimer: ReturnType<typeof setTimeout> | null = null;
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
			...readTile(ev.payload.settings),
			shown: "",
		});
		this.scheduleLayout();
		if (this.ticker) return;
		this.ticker = setInterval(() => this.draw(), TICK_MS);
		this.refresher = setInterval(() => this.views.forEach((view) => void this.loadRadar(view)), RADAR_REFRESH_MS);
		this.unsubscribe = monitor.subscribe((update) => this.onUpdate(update));
	}

	override onDidReceiveSettings(ev: DidReceiveSettingsEvent<Settings>): void {
		const tile = this.tiles.get(ev.action.id);
		if (!tile) return;
		Object.assign(tile, readTile(ev.payload.settings));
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
		this.views.clear();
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

	/** Sorts the keys into maps. A map whose keys and area are unchanged keeps its radar; the rest are made afresh. */
	private layout(): void {
		const views = new Map<string, View>();
		for (const block of groupTiles([...this.tiles.values()])) {
			const kept = this.views.get(block.id);
			if (kept) {
				kept.block = block;
				views.set(block.id, kept);
				continue;
			}
			const map = new MapCanvas(block.columns, block.rows, block.zoom);
			map.zoneLookup = (id) => zones.get(id);
			const full = block.tiles.length === block.columns * block.rows && block.tiles.length === block.tiles[0]!.deviceKeys;
			const view: View = { block, map, full, radar: new Map(), frames: [], placements: [], flashing: new Map() };
			views.set(block.id, view);
			for (const tile of block.tiles) tile.shown = "";
			// Draw the map straight away, then bring in radar.
			this.rebuild(view);
			void this.loadRadar(view);
			// An alert issued in the last half minute flashes on arrival, so opening the map shows where it is.
			this.flash(view, (alert) => Date.now() - alert.sent.getTime() < FLASH_MS);
		}
		this.views = views;
		this.draw();
	}

	private viewOf(tile: Tile): View | undefined {
		return [...this.views.values()].find((view) => view.block.tiles.includes(tile));
	}

	/** Which piece of its map a tile draws. */
	private indexOf(view: View, tile: Tile): number {
		return (tile.row - view.block.row) * view.map.columns + (tile.column - view.block.column);
	}

	/** The alerts a map shows: its own keys' choice, or that of the key that opened the map page. */
	private filterOf(view: View): AlertFilter {
		return view.block.chosen?.filter ?? mapView.filter;
	}

	override async onKeyDown(ev: KeyDownEvent<Settings>): Promise<void> {
		const tile = this.tiles.get(ev.action.id);
		const view = tile && this.viewOf(tile);
		if (!tile || !view) return;
		const index = this.indexOf(view, tile);
		try {
			if (this.isBack(view, tile)) {
				// With no profile named, Stream Deck returns to the page that was showing before.
				await streamDeck.profiles.switchToProfile(tile.deviceId);
			} else if (this.isInfo(view, tile)) {
				const offMap = view.placements.filter((p) => !p.label).map((p) => p.alert);
				const all = view.placements.map((p) => p.alert);
				await openDetails(offMap.length ? offMap : all, offMap.length ? "off the map" : scopeLabel(mapView.filter.states));
			} else if (view.flashing.delete(index)) {
				this.draw();
			} else {
				const here = view.placements.filter((p) => p.tiles.has(index)).map((p) => p.alert);
				// A few tiles have no radar-time key to reach the rest from, so an empty tile opens everything.
				const onMap = view.placements.filter((p) => p.label).map((p) => p.alert);
				if (here.length > 0) await openDetails(here, "this part of the map");
				else if (!view.full) await openDetails(onMap, view.block.zoom.length > 0 ? scopeLabel(view.block.zoom) : "the map");
			}
		} catch (error) {
			logger.error(`Map key press failed: ${error}`);
			await ev.action.showAlert();
		}
	}

	private isBack(view: View, tile: Tile): boolean {
		return view.full && tile.column === view.block.column && tile.row === view.block.row + view.map.rows - 1;
	}

	private isInfo(view: View, tile: Tile): boolean {
		return view.full && tile.column === view.block.column + view.map.columns - 1 && tile.row === view.block.row + view.map.rows - 1;
	}

	private onUpdate(update: MonitorUpdate): void {
		for (const view of this.views.values()) {
			this.rebuild(view);
			this.flash(view, (alert) => update.newAlerts.some((a) => a.id === alert.id));
		}
	}

	/** Starts the key under each chosen alert flashing, until 30 seconds after the alert was sent. */
	private flash(view: View, chosen: (alert: CapMessage) => boolean): void {
		for (const placement of view.placements) {
			if (!placement.label || !chosen(placement.alert)) continue;
			const index = Math.floor(placement.label[1] / TILE) * view.map.columns + Math.floor(placement.label[0] / TILE);
			view.flashing.set(index, { alert: placement.alert, until: Math.max(placement.alert.sent.getTime(), Date.now() - FLASH_MS) + FLASH_MS });
		}
	}

	/** Whether a map is still on the deck. Radar and zone outlines can arrive after it has gone. */
	private showing(view: View): boolean {
		return this.views.get(view.block.id) === view;
	}

	/** Fetches any radar frames not already held and drops the ones that have aged out of the loop. */
	private async loadRadar(view: View): Promise<void> {
		const { map, radar } = view;
		try {
			const wanted = pickFrames(await radarTimes(), FRAME_COUNT, LOOP_MINUTES);
			const results = await Promise.allSettled(
				wanted.filter((t) => !radar.has(t)).map(async (t) => [t, map.decodeRadar(await fetchRadar(map, t))] as const),
			);
			if (!this.showing(view)) return;
			for (const result of results) {
				if (result.status === "fulfilled" && result.value[1]) radar.set(result.value[0], result.value[1]);
				else if (result.status === "rejected") logger.warn(String(result.reason));
			}
			for (const time of [...radar.keys()]) if (!wanted.includes(time)) radar.delete(time);
			this.rebuild(view);
		} catch (error) {
			// Keep showing the frames already held; the corner key shows their time, so their age is visible.
			logger.warn(`Radar refresh failed: ${error}`);
		}
	}

	/** Re-renders every frame of a map from the radar held and the alerts active now. */
	private rebuild(view: View): void {
		const alerts = activeAlerts(monitor.messages.values(), new Date(), this.filterOf(view));
		view.placements = view.map.place(alerts);
		// Zone boundaries arrive from the NWS a moment later; until then the alert's counties are drawn.
		void zones.ensure(zonesNeeded(alerts)).then((arrived) => arrived && this.showing(view) && this.rebuild(view));
		const times = [...view.radar.keys()].sort();
		view.frames =
			times.length === 0
				? [{ time: null, tiles: view.map.render(null, view.placements) }]
				: times.map((t) => ({ time: new Date(t), tiles: view.map.render(view.radar.get(t)!, view.placements) }));
	}

	/** Runs on a timer, so a failure here is logged instead of taking the plugin down. */
	private draw(): void {
		this.tick++;
		for (const view of this.views.values()) {
			try {
				this.drawView(view);
			} catch (error) {
				logger.error(`Map draw failed: ${error}`);
			}
		}
	}

	private drawView(view: View): void {
		if (view.frames.length === 0) return;
		// Step through the frames, then hold on the newest one.
		const step = this.tick % (view.frames.length + HOLD_TICKS);
		const frame = view.frames[Math.min(step, view.frames.length - 1)]!;
		const now = Date.now();
		const offMap = view.placements.filter((p) => !p.label).map((p) => stateLabel(p.alert) || p.alert.eventCode);

		for (const tile of view.block.tiles) {
			const index = this.indexOf(view, tile);
			let image: string;
			if (this.isBack(view, tile)) image = backImage();
			else if (this.isInfo(view, tile)) {
				image = mapInfoImage(frame.time, view.placements.length - offMap.length, [...new Set(offMap)].slice(0, 3), monitor.stale);
			} else {
				const flash = view.flashing.get(index);
				if (flash && now >= flash.until) view.flashing.delete(index);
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
