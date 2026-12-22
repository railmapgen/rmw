import { geometryBounds, intersectsBounds, type Bounds } from '../geometry';
import {
    BLOCK_ORIGIN_TILE,
    BLOCK_SIZE,
    TILE_SIZE,
    ownedBlocks as computeOwnedBlocks,
    type Point,
    type Project,
    type Tile,
} from '../model';

export const BLOCK_WORLD_ORIGIN_X = BLOCK_ORIGIN_TILE.x * TILE_SIZE;
export const BLOCK_WORLD_ORIGIN_Y = BLOCK_ORIGIN_TILE.y * TILE_SIZE;

export function blockBounds(block: Tile): Bounds {
    const minX = BLOCK_WORLD_ORIGIN_X + block.x * BLOCK_SIZE;
    const minY = BLOCK_WORLD_ORIGIN_Y + block.y * BLOCK_SIZE;
    return { minX, minY, maxX: minX + BLOCK_SIZE, maxY: minY + BLOCK_SIZE };
}

export function blockForPoint(p: Point): Tile {
    return {
        x: Math.floor((p.x - BLOCK_WORLD_ORIGIN_X) / BLOCK_SIZE),
        y: Math.floor((p.y - BLOCK_WORLD_ORIGIN_Y) / BLOCK_SIZE),
    };
}

/** Returns owned blocks whose slightly inset interior contains no intersecting feature geometry. */
export function detectBlankBlocks(project: Project): Tile[] {
    const blocks = computeOwnedBlocks(project.tiles);
    if (!project.features.length || !blocks.length) return blocks;
    const inset = 28;
    const remaining = blocks.map(block => {
        const b = blockBounds(block);
        return {
            block,
            inner: {
                minX: b.minX + inset,
                minY: b.minY + inset,
                maxX: b.maxX - inset,
                maxY: b.maxY - inset,
            } as Bounds,
        };
    });
    for (const feature of project.features) {
        const fb =
            feature.geometry.type === 'text'
                ? {
                      minX: feature.geometry.position.x,
                      minY: feature.geometry.position.y,
                      maxX: feature.geometry.position.x,
                      maxY: feature.geometry.position.y,
                  }
                : geometryBounds(feature);
        for (let i = remaining.length - 1; i >= 0; i--) {
            if (intersectsBounds(fb, remaining[i].inner)) {
                remaining.splice(i, 1);
            }
        }
        if (!remaining.length) break;
    }
    return remaining.map(item => item.block);
}
