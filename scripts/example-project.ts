import {
    WORLD_ORIGIN,
    categoryOf,
    createProject,
    type Feature,
    type FeatureKind,
    type Project,
} from '../src/core/model';

/** Small interoperability fixture: adjacent tiles, crossing road/text, polygon hole. */
export function exampleProject(): Project {
    const project = createProject('双瓦片示例 · Two-tile world');
    project.projectId = 'fb4cff2e-df5c-4d15-b27d-acf2c0b352dd';
    project.mapId = '90adc417-7439-4fe4-a673-3d39f0b4d976';
    project.author = 'Rail Map World example';
    project.description = '相邻两片、中文标签、跨片道路和铁路、带孔水域。';
    project.tiles = [
        { x: 6860, y: 3347 },
        { x: 6861, y: 3347 },
    ];
    const x = WORLD_ORIGIN.x,
        y = WORLD_ORIGIN.y;
    const layer = (kind: FeatureKind) => project.layers.find(layer => layer.category === categoryOf(kind))!.id;
    const features: Feature[] = [
        {
            id: 'example-water',
            name: '带岛的湖泊',
            kind: 'area-water',
            layerId: layer('area-water'),
            geometry: {
                type: 'polygon',
                polygons: [
                    [
                        [
                            [x + 50, y + 30],
                            [x + 430, y + 30],
                            [x + 430, y + 180],
                            [x + 50, y + 180],
                            [x + 50, y + 30],
                        ],
                        [
                            [x + 160, y + 70],
                            [x + 160, y + 130],
                            [x + 220, y + 130],
                            [x + 220, y + 70],
                            [x + 160, y + 70],
                        ],
                    ],
                ],
            },
        },
        {
            id: 'example-road',
            name: '跨片大道',
            kind: 'road-arterial',
            layerId: layer('road-arterial'),
            geometry: {
                type: 'bezier',
                anchors: [
                    {
                        id: 'road-start',
                        x: x - 20,
                        y: y + 205,
                        in: { x: 0, y: 0 },
                        out: { x: 120, y: -80 },
                        mode: 'smooth',
                    },
                    {
                        id: 'road-end',
                        x: x + 540,
                        y: y + 200,
                        in: { x: -160, y: 90 },
                        out: { x: 0, y: 0 },
                        mode: 'smooth',
                    },
                ],
            },
        },
        {
            id: 'example-label',
            name: '跨片中文标签',
            kind: 'label-area-water',
            layerId: layer('label-area-water'),
            geometry: { type: 'text', position: { x: x + 256, y: y + 100 }, text: '示例湖\nExample Lake', rotation: 0 },
        },
        {
            id: 'example-building',
            name: '临湖建筑',
            kind: 'building',
            layerId: layer('building'),
            geometry: {
                type: 'polygon',
                polygons: [
                    [
                        [
                            [x + 245, y + 215],
                            [x + 275, y + 215],
                            [x + 275, y + 240],
                            [x + 245, y + 240],
                            [x + 245, y + 215],
                        ],
                    ],
                ],
            },
        },
    ];
    features.push({
        id: 'example-rail',
        name: '跨片铁路',
        kind: 'rail-national',
        layerId: layer('rail-national'),
        geometry: {
            type: 'freeform',
            smoothing: 0.65,
            points: [
                { x: x - 10, y: y + 235 },
                { x: x + 145, y: y + 225 },
                { x: x + 300, y: y + 242 },
                { x: x + 530, y: y + 230 },
            ],
        },
    });
    project.features = features;
    project.view = { x: x + 256, y: y + 128, scale: 2 };
    return project;
}
