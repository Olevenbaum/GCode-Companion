/**
 * Modal groups for G-code (RS274/NGC-style). Only a subset of groups is
 * commonly used; group 0 means the code is non-modal.
 */
export const MODAL_GROUPS: Record<number, string> = {
	0: "Non-modal",
	1: "Motion",
	2: "Plane selection",
	3: "Distance mode",
	4: "Cutter compensation",
	5: "Feed rate mode",
	6: "Units",
	7: "Lathe diameter/radius mode",
	8: "Tool length offset",
	9: "Canned cycle return level",
	10: "Canned cycle",
	11: "Scaling",
	12: "Coordinate system",
	13: "Path control",
	14: "Spindle speed mode",
	15: "Polar coordinates",
	16: "Coordinate rotation",
	22: "Mirror image",
};

/** Human-readable label like "Motion (group 1)"; undefined group -> undefined. */
export function modalGroupLabel(group: number | undefined): string | undefined {
	if (group === undefined) {
		return undefined;
	}
	const name = MODAL_GROUPS[group];
	return name ? `${name} (group ${group})` : `Group ${group}`;
}
