import { describe, expect, it } from 'vitest';
import { createProject, type Project } from '../core/model';
import { validateProject } from './project-validation';
import { resolvePolygonCurveHandles } from '../core/geometry';

function namedProject(): Project {
    const project = createProject('Curved named area');
    project.features.push({
        id: 'park',
        name: 'Central Park',
        kind: 'area-park',
        layerId: project.layers.find(layer => layer.category === 'terrain')!.id,
        geometry: {
            type: 'polygon',
            curve: 'bezier',
            polygons: [
                [
                    [
                        [0, 0],
                        [20, 0],
                        [20, 20],
                        [0, 20],
                    ],
                ],
            ],
        },
        labels: [
            { id: 'name', position: { x: 10, y: 10 }, rotation: 0 },
            { id: 'extra', position: { x: 12, y: 15 }, rotation: 30 },
        ],
    });
    return project;
}

function routedFreehandProject(): Project {
    const project = createProject('Parallel freehand route');
    project.features.push({
        id: 'road',
        name: '',
        kind: 'road-local',
        layerId: project.layers.find(layer => layer.category === 'road')!.id,
        geometry: {
            type: 'freeform',
            smoothing: 0.65,
            points: [
                { x: 0, y: 0 },
                { x: 20, y: 0, linear: true },
                { x: 20, y: 20, linear: true },
                { x: 50, y: 40, linear: false },
            ],
        },
    });
    return project;
}

describe('editable freehand parallel segments', () => {
    it('retains optional segment modes through a source JSON round trip', () => {
        const project = routedFreehandProject();
        const restored = validateProject(JSON.parse(JSON.stringify(project)));
        expect(restored).toEqual(project);
        expect(restored.formatVersion).toBe(1);
        const geometry = restored.features[0].geometry;
        if (geometry.type !== 'freeform') throw new Error('Expected freehand geometry');
        expect(geometry.points.map(point => point.linear)).toEqual([undefined, true, true, false]);
    });

    it.each(['true', 1, null, {}, []])('rejects an invalid freehand segment mode: %j', mode => {
        const project = routedFreehandProject();
        const geometry = project.features[0].geometry;
        if (geometry.type !== 'freeform') throw new Error('Expected freehand geometry');
        (geometry.points[1] as unknown as { linear: unknown }).linear = mode;
        expect(() => validateProject(project)).toThrow('Invalid freeform segment mode');
    });
});

describe('editable curved boundaries and object name labels', () => {
    it('preserves curved polygon controls and multiple labels without upgrading the source version', () => {
        const project = namedProject();
        const geometry = project.features[0].geometry;
        if (geometry.type !== 'polygon') throw new Error('Expected polygon');
        geometry.curveHandles = resolvePolygonCurveHandles(geometry);
        expect(validateProject(structuredClone(project))).toEqual(project);
        project.features[0].labels = [];
        expect(validateProject(project).features[0].labels).toEqual([]);
        delete project.features[0].labels;
        expect(validateProject(project).features[0].labels).toBeUndefined();
    });
    it.each(['missing-polygon', 'missing-ring', 'missing-vertex', 'nonfinite', 'straight'])(
        'rejects malformed polygon controls: %s',
        mutation => {
            const project = namedProject(),
                geometry = project.features[0].geometry;
            if (geometry.type !== 'polygon') throw new Error('Expected polygon');
            geometry.curveHandles = resolvePolygonCurveHandles(geometry);
            if (mutation === 'missing-polygon') geometry.curveHandles.pop();
            if (mutation === 'missing-ring') geometry.curveHandles[0].pop();
            if (mutation === 'missing-vertex') geometry.curveHandles[0][0].pop();
            if (mutation === 'nonfinite') geometry.curveHandles[0][0][0].in.x = Infinity;
            if (mutation === 'straight') delete geometry.curve;
            expect(() => validateProject(project)).toThrow('Invalid polygon curve handles');
        }
    );
    it.each([
        (source: Project) => {
            (source.features[0].geometry as unknown as { curve: unknown }).curve = 'arc';
        },
        (source: Project) => {
            source.features[0].labels![0].position.x = NaN;
        },
        (source: Project) => {
            source.features[0].labels![0].rotation = Infinity;
        },
        (source: Project) => {
            source.features[0].labels![0].id = '';
        },
        (source: Project) => {
            source.features[0].labels![1].id = 'name';
        },
        (source: Project) => {
            (source.features[0] as unknown as { labels: unknown }).labels = {};
        },
    ])('rejects malformed curve or name-label metadata', mutate => {
        const project = namedProject();
        mutate(project);
        expect(() => validateProject(project)).toThrow(/Invalid polygon curve|Invalid name label/);
    });
    it('rejects attaching object-name labels to standalone text objects', () => {
        const project = namedProject();
        const feature = project.features[0];
        feature.kind = 'label-place-major';
        feature.geometry = { type: 'text', position: { x: 10, y: 10 }, rotation: 0, text: 'City' };
        feature.layerId = project.layers.find(layer => layer.category === 'text')!.id;
        expect(() => validateProject(project)).toThrow('Invalid name labels');
    });
});
