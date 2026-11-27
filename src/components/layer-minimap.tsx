import { UnstyledButton } from '@mantine/core';
import { useEffect, useRef, useState } from 'react';
import type { Feature, Layer, Project } from '../core/model';
import { buildLayerPreviewSvg, LAYER_PREVIEW_HEIGHT, LAYER_PREVIEW_WIDTH } from '../render/layer-minimap';

const EMPTY_FEATURES: Feature[] = [];

interface PreviewJob {
    cancelled: boolean;
    run: () => Promise<void>;
}
const jobs: PreviewJob[] = [];
let activeJobs = 0;
function pump() {
    while (activeJobs < 2 && jobs.length) {
        const job = jobs.shift()!;
        if (job.cancelled) continue;
        activeJobs++;
        void job
            .run()
            .catch(() => undefined)
            .finally(() => {
                activeJobs--;
                pump();
            });
    }
}
function enqueue(run: () => Promise<void>) {
    const job = { run, cancelled: false };
    jobs.push(job);
    queueMicrotask(pump);
    return () => {
        job.cancelled = true;
        const index = jobs.indexOf(job);
        if (index !== -1) jobs.splice(index, 1);
    };
}

export default function LayerMinimap({
    project,
    layer,
    features = EMPTY_FEATURES,
    label,
    onSelect,
}: {
    project: Project;
    layer: Layer;
    features?: Feature[];
    label: string;
    onSelect: () => void;
}) {
    const button = useRef<HTMLButtonElement>(null),
        canvas = useRef<HTMLCanvasElement>(null);
    const [visible, setVisible] = useState(() => typeof IntersectionObserver !== 'function');
    useEffect(() => {
        if (typeof IntersectionObserver !== 'function' || !button.current) return;
        const observer = new IntersectionObserver(entries => setVisible(entries.some(entry => entry.isIntersecting)), {
            rootMargin: '80px',
        });
        observer.observe(button.current);
        return () => observer.disconnect();
    }, []);
    useEffect(() => {
        if (!visible || !canvas.current) return;
        let cancelled = false;
        let abort: (() => void) | undefined;
        const unschedule = enqueue(async () => {
            if (cancelled || !canvas.current) return;
            const context = canvas.current.getContext('2d');
            if (!context || typeof URL.createObjectURL !== 'function') return;
            const svg = buildLayerPreviewSvg(project, layer.id, features);
            if (!svg) return;
            const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
            await new Promise<void>(resolve => {
                const image = new Image();
                let finished = false;
                const finish = () => {
                    if (finished) return;
                    finished = true;
                    image.onload = null;
                    image.onerror = null;
                    URL.revokeObjectURL(url);
                    resolve();
                };
                abort = () => {
                    finish();
                    image.src = '';
                };
                image.onload = () => {
                    if (!cancelled && canvas.current) {
                        const ratio = Math.min(2, globalThis.devicePixelRatio || 1);
                        canvas.current.width = LAYER_PREVIEW_WIDTH * ratio;
                        canvas.current.height = LAYER_PREVIEW_HEIGHT * ratio;
                        context.setTransform(ratio, 0, 0, ratio, 0, 0);
                        context.clearRect(0, 0, LAYER_PREVIEW_WIDTH, LAYER_PREVIEW_HEIGHT);
                        context.drawImage(image, 0, 0, LAYER_PREVIEW_WIDTH, LAYER_PREVIEW_HEIGHT);
                    }
                    finish();
                };
                image.onerror = finish;
                image.src = url;
            });
        });
        return () => {
            cancelled = true;
            unschedule();
            abort?.();
            if (canvas.current) {
                canvas.current.width = 0;
                canvas.current.height = 0;
            }
        };
        // Camera and metadata changes do not regenerate these tiny snapshots.
    }, [visible, project.projectId, project.tiles, layer.id, features]);
    return (
        <UnstyledButton
            ref={button}
            className="rmw-layer-minimap"
            aria-label={label}
            title={label}
            disabled={layer.locked || !layer.visible}
            onClick={onSelect}
        >
            <canvas
                ref={canvas}
                width={LAYER_PREVIEW_WIDTH}
                height={LAYER_PREVIEW_HEIGHT}
                role="img"
                aria-label={label}
            />
        </UnstyledButton>
    );
}
