import './index.css';
import { createRoot } from 'react-dom/client';
import { StrictMode } from 'react';
import { I18nextProvider } from 'react-i18next';
import { RMErrorBoundary, RMMantineProvider } from '@railmapgen/mantine-components';
import rmgRuntime from '@railmapgen/rmg-runtime';
import i18n from './i18n';
import { AccountProvider } from './account/account-context';
import App from './components/app-root';
import BridgeExportPage from './bridge/export-page';
const bridgeId = new URLSearchParams(window.location.search).get('bridge');
const root = createRoot(document.getElementById('root')!);
const render = () =>
    root.render(
        <StrictMode>
            <I18nextProvider i18n={i18n}>
                <RMMantineProvider>
                    <RMErrorBoundary>
                        {bridgeId ? (
                            <BridgeExportPage transferId={bridgeId} />
                        ) : (
                            <AccountProvider>
                                <App />
                            </AccountProvider>
                        )}
                    </RMErrorBoundary>
                </RMMantineProvider>
            </I18nextProvider>
        </StrictMode>
    );
rmgRuntime
    .ready()
    .then(() => {
        render();
        rmgRuntime.injectUITools();
    })
    .catch(error => {
        console.error('Runtime initialization:', error);
        render();
    });
