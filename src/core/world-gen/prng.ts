const SEED_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

/** cyrb128 128-bit string hash for deterministic PRNG seeding. */
export function hashString(input: string): [number, number, number, number] {
    let h1 = 1779033703,
        h2 = 3144134277,
        h3 = 1013904242,
        h4 = 2773480762;
    for (let i = 0; i < input.length; i++) {
        const k = input.charCodeAt(i);
        h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
        h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
        h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
        h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
    }
    h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
    h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
    h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
    h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
    h1 ^= h2 ^ h3 ^ h4;
    h2 ^= h1;
    h3 ^= h1;
    h4 ^= h1;
    return [h1 >>> 0, h2 >>> 0, h3 >>> 0, h4 >>> 0];
}

export interface Rng {
    next: () => number;
    range: (min: number, max: number) => number;
    int: (min: number, max: number) => number;
    pick: <T>(items: readonly T[]) => T;
    chance: (probability: number) => boolean;
    fork: (salt: string | number) => Rng;
}

/** Deterministic sfc32 PRNG derived from a string or number seed. */
export function createRng(seed: string | number): Rng {
    const seedText = String(seed);
    let [a, b, c, d] = hashString(seedText);
    const next = () => {
        a |= 0;
        b |= 0;
        c |= 0;
        d |= 0;
        const t = (((a + b) | 0) + d) | 0;
        d = (d + 1) | 0;
        a = b ^ (b >>> 9);
        b = (c + (c << 3)) | 0;
        c = (c << 21) | (c >>> 11);
        c = (c + t) | 0;
        return (t >>> 0) / 4294967296;
    };
    // Warm up the state so closely related seeds diverge immediately.
    for (let i = 0; i < 12; i++) next();
    return {
        next,
        range: (min, max) => min + (max - min) * next(),
        int: (min, max) => min + Math.floor(next() * (max - min + 1)),
        pick: items => items[Math.floor(next() * items.length)],
        chance: probability => next() < probability,
        fork: salt => createRng(`${seedText}:${String(salt)}`),
    };
}

/** Generates a readable 8-character alphanumeric seed without ambiguous glyphs. */
export function randomSeedString(): string {
    const bytes = new Uint8Array(8);
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
        crypto.getRandomValues(bytes);
    } else {
        for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    }
    let out = '';
    for (let i = 0; i < bytes.length; i++) out += SEED_ALPHABET[bytes[i] % SEED_ALPHABET.length];
    return out;
}

const F2 = 0.5 * (Math.sqrt(3) - 1);
const G2 = (3 - Math.sqrt(3)) / 6;

const GRADIENTS: readonly [number, number][] = [
    [1, 1],
    [-1, 1],
    [1, -1],
    [-1, -1],
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
];

export interface Noise2D {
    noise: (x: number, y: number) => number;
    fbm: (x: number, y: number, octaves?: number, lacunarity?: number, gain?: number) => number;
    ridgedFbm: (x: number, y: number, octaves?: number, lacunarity?: number, gain?: number) => number;
    warpedFbm: (x: number, y: number, warpAmp: number, warpFreq: number, octaves?: number) => number;
}

/** Deterministic 2D simplex-style gradient noise with fractal helpers. */
export function createNoise2D(seed: string | number): Noise2D {
    const rng = createRng(seed);
    const perm = new Uint8Array(512);
    const p = new Uint8Array(256);
    for (let i = 0; i < 256; i++) p[i] = i;
    for (let i = 255; i > 0; i--) {
        const j = rng.int(0, i);
        const tmp = p[i];
        p[i] = p[j];
        p[j] = tmp;
    }
    for (let i = 0; i < 512; i++) perm[i] = p[i & 255];

    const dotGrad = (ix: number, iy: number, dx: number, dy: number) => {
        const gi = perm[(ix & 255) + perm[iy & 255]] & 7;
        const g = GRADIENTS[gi];
        return g[0] * dx + g[1] * dy;
    };

    const noise = (xin: number, yin: number): number => {
        const s = (xin + yin) * F2;
        const i = Math.floor(xin + s);
        const j = Math.floor(yin + s);
        const t = (i + j) * G2;
        const x0 = xin - (i - t);
        const y0 = yin - (j - t);
        const i1 = x0 > y0 ? 1 : 0;
        const j1 = x0 > y0 ? 0 : 1;
        const x1 = x0 - i1 + G2;
        const y1 = y0 - j1 + G2;
        const x2 = x0 - 1 + 2 * G2;
        const y2 = y0 - 1 + 2 * G2;

        let n0 = 0,
            n1 = 0,
            n2 = 0;
        let t0 = 0.5 - x0 * x0 - y0 * y0;
        if (t0 > 0) {
            t0 *= t0;
            n0 = t0 * t0 * dotGrad(i, j, x0, y0);
        }
        let t1 = 0.5 - x1 * x1 - y1 * y1;
        if (t1 > 0) {
            t1 *= t1;
            n1 = t1 * t1 * dotGrad(i + i1, j + j1, x1, y1);
        }
        let t2 = 0.5 - x2 * x2 - y2 * y2;
        if (t2 > 0) {
            t2 *= t2;
            n2 = t2 * t2 * dotGrad(i + 1, j + 1, x2, y2);
        }
        // Scaled into roughly [-1, 1]
        return Math.max(-1, Math.min(1, 70 * (n0 + n1 + n2)));
    };

    const fbm = (x: number, y: number, octaves = 4, lacunarity = 2.02, gain = 0.5): number => {
        let sum = 0;
        let amp = 1;
        let freq = 1;
        let norm = 0;
        for (let i = 0; i < octaves; i++) {
            sum += amp * noise(x * freq, y * freq);
            norm += amp;
            amp *= gain;
            freq *= lacunarity;
        }
        return norm > 0 ? sum / norm : 0;
    };

    const ridgedFbm = (x: number, y: number, octaves = 4, lacunarity = 2.05, gain = 0.5): number => {
        let sum = 0;
        let amp = 1;
        let freq = 1;
        let norm = 0;
        for (let i = 0; i < octaves; i++) {
            const n = 1 - Math.abs(noise(x * freq, y * freq));
            sum += amp * n * n;
            norm += amp;
            amp *= gain;
            freq *= lacunarity;
        }
        return norm > 0 ? sum / norm : 0;
    };

    const warpedFbm = (x: number, y: number, warpAmp: number, warpFreq: number, octaves = 4): number => {
        const wx = fbm(x * warpFreq + 17.3, y * warpFreq + 41.7, 2);
        const wy = fbm(x * warpFreq + 91.1, y * warpFreq + 13.9, 2);
        return fbm(x + wx * warpAmp, y + wy * warpAmp, octaves);
    };

    return { noise, fbm, ridgedFbm, warpedFbm };
}
