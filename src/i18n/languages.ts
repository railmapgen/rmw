export const SUPPORTED_LANGUAGES = ['en', 'zh-Hans', 'zh-Hant', 'ja', 'ko'] as const;
export type SupportedLanguage = (typeof SUPPORTED_LANGUAGES)[number];
export const LANGUAGE_NAMES: Record<SupportedLanguage, string> = {
    en: 'English',
    'zh-Hans': '简体中文',
    'zh-Hant': '繁體中文',
    ja: '日本語',
    ko: '한국어',
};

export function resolveLanguage(language: string): SupportedLanguage {
    const locale = language.toLowerCase().replaceAll('_', '-');
    if (locale.startsWith('zh')) {
        return /(?:^|-)(?:hant|tw|hk|mo)(?:-|$)/.test(locale) ? 'zh-Hant' : 'zh-Hans';
    }
    if (locale === 'ja' || locale.startsWith('ja-')) return 'ja';
    if (locale === 'ko' || locale.startsWith('ko-')) return 'ko';
    return 'en';
}
