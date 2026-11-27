import { exportPackage } from '../package';
import type { Project } from '../core/model';
self.onmessage = async (event: MessageEvent<{ project: Project; thumbnail?: Blob }>) => {
    try {
        self.postMessage({ result: await exportPackage(event.data.project, event.data.thumbnail) });
    } catch (error) {
        self.postMessage({ error: error instanceof Error ? error.message : String(error) });
    }
};
