import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useRmwMapExporter } from './use-map-exporter';

const state = vi.hoisted(() => ({ register: vi.fn(), unregister: vi.fn() }));
vi.mock('./map-transfer-channel', () => ({ registerMapTransferEndpoint: state.register }));
beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal('BroadcastChannel', class {});
    state.register.mockReturnValue(state.unregister);
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

describe('live RMW exporter registration', () => {
    it('uses the latest in-memory exporter without re-registering the endpoint', async () => {
        const first = vi.fn(async () => new Blob(['old']));
        const second = vi.fn(async () => new Blob(['new']));
        const c = renderHook(({ exporter }) => useRmwMapExporter(exporter), { initialProps: { exporter: first } });
        c.rerender({ exporter: second });
        await state.register.mock.calls[0][0].exportPackage();
        expect(state.register).toHaveBeenCalledOnce();
        expect(first).not.toHaveBeenCalled();
        expect(second).toHaveBeenCalledOnce();
        c.unmount();
        expect(state.unregister).toHaveBeenCalledOnce();
    });

    it('registers only while enabled and releases the endpoint when disabled', () => {
        const exporter = vi.fn(async () => new Blob());
        const c = renderHook(({ enabled }) => useRmwMapExporter(exporter, enabled), {
            initialProps: { enabled: false },
        });
        expect(state.register).not.toHaveBeenCalled();
        c.rerender({ enabled: true });
        expect(state.register).toHaveBeenCalledOnce();
        c.rerender({ enabled: false });
        expect(state.unregister).toHaveBeenCalledOnce();
    });

    it('keeps only one live registration through StrictMode effect replay', () => {
        const c = renderHook(() => useRmwMapExporter(async () => new Blob()), {
            reactStrictMode: true,
        });
        expect(state.register).toHaveBeenCalledTimes(2);
        expect(state.unregister).toHaveBeenCalledTimes(1);
        c.unmount();
        expect(state.unregister).toHaveBeenCalledTimes(2);
    });

    it('leaves ordinary editing available when BroadcastChannel is unavailable', () => {
        vi.stubGlobal('BroadcastChannel', undefined);
        const c = renderHook(() => useRmwMapExporter(async () => new Blob()));
        expect(state.register).not.toHaveBeenCalled();
        c.unmount();
    });
});
