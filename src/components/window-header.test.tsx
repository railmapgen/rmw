import { MantineProvider } from '@mantine/core';
import { setupTest } from '@railmapgen/mantine-components/utils';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import WindowHeader from './window-header';

const runtimeMock = vi.hoisted(() => {
    const values = new Map([['rmg-runtime__allowAnalytics', 'false']]);
    Object.defineProperty(window, 'localStorage', {
        configurable: true,
        value: {
            getItem: (key: string) => values.get(key) ?? null,
            setItem: (key: string, value: string) => values.set(key, value),
            removeItem: (key: string) => values.delete(key),
        },
    });
    vi.stubGlobal(
        'fetch',
        vi.fn(async () => ({
            ok: true,
            json: async () => ({ component: 'rmw', environment: 'DEV', version: 'test', instance: 'localhost' }),
        }))
    );
    return {
        standalone: true,
    };
});

vi.mock('@railmapgen/rmg-runtime', () => ({
    RmgEnv: { DEV: 'DEV', UAT: 'UAT', PRD: 'PRD' },
    default: {
        getEnv: () => 'DEV',
        getAppVersion: () => '0.1.1',
        isStandaloneWindow: () => runtimeMock.standalone,
        getColourMode: () => 'light',
        onColourModeChange: vi.fn(),
    },
}));

vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string) => key,
        i18n: { language: 'en', resolvedLanguage: 'en' },
    }),
}));

beforeAll(() => setupTest());
beforeEach(() => {
    runtimeMock.standalone = true;
});
afterEach(() => cleanup());

describe('WindowHeader', () => {
    const renderHeader = (onHelp = vi.fn(), onLanguage = vi.fn()) =>
        render(
            <MantineProvider env="test">
                <WindowHeader
                    onHelp={onHelp}
                    onLanguage={onLanguage}
                    leading={<button type="button">Demo Project</button>}
                >
                    <button type="button">Action</button>
                </WindowHeader>
            </MantineProvider>
        );

    it('renders RMP-style toolbar actions, standalone language menu, and help icon button', async () => {
        const onHelp = vi.fn();
        const onLanguage = vi.fn();
        const view = renderHeader(onHelp, onLanguage);

        expect(view.getByRole('heading', { name: 'Rail Map World' })).toBeVisible();
        expect(view.getByRole('button', { name: 'Demo Project' })).toBeVisible();
        const toolbar = view.getByRole('toolbar');
        expect(toolbar).toContainElement(view.getByRole('button', { name: 'Action' }));

        fireEvent.click(view.getByRole('button', { name: 'language' }));
        fireEvent.click(await view.findByRole('menuitem', { name: '简体中文' }));
        expect(onLanguage).toHaveBeenCalledWith('zh-Hans');

        fireEvent.click(view.getByRole('button', { name: 'help' }));
        expect(onHelp).toHaveBeenCalledOnce();
    });

    it('hides the language switcher when running embedded inside RMT (non-standalone)', () => {
        runtimeMock.standalone = false;
        const view = renderHeader();

        expect(view.queryByRole('button', { name: 'language' })).toBeNull();
        expect(view.getByRole('button', { name: 'help' })).toBeVisible();
    });

    it('converts vertical wheel input into horizontal toolbar scrolling when overflowing', () => {
        const view = renderHeader();
        const toolbar = view.getByRole('toolbar');
        Object.defineProperty(toolbar, 'scrollWidth', { configurable: true, value: 400 });
        Object.defineProperty(toolbar, 'clientWidth', { configurable: true, value: 200 });

        fireEvent.wheel(toolbar, { deltaY: 60, deltaX: 0 });
        expect(toolbar.scrollLeft).toBe(60);
    });
});
