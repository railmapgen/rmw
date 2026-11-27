import { useTranslation } from 'react-i18next';
import type { ReactNode } from 'react';
import rmgRuntime from '@railmapgen/rmg-runtime';
import { MdOutlineHelpOutline } from 'react-icons/md';
import { RMEnvBadge, RMWindowHeader } from '@railmapgen/mantine-components';
import { ActionIcon, Select, Title } from '@mantine/core';
import { LANGUAGE_NAMES, SUPPORTED_LANGUAGES, resolveLanguage } from '../i18n';

/** Railmapgen seed window header; editor operations belong to RMPageHeader. */
export default function WindowHeader({
    onHelp,
    children,
    onLanguage,
}: {
    onHelp: () => void;
    children?: ReactNode;
    onLanguage: (language: string) => void;
}) {
    const { t, i18n } = useTranslation();
    const environment = rmgRuntime.getEnv();
    const appVersion = rmgRuntime.getAppVersion();

    return (
        <RMWindowHeader className="editor-window-header">
            <Title>{t('Rail Map World')}</Title>
            <RMEnvBadge env={environment} ver={appVersion} />
            <div className="window-header-actions">{children}</div>
            <Select
                className="header-language"
                size="sm"
                aria-label={t('language')}
                value={resolveLanguage(i18n.language)}
                allowDeselect={false}
                data={SUPPORTED_LANGUAGES.map(value => ({ value, label: LANGUAGE_NAMES[value] }))}
                onChange={value => value && onLanguage(value)}
            />
            <ActionIcon
                variant="subtle"
                color="gray"
                size="sm"
                aria-label={t('help')}
                title={t('help')}
                ml="auto"
                onClick={onHelp}
            >
                <MdOutlineHelpOutline />
            </ActionIcon>
        </RMWindowHeader>
    );
}
