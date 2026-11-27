import { curveSegments, resolveBezierAnchors, resolvePolygonCurveHandles, withAutomaticCurvature } from './geometry';
import type { Anchor, Feature, Point } from './model';

const midpoint = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

export function removeCanvasNode(selected: Feature, nodeIndex: number): Feature | undefined {
    const feature = structuredClone(selected);
    const g = withAutomaticCurvature(feature.geometry);
    if (g.type === 'bezier' && g.anchors.length > 2 && nodeIndex >= 0 && nodeIndex < g.anchors.length)
        g.anchors.splice(nodeIndex, 1);
    else if (g.type === 'freeform' && g.points.length > 2 && nodeIndex >= 0 && nodeIndex < g.points.length)
        g.points.splice(nodeIndex, 1);
    else if (g.type === 'polygon') {
        let index = 0,
            removed = false;
        rings: for (const polygon of g.polygons)
            for (const ring of polygon) {
                const count = ring.length;
                if (nodeIndex >= index && nodeIndex < index + count) {
                    if (count <= 3) return;
                    g.curveHandles?.[g.polygons.indexOf(polygon)]?.[polygon.indexOf(ring)].splice(nodeIndex - index, 1);
                    ring.splice(nodeIndex - index, 1);
                    removed = true;
                    break rings;
                }
                index += count;
            }
        if (!removed) return;
    } else return;
    return { ...feature, geometry: withAutomaticCurvature(g) };
}

export function insertCanvasNode(
    selected: Feature,
    nodeIndex: number | null,
    createId: () => string
): { feature: Feature; nodeIndex: number } | undefined {
    const feature = structuredClone(selected),
        g = feature.geometry;
    let nextIndex = 0;
    if (g.type === 'bezier') {
        if (g.anchors.length < 2) return;
        const straight = g.anchors.every(
            anchor => anchor.auto !== true && !anchor.in.x && !anchor.in.y && !anchor.out.x && !anchor.out.y
        );
        g.anchors = resolveBezierAnchors(g.anchors);
        const i = Math.max(0, Math.min(g.anchors.length - 2, nodeIndex ?? 0)),
            a = g.anchors[i],
            b = g.anchors[i + 1];
        const p1 = { x: a.x + a.out.x, y: a.y + a.out.y },
            p2 = { x: b.x + b.in.x, y: b.y + b.in.y };
        const q0 = midpoint(a, p1),
            q1 = midpoint(p1, p2),
            q2 = midpoint(p2, b),
            r0 = midpoint(q0, q1),
            r1 = midpoint(q1, q2),
            center = midpoint(r0, r1);
        a.out = { x: q0.x - a.x, y: q0.y - a.y };
        b.in = { x: q2.x - b.x, y: q2.y - b.y };
        a.auto = false;
        b.auto = false;
        g.anchors.splice(i + 1, 0, {
            id: createId(),
            auto: false,
            ...center,
            in: straight ? { x: 0, y: 0 } : { x: r0.x - center.x, y: r0.y - center.y },
            out: straight ? { x: 0, y: 0 } : { x: r1.x - center.x, y: r1.y - center.y },
            mode: straight ? 'corner' : 'smooth',
        });
        nextIndex = i + 1;
    } else if (g.type === 'freeform') {
        if (g.points.length < 2) return;
        const i = Math.max(0, Math.min(g.points.length - 2, nodeIndex ?? 0));
        g.points.splice(i + 1, 0, {
            ...midpoint(g.points[i], g.points[i + 1]),
            ...(g.points[i + 1].linear ? { linear: true } : {}),
        });
        nextIndex = i + 1;
    } else if (g.type === 'polygon') {
        const handles = g.curve === 'bezier' ? resolvePolygonCurveHandles(g) : undefined;
        let offset = 0,
            inserted = false;
        const wanted = nodeIndex ?? 0;
        rings: for (const polygon of g.polygons)
            for (const ring of polygon) {
                if (wanted >= offset && wanted < offset + ring.length) {
                    let i = wanted - offset;
                    const a = ring[i],
                        b = ring[(i + 1) % ring.length];
                    if (handles) {
                        const polyIndex = g.polygons.indexOf(polygon),
                            ringIndex = polygon.indexOf(ring),
                            segments = curveSegments(g).filter(s => s.poly === polyIndex && s.ring === ringIndex),
                            segment =
                                segments.find(s => s.index === i) ??
                                segments.find(s => s.start.x === a[0] && s.start.y === a[1]);
                        if (!segment) return;
                        i = segment.index;
                        const ringHandles = handles[polyIndex][ringIndex],
                            { start, end, c1, c2 } = segment,
                            ah = ringHandles[i],
                            bh = ringHandles[Number((end as Anchor).id)],
                            q0 = midpoint(start, c1),
                            q1 = midpoint(c1, c2),
                            q2 = midpoint(c2, end),
                            r0 = midpoint(q0, q1),
                            r1 = midpoint(q1, q2),
                            center = midpoint(r0, r1);
                        // Keep skipped duplicate vertices together; inserting inside
                        // that run would turn a duplicate into a new curve corner.
                        let insertionIndex = i + 1;
                        while (
                            insertionIndex < ring.length &&
                            ring[insertionIndex][0] === start.x &&
                            ring[insertionIndex][1] === start.y
                        )
                            insertionIndex++;
                        ah.out = { x: q0.x - start.x, y: q0.y - start.y };
                        bh.in = { x: q2.x - end.x, y: q2.y - end.y };
                        ringHandles.splice(insertionIndex, 0, {
                            in: { x: r0.x - center.x, y: r0.y - center.y },
                            out: { x: r1.x - center.x, y: r1.y - center.y },
                        });
                        ring.splice(insertionIndex, 0, [center.x, center.y]);
                        g.curveHandles = handles;
                        nextIndex = offset + insertionIndex;
                    } else ring.splice(i + 1, 0, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
                    if (!handles) nextIndex = offset + i + 1;
                    inserted = true;
                    break rings;
                }
                offset += ring.length;
            }
        if (!inserted) return;
    } else return;
    return { feature: { ...feature, geometry: withAutomaticCurvature(g) }, nodeIndex: nextIndex };
}
