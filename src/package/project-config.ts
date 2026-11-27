import type { Project } from '../core/model';
import { decodeUtf8 } from './codecs';
import { validateProject } from './project-validation';

/** Editable backups contain only source data and never publish a new revision. */
export function exportProjectConfig(input: Project): Blob {
    const project = structuredClone(validateProject(input));
    return new Blob([JSON.stringify(project, null, 2)], { type: 'application/json' });
}

export async function importProjectConfig(blob: Blob): Promise<Project> {
    if (blob.size > 128 * 1024 * 1024) throw new Error('RMW configuration exceeds 128 MiB');
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf)
        throw new Error('UTF-8 BOM is prohibited in RMW configurations');
    return validateProject(JSON.parse(decodeUtf8(bytes)));
}
