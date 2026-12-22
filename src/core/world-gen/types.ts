import type { Feature, Layer, Point, Tile } from '../model';

export const WORLD_GEN_STYLES = ['plain', 'mountain', 'hills', 'coastal', 'island', 'fjord'] as const;
export type WorldGenStyle = (typeof WORLD_GEN_STYLES)[number];

export const WORLD_GEN_DENSITIES = ['low', 'medium', 'high', 'extreme'] as const;
export type WorldGenDensity = (typeof WORLD_GEN_DENSITIES)[number];
export const DEFAULT_WORLD_GEN_DENSITY: WorldGenDensity = 'medium';

export const WORLD_GEN_CORE_SIZES = ['small', 'medium', 'large', 'huge'] as const;
export type WorldGenCoreSize = (typeof WORLD_GEN_CORE_SIZES)[number];
export const DEFAULT_WORLD_GEN_CORE_SIZE: WorldGenCoreSize = 'medium';

export interface WorldGenSettings {
    seed: string;
    style: WorldGenStyle;
    populationDensity: WorldGenDensity;
    coreSize?: WorldGenCoreSize;
    includeRoads: boolean;
    includeBuildings: boolean;
    cityCenter?: Point;
    blockStyles?: Record<string, WorldGenStyle>;
}

export interface RawNamePool {
    urban: string;
    mountain: string;
    island: string;
    fjord: string;
    water: string;
    park: string;
    expressway: string;
    arterial: string;
    collector: string;
}

export interface NamePool {
    urban: string[];
    mountain: string[];
    island: string[];
    fjord: string[];
    water: string[];
    park: string[];
    expressway: string[];
    arterial: string[];
    collector: string[];
}

export type NameBucket = keyof NamePool;

export interface WorldGenOptions {
    seed: string;
    style: WorldGenStyle;
    populationDensity?: WorldGenDensity;
    coreSize?: WorldGenCoreSize;
    cityCenter?: Point;
    includeRoads: boolean;
    includeBuildings: boolean;
    blocks: Tile[];
    ownedBlocks?: Tile[];
    blockStyles?: Readonly<Record<string, WorldGenStyle>>;
    existingNames?: ReadonlySet<string>;
    existingIds?: ReadonlySet<string>;
    existingFeatures?: readonly Feature[];
    layers: Layer[];
    namePool: NamePool;
}
