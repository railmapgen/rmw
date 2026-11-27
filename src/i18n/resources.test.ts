import { describe, expect, it } from 'vitest';
import { CATEGORIES, LABEL_KINDS } from '../core/model';
import { categoryName, CATEGORY_NAMES } from './category-names';
import { LANGUAGE_NAMES, resolveLanguage, SUPPORTED_LANGUAGES } from './languages';
import en from './translations/en.json';
import zhHans from './translations/zh-Hans.json';
import zhHant from './translations/zh-Hant.json';
import ja from './translations/ja.json';
import ko from './translations/ko.json';

const resources = { en, 'zh-Hans': zhHans, 'zh-Hant': zhHant, ja, ko };
function leafKeys(value: object, prefix = ''): string[] {
    return Object.entries(value)
        .flatMap(([key, entry]) => {
            const path = prefix ? `${prefix}.${key}` : key;
            return typeof entry === 'string' ? [path] : leafKeys(entry, path);
        })
        .sort();
}

describe('five-language resources', () => {
    it.each(SUPPORTED_LANGUAGES)('%s includes every nonempty UI translation and language self-name', language => {
        expect(leafKeys(resources[language])).toEqual(leafKeys(en));
        expect(resources[language].languages).toEqual(LANGUAGE_NAMES);
        const visit = (value: object) =>
            Object.values(value).forEach(entry => {
                if (typeof entry === 'string') expect(entry.trim().length).toBeGreaterThan(0);
                else visit(entry);
            });
        visit(resources[language]);
    });
    it.each(SUPPORTED_LANGUAGES)('%s translates all semantic categories and every label kind', language => {
        expect(Object.keys(CATEGORY_NAMES[language]).sort()).toEqual(Object.keys(CATEGORY_NAMES.en).sort());
        for (const kind of [...CATEGORIES, ...LABEL_KINDS.map(kind => `label-${kind}`)]) {
            expect(categoryName(kind, language)).not.toBe(kind.replace(/^label-/, ''));
            expect(categoryName(kind, language).trim().length).toBeGreaterThan(0);
        }
    });
    it('resolves runtime/browser locale aliases and retains an English fallback', () => {
        expect(resolveLanguage('zh-TW')).toBe('zh-Hant');
        expect(resolveLanguage('zh-HK')).toBe('zh-Hant');
        expect(resolveLanguage('zh_Hant_MO')).toBe('zh-Hant');
        expect(resolveLanguage('zh-CN')).toBe('zh-Hans');
        expect(resolveLanguage('ja-JP')).toBe('ja');
        expect(resolveLanguage('ko-KR')).toBe('ko');
        expect(categoryName('road-arterial', 'fr')).toBe('Arterial roads');
        expect(categoryName('label-transport-platform', 'ja-JP')).toBe('ホーム');
        expect(categoryName('label-transport-platform', 'zh-TW')).toBe('月台');
        expect(categoryName('future-kind', 'ko')).toBe('future-kind');
    });
});
