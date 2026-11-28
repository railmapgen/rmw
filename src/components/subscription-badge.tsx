import { Badge, Tooltip, useComputedColorScheme, type BadgeProps } from '@mantine/core';
import rmgRuntime from '@railmapgen/rmg-runtime';
import { useTranslation } from 'react-i18next';
import { useAccount } from '../account/account-context';
import type { ActiveSubscriptions } from '../account/account-sync';
import { OPEN_SUBSCRIPTION_REDEMPTION } from '../constants/subscription';

export interface SubscriptionBadgeProps extends Omit<BadgeProps, 'children'> {
    subscription: keyof ActiveSubscriptions;
    description?: string;
}

const BADGE_COLORS = {
    light: {
        RMP_CLOUD: {
            background: 'linear-gradient(to bottom right, #E8F7EE, #CFEEDB)',
            color: '#22613E',
            borderColor: '#39835B',
        },
        RMP_EXPORT: {
            background: 'linear-gradient(to bottom right, #FDECEE, #F8D2D9)',
            color: '#8D3043',
            borderColor: '#B64C61',
        },
    },
    dark: {
        RMP_CLOUD: {
            background: 'linear-gradient(to bottom right, #163727, #255239)',
            color: '#C2EED2',
            borderColor: '#8DCBA6',
        },
        RMP_EXPORT: {
            background: 'linear-gradient(to bottom right, #3F1E28, #5C2A38)',
            color: '#FFD2DB',
            borderColor: '#E8A1B1',
        },
    },
} as const;

export default function SubscriptionBadge({ subscription, description, style, ...props }: SubscriptionBadgeProps) {
    const { t } = useTranslation();
    const { activeSubscriptions } = useAccount();
    const colorScheme = useComputedColorScheme('light');
    const isSubscribed = activeSubscriptions[subscription];
    const palette = BADGE_COLORS[colorScheme === 'dark' ? 'dark' : 'light'][subscription];
    const name = t(subscription);
    const icon = subscription === 'RMP_CLOUD' ? 'shuppatsu_shinko.svg' : 'ichido_teishi.svg';
    const label = isSubscribed
        ? t('subscription.included', { subscription: name })
        : (description ?? t('subscription.required', { subscription: name }));

    return (
        <Tooltip label={`${label} ${t('subscription.redeem')}`} withArrow>
            <Badge
                {...props}
                component="button"
                type="button"
                className="rmw-subscription-badge"
                aria-label={t('subscription.redeemNamed', { subscription: name })}
                onClick={event => {
                    event.preventDefault();
                    event.stopPropagation();
                    if (!rmgRuntime.isStandaloneWindow()) {
                        rmgRuntime.postEvent(OPEN_SUBSCRIPTION_REDEMPTION, undefined);
                    }
                }}
                onKeyDown={event => {
                    if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
                }}
                style={{
                    background: palette.background,
                    color: palette.color,
                    border: `1px solid ${palette.borderColor}`,
                    borderRadius: '4px',
                    paddingInline: '6px',
                    height: '22px',
                    fontSize: 'var(--mantine-font-size-xs)',
                    fontWeight: 600,
                    lineHeight: '18px',
                    textTransform: 'none',
                    cursor: 'pointer',
                    verticalAlign: 'middle',
                    flexShrink: 0,
                    ...style,
                }}
                leftSection={
                    <img
                        src={`${import.meta.env.BASE_URL}images/subscriptions/${icon}`}
                        alt=""
                        width={16}
                        height={16}
                        style={{ display: 'block', flexShrink: 0, colorScheme }}
                    />
                }
            >
                {t(`${subscription}_SHORT_NAME`)}
            </Badge>
        </Tooltip>
    );
}
