import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    defaultActiveSubscriptions,
    fetchLoginStateAndSubscriptions,
    readCachedAccountState,
    subscribeAccountChanges,
    writeCachedAccountState,
    type AccountState,
} from './account-sync';
import { ACCOUNT_STORAGE_KEY, LOGIN_STATE_STORAGE_KEY, SUBSCRIPTION_REDEEMED } from '../constants/subscription';
import { subscription_endpoint } from '../constants/server';

const runtimeMock = vi.hoisted(() => {
    const store = new Map<string, string>();
    const listeners = new Map<string, ((data: unknown) => void)[]>();
    return {
        store,
        listeners,
        storage: {
            get: (key: string) => store.get(key) ?? null,
            set: (key: string, value: string) => {
                store.set(key, value);
            },
        },
        onMessage: vi.fn((event: string, cb: (data: unknown) => void) => {
            const list = listeners.get(event) ?? [];
            list.push(cb);
            listeners.set(event, list);
        }),
        emit: (event: string, data?: unknown) => {
            for (const cb of listeners.get(event) ?? []) cb(data);
        },
    };
});

vi.mock('@railmapgen/rmg-runtime', () => ({
    default: {
        storage: runtimeMock.storage,
        onMessage: runtimeMock.onMessage,
    },
    logger: {
        debug: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
    },
}));

describe('account subscription sync', () => {
    const localValues = new Map<string, string>();
    const mockStorage = {
        getItem: (key: string) => localValues.get(key) ?? null,
    };

    beforeEach(() => {
        runtimeMock.store.clear();
        runtimeMock.listeners.clear();
        runtimeMock.onMessage.mockClear();
        localValues.clear();
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('fetches free, subscriber, and expired states from the subscription endpoint', async () => {
        const subscriberFetch = vi.fn(async () => ({
            status: 200,
            json: async () => ({
                subscriptions: [
                    { type: 'RMP_EXPORT', expires: '2027-01-01T00:00:00.000Z' },
                    { type: 'RMP', expires: '2027-01-01T00:00:00.000Z' },
                ],
            }),
        })) as unknown as typeof fetch;

        const subscriber = await fetchLoginStateAndSubscriptions('tok-1', subscriberFetch);
        expect(subscriberFetch).toHaveBeenCalledWith(subscription_endpoint, {
            headers: {
                accept: 'application/json',
                'Content-Type': 'application/json',
                Authorization: 'Bearer tok-1',
            },
        });
        expect(subscriber).toEqual({
            state: 'subscriber',
            activeSubscriptions: { RMP_CLOUD: false, RMP_EXPORT: true },
        });

        const freeFetch = vi.fn(async () => ({
            status: 200,
            json: async () => ({ subscriptions: [] }),
        })) as unknown as typeof fetch;
        expect(await fetchLoginStateAndSubscriptions('tok-2', freeFetch)).toEqual({
            state: 'free',
            activeSubscriptions: defaultActiveSubscriptions,
        });

        const expiredFetch = vi.fn(async () => ({
            status: 401,
            json: async () => ({}),
        })) as unknown as typeof fetch;
        expect(await fetchLoginStateAndSubscriptions('tok-3', expiredFetch)).toEqual({
            state: 'expired',
            activeSubscriptions: defaultActiveSubscriptions,
        });
    });

    it('reads and writes cached login state via rmgRuntime.storage', () => {
        expect(readCachedAccountState()).toEqual({
            state: 'logged-out',
            activeSubscriptions: defaultActiveSubscriptions,
            token: undefined,
        });

        writeCachedAccountState({
            state: 'subscriber',
            activeSubscriptions: { RMP_CLOUD: true, RMP_EXPORT: true },
            token: 'secret-token',
        });
        expect(runtimeMock.store.get(LOGIN_STATE_STORAGE_KEY)).not.toContain('secret-token');
        expect(readCachedAccountState()).toEqual({
            state: 'subscriber',
            activeSubscriptions: { RMP_CLOUD: true, RMP_EXPORT: true },
            token: undefined,
        });

        runtimeMock.store.set(LOGIN_STATE_STORAGE_KEY, '{bad-json');
        expect(readCachedAccountState().state).toBe('logged-out');
    });

    it('syncs on storage updates, ignores stale in-flight fetches, and refreshes on SUBSCRIPTION_REDEEMED', async () => {
        const states: AccountState[] = [];
        let resolveFirst!: (value: Response) => void;
        const fetcher = vi
            .fn()
            .mockImplementationOnce(
                () =>
                    new Promise<Response>(resolve => {
                        resolveFirst = resolve;
                    })
            )
            .mockImplementationOnce(async () => ({
                status: 200,
                json: async () => ({ subscriptions: [{ type: 'RMP_EXPORT', expires: '2027-01-01' }] }),
            })) as unknown as typeof fetch;

        localValues.set(ACCOUNT_STORAGE_KEY, JSON.stringify({ token: 'old-token' }));
        const unsubscribe = subscribeAccountChanges(next => states.push(next), {
            fetcher,
            storage: mockStorage,
        });

        // Account logs out before the first fetch finishes: the stale response must be ignored.
        localValues.delete(ACCOUNT_STORAGE_KEY);
        window.dispatchEvent(new StorageEvent('storage', { key: ACCOUNT_STORAGE_KEY }));
        expect(states).toEqual([
            {
                state: 'logged-out',
                activeSubscriptions: defaultActiveSubscriptions,
                token: undefined,
            },
        ]);

        resolveFirst({
            status: 200,
            json: async () => ({ subscriptions: [{ type: 'RMP_CLOUD', expires: '2027-01-01' }] }),
        } as Response);
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(states).toHaveLength(1);

        // Redemption message refreshes subscription state even when the stored token did not change.
        localValues.set(ACCOUNT_STORAGE_KEY, JSON.stringify({ token: 'active-token' }));
        runtimeMock.emit(SUBSCRIPTION_REDEEMED);
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(states.at(-1)).toEqual({
            state: 'subscriber',
            activeSubscriptions: { RMP_CLOUD: false, RMP_EXPORT: true },
            token: 'active-token',
        });

        unsubscribe();
    });
});
