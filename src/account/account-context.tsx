import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import {
    initialAccountState,
    readCachedAccountState,
    subscribeAccountChanges,
    writeCachedAccountState,
    type AccountState,
} from './account-sync';

const AccountContext = createContext<AccountState>(initialAccountState);

export function AccountProvider({ children, value }: { children: ReactNode; value?: AccountState }) {
    const [account, setAccount] = useState<AccountState>(() => value ?? readCachedAccountState());

    useEffect(() => {
        if (value) return;
        return subscribeAccountChanges(next => {
            setAccount(next);
            writeCachedAccountState(next);
        });
    }, [value]);

    return <AccountContext.Provider value={value ?? account}>{children}</AccountContext.Provider>;
}

export function useAccount(): AccountState {
    return useContext(AccountContext);
}
