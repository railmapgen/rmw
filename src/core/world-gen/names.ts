import { resolveLanguage, type SupportedLanguage } from '../../i18n/languages';
import type { Rng } from './prng';
import type { NameBucket, NamePool, RawNamePool } from './types';
import enUrl from './data/names-en.json?url';
import jaUrl from './data/names-ja.json?url';
import koUrl from './data/names-ko.json?url';
import zhHansUrl from './data/names-zh-Hans.json?url';
import zhHantUrl from './data/names-zh-Hant.json?url';

const NAME_POOL_URLS: Record<SupportedLanguage, string> = {
    'zh-Hans': zhHansUrl,
    'zh-Hant': zhHantUrl,
    en: enUrl,
    ja: jaUrl,
    ko: koUrl,
};

const cache = new Map<SupportedLanguage, Promise<NamePool>>();

const splitBucket = (raw: string): string[] =>
    raw
        .split('\n')
        .map(item => item.trim())
        .filter(Boolean);

function parseNamePool(raw: RawNamePool): NamePool {
    return {
        urban: splitBucket(raw.urban),
        mountain: splitBucket(raw.mountain),
        island: splitBucket(raw.island),
        fjord: splitBucket(raw.fjord),
        water: splitBucket(raw.water),
        park: splitBucket(raw.park),
        expressway: splitBucket(raw.expressway),
        arterial: splitBucket(raw.arterial),
        collector: splitBucket(raw.collector),
    };
}

async function fetchNamePoolJson(lang: SupportedLanguage): Promise<RawNamePool> {
    const url = NAME_POOL_URLS[lang];
    try {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status} loading ${url}`);
        return (await res.json()) as RawNamePool;
    } catch (error) {
        // Vitest runs without an HTTP server for Vite `?url` asset paths; fall back to direct JSON import there.
        if (import.meta.env.MODE === 'test') {
            switch (lang) {
                case 'zh-Hans':
                    return (await import('./data/names-zh-Hans.json')).default;
                case 'zh-Hant':
                    return (await import('./data/names-zh-Hant.json')).default;
                case 'ja':
                    return (await import('./data/names-ja.json')).default;
                case 'ko':
                    return (await import('./data/names-ko.json')).default;
                default:
                    return (await import('./data/names-en.json')).default;
            }
        }
        throw error;
    }
}

/** Lazy-loads the localized name pool JSON asset (content-hashed via Vite `?url`) for the current UI language. */
export function loadNamePool(language: string): Promise<NamePool> {
    const lang = resolveLanguage(language);
    const cached = cache.get(lang);
    if (cached) return cached;
    const promise = fetchNamePoolJson(lang)
        .then(parseNamePool)
        .catch(error => {
            cache.delete(lang);
            throw error;
        });
    cache.set(lang, promise);
    return promise;
}

interface NamePicker {
    pick: (bucket: NameBucket) => string;
}

/** Deterministically picks unused names matching a semantic bucket. */
export function createNamePicker(pool: NamePool, rng: Rng, existingNames?: ReadonlySet<string>): NamePicker {
    const used = new Set<string>();
    if (existingNames) {
        for (const name of existingNames) {
            const trimmed = name.trim();
            if (trimmed) used.add(trimmed);
        }
    }
    const pick = (bucket: NameBucket): string => {
        const list = pool[bucket];
        if (!list.length) return '';
        const start = rng.int(0, list.length - 1);
        for (let i = 0; i < list.length; i++) {
            const candidate = list[(start + i) % list.length];
            if (!used.has(candidate)) {
                used.add(candidate);
                return candidate;
            }
        }
        // Gracefully wrap when a small test pool is exhausted across many blocks.
        return list[start];
    };
    return { pick };
}
