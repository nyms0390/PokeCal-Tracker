// Where the picture of a held item is, for the pages: sharp ones, 160 px and in one style. Two public collections hold
// them between them, each read at one fixed commit by the browser, as the Pokémon's sprites are; none is kept here.
//   itemPicture('Focus Sash') -> its address, or null for an item neither holds
const POKE_SPRITES = 'https://raw.githubusercontent.com/tmwork1/poke-sprites/7c5687880edfc135f184938bd96979c4d714d5e8/sprites/items/raw';
const POKEAPI = 'https://raw.githubusercontent.com/PokeAPI/sprites/98a4cf94388cbe17071e060640be8a217a1c7a93/sprites/items';

// The first names its files in Japanese.
const JAPANESE = {
  Abomasite: 'ユキノオナイト', Absolite: 'アブソルナイト', 'Absolite Z': 'アブソルナイトZ', 'Adrenaline Orb': 'ビビリだま', Aerodactylite: 'プテラナイト', Aggronite: 'ボスゴドラナイト',
  'Air Balloon': 'ふうせん', Alakazite: 'フーディナイト', Altarianite: 'チルタリスナイト', Ampharosite: 'デンリュウナイト', 'Aspear Berry': 'ナナシのみ', 'Assault Vest': 'とつげきチョッキ',
  Audinite: 'タブンネナイト', 'Babiri Berry': 'リリバのみ', Banettite: 'ジュペッタナイト', Beedrillite: 'スピアナイト', 'Big Root': 'おおきなねっこ', 'Binding Band': 'しめつけバンド',
  'Black Belt': 'くろおび', 'Black Glasses': 'くろいメガネ', Blastoisinite: 'カメックスナイト', Blazikenite: 'バシャーモナイト', 'Bright Powder': 'ひかりのこな',
  Cameruptite: 'バクーダナイト', Charcoal: 'もくたん', 'Charizardite X': 'リザードナイトX', 'Charizardite Y': 'リザードナイトY', 'Charti Berry': 'ヨロギのみ',
  'Cheri Berry': 'クラボのみ', 'Chesto Berry': 'カゴのみ', 'Chilan Berry': 'ホズのみ', 'Choice Band': 'こだわりハチマキ', 'Choice Scarf': 'こだわりスカーフ',
  'Choice Specs': 'こだわりメガネ', 'Chople Berry': 'ヨプのみ', 'Coba Berry': 'バコウのみ', 'Colbur Berry': 'ナモのみ', 'Damp Rock': 'しめったいわ', 'Dragon Fang': 'りゅうのキバ',
  'Eject Button': 'だっしゅつボタン', 'Electric Seed': 'エレキシード', 'Expert Belt': 'たつじんのおび', 'Flame Orb': 'かえんだま', 'Focus Band': 'きあいのハチマキ',
  'Focus Sash': 'きあいのタスキ', Galladite: 'エルレイドナイト', Garchompite: 'ガブリアスナイト', 'Garchompite Z': 'ガブリアスナイトZ', Gardevoirite: 'サーナイトナイト',
  Gengarite: 'ゲンガナイト', Glalitite: 'オニゴーリナイト', 'Grassy Seed': 'グラスシード', Gyaradosite: 'ギャラドスナイト', 'Haban Berry': 'ハバンのみ', 'Hard Stone': 'かたいいし',
  'Heat Rock': 'あついいわ', Heatranite: 'ヒードラナイト', Heracronite: 'ヘラクロスナイト', Houndoominite: 'ヘルガナイト', 'Icy Rock': 'つめたいいわ', 'Iron Ball': 'くろいてっきゅう',
  Kangaskhanite: 'ガルーラナイト', 'Kasib Berry': 'カシブのみ', 'Kebia Berry': 'ビアーのみ', "King's Rock": 'おうじゃのしるし', Latiasite: 'ラティアスナイト', Latiosite: 'ラティオスナイト',
  Leek: 'ながねぎ', Leftovers: 'たべのこし', 'Leppa Berry': 'ヒメリのみ', 'Life Orb': 'いのちのたま', 'Light Ball': 'でんきだま', 'Light Clay': 'ひかりのねんど',
  Lopunnite: 'ミミロップナイト', Lucarionite: 'ルカリオナイト', 'Lum Berry': 'ラムのみ', Magnet: 'じしゃく', Manectite: 'ライボルトナイト', Mawilite: 'クチートナイト',
  Medichamite: 'チャーレムナイト', 'Mental Herb': 'メンタルハーブ', Meowsticite: 'ニャオニクスナイト', Metagrossite: 'メタグロスナイト', 'Metal Coat': 'メタルコート', Metronome: 'メトロノーム',
  'Miracle Seed': 'きせきのタネ', 'Misty Seed': 'ミストシード', 'Muscle Band': 'ちからのハチマキ', 'Mystic Water': 'しんぴのしずく', 'Never-Melt Ice': 'とけないこおり',
  'Normal Gem': 'ノーマルジュエル', 'Occa Berry': 'オッカのみ', 'Oran Berry': 'オレンのみ', 'Passho Berry': 'イトケのみ', 'Payapa Berry': 'ウタンのみ', 'Pecha Berry': 'モモンのみ',
  'Persim Berry': 'キーのみ', Pidgeotite: 'ピジョットナイト', Pinsirite: 'カイロスナイト', 'Poison Barb': 'どくバリ', 'Psychic Seed': 'サイコシード', 'Quick Claw': 'せんせいのツメ',
  'Rawst Berry': 'チーゴのみ', 'Red Card': 'レッドカード', 'Rindo Berry': 'リンドのみ', 'Rocky Helmet': 'ゴツゴツメット', 'Roseli Berry': 'ロゼルのみ', Sablenite: 'ヤミラミナイト',
  Salamencite: 'ボーマンダナイト', Sceptilite: 'ジュカインナイト', Scizorite: 'ハッサムナイト', 'Scope Lens': 'ピントレンズ', 'Sharp Beak': 'するどいくちばし', Sharpedonite: 'サメハダナイト',
  'Shed Shell': 'きれいなぬけがら', 'Shell Bell': 'かいがらのすず', 'Shuca Berry': 'シュカのみ', 'Silk Scarf': 'シルクのスカーフ', 'Silver Powder': 'ぎんのこな',
  'Sitrus Berry': 'オボンのみ', Slowbronite: 'ヤドランナイト', 'Smooth Rock': 'さらさらいわ', 'Soft Sand': 'やわらかいすな', 'Spell Tag': 'のろいのおふだ', Steelixite: 'ハガネールナイト',
  Swampertite: 'ラグラージナイト', 'Tanga Berry': 'タンガのみ', Tatsugirinite: 'シャリタツナイト', 'Terrain Extender': 'グランドコート', 'Toxic Orb': 'どくどくだま',
  'Twisted Spoon': 'まがったスプーン', Tyranitarite: 'バンギラスナイト', Venusaurite: 'フシギバナイト', 'Wacan Berry': 'ソクノのみ', 'Weakness Policy': 'じゃくてんほけん',
  'White Herb': 'しろいハーブ', 'Wide Lens': 'こうかくレンズ', 'Wise Glasses': 'ものしりメガネ', 'Yache Berry': 'ヤチェのみ', 'Zoom Lens': 'フォーカスレンズ',
};
// The second names them in English. Only what the first lacks: most of its others are 30 px.
const ENGLISH = new Set([
  'Barbaracite', 'Baxcalibrite', 'Chandelurite', 'Chesnaughtite', 'Chimechite', 'Clefablite', 'Crabominite', 'Delphoxite', 'Dragalgite',
  'Dragoninite', 'Drampanite', 'Eelektrossite', 'Emboarite', 'Excadrite', 'Fairy Feather', 'Falinksite', 'Feraligite', 'Floettite', 'Froslassite',
  'Glimmoranite', 'Golisopite', 'Golurkite', 'Greninjite', 'Hawluchanite', 'Lucarionite Z', 'Malamarite', 'Meganiumite', 'Mirror Herb', 'Pyroarite',
  'Raichunite X', 'Raichunite Y', 'Scolipite', 'Scovillainite', 'Scraftinite', 'Skarmorite', 'Staraptite', 'Starminite', 'Victreebelite',
]);

export function itemPicture(name) {
  if (Object.hasOwn(JAPANESE, name)) return `${POKE_SPRITES}/${encodeURIComponent(JAPANESE[name])}.png`;
  return ENGLISH.has(name) ? `${POKEAPI}/${name.toLowerCase().replace(/ /g, '-')}.png` : null;
}
