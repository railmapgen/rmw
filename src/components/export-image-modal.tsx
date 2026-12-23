import { useEffect, useMemo, useState } from 'react';
import rmgRuntime from '@railmapgen/rmg-runtime';
import { Alert, Anchor, Button, Checkbox, Divider, Group, Modal, Select, Stack, Switch, Text } from '@mantine/core';
import { RMLabelledSegmentedControl, RMSection, RMSectionBody } from '@railmapgen/mantine-components';
import { Trans, useTranslation } from 'react-i18next';
import { FiAlertCircle, FiExternalLink } from 'react-icons/fi';
import { useAccount } from '../account/account-context';
import type { Project } from '../core/model';
import { calculateProjectExportBounds, getRmwWatermarkUrl, type SvgExportVersion } from '../render/export-image';
import { getExportCanvasSize, testExportCanvasSize } from '../util/export-canvas';
import { exportMapImage, getTauriDownloadUrl, ImageTooBigError } from '../util/export-image-download';
import SubscriptionBadge from './subscription-badge';
import TermsAndConditionsModal from './terms-and-conditions-modal';

const PNG_EXPORT_SCALES = [25, 50, 100, 150, 200, 250, 300, 400, 500, 750, 1000, 1500, 2000];
const DEFAULT_PNG_SCALE = 400;
const SUBSCRIBE_EXPORT_URL = 'https://ifdian.net/item/9c8b220c614311efab2d52540025c377';

export interface ExportImageModalProps {
    opened: boolean;
    onClose: () => void;
    project: Project;
    onNotify: (message: string) => void;
    isTauriOverride?: boolean;
}

export default function ExportImageModal({
    opened,
    onClose,
    project,
    onNotify,
    isTauriOverride,
}: ExportImageModalProps) {
    const { t } = useTranslation();
    const {
        activeSubscriptions: { RMP_EXPORT },
    } = useAccount();
    const isTauri = isTauriOverride ?? rmgRuntime.isTauri();

    const [format, setFormat] = useState<'png' | 'svg'>('png');
    const [svgVersion, setSvgVersion] = useState<SvgExportVersion>(2);
    const [scale, setScale] = useState<number>(DEFAULT_PNG_SCALE);
    const [isTransparent, setIsTransparent] = useState(false);
    const [isSystemFontsOnly, setIsSystemFontsOnly] = useState(false);
    const [isAttachSelected, setIsAttachSelected] = useState(false);
    const [isTermsAccepted, setIsTermsAccepted] = useState(false);
    const [isTermsOpen, setIsTermsOpen] = useState(false);
    const [isCanvasSizeSupported, setIsCanvasSizeSupported] = useState<boolean | undefined>(undefined);
    const [isDownloadRunning, setIsDownloadRunning] = useState(false);

    const bounds = useMemo(() => calculateProjectExportBounds(project), [project]);

    useEffect(() => {
        if (!opened || format !== 'png') return;
        if (!bounds) {
            setIsCanvasSizeSupported(false);
            return;
        }
        let cancelled = false;
        setIsCanvasSizeSupported(undefined);
        const targetSize = getExportCanvasSize(bounds.width, bounds.height, scale);
        void testExportCanvasSize(targetSize)
            .then(supported => {
                if (!cancelled) setIsCanvasSizeSupported(supported);
            })
            .catch(() => {
                if (!cancelled) setIsCanvasSizeSupported(false);
            });
        return () => {
            cancelled = true;
        };
    }, [opened, format, scale, bounds]);

    const scaleData = useMemo(() => PNG_EXPORT_SCALES.map(v => ({ value: String(v), label: `${v}%` })), []);
    const downloadDisabled =
        !isTermsAccepted ||
        !bounds ||
        (format === 'png' && isCanvasSizeSupported === undefined) ||
        (format === 'png' && isCanvasSizeSupported === false && !isTauri) ||
        (format === 'png' && isCanvasSizeSupported === false && isTauri && !RMP_EXPORT);

    const handleDownload = async () => {
        if (downloadDisabled) return;
        setIsDownloadRunning(true);
        try {
            await exportMapImage({
                project,
                format,
                svgVersion,
                scale,
                isTransparent,
                isSystemFontsOnly,
                includeWatermark: !isAttachSelected,
                appName: 'Rail Map World',
                isTauri,
            });
            onNotify(t('imageExport.done'));
        } catch (error) {
            if (error instanceof ImageTooBigError) {
                onNotify(t('imageExport.imageTooBig'));
            } else {
                console.error('Failed to export image', error);
                onNotify(String(error));
            }
        } finally {
            setIsDownloadRunning(false);
        }
    };

    return (
        <>
            <Modal opened={opened} onClose={onClose} title={t('exportImage')} size="md" centered>
                <Stack gap="md" className="export-image-form">
                    <RMSection>
                        <RMSectionBody direction="column" gap="sm">
                            <RMLabelledSegmentedControl
                                size="sm"
                                label={t('imageExport.format')}
                                value={format}
                                data={[
                                    { value: 'png', label: t('imageExport.png') },
                                    { value: 'svg', label: t('imageExport.svg') },
                                ]}
                                onChange={value => {
                                    const next = value === 'svg' ? 'svg' : 'png';
                                    setFormat(next);
                                    if (next === 'png') setIsCanvasSizeSupported(undefined);
                                }}
                            />

                            {format === 'svg' && (
                                <Select
                                    label={t('imageExport.svgVersion')}
                                    aria-label={t('imageExport.svgVersion')}
                                    size="sm"
                                    allowDeselect={false}
                                    value={String(svgVersion)}
                                    data={[
                                        { value: '1.1', label: t('imageExport.svg1_1') },
                                        { value: '2', label: t('imageExport.svg2') },
                                    ]}
                                    onChange={value => {
                                        const next: SvgExportVersion = value === '1.1' ? 1.1 : 2;
                                        setSvgVersion(next);
                                        if (next === 1.1) setIsSystemFontsOnly(true);
                                    }}
                                />
                            )}

                            {format === 'png' && (
                                <>
                                    <Select
                                        label={t('imageExport.scale')}
                                        aria-label={t('imageExport.scale')}
                                        size="sm"
                                        allowDeselect={false}
                                        value={String(scale)}
                                        data={scaleData}
                                        onChange={value => {
                                            if (!value) return;
                                            setScale(Number(value));
                                            setIsCanvasSizeSupported(undefined);
                                        }}
                                    />
                                    <Switch
                                        label={t('imageExport.transparent')}
                                        labelPosition="left"
                                        checked={isTransparent}
                                        onChange={event => setIsTransparent(event.currentTarget.checked)}
                                        styles={{ labelWrapper: { flex: 1 } }}
                                    />
                                </>
                            )}
                        </RMSectionBody>
                    </RMSection>

                    <Divider />

                    <RMSection>
                        <RMSectionBody direction="column" gap="sm" className="export-image-options">
                            <Checkbox
                                id="rmw_system_fonts_only"
                                size="sm"
                                labelPosition="right"
                                checked={isSystemFontsOnly}
                                disabled={format === 'svg' && svgVersion === 1.1}
                                onChange={event => setIsSystemFontsOnly(event.currentTarget.checked)}
                                label={t('imageExport.isSystemFontsOnly')}
                            />
                            <Checkbox
                                id="rmw_share_info"
                                size="sm"
                                labelPosition="right"
                                checked={isAttachSelected}
                                onChange={event => setIsAttachSelected(event.currentTarget.checked)}
                                label={
                                    <Text span size="sm" lh={1.5}>
                                        {t('imageExport.shareInfo1')}
                                        <Anchor
                                            size="sm"
                                            className="rmw-inline-anchor"
                                            href={getRmwWatermarkUrl()}
                                            target="_blank"
                                            rel="noreferrer"
                                            onClick={event => event.stopPropagation()}
                                        >
                                            Rail Map World
                                            <FiExternalLink size={12} aria-hidden="true" />
                                        </Anchor>
                                        {t('imageExport.shareInfo2')}
                                    </Text>
                                }
                            />
                            <Checkbox
                                id="rmw_agree_terms"
                                size="sm"
                                labelPosition="right"
                                checked={isTermsAccepted}
                                onChange={event => setIsTermsAccepted(event.currentTarget.checked)}
                                label={
                                    <Text span size="sm" lh={1.5}>
                                        {t('imageExport.termsAndConditionsInfo')}
                                        <Anchor
                                            size="sm"
                                            className="rmw-inline-anchor"
                                            component="button"
                                            type="button"
                                            onClick={event => {
                                                event.preventDefault();
                                                event.stopPropagation();
                                                setIsTermsOpen(true);
                                            }}
                                        >
                                            {t('imageExport.termsAndConditions')}
                                            <FiExternalLink size={12} aria-hidden="true" />
                                        </Anchor>
                                        {t('imageExport.period')}
                                    </Text>
                                }
                            />
                        </RMSectionBody>
                    </RMSection>

                    {format === 'png' && isCanvasSizeSupported === false && !isTauri && (
                        <Alert
                            color="red"
                            icon={<FiAlertCircle size={18} />}
                            title={t('imageExport.disabledScaleOptions')}
                        >
                            <Text size="sm">
                                <Trans
                                    i18nKey="imageExport.disabledScaleOptionsSolution"
                                    components={{
                                        link1: (
                                            <Anchor
                                                size="sm"
                                                href={SUBSCRIBE_EXPORT_URL}
                                                target="_blank"
                                                rel="noreferrer"
                                            />
                                        ),
                                        link2: (
                                            <Anchor
                                                size="sm"
                                                href={getTauriDownloadUrl()}
                                                target="_blank"
                                                rel="noreferrer"
                                            />
                                        ),
                                    }}
                                />
                            </Text>
                        </Alert>
                    )}

                    {format === 'png' && isCanvasSizeSupported === false && isTauri && !RMP_EXPORT && (
                        <Alert
                            color="red"
                            icon={<FiAlertCircle size={18} />}
                            title={t('imageExport.disabledScaleOptions')}
                        >
                            <Group gap="xs" wrap="wrap">
                                <Text size="sm">{t('subscription.required', { subscription: t('RMP_EXPORT') })}</Text>
                                <SubscriptionBadge subscription="RMP_EXPORT" />
                            </Group>
                        </Alert>
                    )}

                    <Group justify="flex-end" pt="xs">
                        <Button
                            id="rmw_download_image_button"
                            variant="filled"
                            size="sm"
                            className="primary-button"
                            disabled={downloadDisabled}
                            loading={isDownloadRunning}
                            onClick={() => void handleDownload()}
                        >
                            {t('imageExport.confirm')}
                        </Button>
                    </Group>
                </Stack>
            </Modal>

            <TermsAndConditionsModal opened={isTermsOpen} onClose={() => setIsTermsOpen(false)} />
        </>
    );
}
