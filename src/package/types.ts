import type { TileBounds } from './codecs';

export interface MapPackageMetadata {
    format: 'rmp-map-package';
    formatVersion: 1;
    mapId: string;
    revision: number;
    name: string;
    coordinateProfile: 'rmp-webmercator-z13-v1';
    svgProfile: 'rmp-svg-tile-v1';
    styleProfile: 'rmp-semantic-z13-v1';
    manifest: 'manifest.json';
    bounds: [number, number, number, number];
    defaultView: { center: [number, number]; zoom: number };
    description?: string;
    author?: string;
    attributionUrl?: string;
    thumbnail?: string;
    editor?: { app: 'rmw'; formatVersion: 1; project: 'project/rmw.json' };
}
export interface MapManifest {
    formatVersion: 4;
    projection: { name: 'WebMercatorQuad'; tileSize: 256 };
    attribution: string;
    levels: [
        {
            name: 'zoomed';
            zoom: 13;
            bundleFormat: 'RMPB1';
            bundleIndex: 'bundle-index/z13.json';
            bundleTemplate: 'bundles/z13/{side}/{x}/{y}.rmpb';
            availability: 'availability/z13.bin';
            tileBounds: TileBounds;
        },
    ];
}
export interface ValidationReport {
    valid: boolean;
    errors: string[];
    warnings: string[];
    tileCount: number;
    bundleCount: number;
    editable: boolean;
    name?: string;
}
