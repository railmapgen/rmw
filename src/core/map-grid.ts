import { TILE_SIZE, blockOrigin, blockForTile, tileKey, type Point, type Tile } from './model';

/** Show block seams and actual ownership edges, without exposing internal raster tiles. */
export function blockGridPath(tiles: Tile[], offset: Point): string {
    const keys = new Set(tiles.map(tileKey));
    const lines: string[] = [];
    for (const tile of tiles) {
        const origin = blockOrigin(blockForTile(tile));
        const x = tile.x * TILE_SIZE - offset.x,
            y = tile.y * TILE_SIZE - offset.y;
        if (tile.x === origin.x || !keys.has(tileKey({ x: tile.x - 1, y: tile.y })))
            lines.push(`M${x} ${y}v${TILE_SIZE}`);
        if (tile.y === origin.y || !keys.has(tileKey({ x: tile.x, y: tile.y - 1 })))
            lines.push(`M${x} ${y}h${TILE_SIZE}`);
        // A shared seam is already drawn by its right/bottom neighbor's left/top edge.
        if (!keys.has(tileKey({ x: tile.x + 1, y: tile.y }))) lines.push(`M${x + TILE_SIZE} ${y}v${TILE_SIZE}`);
        if (!keys.has(tileKey({ x: tile.x, y: tile.y + 1 }))) lines.push(`M${x} ${y + TILE_SIZE}h${TILE_SIZE}`);
    }
    return lines.join('');
}
