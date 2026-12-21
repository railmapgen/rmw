/** Outer paint widths in world units, shared by the editor renderer, export, and snapping. */
export const DEFAULT_LINE_WIDTHS: Readonly<Record<string, number>> = {
    'road-path': 0.45,
    'road-local': 1,
    'road-collector': 1.5,
    'road-arterial': 2,
    'road-trunk': 2.3,
    'road-motorway': 2.6,
    'rail-metro': 1.2,
    'rail-national': 1.2,
};

/** Inner detail stroke widths in world units for cased roads and rails. */
export const DEFAULT_LINE_DETAIL_WIDTHS: Readonly<Record<string, number>> = {
    'road-path': 0.45,
    'road-local': 0.6,
    'road-collector': 0.9,
    'road-arterial': 1.2,
    'road-trunk': 1.4,
    'road-motorway': 1.6,
    'rail-metro': 0.55,
    'rail-national': 0.55,
};

export const BUILDING_STROKE_WIDTH = 0.25;
