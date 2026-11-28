const server = 'https://railmapgen.org';

export const subscription_endpoint = `${server}/v1/subscription`;

export const checkIsTauri = (): boolean => {
    try {
        return typeof window !== 'undefined' && '__TAURI__' in window.parent;
    } catch {
        return false;
    }
};
