import { TFile } from 'obsidian';

export interface SearchResult {
    file: TFile;
    content: string;
    matchStartIndex: number;
    matchEndIndex: number;
}

export interface TagSearchSettings {
    // Stored in PHYSICAL pixels to be DPI-independent across monitors.
    // physicalPixels: true means the values are physical; false/undefined = legacy logical.
    popoutWidth: number;
    popoutHeight: number;
    popoutX?: number;
    popoutY?: number;
    physicalPixels?: boolean;
    excludedFolders: string;
}

export const DEFAULT_SETTINGS: TagSearchSettings = {
    popoutWidth: 800,   // physical px on first run (assumes 1× DPI)
    popoutHeight: 600,
    physicalPixels: true,
    excludedFolders: '',
};
