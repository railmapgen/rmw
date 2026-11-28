import rmgRuntime, { logger } from '@railmapgen/rmg-runtime';
import { subscription_endpoint } from '../constants/server';
import { ACCOUNT_STORAGE_KEY, LOGIN_STATE_STORAGE_KEY, SUBSCRIPTION_REDEEMED } from '../constants/subscription';

export interface ActiveSubscriptions {
    RMP_CLOUD: boolean;
    RMP_EXPORT: boolean;
}

export const defaultActiveSubscriptions: ActiveSubscriptions = {
    RMP_CLOUD: false,
    RMP_EXPORT: false,
};

export type AccountLoginState = 'logged-out' | 'free' | 'subscriber' | 'expired';

export interface AccountState {
    state: AccountLoginState;
    activeSubscriptions: ActiveSubscriptions;
    token: string | undefined;
}

export const initialAccountState: AccountState = {
    state: 'logged-out',
    activeSubscriptions: { ...defaultActiveSubscriptions },
    token: undefined,
};

export interface APISubscription {
    type: 'RMP' | 'RMP_CLOUD' | 'RMP_EXPORT';
    expires: string;
}

/**
 * Account state managed and persisted to localStorage by RMT.
 * Read-only in child apps.
 */
interface RmtAccountPayload {
    id?: number;
    name?: string;
    email?: string;
    token?: string;
    expires?: string;
    refreshToken?: string;
    refreshExpires?: string;
}

const VALID_STATES = new Set<AccountLoginState>(['logged-out', 'free', 'subscriber', 'expired']);

export function normalizeActiveSubscriptions(value: unknown): ActiveSubscriptions {
    if (!value || typeof value !== 'object') return { ...defaultActiveSubscriptions };
    const record = value as Record<string, unknown>;
    return {
        RMP_CLOUD: record.RMP_CLOUD === true,
        RMP_EXPORT: record.RMP_EXPORT === true,
    };
}

export function readCachedAccountState(): AccountState {
    try {
        const raw = rmgRuntime.storage.get(LOGIN_STATE_STORAGE_KEY);
        if (!raw) return { ...initialAccountState, activeSubscriptions: { ...defaultActiveSubscriptions } };
        const parsed = JSON.parse(raw) as Partial<AccountState> | null;
        if (!parsed || typeof parsed !== 'object') {
            return { ...initialAccountState, activeSubscriptions: { ...defaultActiveSubscriptions } };
        }
        return {
            state: VALID_STATES.has(parsed.state as AccountLoginState)
                ? (parsed.state as AccountLoginState)
                : 'logged-out',
            activeSubscriptions: normalizeActiveSubscriptions(parsed.activeSubscriptions),
            token: typeof parsed.token === 'string' ? parsed.token : undefined,
        };
    } catch {
        return { ...initialAccountState, activeSubscriptions: { ...defaultActiveSubscriptions } };
    }
}

export function writeCachedAccountState(account: AccountState): void {
    try {
        rmgRuntime.storage.set(
            LOGIN_STATE_STORAGE_KEY,
            JSON.stringify({
                state: account.state,
                activeSubscriptions: account.activeSubscriptions,
            })
        );
    } catch (error) {
        logger.warn('Unable to cache login state', error);
    }
}

export function parseStoredAccountToken(accountString: string | null | undefined): string | undefined {
    if (!accountString) return undefined;
    try {
        const parsed = JSON.parse(accountString) as RmtAccountPayload | null;
        return parsed && typeof parsed.token === 'string' && parsed.token.length > 0 ? parsed.token : undefined;
    } catch {
        return undefined;
    }
}

export async function fetchLoginStateAndSubscriptions(
    token: string,
    fetcher: typeof fetch = globalThis.fetch
): Promise<Pick<AccountState, 'state' | 'activeSubscriptions'>> {
    const response = await fetcher(subscription_endpoint, {
        headers: {
            accept: 'application/json',
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
        },
    });
    if (response.status !== 200) {
        logger.debug('Token is invalid, expiring the login state');
        return {
            state: 'expired',
            activeSubscriptions: { ...defaultActiveSubscriptions },
        };
    }

    const payload = (await response.json()) as { subscriptions?: APISubscription[] } | null;
    const subscriptions = Array.isArray(payload?.subscriptions) ? payload.subscriptions : [];
    const activeSubscriptions: ActiveSubscriptions = { ...defaultActiveSubscriptions };
    let state: AccountLoginState = 'free';

    for (const subscription of subscriptions) {
        if (subscription && subscription.type in activeSubscriptions) {
            state = 'subscriber';
            activeSubscriptions[subscription.type as keyof ActiveSubscriptions] = true;
        }
    }
    logger.debug(`Token is valid, setting active subscriptions: ${JSON.stringify(activeSubscriptions)}`);
    return { state, activeSubscriptions };
}

export interface SubscribeAccountOptions {
    fetcher?: typeof fetch;
    storage?: Pick<Storage, 'getItem'>;
}

/**
 * Watches RMT's localStorage account key and runtime redemption messages,
 * keeping subscription state synchronized while discarding stale responses.
 */
export function subscribeAccountChanges(
    onChange: (next: AccountState) => void,
    options: SubscribeAccountOptions = {}
): () => void {
    const storage = options.storage ?? window.localStorage;
    const fetcher = options.fetcher ?? globalThis.fetch;
    let active = true;
    let requestSequence = 0;

    const getStoredAccount = () => {
        try {
            return storage.getItem(ACCOUNT_STORAGE_KEY);
        } catch {
            return null;
        }
    };

    const handleAccountChange = (accountString: string | null) => {
        const sequence = ++requestSequence;
        const token = parseStoredAccountToken(accountString);
        if (!token) {
            logger.debug('Account string is empty or missing token, logging out');
            onChange({
                state: 'logged-out',
                activeSubscriptions: { ...defaultActiveSubscriptions },
                token: undefined,
            });
            return;
        }

        void fetchLoginStateAndSubscriptions(token, fetcher)
            .then(result => {
                // Ignore stale responses if unmounted or if the stored account changed mid-request.
                if (!active || sequence !== requestSequence || getStoredAccount() !== accountString) return;
                onChange({ ...result, token });
            })
            .catch(error => {
                logger.warn('Unable to refresh subscriptions', error);
            });
    };

    let previousAccountString = getStoredAccount();
    handleAccountChange(previousAccountString);

    const onStorage = (event: StorageEvent) => {
        if (event.key !== null && event.key !== ACCOUNT_STORAGE_KEY) return;
        const accountString = getStoredAccount();
        if (previousAccountString === accountString) return;
        previousAccountString = accountString;
        logger.debug('Account string changed');
        handleAccountChange(accountString);
    };

    window.addEventListener('storage', onStorage);
    rmgRuntime.onMessage(SUBSCRIPTION_REDEEMED, () => {
        if (!active) return;
        const accountString = getStoredAccount();
        previousAccountString = accountString;
        if (accountString) handleAccountChange(accountString);
    });

    return () => {
        active = false;
        window.removeEventListener('storage', onStorage);
    };
}
