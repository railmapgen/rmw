import { BlobReader, BlobWriter, Uint8ArrayReader, Uint8ArrayWriter, ZipReader, ZipWriter } from '@zip.js/zip.js';
import { DATA_ZOOM, TILE_SIZE, type Project, type Tile } from '../core/model';
import { FeatureIndex } from '../core/geometry';
import { featureRenderBounds } from '../core/labels';
import { generateTileSvg } from '../render/svg';
import {
    BUNDLE_SIDES,
    decodeUtf8,
    encodeAvailability,
    encodeBundle,
    parseAvailability,
    parseBundle,
    sortedTiles,
    tileBounds,
    type BundleAddress,
    type SvgTile,
    type TileBounds,
} from './codecs';
import { record, UUID, validateProject } from './project-validation';
import { validateSvg } from './svg-validation';
import type { MapManifest, MapPackageMetadata, ValidationReport } from './types';

export type { MapManifest, MapPackageMetadata, ValidationReport } from './types';
export { validateProject } from './project-validation';
export { exportProjectConfig, importProjectConfig } from './project-config';
export { validateSvg } from './svg-validation';
export * from './codecs';

const encoder = new TextEncoder();
const WORLD_SIZE = 2 ** DATA_ZOOM * TILE_SIZE;
const MAX_ENTRY_BYTES = 128 * 1024 * 1024;
const MAX_ARCHIVE_BYTES = 512 * 1024 * 1024;
const SOURCE_PATH = 'project/rmw.json';
const MANIFEST_PATH = 'manifest.json';
const INDEX_PATH = 'bundle-index/z13.json';
const AVAILABILITY_PATH = 'availability/z13.bin';
const BUNDLE_TEMPLATE = 'bundles/z13/{side}/{x}/{y}.rmpb';
const key = (tile: Tile) => `${tile.x}/${tile.y}`;
const bundlePath = ({ side, x, y }: BundleAddress) => `bundles/z13/${side}/${x}/${y}.rmpb`;
const sameBounds = (a: TileBounds, b: TileBounds) =>
    a.minX === b.minX && a.minY === b.minY && a.maxX === b.maxX && a.maxY === b.maxY;
const jsonBytes = (value: unknown) => encoder.encode(JSON.stringify(value, null, 2));
function assert(condition: unknown, message: string): asserts condition {
    if (!condition) throw new Error(message);
}
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const lon = (x: number) => (x / WORLD_SIZE) * 360 - 180;
const lat = (y: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / WORLD_SIZE))) * 180) / Math.PI;
export const geographicBounds = (bounds: TileBounds): [number, number, number, number] => [
    lon(bounds.minX * TILE_SIZE),
    lat((bounds.maxY + 1) * TILE_SIZE),
    lon((bounds.maxX + 1) * TILE_SIZE),
    lat(bounds.minY * TILE_SIZE),
];

function metadataFor(project: Project): MapPackageMetadata {
    const bounds = tileBounds(project.tiles);
    const x = Math.max(bounds.minX * TILE_SIZE, Math.min((bounds.maxX + 1) * TILE_SIZE, project.view.x));
    const y = Math.max(bounds.minY * TILE_SIZE, Math.min((bounds.maxY + 1) * TILE_SIZE, project.view.y));
    return {
        format: 'rmp-map-package',
        formatVersion: 1,
        mapId: project.mapId,
        revision: project.revision,
        name: project.name,
        coordinateProfile: 'rmp-webmercator-z13-v1',
        svgProfile: 'rmp-svg-tile-v1',
        styleProfile: 'rmp-semantic-z13-v1',
        manifest: MANIFEST_PATH,
        bounds: geographicBounds(bounds),
        defaultView: {
            center: [lon(x), lat(y)],
            zoom: Math.max(0, Math.min(24, DATA_ZOOM + Math.log2(project.view.scale))),
        },
        description: project.description,
        author: project.author,
    };
}

function deepFreeze<T>(value: T): T {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
        Object.freeze(value);
        Object.values(value).forEach(deepFreeze);
    }
    return value;
}

/** Export from one frozen source snapshot; temporary Solo state is never an argument. */
export async function exportPackage(input: Project, thumbnail?: Blob): Promise<{ blob: Blob; project: Project }> {
    const project = structuredClone(validateProject(input));
    project.revision += 1;
    project.updatedAt = Date.now();
    deepFreeze(project);
    const bounds = tileBounds(project.tiles);
    const metadata = metadataFor(project);
    if (thumbnail) metadata.thumbnail = 'thumbnail.webp';
    const manifest: MapManifest = {
        formatVersion: 4,
        projection: { name: 'WebMercatorQuad', tileSize: TILE_SIZE },
        attribution: project.author.trim() ? `© ${project.author.trim()}` : 'Created with Rail Map World',
        levels: [
            {
                name: 'zoomed',
                zoom: DATA_ZOOM,
                bundleFormat: 'RMPB1',
                bundleIndex: INDEX_PATH,
                bundleTemplate: BUNDLE_TEMPLATE,
                availability: AVAILABILITY_PATH,
                tileBounds: bounds,
            },
        ],
    };
    const featureIndex = new FeatureIndex(project.features, featureRenderBounds);
    const featureOrder = new Map(project.features.map((feature, index) => [feature.id, index]));
    const bundles = new Map<string, { address: BundleAddress; tiles: SvgTile[] }>();
    for (const tile of sortedTiles(project.tiles)) {
        const address = { side: 8, x: Math.floor(tile.x / 8), y: Math.floor(tile.y / 8) };
        const path = bundlePath(address);
        const x = tile.x * TILE_SIZE,
            y = tile.y * TILE_SIZE;
        const candidates = featureIndex
            .search({ minX: x, minY: y, maxX: x + TILE_SIZE, maxY: y + TILE_SIZE })
            .sort((a, b) => featureOrder.get(a.id)! - featureOrder.get(b.id)!);
        const svg = generateTileSvg({ ...project, features: candidates }, tile, { styled: false });
        validateSvg(svg, tile);
        const bundle = bundles.get(path) ?? { address, tiles: [] };
        bundle.tiles.push({ tile, svg });
        bundles.set(path, bundle);
    }
    const bundleEntries = [...bundles.entries()].sort(
        ([, a], [, b]) => a.address.y - b.address.y || a.address.x - b.address.x
    );
    const index = {
        formatVersion: 1,
        level: 'zoomed',
        zoom: DATA_ZOOM,
        bundles: bundleEntries.map(([, value]) => value.address),
    };
    const writer = new ZipWriter(new BlobWriter('application/octet-stream'), { useWebWorkers: false });
    const add = (path: string, bytes: Uint8Array) =>
        writer.add(path, new Uint8ArrayReader(bytes), { level: 6, lastModDate: new Date('2000-01-01T00:00:00Z') });
    try {
        await add('map-package.json', jsonBytes(metadata));
        await add(MANIFEST_PATH, jsonBytes(manifest));
        await add(AVAILABILITY_PATH, encodeAvailability(project.tiles));
        await add(INDEX_PATH, jsonBytes(index));
        if (thumbnail) await add('thumbnail.webp', new Uint8Array(await thumbnail.arrayBuffer()));
        for (const [path, bundle] of bundleEntries) await add(path, encodeBundle(bundle.address, bundle.tiles));
        return { blob: await writer.close(), project };
    } catch (error) {
        await writer.close().catch(() => undefined);
        throw error;
    }
}

interface LoadedPackage {
    project?: Project;
    preview?: { tiles: SvgTile[]; name: string };
    report: ValidationReport;
}
const emptyReport = (): ValidationReport => ({
    valid: false,
    errors: [],
    warnings: [],
    tileCount: 0,
    bundleCount: 0,
    editable: false,
});

function validatePath(path: string) {
    assert(
        path &&
            !path.startsWith('/') &&
            !path.includes('\\') &&
            !/^[a-z][a-z0-9+.-]*:/i.test(path) &&
            !path.split('/').some(segment => segment === '..' || segment === '.' || segment === ''),
        `Unsafe ZIP path: ${path}`
    );
}

function validateMetadata(value: unknown): MapPackageMetadata {
    const map = record(value);
    assert(map.format === 'rmp-map-package' && map.formatVersion === 1, 'Unsupported map package version');
    assert(
        map.coordinateProfile === 'rmp-webmercator-z13-v1' &&
            map.svgProfile === 'rmp-svg-tile-v1' &&
            map.styleProfile === 'rmp-semantic-z13-v1',
        'Unsupported map profiles'
    );
    assert(typeof map.mapId === 'string' && UUID.test(map.mapId), 'Invalid package map UUID');
    assert(finite(map.revision) && Number.isSafeInteger(map.revision) && map.revision > 0, 'Invalid package revision');
    assert(
        typeof map.name === 'string' && map.name.trim().length > 0 && map.manifest === MANIFEST_PATH,
        'Invalid package name or manifest path'
    );
    assert(
        Array.isArray(map.bounds) && map.bounds.length === 4 && map.bounds.every(finite),
        'Invalid geographic bounds'
    );
    const bounds = map.bounds as number[];
    assert(
        bounds[0] >= -180 &&
            bounds[2] <= 180 &&
            bounds[0] < bounds[2] &&
            bounds[1] >= -85.05112879 &&
            bounds[3] <= 85.05112879 &&
            bounds[1] < bounds[3],
        'Package crosses unsupported geographic bounds'
    );
    const view = record(map.defaultView);
    assert(
        Array.isArray(view.center) &&
            view.center.length === 2 &&
            view.center.every(finite) &&
            finite(view.zoom) &&
            view.zoom >= 0 &&
            view.zoom <= 24,
        'Invalid package default view'
    );
    assert(
        view.center[0] >= bounds[0] &&
            view.center[0] <= bounds[2] &&
            view.center[1] >= bounds[1] &&
            view.center[1] <= bounds[3],
        'Default view lies outside map bounds'
    );
    for (const field of ['description', 'author', 'attributionUrl', 'thumbnail'])
        if (map[field] !== undefined) assert(typeof map[field] === 'string', `Invalid ${field}`);
    if (map.thumbnail !== undefined) validatePath(map.thumbnail as string);
    if (map.editor !== undefined) {
        const editor = record(map.editor);
        assert(
            editor.app === 'rmw' && editor.formatVersion === 1 && editor.project === SOURCE_PATH,
            'Unsupported editor extension'
        );
    }
    return map as unknown as MapPackageMetadata;
}

function validateManifest(value: unknown): MapManifest {
    const manifest = record(value),
        projection = record(manifest.projection);
    assert(
        manifest.formatVersion === 4 && projection.name === 'WebMercatorQuad' && projection.tileSize === TILE_SIZE,
        'Unsupported manifest or projection'
    );
    assert(
        typeof manifest.attribution === 'string' && Array.isArray(manifest.levels) && manifest.levels.length === 1,
        'A v4 map needs exactly one level'
    );
    const level = record(manifest.levels[0]);
    assert(
        level.name === 'zoomed' &&
            level.zoom === DATA_ZOOM &&
            level.bundleFormat === 'RMPB1' &&
            level.bundleIndex === INDEX_PATH &&
            level.bundleTemplate === BUNDLE_TEMPLATE &&
            level.availability === AVAILABILITY_PATH,
        'Unsupported z13 manifest level'
    );
    const bounds = record(level.tileBounds);
    assert(
        ['minX', 'minY', 'maxX', 'maxY'].every(
            field =>
                finite(bounds[field]) &&
                Number.isInteger(bounds[field]) &&
                (bounds[field] as number) >= 0 &&
                (bounds[field] as number) < 8192
        ) &&
            (bounds.minX as number) <= (bounds.maxX as number) &&
            (bounds.minY as number) <= (bounds.maxY as number),
        'Invalid manifest tile bounds'
    );
    return manifest as unknown as MapManifest;
}

async function readPackage(blob: Blob): Promise<LoadedPackage> {
    const report = emptyReport();
    const reader = new ZipReader(new BlobReader(blob), { useWebWorkers: false });
    try {
        const entries = await reader.getEntries();
        assert(entries.length > 0 && entries.length <= 100_000, 'Invalid ZIP directory size');
        const files = new Map<string, (typeof entries)[number]>();
        const names = new Set<string>();
        let total = 0;
        for (const entry of entries) {
            const path = entry.directory ? entry.filename.replace(/\/$/, '') : entry.filename;
            validatePath(path);
            assert(!names.has(path), `Duplicate ZIP entry: ${path}`);
            names.add(path);
            assert(!entry.encrypted, 'Encrypted ZIP entries are unsupported');
            assert(
                entry.compressionMethod === 0 || entry.compressionMethod === 8,
                'Only STORE and DEFLATE ZIP entries are supported'
            );
            assert(entry.uncompressedSize <= MAX_ENTRY_BYTES, `ZIP entry is too large: ${path}`);
            total += entry.uncompressedSize;
            assert(total <= MAX_ARCHIVE_BYTES, 'Expanded map package exceeds 512 MiB');
            if (!entry.directory) files.set(path, entry);
        }
        const read = async (path: string): Promise<Uint8Array> => {
            const entry = files.get(path);
            assert(entry && !entry.directory && entry.getData, `Missing ZIP entry: ${path}`);
            const bytes = await entry.getData(new Uint8ArrayWriter(), { checkSignature: true });
            assert(bytes && bytes.length === entry.uncompressedSize, `Invalid ZIP entry length: ${path}`);
            return bytes;
        };
        const json = async (path: string): Promise<unknown> => {
            const bytes = await read(path);
            assert(bytes[0] !== 0xef || bytes[1] !== 0xbb || bytes[2] !== 0xbf, `UTF-8 BOM is prohibited: ${path}`);
            try {
                return JSON.parse(decodeUtf8(bytes));
            } catch {
                throw new Error(`Invalid UTF-8 JSON: ${path}`);
            }
        };
        const metadata = validateMetadata(await json('map-package.json'));
        report.name = metadata.name;
        const manifest = validateManifest(await json(MANIFEST_PATH));
        const availability = parseAvailability(await read(AVAILABILITY_PATH));
        report.tileCount = availability.tileCount;
        assert(sameBounds(availability.bounds, manifest.levels[0].tileBounds), 'Manifest and RMPT bounds disagree');
        const expectedBounds = geographicBounds(availability.bounds);
        assert(
            metadata.bounds.every((value, index) => Math.abs(value - expectedBounds[index]) < 1e-8),
            'Geographic bounds do not match tile coverage'
        );
        const index = record(await json(INDEX_PATH));
        assert(
            index.formatVersion === 1 &&
                index.level === 'zoomed' &&
                index.zoom === DATA_ZOOM &&
                Array.isArray(index.bundles),
            'Invalid bundle index'
        );
        const declared = new Set<string>(),
            covered = new Set<string>(),
            available = new Set(availability.tiles.map(key));
        const tiles: SvgTile[] = [];
        for (const value of index.bundles) {
            const entry = record(value);
            assert(
                finite(entry.side) &&
                    (BUNDLE_SIDES as readonly number[]).includes(entry.side) &&
                    finite(entry.x) &&
                    Number.isInteger(entry.x) &&
                    finite(entry.y) &&
                    Number.isInteger(entry.y),
                'Invalid bundle index address'
            );
            const address = entry as unknown as BundleAddress;
            const path = bundlePath(address);
            assert(!declared.has(path), 'Duplicate bundle index entry');
            declared.add(path);
            const bundle = parseBundle(await read(path));
            assert(
                bundle.side === address.side && bundle.x === address.x && bundle.y === address.y,
                'Bundle path and header disagree'
            );
            for (const tile of bundle.tiles) {
                const tileId = key(tile.tile);
                assert(available.has(tileId) && !covered.has(tileId), 'Duplicate or unavailable bundle tile');
                validateSvg(tile.svg, tile.tile);
                covered.add(tileId);
                tiles.push(tile);
            }
        }
        report.bundleCount = declared.size;
        assert(covered.size === available.size, 'Availability references missing SVG payloads');
        for (const path of files.keys())
            if (path.endsWith('.rmpb')) assert(declared.has(path), 'Unindexed RMPB bundle');
        if (metadata.thumbnail !== undefined) {
            assert(files.has(metadata.thumbnail), 'Missing thumbnail');
            await read(metadata.thumbnail);
        }
        let project: Project | undefined;
        if (metadata.editor) {
            project = validateProject(await json(SOURCE_PATH));
            assert(
                project.mapId === metadata.mapId &&
                    project.revision === metadata.revision &&
                    project.name === metadata.name,
                'Editable source and package metadata disagree'
            );
            assert(
                project.description === (metadata.description ?? '') && project.author === (metadata.author ?? ''),
                'Editable source and package author metadata disagree'
            );
            assert(
                project.tiles.length === available.size && project.tiles.every(tile => available.has(key(tile))),
                'Editable source and published coverage disagree'
            );
            report.editable = true;
        } else {
            report.warnings.push('This package has no editable RMW source; it opens as a read-only preview.');
        }
        report.valid = true;
        return { project, preview: project ? undefined : { name: metadata.name, tiles }, report };
    } catch (error) {
        report.errors.push(error instanceof Error ? error.message : String(error));
        return { report };
    } finally {
        await reader.close().catch(() => undefined);
    }
}

/** Opens editable sources or a strictly validated, read-only semantic SVG preview. */
export async function importPackage(blob: Blob): Promise<LoadedPackage> {
    return readPackage(blob);
}
/** Browser/CLI independent consistency checker; malformed input is returned as a report. */
export async function validatePackage(blob: Blob): Promise<ValidationReport> {
    return (await readPackage(blob)).report;
}
