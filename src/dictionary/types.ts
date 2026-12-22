/**
 * Core type definitions for the G-code dictionary system.
 *
 * These types describe machine profiles ({@linkcode ProfileRef},
 * {@linkcode ManufacturerProfile}, {@linkcode MachineProfile}), the normalized
 * dictionary entries produced by the loaders ({@linkcode CodeEntry}), and the
 * rich parameter/variant metadata used by completion, hover and
 * diagnostics ({@linkcode ParamSpec}, {@linkcode CodeVariant},
 * {@linkcode VariantSelector}). See docs/dictionary-format.md for the JSON
 * shapes these types are parsed from.
 */

/** Kind of machine profile a selection refers to. */
export type ProfileKind = "none" | "manufacturer" | "machine";

/** Identifies the selected profile: a manufacturer or machine profile, or none. */
export interface ProfileRef {
	/** which profile layer the selection targets */
	kind: ProfileKind;
	/** manufacturer or machine id; undefined for kind 'none' */
	id?: string;
}

/**
 * Per-profile formatting/behavior settings, declared in the profile's
 * manufacturer.json / machine.json under the "format" key. Machine profiles
 * layer their format over their manufacturer's (machine wins on conflicts).
 */
export interface ProfileFormat {
	/** line inserted at the very top of a program, e.g. "%" for Fanuc */
	programStart?: string;
	/** line inserted at the very bottom of a program, e.g. "%" for Fanuc */
	programEnd?: string;
	/**
	 * Set true if the control accepts multiple M codes on one line.
	 * Most controls allow only one — when unset, lines with more than one
	 * M code produce a warning.
	 */
	allowMultipleMCodes?: boolean;
	/**
	 * Text appended at end of line, per line kind. A plain string applies to
	 * code lines and acts as the default for the other kinds; an object can
	 * override each kind separately. Empty string disables that kind.
	 */
	lineTerminator?: string | LineTerminatorSpec;
}

/** Per-kind overrides for {@linkcode ProfileFormat.lineTerminator}. */
export interface LineTerminatorSpec {
	/** terminator for code-only lines; fallback for comment/mixed when unset */
	code?: string;
	/** terminator for comment-only lines (defaults to `code`) */
	comment?: string;
	/** terminator for lines mixing code and a trailing comment (defaults to `code`) */
	mixed?: string | LineTerminatorMixed;
}

/** Placement options for the line terminator on mixed code+comment lines. */
export interface LineTerminatorMixed {
	/** the terminator text (defaults to `code`) */
	char?: string;
	/** "beforeComment" inserts it between code and comment, "endOfLine" appends after the comment */
	placement?: "beforeComment" | "endOfLine";
}

/** A manufacturer/family profile parsed from `manufacturer.json`. */
export interface ManufacturerProfile {
	/** profile kind discriminator, always "manufacturer" */
	kind: "manufacturer";
	/** unique profile id, matching the profile folder name */
	id: string;
	/** human-readable name shown in pickers and views */
	label: string;
	/** documentation URLs/references the code definitions are based on */
	sources?: string[];
	/**
	 * Maintainer-set flag: the profile's definitions were checked against
	 * its declared sources. Only honored from bundled profiles — user
	 * layers cannot self-verify.
	 */
	verified?: boolean;
	/** merged format settings from all layers of this profile */
	format?: ProfileFormat;
	/**
	 * Program-state stat ids hidden in the Program State view for this
	 * profile, e.g. ["tool"] for machines without a tool changer. Ids are
	 * the STATE_STATS ids in src/semantic/modalStatusBar.ts.
	 */
	hiddenStats?: string[];
}

/** A machine profile parsed from `machine.json`, optionally under a manufacturer. */
export interface MachineProfile {
	/** profile kind discriminator, always "machine" */
	kind: "machine";
	/** unique profile id, matching the profile folder name */
	id: string;
	/** human-readable name shown in pickers and views */
	label: string;
	/** id of the manufacturer this machine belongs to, if any */
	manufacturer?: string;
	/** documentation URLs/references the code definitions are based on */
	sources?: string[];
	/**
	 * Maintainer-set flag: the profile's definitions were checked against
	 * its declared sources. Only honored from bundled profiles — user
	 * layers cannot self-verify.
	 */
	verified?: boolean;
	/** merged format settings from all layers of this profile */
	format?: ProfileFormat;
	/**
	 * Program-state stat ids hidden in the Program State view; unioned
	 * with the manufacturer profile's list (see {@linkcode ManufacturerProfile}).
	 */
	hiddenStats?: string[];
}

/** Any selectable profile — see {@linkcode ManufacturerProfile} and {@linkcode MachineProfile}. */
export type Profile = ManufacturerProfile | MachineProfile;

/** Which dictionary layer a {@linkcode CodeEntry} came from. */
export type EntrySource = "general" | "manufacturer" | "machine" | "user-global" | "user-workspace" | "inline";

/** Selects a {@linkcode CodeVariant} when a parameter carries a specific value, e.g. P2. */
export interface VariantSelector {
	/** parameter letter, e.g. "P" */
	param: string;
	/** value that selects this variant, e.g. 2 (matches P2, P2.0, P02) */
	value: string | number;
}

/** Rich parameter metadata; a plain string in JSON means `{description: string}`. */
export interface ParamSpec {
	/** documentation shown in hover/completions */
	description: string;
	/** expected value kind, e.g. "integer", "number" */
	type?: "integer" | "number" | "string";
	/** whether the parameter must be present (entry level; variants may override via `required`) */
	required?: boolean;
	/** documented allowed values, e.g. [0, 1, 2] for a mode selector */
	allowedValues?: (string | number)[];
}

/** An alternative parameter set / usage mode for a {@linkcode CodeEntry}. */
export interface CodeVariant {
	/** short label shown in completions, e.g. "Rotate about Z axis" */
	label?: string;
	/** parameter letters accepted by this variant, e.g. "XYZIJK" */
	parameters?: string;
	/** letters that must be present when this variant is active; overrides entry-level `required` flags */
	required?: string[];
	/** VS Code snippet syntax inserted after the code word */
	snippet?: string;
	/** when set, this variant applies only while param == value on the line */
	selector?: VariantSelector;
	/** variant-specific parameter docs, merged over the entry's parameters */
	parameterDocs?: Record<string, string>;
}

/** A normalized dictionary entry ready for completion, hover and lookups. */
export interface CodeEntry {
	/** normalized code, e.g. "G1" */
	code: string;
	/** short description, may contain Markdown */
	description: string;
	/** which dictionary layer defined this entry — see {@linkcode EntrySource} */
	source: EntrySource;
	/** human-readable origin, e.g. "general", "Marlin firmware", "~/.gcode/dictionary.json" */
	origin: string;
	/** parameter letter -> spec (description, type, required, allowedValues) */
	parameters?: Record<string, ParamSpec>;
	/** alternative usages of the code with their own parameter sets */
	variants?: CodeVariant[];
	/** modal group number (see MODAL_GROUPS), e.g. 1 = motion */
	group?: number;
	/**
	 * Codes that cancel this code's modal effect, e.g. G41 lists "G40".
	 * Used by the program-state tracker to decide which modal codes stay
	 * active; mainly needed for codes without a shared modal group
	 * (spindle M3/M4/M5, coolant M7/M8/M9, program end M2/M30).
	 */
	counters?: string[];
	/** absolute path of the JSON file this entry was loaded from, if any */
	sourceFile?: string;
	/** 1-based line of the code's key inside sourceFile */
	sourceLine?: number;
}
