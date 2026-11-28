import { useEffect, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import rmgRuntime from '@railmapgen/rmg-runtime';
import { MdCheck, MdOutlineHelpOutline, MdTranslate } from 'react-icons/md';
import { RMEnvBadge, RMWindowHeader } from '@railmapgen/mantine-components';
import { ActionIcon, Menu, Title } from '@mantine/core';
import { LANGUAGE_NAMES, SUPPORTED_LANGUAGES, resolveLanguage } from '../i18n/languages';

export interface WindowHeaderProps {
    onHelp: () => void;
    onLanguage: (language: string) => void;
    leading?: ReactNode;
    children?: ReactNode;
}

/** Railmapgen window header aligned with RMP's uniform right-aligned icon toolbar. */
export default function WindowHeader({ onHelp, onLanguage, leading, children }: WindowHeaderProps) {
    const { t, i18n } = useTranslation();
    const environment = rmgRuntime.getEnv();
    const appVersion = rmgRuntime.getAppVersion();
    const isStandalone = rmgRuntime.isStandaloneWindow();
    const activeLanguage = resolveLanguage(i18n.resolvedLanguage ?? i18n.language);
    const toolbarRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const actions = toolbarRef.current;
        if (!actions) return;
        const scrollActions = (event: WheelEvent) => {
            if (event.defaultPrevented || event.ctrlKey || event.metaKey) return;
            const target = event.target;
            if (target instanceof Element && target.closest('[role="menu"], [role="dialog"]')) return;
            const maxScroll = actions.scrollWidth - actions.clientWidth;
            if (maxScroll <= 0) return;
            const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
            const unit = event.deltaMode === 1 ? 32 : event.deltaMode === 2 ? actions.clientWidth : 1;
            const nextScroll = Math.max(0, Math.min(maxScroll, actions.scrollLeft + delta * unit));
            if (nextScroll === actions.scrollLeft) return;
            event.preventDefault();
            actions.scrollLeft = nextScroll;
        };
        actions.addEventListener('wheel', scrollActions, { passive: false });
        return () => actions.removeEventListener('wheel', scrollActions);
    }, []);

    return (
        <RMWindowHeader className="editor-window-header">
            <div className="window-header-leading">
                <Title order={1}>{t('Rail Map World')}</Title>
                <RMEnvBadge env={environment} ver={appVersion} />
                {leading}
            </div>
            <div
                ref={toolbarRef}
                role="toolbar"
                aria-label={t('more')}
                aria-orientation="horizontal"
                tabIndex={0}
                className="window-header-toolbar"
            >
                {children}
                {isStandalone && (
                    <Menu position="bottom-end" withinPortal>
                        <Menu.Target>
                            <ActionIcon
                                className="rmw-header-icon"
                                variant="subtle"
                                color="gray"
                                size="sm"
                                aria-label={t('language')}
                                title={t('language')}
                            >
                                <MdTranslate size={18} />
                            </ActionIcon>
                        </Menu.Target>
                        <Menu.Dropdown>
                            {SUPPORTED_LANGUAGES.map(language => (
                                <Menu.Item
                                    key={language}
                                    rightSection={language === activeLanguage ? <MdCheck size={14} /> : null}
                                    onClick={() => onLanguage(language)}
                                >
                                    {LANGUAGE_NAMES[language]}
                                </Menu.Item>
                            ))}
                        </Menu.Dropdown>
                    </Menu>
                )}
                <ActionIcon
                    className="rmw-header-icon"
                    variant="subtle"
                    color="gray"
                    size="sm"
                    aria-label={t('help')}
                    title={t('help')}
                    onClick={onHelp}
                >
                    <MdOutlineHelpOutline size={18} />
                </ActionIcon>
            </div>
        </RMWindowHeader>
    );
}
