import { MantineProvider } from '@mantine/core';
import { setupTest } from '@railmapgen/mantine-components/utils';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import rmgRuntime from '@railmapgen/rmg-runtime';
import { AccountProvider } from '../account/account-context';
import { defaultActiveSubscriptions, type AccountState } from '../account/account-sync';
import { createProject } from '../core/model';
import { testExportCanvasSize } from '../util/export-canvas';
import { exportMapImage, ImageTooBigError } from '../util/export-image-download';
import ExportImageModal from './export-image-modal';

vi.mock('../util/export-canvas', async importOriginal => {
    const actual = await importOriginal<typeof import('../util/export-canvas')>();
    return {
        ...actual,
        testExportCanvasSize: vi.fn(),
    };
});

vi.mock('../util/export-image-download', async importOriginal => {
    const actual = await importOriginal<typeof import('../util/export-image-download')>();
    return {
        ...actual,
        exportMapImage: vi.fn(),
    };
});

vi.hoisted(() => {
    const values = new Map([['rmg-runtime__allowAnalytics', 'false']]);
    Object.defineProperty(window, 'localStorage', {
        configurable: true,
        value: {
            getItem: (key: string) => values.get(key) ?? null,
            setItem: (key: string, value: string) => values.set(key, value),
            removeItem: (key: string) => values.delete(key),
        },
    });
});

vi.mock('@railmapgen/rmg-runtime', () => ({
    default: {
        isStandaloneWindow: () => false,
        isTauri: vi.fn().mockReturnValue(false),
        postEvent: vi.fn(),
        getColourMode: () => 'light',
        onColourModeChange: vi.fn(),
    },
}));

vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, params?: Record<string, string>) =>
            params ? `${key}:${Object.values(params).join(',')}` : key,
    }),
    Trans: ({ i18nKey, children }: { i18nKey: string; children?: ReactNode }) => (
        <span>
            {i18nKey}
            {children}
        </span>
    ),
}));

beforeAll(() => setupTest());
beforeEach(() => {
    vi.mocked(rmgRuntime.isTauri).mockReset().mockReturnValue(false);
    vi.mocked(testExportCanvasSize).mockReset().mockResolvedValue(true);
    vi.mocked(exportMapImage).mockReset().mockResolvedValue(undefined);
});
afterEach(() => cleanup());

describe('ExportImageModal', () => {
    const renderModal = ({
        account = { state: 'free', activeSubscriptions: defaultActiveSubscriptions, token: undefined },
        isTauriOverride,
        onNotify = vi.fn(),
    }: {
        account?: AccountState;
        isTauriOverride?: boolean;
        onNotify?: (message: string) => void;
    } = {}) => {
        const project = createProject('Demo Map');
        const view = render(
            <MantineProvider env="test">
                <AccountProvider value={account}>
                    <ExportImageModal
                        opened
                        onClose={vi.fn()}
                        project={project}
                        onNotify={onNotify}
                        {...(isTauriOverride === undefined ? {} : { isTauriOverride })}
                    />
                </AccountProvider>
            </MantineProvider>
        );
        return { ...view, project, onNotify };
    };

    it('defaults to PNG 400%, allows non-subscribers to remove watermark via share checkbox, and requires terms agreement', async () => {
        const { container, onNotify } = renderModal();
        await waitFor(() => expect(testExportCanvasSize).toHaveBeenCalledWith({ width: 3072, height: 3072 }));

        const downloadButton = container.ownerDocument.querySelector<HTMLButtonElement>('#rmw_download_image_button')!;
        expect(downloadButton).toBeDisabled();

        const shareCheckbox = container.ownerDocument.querySelector<HTMLInputElement>('#rmw_share_info')!;
        expect(shareCheckbox).toBeEnabled();
        expect(shareCheckbox).not.toBeChecked();

        const termsCheckbox = container.ownerDocument.querySelector<HTMLInputElement>('#rmw_agree_terms')!;
        fireEvent.click(termsCheckbox);
        expect(downloadButton).toBeEnabled();

        // Export with default watermark enabled
        fireEvent.click(downloadButton);
        await waitFor(() => expect(exportMapImage).toHaveBeenCalledTimes(1));
        expect(exportMapImage).toHaveBeenLastCalledWith(
            expect.objectContaining({
                format: 'png',
                scale: 400,
                isTransparent: false,
                isSystemFontsOnly: false,
                includeWatermark: true,
                isTauri: false,
            })
        );
        expect(onNotify).toHaveBeenCalledWith('imageExport.done');

        // Checking share info removes watermark even without RMP_EXPORT subscription
        fireEvent.click(shareCheckbox);
        fireEvent.click(downloadButton);
        await waitFor(() => expect(exportMapImage).toHaveBeenCalledTimes(2));
        expect(exportMapImage).toHaveBeenLastCalledWith(
            expect.objectContaining({
                includeWatermark: false,
            })
        );
    });

    it('forces system fonts only when switching to SVG 1.1 and exports SVG cleanly', async () => {
        const view = renderModal();
        await waitFor(() => expect(testExportCanvasSize).toHaveBeenCalled());

        fireEvent.click(view.getByLabelText('imageExport.svg'));

        fireEvent.click(view.getByRole('combobox', { name: 'imageExport.svgVersion' }));
        fireEvent.click(view.getByRole('option', { name: 'imageExport.svg1_1' }));

        const systemFonts = document.querySelector<HTMLInputElement>('#rmw_system_fonts_only')!;
        expect(systemFonts).toBeChecked();
        expect(systemFonts).toBeDisabled();

        fireEvent.click(document.querySelector<HTMLInputElement>('#rmw_agree_terms')!);
        fireEvent.click(document.querySelector<HTMLButtonElement>('#rmw_download_image_button')!);

        await waitFor(() => expect(exportMapImage).toHaveBeenCalledOnce());
        expect(exportMapImage).toHaveBeenCalledWith(
            expect.objectContaining({
                format: 'svg',
                svgVersion: 1.1,
                isSystemFontsOnly: true,
            })
        );
    });

    it('blocks oversized PNG in browser and gates oversized Tauri export behind RMP_EXPORT', async () => {
        vi.mocked(testExportCanvasSize).mockResolvedValue(false);

        // Browser: disabled with desktop solution alert
        const browserView = renderModal({ isTauriOverride: false });
        await waitFor(() => expect(browserView.getByText('imageExport.disabledScaleOptions')).toBeVisible());
        fireEvent.click(document.querySelector<HTMLInputElement>('#rmw_agree_terms')!);
        expect(document.querySelector<HTMLButtonElement>('#rmw_download_image_button')).toBeDisabled();
        browserView.unmount();

        // Tauri without RMP_EXPORT: disabled with subscription required alert & badge
        const tauriFree = renderModal({ isTauriOverride: true });
        await waitFor(() => expect(tauriFree.getByText('subscription.required:RMP_EXPORT')).toBeVisible());
        fireEvent.click(document.querySelector<HTMLInputElement>('#rmw_agree_terms')!);
        expect(document.querySelector<HTMLButtonElement>('#rmw_download_image_button')).toBeDisabled();
        tauriFree.unmount();

        // Tauri with RMP_EXPORT: enabled and invokes Tauri export path
        renderModal({
            isTauriOverride: true,
            account: {
                state: 'subscriber',
                activeSubscriptions: { RMP_CLOUD: false, RMP_EXPORT: true },
                token: 'tok',
            },
        });
        await waitFor(() => expect(testExportCanvasSize).toHaveBeenCalled());
        fireEvent.click(document.querySelector<HTMLInputElement>('#rmw_agree_terms')!);
        const button = document.querySelector<HTMLButtonElement>('#rmw_download_image_button')!;
        expect(button).toBeEnabled();
        fireEvent.click(button);
        await waitFor(() => expect(exportMapImage).toHaveBeenCalledWith(expect.objectContaining({ isTauri: true })));
    });

    it('uses runtime Tauri detection to allow oversized PNG export for subscribers', async () => {
        vi.mocked(rmgRuntime.isTauri).mockReturnValue(true);
        vi.mocked(testExportCanvasSize).mockResolvedValue(false);
        const account: AccountState = {
            state: 'subscriber',
            activeSubscriptions: { RMP_CLOUD: false, RMP_EXPORT: true },
            token: 'tok',
        };

        renderModal({ account });
        await waitFor(() => expect(testExportCanvasSize).toHaveBeenCalled());
        expect(rmgRuntime.isTauri).toHaveBeenCalled();

        fireEvent.click(document.querySelector<HTMLInputElement>('#rmw_agree_terms')!);
        const button = document.querySelector<HTMLButtonElement>('#rmw_download_image_button')!;
        await waitFor(() => expect(button).toBeEnabled());
        fireEvent.click(button);

        await waitFor(() => expect(exportMapImage).toHaveBeenCalledWith(expect.objectContaining({ isTauri: true })));
    });

    it('surfaces ImageTooBigError via onNotify and resets running state', async () => {
        vi.mocked(exportMapImage).mockRejectedValueOnce(new ImageTooBigError());
        const { onNotify } = renderModal();
        await waitFor(() => expect(testExportCanvasSize).toHaveBeenCalled());

        fireEvent.click(document.querySelector<HTMLInputElement>('#rmw_agree_terms')!);
        const button = document.querySelector<HTMLButtonElement>('#rmw_download_image_button')!;
        fireEvent.click(button);

        await waitFor(() => expect(onNotify).toHaveBeenCalledWith('imageExport.imageTooBig'));
        expect(button).toBeEnabled();
    });
});
