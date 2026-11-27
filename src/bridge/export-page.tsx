import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Loader, Stack, Text } from '@mantine/core';
import { ProjectDB } from '../storage/project-db';
import { buildPackage } from '../package-client';
import { registerMapTransferEndpoint } from './map-transfer-channel';

/** Loads an existing source for RMP without mounting the editor or starting autosave. */
export default function BridgeExportPage({ transferId }: { transferId: string }) {
    const { t } = useTranslation();
    const [error, setError] = useState('');
    useEffect(() => {
        const db = new ProjectDB();
        let active = true;
        const requireActive = () => {
            if (!active) throw new DOMException('RMW export page was closed.', 'AbortError');
        };
        const unregister = registerMapTransferEndpoint({
            role: 'rmw',
            bridgeId: transferId,
            exportPackage: async () => {
                try {
                    const id = await db.getSetting<string>('lastProjectId');
                    requireActive();
                    const project = id ? await db.loadProject(id) : undefined;
                    requireActive();
                    if (!project)
                        throw new Error(
                            t('bridgeNoProject', { defaultValue: 'Open or create a project in RMW first.' })
                        );
                    const { blob, project: published } = await buildPackage(project);
                    requireActive();
                    // Merge publication metadata into the latest document, never the older exported geometry.
                    const latest = await db.loadProject(project.projectId);
                    requireActive();
                    if (!latest || latest.mapId !== published.mapId)
                        throw new Error('The RMW project changed. Retry the import.');
                    await db.saveProject(
                        {
                            ...latest,
                            revision: Math.max(latest.revision, published.revision),
                            contentVersion: latest.contentVersion + 1,
                            updatedAt: Date.now(),
                        },
                        latest.contentVersion,
                        true
                    );
                    requireActive();
                    return blob;
                } catch (cause) {
                    if (active) setError(cause instanceof Error ? cause.message : String(cause));
                    throw cause;
                }
            },
            onResult: message => {
                if (active && message) setError(message);
            },
        });
        return () => {
            active = false;
            unregister();
            void db.close().catch(() => undefined);
        };
    }, [transferId, t]);
    return (
        <Stack align="center" p="xl">
            <Text fw={600}>Rail Map World</Text>
            {error ? (
                <Alert color="red">{error}</Alert>
            ) : (
                <>
                    <Loader />
                    <Text>{t('exporting')}</Text>
                </>
            )}
        </Stack>
    );
}
