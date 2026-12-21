import { resolveLanguage, SUPPORTED_LANGUAGES, type SupportedLanguage } from './languages';

// Columns follow SUPPORTED_LANGUAGES: English, Simplified Chinese, Traditional Chinese, Japanese, Korean.
const names: Record<string, readonly [string, string, string, string, string]> = {
    road: ['Roads', '道路', '道路', '道路', '도로'],
    rail: ['Railways', '铁路', '鐵路', '鉄道', '철도'],
    river: ['Rivers', '河流', '河流', '河川', '하천'],
    terrain: ['Terrain', '地形', '地形', '地形', '지형'],
    text: ['Labels', '文字', '文字', '文字', '문자'],
    landuse: ['Land use', '用地', '用地', '土地利用', '토지 이용'],
    overlay: ['Lines and labels', '线条与文字', '線條與文字', '線と文字', '선과 문자'],
    'landuse-residential': ['Residential', '居住用地', '住宅用地', '住宅用地', '주거용지'],
    'landuse-commercial': ['Commercial', '商业用地', '商業用地', '商業用地', '상업용지'],
    'landuse-industrial': ['Industrial', '工业用地', '工業用地', '工業用地', '공업용지'],
    'landuse-education': ['Education', '教育用地', '教育用地', '教育施設用地', '교육용지'],
    'landuse-healthcare': ['Healthcare', '医疗用地', '醫療用地', '医療施設用地', '의료용지'],
    'area-farmland': ['Farmland', '农田', '農田', '農地', '농지'],
    'area-forest': ['Forest', '森林', '森林', '森林', '산림'],
    'area-grass': ['Grass', '草地', '草地', '草地', '초지'],
    'area-park': ['Park', '公园', '公園', '公園', '공원'],
    'area-cemetery': ['Cemetery', '墓地', '墓地', '墓地', '묘지'],
    'area-water': ['Water', '水域', '水域', '水域', '수역'],
    building: ['Buildings', '建筑', '建築', '建物', '건물'],
    'road-area': ['Plazas / road areas', '广场 / 面状道路', '廣場 / 面狀道路', '広場・道路面', '광장 / 도로 영역'],
    'road-path': ['Paths', '步行小路', '步行小徑', '歩道', '보행로'],
    'road-local': ['Local roads', '普通道路', '一般道路', '一般道路', '일반도로'],
    'road-collector': ['Collector roads', '次干路', '次幹道', '補助幹線道路', '보조간선도로'],
    'road-arterial': ['Arterial roads', '主干路', '主幹道', '幹線道路', '간선도로'],
    'road-trunk': ['Trunk', '快速路', '快速路', '主要幹線道路', '고속화도로'],
    'road-motorway': ['Motorway', '高速', '高速', '高速道路', '고속도로'],
    'rail-metro': ['Metro', '城市轨道', '都市軌道', '都市鉄道', '도시철도'],
    'rail-national': ['National rail', '国铁', '國鐵', '一般鉄道', '일반철도'],
    labels: ['Labels', '文字标注', '文字標註', 'ラベル', '라벨'],
    'place-major': ['Major places', '主要地名', '主要地名', '主要地名', '주요 지명'],
    'place-medium': ['Medium places', '中等地名', '中等地名', '中規模の地名', '중규모 지명'],
    'place-minor': ['Local places', '小型地名', '小型地名', '小規模の地名', '소규모 지명'],
    'area-residential': ['Residential areas', '居住区', '住宅區', '住宅地域', '주거지역'],
    'area-commercial': ['Commercial areas', '商业区', '商業區', '商業地域', '상업지역'],
    'area-industrial': ['Industrial areas', '工业区', '工業區', '工業地域', '공업지역'],
    'area-education': ['Education areas', '教育区域', '教育區域', '教育施設エリア', '교육시설 구역'],
    'area-healthcare': ['Healthcare areas', '医疗区域', '醫療區域', '医療施設エリア', '의료시설 구역'],
    'transport-airport': ['Airports', '机场', '機場', '空港', '공항'],
    'transport-rail': ['Railway stations', '铁路车站', '鐵路車站', '鉄道駅', '철도역'],
    'transport-metro': ['Metro stations', '城市轨道车站', '都市軌道車站', '都市鉄道駅', '도시철도역'],
    'transport-platform': ['Platforms', '站台', '月台', 'ホーム', '승강장'],
    'transport-entrance': ['Entrances', '出入口', '出入口', '出入口', '출입구'],
};

export const CATEGORY_NAMES = Object.fromEntries(
    SUPPORTED_LANGUAGES.map((language, index) => [
        language,
        Object.fromEntries(Object.entries(names).map(([kind, translations]) => [kind, translations[index]])),
    ])
) as Record<SupportedLanguage, Record<string, string>>;

export const categoryName = (kind: string, language: string): string => {
    const key = kind.replace(/^label-/, '');
    return CATEGORY_NAMES[resolveLanguage(language)][key] ?? CATEGORY_NAMES.en[key] ?? key;
};
