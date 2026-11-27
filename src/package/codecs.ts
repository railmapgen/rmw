import { DATA_ZOOM, type Tile } from '../core/model';

// RMPT v1 and RMPB1 are the Rail Map Painter binary map formats.
// See railmapgen/rmp, GPL-3.0-only, src/map/tile-format.ts.
export const BUNDLE_SIDES = [1, 2, 4, 8] as const;
export interface TileBounds {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
}
export interface Availability {
    zoom: number;
    bounds: TileBounds;
    tileCount: number;
    tiles: Tile[];
}
export interface BundleAddress {
    side: number;
    x: number;
    y: number;
}
export interface SvgTile {
    tile: Tile;
    svg: string;
}
export interface Bundle extends BundleAddress {
    zoom: number;
    tiles: SvgTile[];
}

const encoder = new TextEncoder();
// Preserve a leading BOM so the JSON/SVG validators can reject it explicitly.
export const decodeUtf8 = (bytes: Uint8Array) =>
    new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
const bytesOf = (buffer: ArrayBuffer | Uint8Array) => (buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer));
const magic = (bytes: Uint8Array) => String.fromCharCode(...bytes.subarray(0, 4));
const integer = (value: number, min: number, max: number) => Number.isInteger(value) && value >= min && value <= max;
export const validTile = (tile: Tile) => integer(tile.x, 0, 8191) && integer(tile.y, 0, 8191);
export const sortedTiles = (tiles: Tile[]) => [...tiles].sort((a, b) => a.y - b.y || a.x - b.x);
export function tileBounds(tiles: Tile[]): TileBounds {
    if (!tiles.length || tiles.some(tile => !validTile(tile))) throw new Error('A map needs valid z13 tiles');
    return tiles.reduce(
        (bounds, tile) => ({
            minX: Math.min(bounds.minX, tile.x),
            minY: Math.min(bounds.minY, tile.y),
            maxX: Math.max(bounds.maxX, tile.x),
            maxY: Math.max(bounds.maxY, tile.y),
        }),
        { minX: 8191, minY: 8191, maxX: 0, maxY: 0 }
    );
}

export function encodeAvailability(tiles: Tile[]): Uint8Array {
    const bounds = tileBounds(tiles);
    const width = bounds.maxX - bounds.minX + 1;
    const height = bounds.maxY - bounds.minY + 1;
    const bytes = new Uint8Array(28 + Math.ceil((width * height) / 8));
    bytes.set(encoder.encode('RMPT'));
    bytes[4] = 1;
    bytes[5] = DATA_ZOOM;
    const view = new DataView(bytes.buffer);
    [bounds.minX, bounds.minY, width, height, tiles.length].forEach((value, i) =>
        view.setUint32(8 + i * 4, value, true)
    );
    const seen = new Set<string>();
    for (const tile of tiles) {
        const key = `${tile.x}/${tile.y}`;
        if (seen.has(key)) throw new Error(`Duplicate tile ${key}`);
        seen.add(key);
        const bit = (tile.y - bounds.minY) * width + tile.x - bounds.minX;
        bytes[28 + (bit >> 3)] |= 1 << (bit & 7);
    }
    return bytes;
}

export function parseAvailability(buffer: ArrayBuffer | Uint8Array): Availability {
    const bytes = bytesOf(buffer);
    if (bytes.length < 28 || magic(bytes) !== 'RMPT') throw new Error('Invalid RMPT header');
    if (bytes[4] !== 1 || bytes[5] !== DATA_ZOOM || bytes[6] || bytes[7])
        throw new Error('Invalid RMPT version, zoom, or reserved bytes');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const minX = view.getUint32(8, true),
        minY = view.getUint32(12, true);
    const width = view.getUint32(16, true),
        height = view.getUint32(20, true),
        tileCount = view.getUint32(24, true);
    if (!width || !height || minX + width > 8192 || minY + height > 8192) throw new Error('Invalid RMPT bounds');
    const area = width * height;
    if (bytes.length !== 28 + Math.ceil(area / 8)) throw new Error('Invalid RMPT byte length');
    const tiles: Tile[] = [];
    for (let bit = 0; bit < (bytes.length - 28) * 8; bit++) {
        if (!(bytes[28 + (bit >> 3)] & (1 << (bit & 7)))) continue;
        if (bit >= area) throw new Error('Invalid RMPT padding bits');
        tiles.push({ x: minX + (bit % width), y: minY + Math.floor(bit / width) });
    }
    if (!tiles.length || tiles.length !== tileCount) throw new Error('Invalid RMPT tile count');
    return {
        zoom: DATA_ZOOM,
        bounds: { minX, minY, maxX: minX + width - 1, maxY: minY + height - 1 },
        tileCount,
        tiles,
    };
}

export function encodeBundle(address: BundleAddress, tiles: SvgTile[]): Uint8Array {
    const { side, x, y } = address;
    if (
        !(BUNDLE_SIDES as readonly number[]).includes(side) ||
        !integer(x, 0, Math.ceil(8192 / side) - 1) ||
        !integer(y, 0, Math.ceil(8192 / side) - 1)
    )
        throw new Error('Invalid RMPB address');
    if (!tiles.length || tiles.length > side * side) throw new Error('Invalid RMPB tile count');
    const sorted = [...tiles].sort((a, b) => a.tile.y - b.tile.y || a.tile.x - b.tile.x);
    const payloads = sorted.map(tile => encoder.encode(tile.svg));
    const payloadOffset = 20 + 12 * tiles.length;
    const bytes = new Uint8Array(payloadOffset + payloads.reduce((sum, p) => sum + p.length, 0));
    bytes.set(encoder.encode('RMPB'));
    bytes[4] = 1;
    bytes[5] = DATA_ZOOM;
    bytes[6] = side;
    bytes[7] = tiles.length;
    const view = new DataView(bytes.buffer);
    view.setUint32(8, x, true);
    view.setUint32(12, y, true);
    view.setUint32(16, payloadOffset, true);
    let offset = 0;
    const seen = new Set<string>();
    sorted.forEach(({ tile }, i) => {
        const key = `${tile.x}/${tile.y}`;
        if (!validTile(tile) || Math.floor(tile.x / side) !== x || Math.floor(tile.y / side) !== y || seen.has(key))
            throw new Error('Invalid or duplicate RMPB tile');
        seen.add(key);
        if (!payloads[i].length) throw new Error('Empty SVG payload');
        const entry = 20 + i * 12;
        bytes[entry] = tile.x % side;
        bytes[entry + 1] = tile.y % side;
        view.setUint32(entry + 4, offset, true);
        view.setUint32(entry + 8, payloads[i].length, true);
        bytes.set(payloads[i], payloadOffset + offset);
        offset += payloads[i].length;
    });
    return bytes;
}

export function parseBundle(buffer: ArrayBuffer | Uint8Array): Bundle {
    const bytes = bytesOf(buffer);
    if (bytes.length < 20 || magic(bytes) !== 'RMPB') throw new Error('Invalid RMPB header');
    if (bytes[4] !== 1 || bytes[5] !== DATA_ZOOM) throw new Error('Invalid RMPB version or zoom');
    const side = bytes[6],
        count = bytes[7];
    if (!(BUNDLE_SIDES as readonly number[]).includes(side) || count < 1 || count > side * side)
        throw new Error('Invalid RMPB side or tile count');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const x = view.getUint32(8, true),
        y = view.getUint32(12, true),
        payloadOffset = view.getUint32(16, true);
    if (
        !integer(x, 0, Math.ceil(8192 / side) - 1) ||
        !integer(y, 0, Math.ceil(8192 / side) - 1) ||
        payloadOffset !== 20 + 12 * count ||
        payloadOffset > bytes.length
    )
        throw new Error('Invalid RMPB address or payload offset');
    const tiles: SvgTile[] = [];
    let expectedOffset = 0,
        previousKey = -1;
    for (let i = 0; i < count; i++) {
        const entry = 20 + 12 * i,
            localX = bytes[entry],
            localY = bytes[entry + 1];
        const key = localY * side + localX;
        const offset = view.getUint32(entry + 4, true),
            length = view.getUint32(entry + 8, true);
        if (localX >= side || localY >= side || key <= previousKey || view.getUint16(entry + 2, true))
            throw new Error('Invalid RMPB index ordering or coordinates');
        if (offset !== expectedOffset || length < 1 || payloadOffset + offset + length > bytes.length)
            throw new Error('Invalid RMPB payload span');
        const svg = decodeUtf8(bytes.subarray(payloadOffset + offset, payloadOffset + offset + length));
        tiles.push({ tile: { x: x * side + localX, y: y * side + localY }, svg });
        previousKey = key;
        expectedOffset += length;
    }
    if (payloadOffset + expectedOffset !== bytes.length) throw new Error('RMPB has trailing bytes');
    return { zoom: DATA_ZOOM, side, x, y, tiles };
}
