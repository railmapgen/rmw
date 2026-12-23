import type { Point } from '../model';

/**
 * O(1) uniform 2D spatial hash grid adapted from ProbableTrain/MapGenerator's
 * `src/ts/impl/grid_storage.ts`. Used in pairs (`majorGrid` + `minorGrid`) so
 * orthogonal streamline families cross freely while enforcing Jobard & Lefer
 * `dsep` / `dtest` spacing within each family.
 */
export class GridStorage {
    private readonly cells: Point[][][];
    private readonly cols: number;
    private readonly rows: number;

    constructor(
        private readonly originX: number,
        private readonly originY: number,
        width: number,
        height: number,
        private readonly cellSize: number
    ) {
        this.cols = Math.max(1, Math.ceil(width / cellSize) + 1);
        this.rows = Math.max(1, Math.ceil(height / cellSize) + 1);
        this.cells = Array.from({ length: this.rows }, () => Array.from({ length: this.cols }, () => []));
    }

    private cellCoords(p: Point): [number, number] | null {
        const cx = Math.floor((p.x - this.originX) / this.cellSize);
        const cy = Math.floor((p.y - this.originY) / this.cellSize);
        if (cx < 0 || cx >= this.cols || cy < 0 || cy >= this.rows) return null;
        return [cx, cy];
    }

    addSample(p: Point): void {
        const coords = this.cellCoords(p);
        if (!coords) return;
        this.cells[coords[1]][coords[0]].push(p);
    }

    addPolyline(pts: readonly Point[]): void {
        for (const p of pts) this.addSample(p);
    }

    addAll(other: GridStorage): void {
        for (let r = 0; r < other.rows; r++) {
            for (let c = 0; c < other.cols; c++) {
                const list = other.cells[r][c];
                for (let i = 0; i < list.length; i++) {
                    this.addSample(list[i]);
                }
            }
        }
    }

    /** Returns false if any stored sample lies strictly closer than sqrt(dSq) to p. */
    isValidSample(p: Point, dSq: number): boolean {
        const coords = this.cellCoords(p);
        if (!coords) return true;
        const [cx, cy] = coords;
        const reach = Math.max(1, Math.ceil(Math.sqrt(dSq) / this.cellSize));
        const x0 = Math.max(0, cx - reach);
        const x1 = Math.min(this.cols - 1, cx + reach);
        const y0 = Math.max(0, cy - reach);
        const y1 = Math.min(this.rows - 1, cy + reach);
        for (let y = y0; y <= y1; y++) {
            const row = this.cells[y];
            for (let x = x0; x <= x1; x++) {
                const bucket = row[x];
                for (let i = 0; i < bucket.length; i++) {
                    const s = bucket[i];
                    const dx = s.x - p.x;
                    const dy = s.y - p.y;
                    if (dx * dx + dy * dy < dSq) return false;
                }
            }
        }
        return true;
    }

    /** Returns all stored points within `radius` of `p` (used for dangling-end joining). */
    getNearbyPoints(p: Point, radius: number): Point[] {
        const coords = this.cellCoords(p);
        if (!coords) return [];
        const [cx, cy] = coords;
        const reach = Math.max(1, Math.ceil(radius / this.cellSize));
        const rSq = radius * radius;
        const out: Point[] = [];
        const x0 = Math.max(0, cx - reach);
        const x1 = Math.min(this.cols - 1, cx + reach);
        const y0 = Math.max(0, cy - reach);
        const y1 = Math.min(this.rows - 1, cy + reach);
        for (let y = y0; y <= y1; y++) {
            const row = this.cells[y];
            for (let x = x0; x <= x1; x++) {
                const bucket = row[x];
                for (let i = 0; i < bucket.length; i++) {
                    const s = bucket[i];
                    const dx = s.x - p.x;
                    const dy = s.y - p.y;
                    if (dx * dx + dy * dy <= rSq) out.push(s);
                }
            }
        }
        return out;
    }
}
