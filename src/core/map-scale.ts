import { DATA_ZOOM, TILE_SIZE, type View } from './model';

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
