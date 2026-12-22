import { resolveLanguage, type SupportedLanguage } from '../../i18n/languages';
import type { Rng } from './prng';
import type { NameBucket, NamePool, RawNamePool } from './types';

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

/** Lazy-loads the localized name pool chunk for the current UI language. */
export function loadNamePool(language: string): Promise<NamePool> {
    const lang = resolveLanguage(language);
    const cached = cache.get(lang);
    if (cached) return cached;
    const promise = (async () => {
        let mod: { RAW_NAME_POOL: RawNamePool };
        switch (lang) {
            case 'zh-Hans':
                mod = await import('./data/names-zh-Hans');
                break;
            case 'zh-Hant':
                mod = await import('./data/names-zh-Hant');
                break;
            case 'ja':
                mod = await import('./data/names-ja');
                break;
            case 'ko':
                mod = await import('./data/names-ko');
                break;
            default:
                mod = await import('./data/names-en');
                break;
        }
        return parseNamePool(mod.RAW_NAME_POOL);
    })().catch(error => {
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
