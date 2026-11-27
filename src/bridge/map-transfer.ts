import rmgRuntime from '@railmapgen/rmg-runtime';
import { createMapTransfer } from './map-transfer-channel';

/** Call synchronously from the click handler so opening RMP retains the user gesture. */
export function prepareRmpTransfer() {
    const transfer = createMapTransfer({ direction: 'push' });
    try {
        if (rmgRuntime.isStandaloneWindow()) {
            const target = window.open(new URL('/rmp/', window.location.href), 'rmw-rmp-import');
            if (!target) throw new Error('Open RMP on the same origin, or download the .rmpmap file and import it.');
        } else rmgRuntime.openApp({ appId: 'rmp' });
    } catch (error) {
        transfer.cancel();
        throw error;
    }
    return { send: (blob: Blob) => transfer.start(blob), cancel: transfer.cancel };
}
