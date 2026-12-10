/**
 * Works out which ticker dials run as one ticker. Dials next to each other on a device always do,
 * whatever each is set to, so the strip can never show two tickers drifting past each other.
 */

export interface GroupDial {
	deviceId: string;
	column: number;
	/** True when the dial's settings have been changed from what a new dial starts with. */
	custom: boolean;
}

export interface DialGroup<T extends GroupDial> {
	/** Stable while the same dials make up the ticker, so it keeps its place when a setting changes. */
	key: string;
	/** Left to right. */
	dials: T[];
	/** The dial whose settings the whole ticker uses: the leftmost that has been changed, else the leftmost. */
	lead: T;
}

export function groupDials<T extends GroupDial>(dials: T[]): DialGroup<T>[] {
	const inOrder = [...dials].sort((a, b) => a.deviceId.localeCompare(b.deviceId) || a.column - b.column);
	const runs: T[][] = [];
	for (const dial of inOrder) {
		const run = runs.at(-1);
		const last = run?.at(-1);
		if (run && last && last.deviceId === dial.deviceId && dial.column - last.column <= 1) run.push(dial);
		else runs.push([dial]);
	}
	return runs.map((run) => ({
		key: `${run[0]!.deviceId} ${run.map((d) => d.column).join(",")}`,
		dials: run,
		lead: run.find((d) => d.custom) ?? run[0]!,
	}));
}
