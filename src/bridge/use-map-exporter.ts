import { useEffect, useRef } from 'react';
import { registerMapTransferEndpoint } from './map-transfer-channel';

export function useRmwMapExporter(exporter: () => Promise<Blob>, enabled = true) {
    const current = useRef(exporter);
    current.current = exporter;
    useEffect(() => {
        if (!enabled || typeof BroadcastChannel === 'undefined') return;
        return registerMapTransferEndpoint({ role: 'rmw', exportPackage: () => current.current() });
    }, [enabled]);
}
