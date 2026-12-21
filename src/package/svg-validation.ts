import { DOMParser } from '@xmldom/xmldom';
import { AREA_KINDS, LABEL_KINDS, LINE_KINDS, type Tile } from '../core/model';

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
const allowedElements = new Set(['g', 'path', 'text', 'tspan']);
const classes = new Set<string>([
    ...AREA_KINDS,
    ...LINE_KINDS,
    'building',
    'road-area',
    'road',
    'rail',
    'casing',
    'detail',
    'labels',
    ...LABEL_KINDS.map(kind => `label-${kind}`),
]);
const numberPattern = '[+-]?(?:(?:\\d+\\.?\\d*)|(?:\\.\\d+))(?:[eE][+-]?\\d+)?';
const numberToken = new RegExp(numberPattern, 'g');
const numberList = new RegExp(`^\\s*${numberPattern}(?:[\\s,]+${numberPattern})*\\s*$`);
const pathData = /^\s*[Mm][MmLlHhVvCcSsQqTtAaZz0-9eE+.,\s-]*$/;
const transforms = new RegExp(
    `(?:matrix|translate|scale|rotate|skewX|skewY)\\(\\s*${numberPattern}(?:[\\s,]+${numberPattern})*\\s*\\)`,
    'g'
);

const allNumbersFinite = (value: string) =>
    (value.match(numberToken) ?? []).every(token => Number.isFinite(Number(token)));

function validatePathData(value: string) {
    if (!pathData.test(value) || !allNumbersFinite(value)) throw new Error('Invalid SVG path data');
}

/** Strict rmp-svg-tile-v2 profile validation before any imported SVG reaches a live document. */
export function validateSvg(svg: string, tile: Tile): void {
    if (!svg || svg.charCodeAt(0) === 0xfeff || /<!DOCTYPE|<!ENTITY|<\?/i.test(svg))
        throw new Error('SVG declarations are prohibited');
    const problems: string[] = [];
    const parsed = new DOMParser({
        errorHandler: {
            warning: message => problems.push(message),
            error: message => problems.push(message),
            fatalError: message => problems.push(message),
        },
    }).parseFromString(svg, 'image/svg+xml');
    if (problems.length || !parsed.documentElement) throw new Error('Invalid SVG XML');
    const root = parsed.documentElement;
    if (
        root.tagName !== 'svg' ||
        root.namespaceURI !== SVG_NAMESPACE ||
        root.getAttribute('viewBox') !== '0 0 256 256' ||
        root.getAttribute('data-z') !== '13' ||
        root.getAttribute('data-x') !== String(tile.x) ||
        root.getAttribute('data-y') !== String(tile.y)
    )
        throw new Error('Invalid SVG tile coordinates or viewBox');
    const visit = (element: typeof root, isRoot = false) => {
        if (!isRoot && (!allowedElements.has(element.tagName) || element.namespaceURI !== SVG_NAMESPACE))
            throw new Error(`SVG element ${element.tagName} is prohibited`);
        for (let i = 0; i < element.attributes.length; i++) {
            const attr = element.attributes.item(i)!;
            const name = attr.name,
                value = attr.value;
            if (isRoot && ['xmlns', 'viewBox', 'data-z', 'data-x', 'data-y'].includes(name)) continue;
            if (name === 'class') {
                const tokens = value.trim().split(/\s+/);
                if (!value.trim() || tokens.some(token => !classes.has(token)))
                    throw new Error('Unknown SVG semantic class');
            } else if (name === 'd' && element.tagName === 'path') {
                validatePathData(value);
            } else if (
                ['x', 'y', 'dx', 'dy', 'rotate'].includes(name) &&
                (element.tagName === 'text' || element.tagName === 'tspan')
            ) {
                const positioned = name === 'dx' || name === 'dy' ? value.replace(/em(?=\s|,|$)/g, '') : value;
                if (!numberList.test(positioned) || !allNumbersFinite(positioned))
                    throw new Error('Invalid SVG text positioning');
            } else if (name === 'transform') {
                const remaining = value.replace(transforms, '').replace(/[\s,]+/g, '');
                if (!value.trim() || remaining || !allNumbersFinite(value)) throw new Error('Invalid SVG transform');
            } else if (
                name === 'xml:space' &&
                (element.tagName === 'text' || element.tagName === 'tspan') &&
                ['default', 'preserve'].includes(value)
            ) {
                // XML whitespace is presentation-neutral and does not override semantic styles.
            } else throw new Error(`SVG attribute ${name} is prohibited`);
        }
        for (let child = element.firstChild; child; child = child.nextSibling) {
            if (child.nodeType === 1) visit(child as typeof root);
            else if (child.nodeType === 3 || child.nodeType === 4) {
                if (!['text', 'tspan'].includes(element.tagName) && child.nodeValue?.trim())
                    throw new Error('Unexpected text in SVG');
            } else if (child.nodeType !== 8) throw new Error('Unexpected SVG XML node');
        }
    };
    visit(root, true);
    for (let child = parsed.firstChild; child; child = child.nextSibling) {
        if (child !== root && child.nodeType !== 8 && !(child.nodeType === 3 && !child.nodeValue?.trim()))
            throw new Error('Unexpected node outside SVG root');
    }
}
