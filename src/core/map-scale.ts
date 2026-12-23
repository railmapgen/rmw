import { BLOCK_ORIGIN_TILE, BLOCK_SIZE, DATA_ZOOM, TILE_SIZE, type Tile, type View } from './model';

const WORLD_SIZE = TILE_SIZE * 2 ** DATA_ZOOM;
const EARTH_CIRCUMFERENCE = 2 * Math.PI * 6378137;

/** Web Mercator ground resolution at the viewport's latitude, in metres per source pixel. */
export function metersPerWorldUnit(worldY: number): number {
    const y = Math.max(0, Math.min(WORLD_SIZE, worldY));
    return EARTH_CIRCUMFERENCE / (WORLD_SIZE * Math.cosh(Math.PI * (1 - (2 * y) / WORLD_SIZE)));
}

/** A readable 1/2/5 distance that fits within the requested CSS-pixel width. */
export function mapScale(view: View, maxWidth = 128): { meters: number; pixels: number } {
    const resolution = metersPerWorldUnit(view.y) / view.scale;
    const maximum = resolution * maxWidth;
    const magnitude = 10 ** Math.floor(Math.log10(maximum));
    const multiple = maximum / magnitude;
    const meters = (multiple >= 5 ? 5 : multiple >= 2 ? 2 : 1) * magnitude;
    return { meters, pixels: meters / resolution };
}

/** Outer bounding real-world dimensions (km) of the given editor land blocks. */
export function blocksDimensionsKm(blocks: readonly Tile[]): { widthKm: number; heightKm: number } {
    if (!blocks.length) return { widthKm: 0, heightKm: 0 };
    let minX = Infinity,
        maxX = -Infinity,
        minY = Infinity,
        maxY = -Infinity;
    for (const block of blocks) {
        if (block.x < minX) minX = block.x;
        if (block.x > maxX) maxX = block.x;
        if (block.y < minY) minY = block.y;
        if (block.y > maxY) maxY = block.y;
    }
    const widthUnits = (maxX - minX + 1) * BLOCK_SIZE;
    const heightUnits = (maxY - minY + 1) * BLOCK_SIZE;
    const centerY = BLOCK_ORIGIN_TILE.y * TILE_SIZE + ((minY + maxY + 1) * BLOCK_SIZE) / 2;
    const resolution = metersPerWorldUnit(centerY);
    return {
        widthKm: (widthUnits * resolution) / 1000,
        heightKm: (heightUnits * resolution) / 1000,
    };
}

export function formatDimensionsKm(blocks: readonly Tile[]): string {
    if (!blocks.length) return '';
    const { widthKm, heightKm } = blocksDimensionsKm(blocks);
    return `${widthKm.toFixed(1)} × ${heightKm.toFixed(1)} km`;
}
