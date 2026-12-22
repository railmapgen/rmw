import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { NameBucket, RawNamePool } from '../src/core/world-gen/types';

type PoolLanguage = 'zh-Hans' | 'zh-Hant' | 'en' | 'ja' | 'ko';

const BUCKET_COUNTS: Record<NameBucket, number> = {
    urban: 1500,
    mountain: 1000,
    island: 800,
    fjord: 600,
    water: 600,
    park: 500,
    expressway: 800,
    arterial: 2000,
    collector: 2200,
};

const TOTAL_PER_LANGUAGE = 10000;
const ROAD_BUCKETS: readonly NameBucket[] = ['expressway', 'arterial', 'collector'];

const FORBIDDEN_ROUTE_CODE =
    /\d|\b(?:G|S|X|Y|I-|US-|SR-|CR-|SH-|M-|A-|B-|Route|Hwy)\b|国道|國道|省道|県道|縣道|都道|府道|국도|지방도/i;

// Hand-crafted seed names preserved verbatim at the start of every bucket.
const SEEDS: Record<PoolLanguage, Record<NameBucket, string[]>> = {
    'zh-Hans': {
        urban: [
            '清河镇', '安平坊', '明华城区', '新丰街区', '望远镇',
            '景阳片区', '永宁社区', '长乐镇', '文昌新区', '祥和里',
            '春晖苑', '锦绣城', '南浦镇', '北辰区', '东升新村',
        ],
        mountain: [
            '青云岭', '苍松谷', '望岳坪', '栖霞峰', '石门坳',
            '云雾山庄', '松风坡', '丹霞谷', '飞瀑岭', '翠微山腰',
        ],
        island: [
            '白鹭岛', '珊瑚湾', '望海岬', '翡翠屿', '长潮澳',
            '鸥鸣半岛', '星砂礁', '晴岚港',
        ],
        fjord: [
            '寒松峡湾', '深蓝湾头', '冰镜海峡', '北风岬湾', '玄石峡口', '霜岸聚落',
        ],
        water: ['镜湖', '清溪', '青澜江', '白水河', '碧波湾', '云影潭'],
        park: ['松涛公园', '翠湖湿地', '春水林苑', '桂芳园', '芳草绿洲'],
        expressway: [
            '滨海高速', '环山高速', '通江快速路', '云岚高速',
            '迎晖快速路', '沧澜高速', '晴川快速路', '长虹高速',
        ],
        arterial: [
            '中山大道', '青云大道', '望海大道', '长风大街', '景明大道',
            '锦绣北路', '锦绣南路', '清河东路', '清河西路', '松风大道',
            '翠湖大道', '文昌大道', '春晖大道', '白鹭大道', '新丰大街',
            '南浦大道', '北辰大道', '云影大道', '丹霞北路', '碧波大道',
        ],
        collector: [
            '桂花路', '柳荫街', '杏坛巷', '竹林路', '荷塘街', '梅园路',
            '枫叶街', '石桥路', '青石巷', '桃源街', '梧桐路', '海棠街',
            '蔷薇路', '兰亭街', '晨曦路', '夕照街', '细雨巷', '清泉路',
            '林荫街', '芳菲路', '渔火街', '帆影路',
        ],
    },
    'zh-Hant': {
        urban: [
            '清河鎮', '安平坊', '明華城區', '新豐街區', '望遠鎮',
            '景陽片區', '永寧社區', '長樂鎮', '文昌新區', '祥和里',
            '春暉苑', '錦繡城', '南浦鎮', '北辰區', '東升新村',
        ],
        mountain: [
            '青雲嶺', '蒼松谷', '望嶽坪', '棲霞峰', '石門坳',
            '雲霧山莊', '松風坡', '丹霞谷', '飛瀑嶺', '翠微山腰',
        ],
        island: [
            '白鷺島', '珊瑚灣', '望海岬', '翡翠嶼', '長潮澳',
            '鷗鳴半島', '星砂礁', '晴嵐港',
        ],
        fjord: [
            '寒松峽灣', '深藍灣頭', '冰鏡海峽', '北風岬灣', '玄石峽口', '霜岸聚落',
        ],
        water: ['鏡湖', '清溪', '青瀾江', '白水河', '碧波灣', '雲影潭'],
        park: ['松濤公園', '翠湖濕地', '春水林苑', '桂芳園', '芳草綠洲'],
        expressway: [
            '濱海快速道路', '環山快速道路', '通江快速道路', '雲嵐快速道路',
            '迎暉高架道', '滄瀾快速道路', '晴川快速道路', '長虹高架道',
        ],
        arterial: [
            '中山大道', '青雲大道', '望海大道', '長風大街', '景明大道',
            '錦繡北路', '錦繡南路', '清河東路', '清河西路', '松風大道',
            '翠湖大道', '文昌大道', '春暉大道', '白鷺大道', '新豐大街',
            '南浦大道', '北辰大道', '雲影大道', '丹霞北路', '碧波大道',
        ],
        collector: [
            '桂花路', '柳蔭街', '杏壇巷', '竹林路', '荷塘街', '梅園路',
            '楓葉街', '石橋路', '青石巷', '桃源街', '梧桐路', '海棠街',
            '薔薇路', '蘭亭街', '晨曦路', '夕照街', '細雨巷', '清泉路',
            '林蔭街', '芳菲路', '漁火街', '帆影路',
        ],
    },
    en: {
        urban: [
            'Riverbend', 'Fairfield', 'Alderwood', 'Meadowbrook', 'Oakridge',
            'Sunvale', 'Brookhaven', 'Elmhurst', 'Greenfield', 'Clearview',
            'Brighton', 'Mapleton', 'Westminster', 'Eastgate', 'Northbridge',
        ],
        mountain: [
            'Silvercrest', 'Pine Hollow', 'Granite Peak', 'Misty Ridge', 'Cedar Pass',
            'Highland Vale', 'Stonegate', 'Eagle Saddle', 'Timberline', 'Cloudpeak',
        ],
        island: [
            'Heron Isle', 'Coral Cove', 'Lighthouse Point', 'Emerald Cay',
            'Seagull Bay', 'Tidewater Spit', 'Amber Reef', 'Harbor Haven',
        ],
        fjord: [
            'Frostfjord', 'Deepwater Sound', 'Glacier Reach', 'Northwind Inlet',
            'Slate Narrows', 'Whitecliff Bay',
        ],
        water: [
            'Mirror Lake', 'Clearwater Creek', 'Azure River', 'Silverbrook',
            'Bluebell Bay', 'Whispering Tarn',
        ],
        park: ['Pinewood Park', 'Emerald Marsh', 'Willow Grove', 'Botanical Gardens', 'Meadow Reserve'],
        expressway: [
            'Oceanview Expressway', 'Highland Parkway', 'Riverfront Expressway', 'Cloudcrest Parkway',
            'Suncoast Expressway', 'Harborlink Parkway', 'Valleyway Expressway', 'Rainbow Parkway',
        ],
        arterial: [
            'Grand Boulevard', 'Silverleaf Avenue', 'Seaside Boulevard', 'Northwind Parkway',
            'Brighton Avenue', 'Maple North Road', 'Maple South Road', 'Riverbend East Road',
            'Riverbend West Road', 'Pinecrest Avenue', 'Emerald Boulevard', 'Civic Center Avenue',
            'Sunrise Boulevard', 'Heron Way', 'Oakridge Avenue', 'Southgate Boulevard',
            'Northstar Avenue', 'Cloudpeak Road', 'Granite Avenue', 'Bayside Boulevard',
        ],
        collector: [
            'Cedarwood Lane', 'Willow Street', 'Orchard Walk', 'Bamboo Lane', 'Lotus Street',
            'Plum Blossom Road', 'Amberleaf Street', 'Stonebridge Lane', 'Cobble Alley',
            'Peach Garden Street', 'Sycamore Road', 'Rosewood Street', 'Hawthorn Lane',
            'Iris Court', 'Dawnlight Road', 'Sunset Terrace', 'Misty Lane', 'Springwater Road',
            'Shady Brook Street', 'Cloverfield Lane', 'Lantern Harbor Street', 'Sailview Road',
        ],
    },
    ja: {
        urban: [
            '清川町', '安平地区', '明華中央', '新豊街', '望月台',
            '景陽台', '永寧町', '長楽町', '文昌新都', '祥和の里',
            '春陽園', '錦ヶ丘', '南浦町', '北辰区', '東昇町',
        ],
        mountain: [
            '青雲嶺', '蒼松谷', '望岳平', '霞ヶ峰', '石門峠',
            '雲霧郷', '松風坂', '紅葉谷', '白滝尾根', '翠微の里',
        ],
        island: [
            '白鷺島', '珊瑚湾', '潮見岬', '翡翠島', '長潮浦',
            '鴎ヶ浜', '星砂礁', '晴嵐港',
        ],
        fjord: ['寒松入江', '藍湾奥', '氷鏡海峡', '北風岬', '玄石瀬戸', '霜岸集落'],
        water: ['鏡湖', '清瀬川', '青嵐川', '白水川', '碧波湾', '雲影池'],
        park: ['松涛公園', '翠湖湿地', '春水林苑', '桂芳庭園', '若草緑地'],
        expressway: [
            '臨海自動車道', '山麓自動車道', '清川高速道', '雲嵐自動車道',
            '朝日バイパス', '滄瀾自動車道', '晴川バイパス', '長虹高速道',
        ],
        arterial: [
            '中央大通り', '青雲大通り', '潮見大通り', '長風大通り', '景明大通り',
            '錦北通り', '錦南通り', '清川東通り', '清川西通り', '松風街道',
            '翠湖大通り', '文昌街道', '春陽大通り', '白鷺街道', '新豊大通り',
            '南浦街道', '北辰大通り', '雲影通り', '紅葉街道', '碧波大通り',
        ],
        collector: [
            '金木犀通り', '柳並木通り', '桜小路', '竹林通り', '蓮池筋',
            '梅園通り', '楓通り', '石橋通り', '青石横丁', '桃源通り',
            '梧桐並木', '海棠通り', '薔薇通り', '蘭亭小路', '朝凪通り',
            '夕凪通り', '霧雨小路', '清水通り', '木漏れ日通り', '若葉通り',
            '漁火通り', '帆影通り',
        ],
    },
    ko: {
        urban: [
            '청하읍', '안평동', '명화지구', '신풍마을', '망원동',
            '경양지구', '영녕동', '장락읍', '문창신도시', '상화마을',
            '춘휘원', '금수동', '남포읍', '북진구', '동승마을',
        ],
        mountain: [
            '청운령', '창송골', '망악평', '노을봉', '석문재',
            '운무마을', '솔바람고개', '단풍골', '비폭령', '취미산자락',
        ],
        island: [
            '백로도', '산호만', '바다곶', '비취섬', '긴물포',
            '갈매기반도', '별모래여', '청람항',
        ],
        fjord: ['한송협만', '짙푸른만', '얼음해협', '북풍곶', '현석목', '서리해안마을'],
        water: ['거울호수', '맑은내', '청람강', '백수천', '푸른물결만', '구름못'],
        park: ['솔숲공원', '비취습지', '봄물숲공원', '계향원', '푸른들쉼터'],
        expressway: [
            '해안고속도로', '산악순환고속도로', '청하강변고속도로', '운람고속도로',
            '해맞이고속도로', '창란고속도로', '맑은내도시고속', '무지개고속도로',
        ],
        arterial: [
            '중앙대로', '청운대로', '바다대로', '장풍대로', '경명대로',
            '금수북로', '금수남로', '청하동로', '청하서로', '솔바람대로',
            '비취대로', '문창대로', '춘휘대로', '백로대로', '신풍대로',
            '남포대로', '북진대로', '구름대로', '단풍북로', '푸른물결대로',
        ],
        collector: [
            '계수나무길', '버드나무길', '살구꽃길', '대나무숲길', '연꽃길',
            '매화원로', '단풍잎길', '돌다리길', '청석골목', '복숭아밭길',
            '오동나무길', '해당화길', '장미길', '난정길', '새벽길',
            '노을길', '이슬비골목', '샘물길', '그늘숲길', '풀꽃길',
            '등대불길', '돛단배길',
        ],
    },
};

interface LexicalParts {
    prefixes: string[];
    stems: Record<NameBucket, string[]>;
    suffixes: Record<NameBucket, string[]>;
    joiner: (prefix: string, stem: string, suffix: string, bucket: NameBucket) => string;
}

const LEXICON: Record<PoolLanguage, LexicalParts> = {
    'zh-Hans': {
        prefixes: [
            '青', '清', '明', '新', '景', '永', '长', '文', '祥', '春', '锦', '南', '北', '东', '西', '中',
            '云', '松', '丹', '飞', '翠', '白', '寒', '深', '冰', '玄', '霜', '碧', '晨', '夕', '晴', '苍',
            '远', '宁', '和', '瑞', '丰', '兴', '隆', '安', '平', '顺', '嘉', '泰', '康', '盛', '华', '耀',
            '金', '银', '玉', '兰', '荷', '梅', '枫', '竹', '柳', '桃', '杏', '桂', '松', '柏', '桐', '槐',
            '枫', '榆', '杉', '桦', '楠', '榕', '樱', '莲', '菊', '薇', '棠', '芷', '萱', '苇', '蒲', '芝',
            '秋', '冬', '夏', '暖', '柔', '朗', '澄', '湛', '熙', '曙', '旭', '晖', '霞', '霓', '霖', '露',
            '雾', '岚', '虹', '星', '月', '日', '风', '雨', '雪', '泉', '涌', '潮', '汐', '浪', '涛', '澜',
        ],
        stems: {
            urban: ['河', '阳', '华', '丰', '宁', '乐', '昌', '晖', '绣', '浦', '辰', '升', '安', '平', '福', '康', '顺', '兴', '盛', '德', '仁', '信', '礼', '义', '和', '瑞', '祥', '庆', '泰', '源'],
            mountain: ['云', '松', '岳', '霞', '门', '雾', '风', '瀑', '微', '石', '崖', '峰', '岭', '岚', '岩', '林', '溪', '泉', '翠', '杉', '柏', '鹤', '鹿', '猿', '雁', '霄', '汉', '天', '星', '月'],
            island: ['鹭', '珊', '海', '翠', '潮', '鸥', '砂', '岚', '帆', '舟', '礁', '浪', '涛', '贝', '珠', '汐', '港', '湾', '霞', '风', '椰', '鲸', '豚', '鱼', '渔', '灯', '塔', '航', '泊', '渚'],
            fjord: ['松', '蓝', '镜', '风', '石', '岸', '冰', '雪', '霜', '寒', '涛', '湾', '崖', '壁', '礁', '潮', '汐', '凛', '玄', '幽', '静', '澄', '深', '渊', '雾', '云', '杉', '苔', '鸥', '鲸'],
            water: ['镜', '清', '澜', '水', '波', '影', '泉', '流', '浪', '潮', '汐', '珠', '碧', '澄', '湛', '青', '蓝', '银', '雪', '月', '星', '云', '雾', '霜', '莲', '荷', '苇', '鹭', '鸥', '鱼'],
            park: ['松', '湖', '水', '桂', '草', '柳', '梅', '竹', '荷', '桃', '樱', '枫', '兰', '薇', '棠', '菊', '花', '香', '荫', '风', '景', '春', '秋', '韵', '静', '悦', '悠', '逸', '清', '秀'],
            expressway: ['海', '山', '江', '岚', '晖', '澜', '川', '虹', '城', '郊', '港', '湾', '峰', '岭', '原', '林', '云', '风', '晨', '星', '月', '阳', '光', '速', '通', '达', '顺', '畅', '环', '跨'],
            arterial: ['山', '云', '海', '风', '明', '绣', '河', '湖', '昌', '晖', '鹭', '丰', '浦', '辰', '影', '霞', '波', '阳', '安', '平', '宁', '乐', '和', '瑞', '康', '盛', '华', '文', '德', '仁'],
            collector: ['花', '荫', '坛', '林', '塘', '园', '叶', '桥', '石', '源', '桐', '棠', '薇', '亭', '曦', '照', '雨', '泉', '菲', '火', '影', '巷', '圃', '径', '岸', '堤', '坡', '湾', '溪', '台'],
        },
        suffixes: {
            urban: ['镇', '坊', '城区', '街区', '社区', '新区', '里', '苑', '城', '区', '新村', '片区', '驿', '集', '坪'],
            mountain: ['岭', '谷', '坪', '峰', '坳', '山庄', '坡', '崖', '岗', '寨', '麓', '腰', '台', '岩', '洞'],
            island: ['岛', '湾', '岬', '屿', '澳', '半岛', '礁', '港', '沙洲', '矶', '浦', '洲', '岸', '矶头'],
            fjord: ['峡湾', '湾头', '海峡', '岬湾', '峡口', '聚落', '深澳', '冰湾', '崖湾', '石港', '海峡口'],
            water: ['湖', '溪', '江', '河', '湾', '潭', '渊', '池', '涧', '浦', '淀', '泽', '塘', '涧溪'],
            park: ['公园', '湿地', '林苑', '园', '绿洲', '植物园', '森林公园', '绿地', '生态园', '花园', '草坪'],
            expressway: ['高速', '快速路', '绕城高速', '环线高速', '联络线', '大道高速', '外环快速', '内环快速'],
            arterial: ['大道', '大街', '北路', '南路', '东路', '西路', '中路', '干道', '环路', '正街', '长街'],
            collector: ['路', '街', '巷', '胡同', '里弄', '支路', '小街', '东街', '西街', '南街', '北街', '坊街'],
        },
        joiner: (p, s, x) => (p === s || s === x[0] || p === x[0] ? '' : `${p}${s}${x}`),
    },
    'zh-Hant': {
        prefixes: [
            '青', '清', '明', '新', '景', '永', '長', '文', '祥', '春', '錦', '南', '北', '東', '西', '中',
            '雲', '松', '丹', '飛', '翠', '白', '寒', '深', '冰', '玄', '霜', '碧', '晨', '夕', '晴', '蒼',
            '遠', '寧', '和', '瑞', '豐', '興', '隆', '安', '平', '順', '嘉', '泰', '康', '盛', '華', '耀',
            '金', '銀', '玉', '蘭', '荷', '梅', '楓', '竹', '柳', '桃', '杏', '桂', '松', '柏', '桐', '槐',
            '楓', '榆', '杉', '樺', '楠', '榕', '櫻', '蓮', '菊', '薇', '棠', '芷', '萱', '葦', '蒲', '芝',
            '秋', '冬', '夏', '暖', '柔', '朗', '澄', '湛', '熙', '曙', '旭', '暉', '霞', '霓', '霖', '露',
            '霧', '嵐', '虹', '星', '月', '日', '風', '雨', '雪', '泉', '湧', '潮', '汐', '浪', '濤', '瀾',
        ],
        stems: {
            urban: ['河', '陽', '華', '豐', '寧', '樂', '昌', '暉', '繡', '浦', '辰', '升', '安', '平', '福', '康', '順', '興', '盛', '德', '仁', '信', '禮', '義', '和', '瑞', '祥', '慶', '泰', '源'],
            mountain: ['雲', '松', '嶽', '霞', '門', '霧', '風', '瀑', '微', '石', '崖', '峰', '嶺', '嵐', '岩', '林', '溪', '泉', '翠', '杉', '柏', '鶴', '鹿', '猿', '雁', '霄', '漢', '天', '星', '月'],
            island: ['鷺', '珊', '海', '翠', '潮', '鷗', '砂', '嵐', '帆', '舟', '礁', '浪', '濤', '貝', '珠', '汐', '港', '灣', '霞', '風', '椰', '鯨', '豚', '魚', '漁', '燈', '塔', '航', '泊', '渚'],
            fjord: ['松', '藍', '鏡', '風', '石', '岸', '冰', '雪', '霜', '寒', '濤', '灣', '崖', '壁', '礁', '潮', '汐', '凜', '玄', '幽', '靜', '澄', '深', '淵', '霧', '雲', '杉', '苔', '鷗', '鯨'],
            water: ['鏡', '清', '瀾', '水', '波', '影', '泉', '流', '浪', '潮', '汐', '珠', '碧', '澄', '湛', '青', '藍', '銀', '雪', '月', '星', '雲', '霧', '霜', '蓮', '荷', '葦', '鷺', '鷗', '魚'],
            park: ['松', '湖', '水', '桂', '草', '柳', '梅', '竹', '荷', '桃', '櫻', '楓', '蘭', '薇', '棠', '菊', '花', '香', '蔭', '風', '景', '春', '秋', '韻', '靜', '悅', '悠', '逸', '清', '秀'],
            expressway: ['海', '山', '江', '嵐', '暉', '瀾', '川', '虹', '城', '郊', '港', '灣', '峰', '嶺', '原', '林', '雲', '風', '晨', '星', '月', '陽', '光', '速', '通', '達', '順', '暢', '環', '跨'],
            arterial: ['山', '雲', '海', '風', '明', '繡', '河', '湖', '昌', '暉', '鷺', '豐', '浦', '辰', '影', '霞', '波', '陽', '安', '平', '寧', '樂', '和', '瑞', '康', '盛', '華', '文', '德', '仁'],
            collector: ['花', '蔭', '壇', '林', '塘', '園', '葉', '橋', '石', '源', '桐', '棠', '薇', '亭', '曦', '照', '雨', '泉', '菲', '火', '影', '巷', '圃', '徑', '岸', '堤', '坡', '灣', '溪', '台'],
        },
        suffixes: {
            urban: ['鎮', '坊', '城區', '街區', '社區', '新區', '里', '苑', '城', '區', '新村', '片區', '驛', '集', '坪'],
            mountain: ['嶺', '谷', '坪', '峰', '坳', '山莊', '坡', '崖', '崗', '寨', '麓', '腰', '台', '岩', '洞'],
            island: ['島', '灣', '岬', '嶼', '澳', '半島', '礁', '港', '沙洲', '磯', '浦', '洲', '岸', '磯頭'],
            fjord: ['峽灣', '灣頭', '海峽', '岬灣', '峽口', '聚落', '深澳', '冰灣', '崖灣', '石港', '海峽口'],
            water: ['湖', '溪', '江', '河', '灣', '潭', '淵', '池', '澗', '浦', '澱', '澤', '塘', '澗溪'],
            park: ['公園', '濕地', '林苑', '園', '綠洲', '植物園', '森林公園', '綠地', '生態園', '花園', '草坪'],
            expressway: ['快速道路', '高架道', '環線快速道', '外環高架', '聯絡快速道', '濱海快道', '山線快道'],
            arterial: ['大道', '大街', '北路', '南路', '東路', '西路', '中路', '幹道', '環路', '正街', '長街'],
            collector: ['路', '街', '巷', '里弄', '支路', '小街', '東街', '西街', '南街', '北街', '坊街', '弄'],
        },
        joiner: (p, s, x) => (p === s || s === x[0] || p === x[0] ? '' : `${p}${s}${x}`),
    },
    en: {
        prefixes: [
            'Alder', 'Amber', 'Ash', 'Autumn', 'Azure', 'Bay', 'Birch', 'Blue', 'Breeze', 'Briar',
            'Bright', 'Brook', 'Cedar', 'Clear', 'Clover', 'Cloud', 'Copper', 'Coral', 'Crescent', 'Crystal',
            'Dawn', 'Deep', 'Drift', 'Eagle', 'East', 'Elder', 'Elm', 'Emerald', 'Fair', 'Fern',
            'Frost', 'Glacier', 'Glen', 'Golden', 'Granite', 'Green', 'Harbor', 'Hawthorn', 'Hazel', 'Heron',
            'High', 'Holly', 'Honey', 'Iris', 'Iron', 'Ivory', 'Jade', 'Juniper', 'King', 'Lake',
            'Lantern', 'Lark', 'Laurel', 'Linden', 'Maple', 'Marsh', 'Meadow', 'Mist', 'Moon', 'Morning',
            'Moss', 'North', 'Oak', 'Ocean', 'Olive', 'Opal', 'Orchard', 'Pearl', 'Pine', 'Plum',
            'Prairie', 'Quiet', 'Rain', 'Raven', 'Red', 'Ridge', 'River', 'Rose', 'Rowan', 'Sage',
            'Sand', 'Sea', 'Shadow', 'Shady', 'Silver', 'Sky', 'Slate', 'Snow', 'South', 'Spring',
            'Spruce', 'Star', 'Stone', 'Storm', 'Sun', 'Sunset', 'Swan', 'Sweet', 'Thorn', 'Tide',
            'Timber', 'Valley', 'West', 'White', 'Wild', 'Willow', 'Wind', 'Winter', 'Wood', 'Wren',
            'Acorn', 'Apple', 'Aspen', 'Beacon', 'Berry', 'Blossom', 'Canyon', 'Chestnut', 'Cliff', 'Cloudy',
            'Cobalt', 'Creek', 'Crest', 'Cypress', 'Daisy', 'Dove', 'Elmwood', 'Falcon', 'Fawn', 'Feather',
            'Ferry', 'Forest', 'Fountain', 'Garden', 'Grand', 'Grove', 'Heather', 'Hill', 'Hollow', 'Horizon',
            'Ivy', 'Jasmine', 'Kestrel', 'Lagoon', 'Lily', 'Lotus', 'Magnolia', 'Marigold', 'Marina', 'Mill',
            'Myrtle', 'Night', 'Osprey', 'Overlook', 'Peach', 'Peony', 'Poplar', 'Quartz', 'Riverbend', 'Robin',
            'Saffron', 'Seaside', 'Shore', 'Sierra', 'Silk', 'Skylark', 'Solstice', 'Sparrow', 'Summit', 'Sycamore',
            'Thistle', 'Twilight', 'Violet', 'Walnut', 'Waterfront', 'Woodland',
        ],
        stems: {
            urban: ['haven', 'field', 'wood', 'brook', 'ridge', 'vale', 'hurst', 'view', 'ton', 'gate', 'bridge', 'ford', 'stead', 'well', 'bury', 'wick', 'port', 'mont', 'crest', 'dale', 'land', 'more', 'shire', 'burg', 'ville'],
            mountain: ['crest', 'hollow', 'peak', 'ridge', 'pass', 'vale', 'gate', 'saddle', 'line', 'bluff', 'cliff', 'summit', 'slope', 'crag', 'knoll', 'spire', 'ledge', 'cairn', 'heights', 'overlook'],
            island: ['isle', 'cove', 'point', 'cay', 'bay', 'spit', 'reef', 'haven', 'shore', 'harbor', 'atoll', 'shoal', 'cape', 'head', 'beach', 'sound', 'key', 'bank'],
            fjord: ['fjord', 'sound', 'reach', 'inlet', 'narrows', 'bay', 'channel', 'arm', 'straits', 'gorge', 'basin', 'cove', 'cliff', 'bend', 'pass'],
            water: ['lake', 'creek', 'river', 'brook', 'bay', 'tarn', 'pond', 'stream', 'run', 'falls', 'springs', 'pool', 'basin', 'canal', 'lagoon'],
            park: ['park', 'marsh', 'grove', 'gardens', 'reserve', 'green', 'commons', 'meadows', 'woods', 'sanctuary', 'glade', 'arboretum', 'terrace', 'promenade'],
            expressway: ['Expressway', 'Parkway', 'Freeway', 'Beltway', 'Causeway', 'Turnpike', 'Bypass', 'Loopway', 'Skyway', 'Crosstown', 'Motorway', 'Throughway'],
            arterial: ['Boulevard', 'Avenue', 'Parkway', 'Road', 'Way', 'Drive', 'North Road', 'South Road', 'East Road', 'West Road', 'Concourse', 'Promenade', 'North Avenue', 'South Avenue', 'East Avenue', 'West Avenue', 'Pike', 'Central Road'],
            collector: ['Lane', 'Street', 'Walk', 'Road', 'Alley', 'Court', 'Terrace', 'Circle', 'Place', 'Row', 'Path', 'Close', 'Green', 'Mews', 'Crescent', 'Trail', 'Square', 'Drive'],
        },
        suffixes: {
            urban: ['', ' Commons', ' Heights', ' Park', ' Terrace', ' Crossing'],
            mountain: ['', ' Range', ' Bluff', ' Point', ' Outlook'],
            island: ['', ' Harbor', ' Point', ' Landing', ' Anchorage'],
            fjord: ['', ' Deep', ' Head', ' Anchorage', ' Reach'],
            water: ['', ' Basin', ' Bend', ' Crossing', ' Fork'],
            park: ['', ' Preserve', ' Oasis', ' Lawn', ' Overlook'],
            expressway: [''],
            arterial: [''],
            collector: [''],
        },
        joiner: (p, s, x, bucket) => {
            const pLow = p.toLowerCase();
            const sLow = s.toLowerCase();
            if (pLow === sLow || sLow.includes(pLow) || pLow.includes(sLow)) return '';
            if (ROAD_BUCKETS.includes(bucket)) {
                return `${p} ${s}`;
            }
            const base = bucket === 'urban' ? `${p}${s}` : `${p} ${s.charAt(0).toUpperCase()}${s.slice(1)}`;
            if (x && base.toLowerCase().includes(x.trim().toLowerCase())) return '';
            return `${base}${x}`;
        },
    },
    ja: {
        prefixes: [
            '青', '清', '明', '新', '景', '永', '長', '文', '祥', '春', '錦', '南', '北', '東', '西', '中',
            '雲', '松', '紅', '白', '翠', '寒', '藍', '氷', '玄', '霜', '碧', '朝', '夕', '晴', '蒼', '若',
            '静', '和', '瑞', '豊', '栄', '幸', '安', '平', '嘉', '泰', '康', '盛', '華', '光', '旭', '曙',
            '桜', '梅', '楓', '竹', '柳', '桃', '杏', '桂', '椿', '藤', '萩', '菊', '蘭', '蓮', '杉', '檜',
            '秋', '冬', '夏', '暖', '澄', '朗', '霧', '嵐', '虹', '星', '月', '日', '風', '雨', '雪', '泉',
            '潮', '汐', '波', '涛', '滝', '沢', '瀬', '岩', '石', '砂', '貝', '鶴', '鷺', '鴎', '鹿', '鷹',
        ],
        stems: {
            urban: ['川', '平', '華', '豊', '月', '陽', '寧', '楽', '昌', '和', '園', '錦', '浦', '辰', '昇', '栄', '幸', '安', '美', '花', '森', '林', '葉', '光', '風', '星', '水', '泉', '野', '里'],
            mountain: ['雲', '松', '岳', '霞', '門', '霧', '風', '葉', '滝', '微', '岩', '峰', '嶺', '嵐', '林', '渓', '泉', '杉', '檜', '鶴', '鹿', '鷹', '雁', '雪', '星', '月', '空', '天', '翠', '蒼'],
            island: ['鷺', '瑚', '見', '翠', '潮', '鴎', '砂', '嵐', '帆', '舟', '礁', '波', '涛', '貝', '珠', '汐', '港', '湾', '霞', '風', '浜', '磯', '崎', '灘', '漁', '灯', '星', '月', '碧', '藍'],
            fjord: ['松', '湾', '鏡', '風', '石', '岸', '氷', '雪', '霜', '寒', '涛', '崖', '壁', '礁', '潮', '汐', '藍', '深', '霧', '雲', '杉', '苔', '鴎', '岩', '北', '静', '澄', '玄', '蒼', '白'],
            water: ['鏡', '瀬', '嵐', '水', '波', '影', '泉', '流', '潮', '汐', '碧', '澄', '青', '藍', '銀', '雪', '月', '星', '雲', '霧', '霜', '蓮', '柳', '鷺', '鴎', '滝', '沢', '渓', '深', '清'],
            park: ['涛', '湖', '水', '芳', '草', '柳', '梅', '竹', '蓮', '桃', '桜', '楓', '蘭', '椿', '藤', '菊', '花', '香', '風', '景', '春', '秋', '静', '和', '緑', '森', '林', '泉', '清', '秀'],
            expressway: ['海', '麓', '川', '嵐', '日', '瀾', '虹', '城', '郊', '港', '湾', '峰', '嶺', '原', '林', '雲', '風', '朝', '星', '月', '光', '中央', '環状', '南北', '東西', '湾岸', '外環', '内環'],
            arterial: ['央', '雲', '見', '風', '明', '北', '南', '東', '西', '湖', '昌', '陽', '鷺', '豊', '浦', '辰', '影', '葉', '波', '安', '平', '寧', '和', '瑞', '康', '盛', '華', '桜', '松', '竹'],
            collector: ['犀', '柳', '桜', '竹', '蓮', '梅', '楓', '橋', '石', '源', '桐', '棠', '薇', '蘭', '凪', '霧', '水', '葉', '火', '影', '坂', '泉', '森', '林', '花', '草', '風', '月', '星', '虹'],
        },
        suffixes: {
            urban: ['町', '地区', '中央', '街', '台', '新都', 'の里', '園', 'ヶ丘', '区', '村', '本町', '新町', '栄町'],
            mountain: ['嶺', '谷', '平', 'ヶ峰', '峠', '郷', '坂', '尾根', 'の里', '岳', '沢', '台', '岩', '麓'],
            island: ['島', '湾', '岬', '浦', 'ヶ浜', '礁', '港', '崎', '磯', '浜', '瀬戸', '海岸'],
            fjord: ['入江', '湾奥', '海峡', '岬', '瀬戸', '集落', '断崖', '港', '岸', '氷湾', '深湾'],
            water: ['湖', '川', '湾', '池', '沢', '渓', '沼', '淵', '泉', '浦', '瀬', '滝'],
            park: ['公園', '湿地', '林苑', '庭園', '緑地', '森林公園', '植物園', '花園', '広場', 'の森'],
            expressway: ['自動車道', '高速道', 'バイパス', '高速道路', '環状道', '連絡道', '有料道路'],
            arterial: ['大通り', '通り', '街道', '北通り', '南通り', '東通り', '西通り', '本線', '環状通り'],
            collector: ['通り', '小路', '筋', '横丁', '並木', '坂道', '路地', '新道', '仲通り', '町通り'],
        },
        joiner: (p, s, x) => (p === s || s === x[0] || p === x[0] ? '' : `${p}${s}${x}`),
    },
    ko: {
        prefixes: [
            '청', '안', '명', '신', '망', '경', '영', '장', '문', '상', '춘', '금', '남', '북', '동', '서',
            '운', '창', '노', '석', '솔', '단', '비', '취', '백', '산', '바', '갈', '별', '한', '짙', '얼',
            '현', '서', '거', '맑', '푸', '구', '계', '봄', '해', '무', '중', '버', '살', '대', '연', '매',
            '돌', '복', '오', '해', '장', '난', '새', '이', '샘', '그', '풀', '등', '돛', '은', '옥', '송',
            '가', '겨', '여', '따', '잔', '고', '물', '꽃', '숲', '달', '빛', '늘', '람', '비', '눈', '샘',
        ],
        stems: {
            urban: ['하', '평', '화', '풍', '원', '양', '녕', '락', '창', '휘', '수', '포', '진', '승', '산', '강', '들', '빛', '샘', '숲', '마을', '골', '터', '별', '달', '솔', '꽃', '바람', '물결', '하늘'],
            mountain: ['운', '송', '악', '을', '문', '무', '바람', '풍', '폭', '미', '솔', '바위', '능선', '샘', '숲', '하늘', '안개', '노을', '별', '달', '이슬', '구름', '단풍', '소나무', '참나무'],
            island: ['로', '호', '다', '취', '물', '매기', '모래', '람', '파도', '조개', '진주', '등대', '돛', '갈매기', '햇살', '바람', '별빛', '달빛', '푸른', '은빛', '산호', '바다', '해변', '노을'],
            fjord: ['송', '푸른', '음', '풍', '석', '리', '바람', '안개', '바위', '절벽', '파도', '물결', '서리', '얼음', '겨울', '하늘', '별빛', '소나무', '고요', '깊은', '푸름', '은빛'],
            water: ['울', '은', '람', '수', '물결', '름', '샘', '시내', '맑은', '푸른', '은빛', '달빛', '별빛', '구름', '안개', '연꽃', '버들', '갈대', '물안개', '여울', '바다', '물빛'],
            park: ['숲', '취', '물숲', '향', '들', '솔', '꽃', '버들', '매화', '벚꽃', '단풍', '연꽃', '장미', '난초', '풀잎', '바람', '햇살', '그늘', '맑은', '푸른', '고운', '고요'],
            expressway: ['안', '악순환', '하강변', '람', '맞이', '란', '내도시', '지개', '부', '부순환', '강변', '해변', '산악', '중앙', '외곽', '내부', '광역', '연결', '신도시', '공항'],
            arterial: ['앙', '운', '다', '풍', '명', '수', '하', '바람', '취', '창', '휘', '로', '포', '진', '름', '물결', '평', '화', '녕', '락', '빛', '숲', '꽃', '샘', '들', '산', '강', '달', '별', '해'],
            collector: ['수나무', '드나무', '구꽃', '나무숲', '꽃', '화원', '풍잎', '다리', '석', '숭아밭', '동나무', '당화', '미', '정', '벽', '을', '슬비', '물', '늘숲', '꽃잎', '대불', '단배', '소나무', '벚꽃', '들국화', '억새'],
        },
        suffixes: {
            urban: ['읍', '동', '지구', '마을', '신도시', '원', '구', '리', '터', '가', '단지', '거리'],
            mountain: ['령', '골', '평', '봉', '재', '마을', '고개', '산자락', '마루', '산성', '바위', '능선'],
            island: ['도', '만', '곶', '섬', '포', '반도', '여', '항', '나루', '해변', '부두', '암초'],
            fjord: ['협만', '만', '해협', '곶', '목', '해안마을', '절벽', '포구', '입구', '물목'],
            water: ['호수', '내', '강', '천', '만', '못', '연못', '여울', '샘', '계곡', '폭포', '호'],
            park: ['공원', '습지', '숲공원', '원', '쉼터', '생태공원', '수목원', '정원', '화원', '녹지'],
            expressway: ['고속도로', '순환고속도로', '도시고속', '고속화도로', '간선고속', '연결고속'],
            arterial: ['대로', '북로', '남로', '동로', '서로', '중앙로', '큰길', '간선로', '순환로'],
            collector: ['길', '골목', '로', '안길', '샛길', '동길', '서길', '남길', '북길', '숲길', '꽃길'],
        },
        joiner: (p, s, x) => (p === s || s.startsWith(p) || x.startsWith(s) ? '' : `${p}${s}${x}`),
    },
};

function generateBucketNames(
    language: PoolLanguage,
    bucket: NameBucket,
    target: number,
    seen: Set<string>
): string[] {
    const out: string[] = [];
    for (const seed of SEEDS[language][bucket]) {
        if (!seen.has(seed)) {
            seen.add(seed);
            out.push(seed);
        }
    }

    const lex = LEXICON[language];
    const P = lex.prefixes;
    const S = lex.stems[bucket];
    const X = lex.suffixes[bucket];

    const totalCombos = P.length * S.length * X.length;
    // Coprime stride distributes prefixes/stems/suffixes evenly instead of grouping identical prefixes together.
    const stride = totalCombos > 997 ? 997 : 1;
    let idx = (bucket.charCodeAt(0) * 131 + language.charCodeAt(0) * 37) % Math.max(1, totalCombos);

    for (let tried = 0; tried < totalCombos && out.length < target; tried++) {
        const pi = idx % P.length;
        const si = Math.floor(idx / P.length) % S.length;
        const xi = Math.floor(idx / (P.length * S.length)) % X.length;
        idx = (idx + stride) % totalCombos;

        const name = lex.joiner(P[pi], S[si], X[xi], bucket).trim();
        if (!name || name.includes('\n') || seen.has(name)) continue;
        if (ROAD_BUCKETS.includes(bucket) && FORBIDDEN_ROUTE_CODE.test(name)) continue;
        seen.add(name);
        out.push(name);
    }

    // Fallback pass with unit stride in case `gcd(stride, totalCombos) !== 1`.
    if (out.length < target) {
        for (const p of P) {
            for (const s of S) {
                for (const x of X) {
                    if (out.length >= target) break;
                    const name = lex.joiner(p, s, x, bucket).trim();
                    if (!name || name.includes('\n') || seen.has(name)) continue;
                    if (ROAD_BUCKETS.includes(bucket) && FORBIDDEN_ROUTE_CODE.test(name)) continue;
                    seen.add(name);
                    out.push(name);
                }
                if (out.length >= target) break;
            }
            if (out.length >= target) break;
        }
    }

    return out;
}

function validateLanguage(language: PoolLanguage, buckets: Record<NameBucket, string[]>) {
    const seen = new Set<string>();
    let total = 0;
    for (const [bucket, expected] of Object.entries(BUCKET_COUNTS) as [NameBucket, number][]) {
        const list = buckets[bucket];
        if (!list || list.length !== expected) {
            throw new Error(`${language}.${bucket}: expected ${expected} names, got ${list?.length ?? 0}`);
        }
        for (const name of list) {
            if (!name.trim() || name !== name.trim() || name.includes('\n')) {
                throw new Error(`${language}.${bucket}: invalid name "${name}"`);
            }
            if (seen.has(name)) {
                throw new Error(`${language}: duplicate name "${name}"`);
            }
            if (ROAD_BUCKETS.includes(bucket) && FORBIDDEN_ROUTE_CODE.test(name)) {
                throw new Error(`${language}.${bucket}: forbidden route number/code in road name "${name}"`);
            }
            seen.add(name);
            total++;
        }
    }
    if (total !== TOTAL_PER_LANGUAGE) {
        throw new Error(`${language}: expected ${TOTAL_PER_LANGUAGE} total names, got ${total}`);
    }
}

function serializePool(buckets: Record<NameBucket, string[]>): RawNamePool {
    return {
        urban: buckets.urban.join('\n'),
        mountain: buckets.mountain.join('\n'),
        island: buckets.island.join('\n'),
        fjord: buckets.fjord.join('\n'),
        water: buckets.water.join('\n'),
        park: buckets.park.join('\n'),
        expressway: buckets.expressway.join('\n'),
        arterial: buckets.arterial.join('\n'),
        collector: buckets.collector.join('\n'),
    };
}

function escapeSingleQuoted(value: string): string {
    return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n');
}

const scriptDir = dirname(fileURLToPath(import.meta.url));
const outDir = resolve(scriptDir, '../src/core/world-gen/data');
await mkdir(outDir, { recursive: true });

for (const language of Object.keys(SEEDS) as PoolLanguage[]) {
    const seen = new Set<string>();
    const buckets = {} as Record<NameBucket, string[]>;
    for (const [bucket, count] of Object.entries(BUCKET_COUNTS) as [NameBucket, number][]) {
        buckets[bucket] = generateBucketNames(language, bucket, count, seen);
    }
    validateLanguage(language, buckets);
    const raw = serializePool(buckets);
    const entries = (Object.entries(raw) as [NameBucket, string][])
        .map(([k, v]) => `    ${k}: '${escapeSingleQuoted(v)}',`)
        .join('\n');
    const content = `// Generated by scripts/generate-name-lists.ts — ${TOTAL_PER_LANGUAGE} unique names (${language}), zero highway numbers.
import type { RawNamePool } from '../types';

export const RAW_NAME_POOL: RawNamePool = {
${entries}
};
`;
    await writeFile(resolve(outDir, `names-${language}.ts`), content, 'utf8');
}

process.stdout.write(`Generated 5 language name pools (${TOTAL_PER_LANGUAGE} unique names each) in ${outDir}\n`);
