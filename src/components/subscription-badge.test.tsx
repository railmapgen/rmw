import { MantineProvider } from '@mantine/core';
import { setupTest } from '@railmapgen/mantine-components/utils';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountProvider } from '../account/account-context';
import { defaultActiveSubscriptions, type AccountState } from '../account/account-sync';
import { OPEN_SUBSCRIPTION_REDEMPTION } from '../constants/subscription';
import SubscriptionBadge from './subscription-badge';

const runtimeMock = vi.hoisted(() => ({
    standalone: false,
    postEvent: vi.fn(),
}));

vi.mock('@railmapgen/rmg-runtime', () => ({
    default: {
        isStandaloneWindow: () => runtimeMock.standalone,
        postEvent: runtimeMock.postEvent,
    },
}));

vi.mock('react-i18next', () => ({
    useTranslation: () => ({
        t: (key: string, params?: Record<string, string>) =>
            params ? `${key}:${Object.values(params).join(',')}` : key,
    }),
}));

beforeAll(() => setupTest());
beforeEach(() => {
    runtimeMock.standalone = false;
    runtimeMock.postEvent.mockReset();
});
afterEach(() => cleanup());

describe('SubscriptionBadge', () => {
    const renderBadge = (account: AccountState, subscription: 'RMP_CLOUD' | 'RMP_EXPORT' = 'RMP_EXPORT') =>
        render(
            <MantineProvider env="test">
                <AccountProvider value={account}>
                    <SubscriptionBadge subscription={subscription} />
                </AccountProvider>
            </MantineProvider>
        );

    it('renders the subscription short name and icon and opens redemption inside RMT', () => {
        const view = renderBadge({
            state: 'free',
            activeSubscriptions: defaultActiveSubscriptions,
            token: 'tok',
        });

        const button = view.getByRole('button', { name: 'subscription.redeemNamed:RMP_EXPORT' });
        expect(button).toHaveTextContent('RMP_EXPORT_SHORT_NAME');
        const img = button.querySelector('img');
        expect(img?.getAttribute('src')).toContain('images/subscriptions/ichido_teishi.svg');

        fireEvent.click(button);
        expect(runtimeMock.postEvent).toHaveBeenCalledWith(OPEN_SUBSCRIPTION_REDEMPTION, undefined);
    });

    it('does not post redemption events in a standalone window', () => {
        runtimeMock.standalone = true;
        const view = renderBadge(
            {
                state: 'subscriber',
                activeSubscriptions: { RMP_CLOUD: true, RMP_EXPORT: false },
                token: 'tok',
            },
            'RMP_CLOUD'
        );

        const button = view.getByRole('button', { name: 'subscription.redeemNamed:RMP_CLOUD' });
        expect(button.querySelector('img')?.getAttribute('src')).toContain('images/subscriptions/shuppatsu_shinko.svg');

        fireEvent.click(button);
        expect(runtimeMock.postEvent).not.toHaveBeenCalled();
    });
});
