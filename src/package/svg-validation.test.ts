import { describe, expect, it } from 'vitest';
import { validateSvg } from './svg-validation';

const tile = { x: 6860, y: 3347 };
const svg = (contents = '') =>
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" data-z="13" data-x="6860" data-y="3347">${contents}</svg>`;
describe('semantic SVG v2 validation', () => {
    it('accepts self-contained semantic paths, extensible v2 classes, and Chinese multiline labels', () => {
        expect(() =>
            validateSvg(
                svg(
                    '<g transform="translate(-256 0)"><path class="area-water" d="M0 0 L10 0 L10 10 Z"/><path class="road road-motorway casing" d="M0 5 L20 5"/></g><text class="labels label-area-water" x="20" y="30"><tspan x="20" dy="-0.6em">示例</tspan><tspan x="20" dy="1.2em">湖泊</tspan></text>'
                ),
                tile
            )
        ).not.toThrow();
    });
    it.each([
        '<script>alert(1)</script>',
        '<path class="area-water" d="M0 0" onclick="alert(1)"/>',
        '<path class="area-water" d="M0 0" style="fill:red"/>',
        '<path class="area-water" d="M0 0" fill="red"/>',
        '<image href="https://example.com/a.png"/>',
        '<foreignObject/>',
        '<defs><path id="a"/></defs>',
        '<use href="#a"/>',
        '<style>path{fill:red}</style>',
        '<g transform="translate(Infinity 0)"/>',
        '<text class="labels label-place-major" x="expression(1)" y="1">X</text>',
        '<path class="" d="M0 0"/>',
        '<path class="BadClass" d="M0 0"/>',
        '<path class="road_invalid" d="M0 0"/>',
        '<path class="area-water" d="L0 0"/>',
        '<path class="area-water" d="M1e999 0"/>',
        '<g xmlns="https://example.com"/>',
    ])('rejects unsafe or unsupported payload %s', contents =>
        expect(() => validateSvg(svg(contents), tile)).toThrow()
    );
    it('rejects XML entities, mismatched coordinates, malformed XML, and BOM', () => {
        expect(() =>
            validateSvg('<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]>' + svg('&x;'), tile)
        ).toThrow();
        expect(() => validateSvg(svg(), { x: 6861, y: 3347 })).toThrow(/coordinates/);
        expect(() => validateSvg(svg('<path>'), tile)).toThrow();
        expect(() => validateSvg('\ufeff' + svg(), tile)).toThrow();
    });
});
