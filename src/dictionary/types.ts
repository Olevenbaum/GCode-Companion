export type ProfileKind = 'none' | 'manufacturer' | 'machine';

export interface ProfileRef {
    kind: ProfileKind;
    /** manufacturer or machine id; undefined for kind 'none' */
    id?: string;
}

export interface ManufacturerProfile {
    kind: 'manufacturer';
    id: string;
    label: string;
}

export interface MachineProfile {
    kind: 'machine';
    id: string;
    label: string;
    /** id of the manufacturer this machine belongs to, if any */
    manufacturer?: string;
}

export type Profile = ManufacturerProfile | MachineProfile;

export type EntrySource =
    | 'general'
    | 'manufacturer'
    | 'machine'
    | 'user-global'
    | 'user-workspace'
    | 'inline';

export interface CodeEntry {
    /** normalized code, e.g. "G1" */
    code: string;
    description: string;
    source: EntrySource;
    /** human-readable origin, e.g. "general", "Marlin firmware", "~/.gcode/dictionary.json" */
    origin: string;
}
