import { blockTiles, tileKey, validBlock, type Tile } from './model';

export function landGrid(blocks: Tile[]) {
    const minX = Math.min(...blocks.map(block => block.x)) - 1,
        maxX = Math.max(...blocks.map(block => block.x)) + 1;
    const minY = Math.min(...blocks.map(block => block.y)) - 1,
        maxY = Math.max(...blocks.map(block => block.y)) + 1;
    const columns = maxX - minX + 1,
        rows = maxY - minY + 1;
    const cell = Math.max(24, Math.min(108, 650 / columns, 440 / rows));
    return { minX, maxX, minY, maxY, cell, columns, rows, width: columns * cell, height: rows * cell };
}

export function isAvailableBlock(block: Tile, blockKeys: ReadonlySet<string>, tileKeys: ReadonlySet<string>) {
    if (!validBlock(block) || blockTiles(block).every(tile => tileKeys.has(tileKey(tile)))) return false;
    const { x, y } = block;
    return [block, { x: x - 1, y }, { x: x + 1, y }, { x, y: y - 1 }, { x, y: y + 1 }].some(neighbor =>
        blockKeys.has(tileKey(neighbor))
    );
}

export function missingTilesBetweenBlocks(a: Tile, b: Tile, tileKeys: ReadonlySet<string>): Tile[] {
    const additions: Tile[] = [];
    for (let y = Math.min(a.y, b.y); y <= Math.max(a.y, b.y); y++)
        for (let x = Math.min(a.x, b.x); x <= Math.max(a.x, b.x); x++)
            if (validBlock({ x, y }))
                additions.push(...blockTiles({ x, y }).filter(tile => !tileKeys.has(tileKey(tile))));
    return additions;
}
