import { Button, Group, Modal, Text } from '@mantine/core';
import { useTranslation } from 'react-i18next';

export interface ConfirmModalProps {
    opened: boolean;
    title: string;
    message: string;
    confirmLabel?: string;
    cancelLabel?: string;
    confirmColor?: string;
    onConfirm: () => void;
    onClose: () => void;
}

/** Reusable in-app confirmation modal replacing native browser confirm() dialogs. */
export function ConfirmModal({
    opened,
    title,
    message,
    confirmLabel,
    cancelLabel,
    confirmColor = 'red',
    onConfirm,
    onClose,
}: ConfirmModalProps) {
    const { t } = useTranslation();
    return (
        <Modal opened={opened} onClose={onClose} title={title} size="sm" centered>
            <Text size="sm">{message}</Text>
            <Group justify="flex-end" gap="xs" mt="lg">
                <Button variant="default" onClick={onClose}>
                    {cancelLabel ?? t('cancel')}
                </Button>
                <Button variant="filled" color={confirmColor} onClick={onConfirm}>
                    {confirmLabel ?? t('confirm')}
                </Button>
            </Group>
        </Modal>
    );
}
