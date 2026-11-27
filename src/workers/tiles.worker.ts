import { generateTileSvg } from '../render/svg';
import type { Project, Tile } from '../core/model';
interface TileRequest {
    id: number;
    project: Project;
    tile: Tile;
    solo?: string | null;
}
const scope = globalThis as unknown as {
    onmessage: ((event: MessageEvent<TileRequest>) => void) | null;
    postMessage: (message: unknown) => void;
};
scope.onmessage = ({ data }) => {
    try {
        scope.postMessage({
            id: data.id,
            svg: generateTileSvg(data.project, data.tile, { solo: data.solo, styled: true }),
        });
    } catch (error) {
        scope.postMessage({ id: data.id, error: error instanceof Error ? error.message : String(error) });
    }
};
