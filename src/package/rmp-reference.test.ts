// @vitest-environment node
import { BlobReader, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js';
import { expect, it } from 'vitest';
import { exampleProject } from './__fixtures__/example-project';
import { hasAvailableTile, parseAvailability, parseBundle } from './__fixtures__/rmp-tile-format';
import { exportPackage } from './index';

it('loads exported bytes with the independent, unchanged RMP binary parsers', async () => {
    const { blob } = await exportPackage(exampleProject());
    const reader = new ZipReader(new BlobReader(blob), { useWebWorkers: false });
    try {
        const entries = await reader.getEntries();
        const load = async (path: string) => {
            const entry = entries.find(entry => entry.filename === path)!;
            if (entry.directory) throw new Error('Expected binary file');
            const bytes = await entry.getData!(new Uint8ArrayWriter());
            return bytes.slice().buffer as ArrayBuffer;
        };
        const availability = parseAvailability(await load('availability/z13.bin'));
        expect(availability.tileCount).toBe(2);
        expect(hasAvailableTile(availability, 6860, 3347)).toBe(true);
        expect(hasAvailableTile(availability, 6861, 3347)).toBe(true);
        const bundle = parseBundle(await load('bundles/z13/8/857/418.rmpb'));
        expect(bundle.address).toEqual({ zoom: 13, side: 8, x: 857, y: 418 });
        const first = bundle.entries.get('13/6860/3347')!;
        const svg = new TextDecoder('utf-8', { fatal: true }).decode(
            bundle.bytes.subarray(first.start, first.start + first.length)
        );
        expect(svg).toContain('示例湖');
        expect(svg).toContain('road-arterial');
    } finally {
        await reader.close();
    }
});
