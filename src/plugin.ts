import streamDeck, {
	SingletonAction,
	type DidReceiveSettingsEvent,
	type KeyAction,
	type KeyDownEvent,
	type WillAppearEvent,
	type WillDisappearEvent,
} from "@elgato/streamdeck";
import { activeAlerts, alertKind, parseStates, stateLabel, type AlertFilter, type CapMessage } from "./cap.js";
import { MapTile } from "./map-keys.js";
import { TestKey } from "./test-key.js";
import { TickerDial } from "./ticker-dial.js";
import type { MonitorUpdate } from "./monitor.js";
import { countImage, flashImage, latestImage, scopeLabel } from "./render.js";
import { logger, MAP_PROFILE, mapView, monitor, openDetails } from "./shared.js";

type Settings = {
	states?: string;
	includeNws?: boolean;
	flashSeconds?: string | number;
};

const FLASH_FRAME_MS = 500;

interface Key {
	action: KeyAction<Settings>;
	filter: AlertFilter;
	flashMs: number;
	/** Alerts currently being flashed, and when the flashing stops. */
	flashing: CapMessage[];
	flashUntil: number;
	frame: number;
}

function readSettings(settings: Settings): Pick<Key, "filter" | "flashMs"> {
	const seconds = Number(settings.flashSeconds);
	return {
		filter: { states: parseStates(settings.states), includeNws: settings.includeNws === true },
		flashMs: (Number.isFinite(seconds) && seconds >= 0 ? Math.min(seconds, 600) : 30) * 1000,
	};
}

/** Shared behaviour of both keys: tracking visible keys, flashing new alerts, opening details. */
abstract class AlertKey extends SingletonAction<Settings> {
	protected keys = new Map<string, Key>();
	private unsubscribe: (() => void) | null = null;
	private ticker: ReturnType<typeof setInterval> | null = null;
	private lastMinute = -1;

	/** The image a key shows when it is not flashing. */
	protected abstract idleImage(key: Key, active: CapMessage[], now: Date): string;

	override onWillAppear(ev: WillAppearEvent<Settings>): void {
		if (!ev.action.isKey()) return;
		this.keys.set(ev.action.id, {
			action: ev.action,
			...readSettings(ev.payload.settings),
			flashing: [],
			flashUntil: 0,
			frame: 0,
		});
		this.unsubscribe ??= monitor.subscribe((update) => this.onUpdate(update));
		this.ticker ??= setInterval(() => this.tick(), FLASH_FRAME_MS);
		this.draw(this.keys.get(ev.action.id)!);
	}

	override onWillDisappear(ev: WillDisappearEvent<Settings>): void {
		this.keys.delete(ev.action.id);
		if (this.keys.size > 0) return;
		this.unsubscribe?.();
		this.unsubscribe = null;
		if (this.ticker) clearInterval(this.ticker);
		this.ticker = null;
	}

	override onDidReceiveSettings(ev: DidReceiveSettingsEvent<Settings>): void {
		const key = this.keys.get(ev.action.id);
		if (!key) return;
		Object.assign(key, readSettings(ev.payload.settings));
		this.draw(key);
	}

	/** Pressing a flashing key acknowledges it; otherwise it opens the map or the list of active alerts. */
	override async onKeyDown(ev: KeyDownEvent<Settings>): Promise<void> {
		const key = this.keys.get(ev.action.id);
		if (!key) return;
		if (key.flashing.length > 0) {
			key.flashing = [];
			this.draw(key);
			return;
		}
		// On a Stream Deck XL the whole deck becomes the map; elsewhere the alerts open in the browser.
		const { columns, rows } = ev.action.device.size;
		if (columns === 8 && rows === 4) {
			try {
				mapView.filter = key.filter;
				await streamDeck.profiles.switchToProfile(ev.action.device.id, MAP_PROFILE);
				return;
			} catch (error) {
				logger.error(`Could not open the map page: ${error}`);
			}
		}
		try {
			await openDetails(activeAlerts(monitor.messages.values(), new Date(), key.filter), scopeLabel(key.filter.states));
		} catch (error) {
			logger.error(`Could not write details page: ${error}`);
			await ev.action.showAlert();
		}
	}

	private onUpdate(update: MonitorUpdate): void {
		for (const key of this.keys.values()) {
			const fresh = update.newAlerts.filter((a) => activeAlerts([a], new Date(), key.filter).length > 0);
			if (fresh.length > 0 && key.flashMs > 0) {
				key.flashing.push(...fresh);
				key.flashUntil = Date.now() + key.flashMs;
			}
			this.draw(key);
		}
	}

	private tick(): void {
		const now = Date.now();
		for (const key of this.keys.values()) {
			if (key.flashing.length === 0) continue;
			if (now >= key.flashUntil) key.flashing = [];
			key.frame++;
			this.draw(key);
		}
		// Redraw idle keys once a minute so ages advance and expired alerts drop off between polls.
		const minute = Math.floor(now / 60_000);
		if (minute !== this.lastMinute) {
			this.lastMinute = minute;
			for (const key of this.keys.values()) if (key.flashing.length === 0) this.draw(key);
		}
	}

	private draw(key: Key): void {
		let image: string;
		if (key.flashing.length > 0) {
			// Each alert gets two frames (normal, inverted) before the next one takes its turn.
			const alert = key.flashing[Math.floor(key.frame / 2) % key.flashing.length]!;
			image = flashImage(alert.eventCode, stateLabel(alert, key.filter), key.frame % 2 === 1, alertKind(alert));
		} else {
			const now = new Date();
			image = this.idleImage(key, activeAlerts(monitor.messages.values(), now, key.filter), now);
		}
		key.action.setImage(image).catch((error) => logger.error(`setImage failed: ${error}`));
	}
}

class CountKey extends AlertKey {
	override readonly manifestId = "com.alertdeck.ipaws.count";

	protected idleImage(key: Key, active: CapMessage[]): string {
		const waiting = monitor.lastSuccess === null && !monitor.stale;
		return countImage(waiting ? null : active.length, scopeLabel(key.filter.states), monitor.stale);
	}
}

class LatestKey extends AlertKey {
	override readonly manifestId = "com.alertdeck.ipaws.latest";

	protected idleImage(key: Key, active: CapMessage[], now: Date): string {
		const latest = active[0] ?? null;
		return latestImage(latest, latest ? stateLabel(latest, key.filter) : "", now, monitor.stale);
	}
}

streamDeck.actions.registerAction(new CountKey());
streamDeck.actions.registerAction(new LatestKey());
streamDeck.actions.registerAction(new MapTile());
streamDeck.actions.registerAction(new TestKey());
streamDeck.actions.registerAction(new TickerDial());
// Keeps the plugin working on Stream Deck versions before 7.1, which the SDK's newer settings
// messages need. Nothing here reads settings back, so the older behaviour costs nothing.
streamDeck.settings.useLegacySettingsBehavior = true;
streamDeck.connect();
