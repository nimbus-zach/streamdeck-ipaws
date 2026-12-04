import {
	SingletonAction,
	type DialAction,
	type DialDownEvent,
	type DialRotateEvent,
	type DidReceiveSettingsEvent,
	type TouchTapEvent,
	type WillAppearEvent,
	type WillDisappearEvent,
} from "@elgato/streamdeck";

import { activeAlerts, parseStates, type AlertFilter } from "./cap.js";
import type { MonitorUpdate } from "./monitor.js";
import { scopeLabel } from "./render.js";
import { logger, monitor, openDetails } from "./shared.js";
import { SEGMENT, TickerBand } from "./ticker.js";

type Settings = {
	states?: string;
	includeNws?: boolean;
	speed?: string;
};

/** How often the strip is redrawn while the ticker is moving. */
const FRAME_MS = 100;
/** Pixels a second. */
const SPEEDS: Record<string, number> = { slow: 40, normal: 70, fast: 110 };
/** How far one click of the dial moves the ticker. */
const PIXELS_PER_TICK = 60;

interface Dial {
	action: DialAction<Settings>;
	deviceId: string;
	column: number;
	filter: AlertFilter;
	speed: number;
	/** Dials on one device with the same settings share this, and so share one ticker. */
	stripKey: string;
	/** The image last sent, so a segment that has not changed is not sent again. */
	shown: string;
}

/** One ticker, running across neighbouring dials. */
interface Strip {
	band: TickerBand | null;
	/** How far along the band the strip's left edge is. */
	offset: number;
	paused: boolean;
	/** Set when the alerts, their ages or the strip's width may have changed. */
	dirty: boolean;
	width: number;
	/** An alert that has just been issued, to bring onto the strip at the next redraw. */
	bringIn: string | null;
}

function readSettings(deviceId: string, settings: Settings): Pick<Dial, "filter" | "speed" | "stripKey"> {
	const filter = { states: parseStates(settings.states), includeNws: settings.includeNws === true };
	const speed = SPEEDS[settings.speed ?? ""] ?? SPEEDS.normal!;
	return { filter, speed, stripKey: [deviceId, filter.states.join(","), filter.includeNws, speed].join("|") };
}

/**
 * A scrolling line of the active alerts on the touch strip of a Stream Deck +. Put the same action
 * on neighbouring dials and they join into one ticker; each dial draws the part passing its segment.
 * Turning a dial moves the ticker, pressing one pauses it, and touching an alert opens it.
 */
export class TickerDial extends SingletonAction<Settings> {
	override readonly manifestId = "com.alertdeck.ipaws.ticker";

	private dials = new Map<string, Dial>();
	private strips = new Map<string, Strip>();
	private timer: ReturnType<typeof setInterval> | null = null;
	private unsubscribe: (() => void) | null = null;
	private lastFrame = 0;
	private lastMinute = -1;

	override onWillAppear(ev: WillAppearEvent<Settings>): void {
		if (!ev.action.isDial()) return;
		const deviceId = ev.action.device.id;
		this.dials.set(ev.action.id, {
			action: ev.action,
			deviceId,
			column: ev.action.coordinates.column,
			...readSettings(deviceId, ev.payload.settings),
			shown: "",
		});
		this.unsubscribe ??= monitor.subscribe((update) => this.onUpdate(update));
		if (!this.timer) {
			this.lastFrame = Date.now();
			this.timer = setInterval(() => this.frame(), FRAME_MS);
		}
		this.frame();
	}

	override onWillDisappear(ev: WillDisappearEvent<Settings>): void {
		this.dials.delete(ev.action.id);
		if (this.dials.size > 0) return;
		if (this.timer) clearInterval(this.timer);
		this.unsubscribe?.();
		this.timer = this.unsubscribe = null;
		this.strips.clear();
	}

	override onDidReceiveSettings(ev: DidReceiveSettingsEvent<Settings>): void {
		const dial = this.dials.get(ev.action.id);
		if (dial) Object.assign(dial, readSettings(dial.deviceId, ev.payload.settings));
	}

	override onDialRotate(ev: DialRotateEvent<Settings>): void {
		const strip = this.stripOf(ev.action.id)?.strip;
		if (!strip) return;
		strip.offset += ev.payload.ticks * PIXELS_PER_TICK;
		this.frame();
	}

	override onDialDown(ev: DialDownEvent<Settings>): void {
		const strip = this.stripOf(ev.action.id)?.strip;
		if (!strip) return;
		strip.paused = !strip.paused;
		this.frame();
	}

	/** Touching an alert opens it; touching anywhere else opens every alert the ticker is showing. */
	override async onTouchTap(ev: TouchTapEvent<Settings>): Promise<void> {
		const found = this.stripOf(ev.action.id);
		if (!found) return;
		const { dial, strip, first } = found;
		const active = activeAlerts(monitor.messages.values(), new Date(), dial.filter);
		const id = strip.band?.alertAt(strip.offset + (dial.column - first) * SEGMENT + ev.payload.tapPos[0]);
		const touched = active.filter((a) => a.id === id);
		try {
			await openDetails(touched.length > 0 ? touched : active, scopeLabel(dial.filter.states));
		} catch (error) {
			logger.error(`Could not write details page: ${error}`);
			await ev.action.showAlert();
		}
	}

	/** The ticker a dial belongs to, and the column of that ticker's leftmost dial. */
	private stripOf(actionId: string): { dial: Dial; strip: Strip; first: number } | null {
		const dial = this.dials.get(actionId);
		const strip = dial && this.strips.get(dial.stripKey);
		if (!dial || !strip) return null;
		const columns = [...this.dials.values()].filter((d) => d.stripKey === dial.stripKey).map((d) => d.column);
		return { dial, strip, first: Math.min(...columns) };
	}

	private onUpdate(update: MonitorUpdate): void {
		for (const strip of this.strips.values()) strip.dirty = true;
		for (const dial of this.dials.values()) {
			// The newest of the new alerts this ticker shows is brought straight onto the strip.
			const fresh = activeAlerts(update.newAlerts, new Date(), dial.filter)[0];
			const strip = this.strips.get(dial.stripKey);
			if (fresh && strip) strip.bringIn = fresh.id;
		}
	}

	private build(strip: Strip, dial: Dial): void {
		const now = new Date();
		const alerts = activeAlerts(monitor.messages.values(), now, dial.filter);
		const was = strip.band;
		const anchor = was?.anchorAt(strip.offset) ?? null;
		if (monitor.stale) strip.band = TickerBand.ofMessage("IPAWS - NO DATA", "#fca5a5", strip.width);
		else if (alerts.length > 0) strip.band = TickerBand.ofAlerts(alerts, now);
		else if (monitor.lastSuccess === null) strip.band = TickerBand.ofMessage("Checking IPAWS...", "#94a3b8", strip.width);
		else strip.band = TickerBand.ofMessage(`No active alerts - ${scopeLabel(dial.filter.states)}`, "#94a3b8", strip.width);
		strip.dirty = false;

		// A ticker that has just started, and a newly issued alert, come in from the right-hand edge.
		const start = strip.bringIn ? strip.band.startOf(strip.bringIn) : null;
		if (start !== null) {
			strip.offset = start - strip.width;
			strip.paused = false;
		} else if (strip.band.scrolls && !was?.scrolls) {
			strip.offset = -strip.width;
		} else if (anchor) {
			// Alerts arriving, expiring or ageing change the band's layout. Keep the alert being read where it is.
			const at = strip.band.startOf(anchor.id);
			if (at !== null) strip.offset = at + anchor.past;
		}
		strip.bringIn = null;
	}

	/** Runs on a timer, so a failure here is logged instead of taking the plugin down. */
	private frame(): void {
		try {
			this.draw();
		} catch (error) {
			logger.error(`Ticker frame failed: ${error}`);
		}
	}

	private draw(): void {
		const now = Date.now();
		const elapsed = now - this.lastFrame;
		this.lastFrame = now;
		// Ages on the band advance, and expired alerts drop off, between polls of the feed.
		const minute = Math.floor(now / 60_000);
		if (minute !== this.lastMinute) {
			this.lastMinute = minute;
			for (const strip of this.strips.values()) strip.dirty = true;
		}

		const groups = new Map<string, Dial[]>();
		for (const dial of this.dials.values()) groups.set(dial.stripKey, [...(groups.get(dial.stripKey) ?? []), dial]);
		for (const key of this.strips.keys()) if (!groups.has(key)) this.strips.delete(key);

		for (const [key, dials] of groups) {
			const columns = dials.map((d) => d.column);
			const first = Math.min(...columns);
			const width = (Math.max(...columns) - first + 1) * SEGMENT;
			let strip = this.strips.get(key);
			if (!strip) this.strips.set(key, (strip = { band: null, offset: 0, paused: false, dirty: true, width, bringIn: null }));
			if (strip.width !== width) {
				strip.width = width;
				strip.dirty = true;
			}
			if (strip.dirty || !strip.band) this.build(strip, dials[0]!);
			const band = strip.band!;
			if (band.scrolls && !strip.paused) strip.offset += (dials[0]!.speed * elapsed) / 1000;

			for (const dial of dials) {
				const along = (dial.column - first) * SEGMENT;
				const image = band.slice(band.scrolls ? strip.offset + along : along, band.scrolls && strip.paused && dial.column === first);
				if (image === dial.shown) continue;
				dial.shown = image;
				dial.action.setFeedback({ strip: image }).catch((error) => logger.error(`setFeedback failed: ${error}`));
			}
		}
	}
}
