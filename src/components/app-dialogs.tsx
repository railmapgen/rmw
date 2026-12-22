import { useState } from 'react';
import { ActionIcon, Button, Modal, Table, Text, Textarea, TextInput } from '@mantine/core';
import { useTranslation } from 'react-i18next';
import { FiArrowUpRight, FiCompass, FiInfo, FiMap, FiPlus, FiRotateCcw, FiTrash2, FiUpload } from 'react-icons/fi';
import { createProject, type Project } from '../core/model';
import type { ProjectSummary } from '../storage/project-db';
import { db } from '../use-editor';
import { ConfirmModal } from './confirm-modal';
import { LandPanel } from './land-panel';
import { WorldGenPanel } from './world-gen-panel';

export type AppDialog = 'projects' | 'land' | 'generate' | 'help' | 'new' | 'info' | null;
export type ToastStatus = 'info' | 'success' | 'warning' | 'error';
export interface ToastOptions {
    title?: string;
    status?: ToastStatus;
    duration?: number;
}

const helpRows = [
    ['bezier', 'bezier'],
    ['freeform', 'freeform'],
    ['draft', 'helpTable.draft'],
    ['polygon', 'helpTable.polygon'],
    ['select', 'select'],
    ['pan', 'pan'],
    ['zoom', 'zoom'],
    ['undo', 'undo'],
    ['text', 'text'],
    ['saveBackup', 'helpTable.saveBackup'],
] as const;

interface Props {
    dialog: AppDialog;
    project: Project;
    projectList: ProjectSummary[];
    busy: boolean;
    onChange: (dialog: AppDialog) => void;
    onProjectsChange: (projects: ProjectSummary[]) => void;
    onCreated: () => void;
    onOpenFile: () => void;
    loadExample: () => Promise<void>;
    openProject: (project: Project, existing?: boolean) => Promise<void>;
    commit: (change: (draft: Project) => void) => void;
    notify: (message: string, options?: ToastOptions) => void;
}

export function AppDialogs({
    dialog,
    project,
    projectList,
    busy,
    onChange,
    onProjectsChange,
    onCreated,
    onOpenFile,
    loadExample,
    openProject,
    commit,
    notify,
}: Props) {
    const { t } = useTranslation();
    const [newName, setNewName] = useState('');
    const [pendingDelete, setPendingDelete] = useState<ProjectSummary | null>(null);
    return (
        <>
            <Modal
                opened={!!dialog}
                onClose={() => onChange(null)}
                title={t(
                    dialog === 'projects'
                        ? 'projectLibrary'
                        : dialog === 'land'
                          ? 'expand'
                          : dialog === 'generate'
                            ? 'worldGen.title'
                            : dialog === 'new'
                              ? 'newProject'
                              : dialog === 'info'
                                ? 'projectInfo'
                                : 'help'
                )}
                size={
                    dialog === 'land' || dialog === 'generate'
                        ? 'xl'
                        : dialog === 'projects' || dialog === 'help'
                          ? 'lg'
                          : 'md'
                }
                centered
            >
                {dialog === 'land' && (
                    <LandPanel
                        project={project}
                        onCommit={commit}
                        onClose={() => onChange(null)}
                        onOpenGenerator={() => onChange('generate')}
                    />
                )}
                {dialog === 'generate' && (
                    <WorldGenPanel
                        project={project}
                        onCommit={commit}
                        onClose={() => onChange(null)}
                        onOpenExpand={() => onChange('land')}
                        onNotify={notify}
                    />
                )}
                {dialog === 'help' && (
                    <div className="help-content">
                        <div className="help-heading">
                            <div className="help-brand">
                                <img src={`${import.meta.env.BASE_URL}logo.svg`} alt="" />
                                <h2>Rail Map World</h2>
                            </div>
                            <Text size="sm" c="dimmed">
                                {t('helpProductIntro')}
                            </Text>
                        </div>
                        <Table className="help-table" layout="fixed" withTableBorder withColumnBorders>
                            <Table.Thead>
                                <Table.Tr>
                                    <Table.Th scope="col">{t('helpTable.operation')}</Table.Th>
                                    <Table.Th scope="col">{t('helpTable.instructions')}</Table.Th>
                                </Table.Tr>
                            </Table.Thead>
                            <Table.Tbody>
                                {helpRows.map(([row, title]) => (
                                    <Table.Tr key={row}>
                                        <Table.Th scope="row">{t(title)}</Table.Th>
                                        <Table.Td>{t(`helpTable.rows.${row}`)}</Table.Td>
                                    </Table.Tr>
                                ))}
                            </Table.Tbody>
                        </Table>
                        <Text size="xs" c="dimmed" ta="center">
                            {t('helpLicense')}
                        </Text>
                    </div>
                )}
                {dialog === 'new' && (
                    <form
                        className="new-project-form"
                        onSubmit={e => {
                            e.preventDefault();
                            void openProject(createProject(newName.trim() || t('newName')))
                                .then(() => {
                                    onChange(null);
                                    onCreated();
                                })
                                .catch(e => notify(String(e)));
                        }}
                    >
                        <TextInput
                            label={t('mapName')}
                            autoFocus
                            value={newName}
                            placeholder={t('newName')}
                            onChange={e => setNewName(e.currentTarget.value)}
                        />
                        <Button variant="filled" size="sm" className="primary-button" type="submit">
                            <FiPlus />
                            {t('create')}
                        </Button>
                    </form>
                )}
                {dialog === 'projects' && (
                    <div className="project-library">
                        <p className="dialog-intro">{t('libraryHint')}</p>
                        <div className="library-actions">
                            <Button
                                variant="filled"
                                size="sm"
                                className="primary-button"
                                onClick={() => {
                                    setNewName('');
                                    onChange('new');
                                }}
                            >
                                <FiPlus />
                                {t('newProject')}
                            </Button>
                            <Button
                                variant="default"
                                size="sm"
                                className="quiet-button"
                                onClick={() => {
                                    onChange(null);
                                    onOpenFile();
                                }}
                            >
                                <FiUpload />
                                {t('open')}
                            </Button>
                            <Button
                                variant="default"
                                size="sm"
                                className="quiet-button"
                                onClick={() => onChange('info')}
                            >
                                <FiInfo />
                                {t('projectInfo')}
                            </Button>
                        </div>
                        {projectList.map(item => (
                            <div className="project-row" key={item.projectId}>
                                <div className="project-thumbnail">
                                    <FiMap />
                                </div>
                                <Button
                                    variant="subtle"
                                    size="sm"
                                    className="project-open"
                                    onClick={() => {
                                        void db
                                            .loadProject(item.projectId)
                                            .then(async p => {
                                                if (p) await openProject(p, true);
                                                onChange(null);
                                            })
                                            .catch(e => notify(String(e)));
                                    }}
                                >
                                    <strong>{item.name}</strong>
                                    <small>
                                        {item.blockCount} {t('tiles')} · {item.featureCount} {t('features')} ·{' '}
                                        {new Date(item.updatedAt).toLocaleDateString()}
                                    </small>
                                </Button>
                                <ActionIcon
                                    className="icon-button"
                                    variant="subtle"
                                    color="gray"
                                    size="sm"
                                    aria-label={t('delete')}
                                    title={t('delete')}
                                    disabled={item.projectId === project.projectId}
                                    onClick={() => setPendingDelete(item)}
                                >
                                    <FiTrash2 size={17} />
                                </ActionIcon>
                            </div>
                        ))}
                        <Button
                            variant="subtle"
                            size="sm"
                            className="example-link"
                            onClick={() => void loadExample()}
                            disabled={busy}
                        >
                            <FiCompass />
                            {t('loadDemo')}
                            <FiArrowUpRight />
                        </Button>
                    </div>
                )}
                {dialog === 'info' && (
                    <div className="info-form">
                        <TextInput
                            label={t('name')}
                            value={project.name}
                            onChange={e => {
                                const value = e.currentTarget.value;
                                commit(d => {
                                    d.name = value || t('newName');
                                });
                            }}
                        />
                        <TextInput
                            label={t('author')}
                            value={project.author}
                            onChange={e => {
                                const value = e.currentTarget.value;
                                commit(d => {
                                    d.author = value;
                                });
                            }}
                        />
                        <Textarea
                            label={t('description')}
                            value={project.description}
                            minRows={3}
                            autosize
                            onChange={e => {
                                const value = e.currentTarget.value;
                                commit(d => {
                                    d.description = value;
                                });
                            }}
                        />
                        <Button
                            variant="default"
                            size="sm"
                            className="quiet-button"
                            onClick={() =>
                                void db.loadRecovery(project.projectId).then(p => {
                                    if (p) {
                                        commit(d => {
                                            if (d.projectId !== p.projectId) return;
                                            const version = d.contentVersion,
                                                revision = Math.max(d.revision, p.revision);
                                            Object.assign(d, p, { contentVersion: version, revision });
                                        });
                                        onChange(null);
                                        notify(t('restored'));
                                    }
                                })
                            }
                        >
                            <FiRotateCcw />
                            {t('restore')}
                        </Button>
                        <code>
                            mapId: {project.mapId}
                            <br />
                            revision: {project.revision}
                        </code>
                    </div>
                )}
            </Modal>
            <ConfirmModal
                opened={dialog === 'projects' && pendingDelete !== null}
                title={t('delete')}
                message={t('projectDelete')}
                confirmLabel={t('delete')}
                onClose={() => setPendingDelete(null)}
                onConfirm={() => {
                    const target = pendingDelete;
                    setPendingDelete(null);
                    if (!target) return;
                    void db
                        .deleteProject(target.projectId)
                        .then(() => db.listProjects())
                        .then(onProjectsChange)
                        .catch(e => notify(String(e)));
                }}
            />
        </>
    );
}
