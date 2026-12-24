// zh-TW battle message templates (Pokémon Champions). Order matters: first match wins.
// Collected from the iPad and live fixtures, and the template audit of 2026-12-17 (workhub M-20261217-03:
// Showdown's zh-tw text, which follows the official text and the Champions ROM dump, checked against
// Champions videos). Kinds are the same as templates-en.mjs; kinds with no case in parse.mjs are
// recognised (not "unmatched") and help split turns, but log no event.
// `resolves`: the message only appears during turn resolution (used to split turns).
const W = '(?<who>(?:對手的)?[^，,！。]{1,12}?)';
// Two targets in one line ("對手的A和對手的B的攻擊降低了！"): the parser splits on 和.
const WM = '(?<who>(?:對手的)?[^，,！。]{1,12}?(?:和(?:對手的)?[^，,！。]{1,12}?)?)';
const W2 = '(?<who2>(?:對手的)?[^，,！。]{1,12}?)';
const TEAM = '(?<team>我方|己方|對手方?)';
const ITEM = '(?<item>[^！!，,。]{2,10}?)';
const MOVE = '(?<move>[^！!，,。]+?)';
const STAT = '攻擊|防禦|特攻|特防|速度|命中率|閃避率';
const STATS = `(?<stats>(?:${STAT})(?:[、,，和]?(?:${STAT}))*)`;
const N = '[0-9０-９]';
// A source with top-level "|^" alternatives becomes one template each (a name group may appear once per regex).
const r = (kind, src, extra = {}) => (typeof src === 'string' ? src.split('|^').map((p, i) => (i ? `^${p}` : p)) : [src])
  .map((one) => ({ kind, re: typeof one === 'string' ? new RegExp(one) : one, resolves: true, ...extra }));

export const TEMPLATES = [
  r('mega-trigger', `^${W}的(?<item>[^的]{2,12}?)和(?<player>.*?)的全一環.{0,3}反應`),
  r('mega', `^${W}超級進化成了超級(?<form>[^！!。]*)`),
  // Lines with 使出 that the move template below would take.
  r('cant-move', `^${W}因地獄突刺的效果而無法使出招式`),
  r('move-note', `^根據${W}的指示[，,]${W2}使出了招式`),
  r('move-note', /^揮動手指後[，,]使出了/),
  r('move', `^${W}使出了(?<move>[^！!]+)[！!]`),
  r('faint', `^${W}倒下了`),
  r('return-you', /^(?<who>[^，,！]{1,12}?)要回到(?<player>.+?)的身邊了[！!]/),
  r('withdraw-you', /^(?<who>[^，,！]{1,12}?)[，,]回來[！!]/),
  r('withdraw-opp', /^(?<player>.+?)換下了(?<who>[^！!]{1,12})[！!]/),
  // Two at once: the leads ("訓練家派出了大狃拉和烈咬陸鯊！", "上吧！A和B！"), before the single send-outs.
  // A name can have the Pokémon's title before it ("一起接受過試煉的加拉哈德"), so it gets more room than elsewhere.
  { kind: 'leads', re: /^(?<player>.*?)派出了(?<who>[^！!和]{1,24})和(?<who2>[^！!]{1,24})[！!]/, resolves: false },
  { kind: 'leads', re: /^(?:上吧|去吧)[！!](?<who>[^！!和]{1,24})和(?<who2>[^！!]{1,24})[！!]/, resolves: false },
  { kind: 'leads', re: /^(?:上吧|去吧)[！!](?<who>[^！!和]{1,24})[！!](?<who2>[^！!]{2,24})[！!]/, resolves: false },
  r('sendout-you', /^上吧[！!]?(?<who>[^！!]{1,24})[！!]/),
  r('sendout-you', /^就決定是你了[！!](?<who>[^！!]{1,24})[！!]/),
  r('sendout-opp', /^(?<player>.+?)派出了(?<who>[^！!]{1,24})[！!]/),
  r('drag-out', `^${W}被拖出來戰鬥了`),
  // Eject Button / Eject Pack: "X用逃脫按鍵回去了！"
  r('item-switch', `^${W}用(?<item>逃脫按鍵|逃脫按鈕|避難背包)回去了`),
  r('ally-switch', `^${W}和${W2}互換了位置`),
  r('item-swap', `^${W}互換了各自的道具`),

  // "對於對手的仆斬將軍，好像沒有效果…" (ends in …, not ！)
  r('effect', `^對於${W}[，,]?(?:好像|完全)?沒有效果`, { effect: 'immune' }),
  r('effect', `^對${WM}效果(?:無比)?絕佳`, { effect: 'super' }),
  r('effect', `^對${WM}效果(?:相當)?不好`, { effect: 'resisted' }),
  r('effect', `^對${WM}(?:好像)?沒有效果`, { effect: 'immune' }),
  r('effect-bare', /^效果(?:無比)?絕佳|^效果(?:相當)?不好/),
  r('crit', `^(?:擊中了)?${W}的要害[！!]`),
  r('crit', /^擊中了要害[！!]/),
  r('ohko', /^一擊必殺/),
  r('hit-count', `^擊中了(?<n>${N}+)次`),
  r('miss', `^沒有擊中${W}[！!]`),
  r('fail', /^但是[，,]沒有效果/),
  r('fail', `^但是[，,]${W}的體力是全滿的`),
  r('substitute-fail', /^但是[，,](?:.+?的替身已經出現了|體力已經不夠)/),
  r('block', /^但是[，,].+?被吵得無法入睡/),

  // ---- damage that is not a move's ----
  // "X的生命被削減了一些！" is Life Orb's self-damage in zh-TW; recoil moves say "受到了反作用力造成的傷害".
  r('life-orb', `^${W}的生命被削減了`),
  r('recoil', `^${W}受到了反作用力造成的傷害`),
  r('status-damage', `^${W}受到了(?<status>毒|灼傷)的傷害`),
  r('weather-damage', `^沙暴襲擊了${W}[！!]`, { weather: 'sand' }),
  r('weather-damage', `^冰雹襲擊了${W}[！!]`, { weather: 'hail' }),
  r('hazard-damage', `^尖銳的岩石扎進了${W}的體內`, { hazard: 'Stealth Rock' }),
  r('hazard-damage', `^${W}受到了撒菱的傷害`, { hazard: 'Spikes' }),
  r('hazard-trigger', `^${W}被黏黏網黏住了`, { hazard: 'Sticky Web' }),
  r('item-damage', `^${W}因${ITEM}而受到了傷害`),
  r('volatile-damage', `^寄生植物奪取了${W}的體力`, { cause: 'leech-seed' }),
  r('volatile-damage', `^${W}正受到詛咒`, { cause: 'curse' }),
  r('volatile-damage', `^${W}正被惡夢纏身`, { cause: 'nightmare' }),
  r('volatile-damage', `^${W}受到了鹽醃的傷害`, { cause: 'salt-cure' }),
  r('volatile-damage', `^${W}受到了${MOVE}的傷害`, { cause: 'bound' }),
  r('confused', `^${W}正在混亂中`),
  r('confusion-damage', /^不知所以地攻擊了自己/),
  r('drain', `^從${W}那裡吸取了體力`),
  r('crash-damage', `^${W}因勢頭過猛而撞到了地面`),
  r('ability-damage', `^${W}受到了傷害[！!]`),
  r('ability-damage', `^${W}受傷了[！!]`),

  r('item-reveal', `^${ITEM}減輕了對${W}造成的傷害`),
  r('item-reveal', `^${ITEM}加強了${MOVE}的威力`),
  r('protected', `^${W}在攻擊中守護住了自己`),
  r('protected', `^${W}不會受到同伴的攻擊`, { ability: 'Telepathy' }),
  r('guard-up', `^${TEAM}受到了(?<guard>廣域防守|快速防守|戲法防守)的保護`),
  r('guard-up', `^${TEAM}周圍正受到(?<guard>廣域防守|快速防守|戲法防守)的保護`),
  r('protected', `^${W}受到了(?:廣域防守|快速防守|戲法防守)的保護`),
  r('protected', `^${MOVE}被掀榻榻米防禦住了`),
  r('protect-end', `^打破了${W}的防守`),
  r('protect-up', `^${W}擺出了挺住攻擊的架勢`),
  r('protect-up', `^${W}擺出了防守的架勢`),
  r('follow-me', `^${W}變得萬眾矚目了`),
  r('helping-hand', `^${W2}擺出了幫助${W}的架勢`),
  r('move-note', `^${W}接受了對手的好意|^延後了${W}的順序`),
  r('item-endure', `^${W}用(?<item>氣勢披帶|氣勢頭帶)撐住了`),
  r('endured', `^${W}挺住了攻擊`),

  // ---- stats ----
  // "X的速度已經無法再提高了！" (max), "X的攻擊防禦降低了！" (two stats, no separator).
  r('stat', `^${WM}的${STATS}(?<change>已經無法再(?:提高|降低)了|(?:極大幅|大幅|顯著)?(?:提高|降低)了|無法再(?:提高|降低)了)`),
  r('stat', `^${W}的${STATS}升高了`, { heightened: true }), // Protosynthesis / Quark Drive
  // Items boost in the order item → amount → stat: "X用弱點保險大幅提高了攻擊！"
  r('item-stat', `^${W}用${ITEM}(?<change>(?:極大幅|大幅|顯著)?(?:提高|降低)了)${STATS}`),
  r('stat-max', `^${W}的(?<stats>攻擊)被提高到了最大`),
  r('stat-max', `^${W}削減體力並釋放了全部力量`),
  r('stat-block', `^無法降低${W}的(?:${STAT}|能力)`),
  r('stat-block', `^因為清淨墜飾的效果[，,]無法降低${W}的能力`),
  r('stat-clear', `^${W}的能力變化解除了`),
  r('stat-clear', /^所有能力都復原了/),
  r('stat-invert', `^${W}的能力變化顛倒過來了`),
  r('stat-copy', `^${W}複製了${W2}的能力變化`),
  r('stat-swap', `^${W}(?:和對手互換了自身|互換了各自)的?.*?(?:能力變化|速度|進攻力和防守力|攻擊和防禦)`),
  r('stat-share', `^${W}平分了各自的(?:力量|防守)`),
  r('stat-steal', `^${W}奪取了提高的那部分能力`),

  // ---- status ----
  r('status-already', `^${W}已經(?:被灼傷|凍住|麻痺|中毒|中劇毒|睡著|混亂)了`),
  r('status', `^${W}(?:因${ITEM}而)?被灼傷了`, { status: 'brn' }),
  r('status-end', `^${W}(?:的灼傷痊癒了|用${ITEM}治癒了灼傷)`, { status: 'brn' }),
  r('cant-move', `^${W}因凍住了而無法行動`, { status: 'frz' }),
  r('status', `^${W}凍住了`, { status: 'frz' }),
  r('status-end', `^${W}(?:的冰凍融化了|用${ITEM}治癒了冰凍狀態|的${MOVE}讓冰凍融化了)`, { status: 'frz' }),
  r('status', `^${W}麻痺了[，,]?不易使出招式`, { status: 'par' }),
  r('status-end', `^${W}(?:的麻痺解除了|用${ITEM}治癒了麻痺)`, { status: 'par' }),
  r('cant-move', `^${W}因身體麻痺而無法行動`, { status: 'par' }),
  r('status', `^${W}(?:因${ITEM}而)?中劇毒了`, { status: 'tox' }),
  r('status', `^${W}中毒了`, { status: 'psn' }),
  r('status-end', `^${W}(?:中的毒徹底清除了|用${ITEM}治癒了中毒)`, { status: 'psn' }),
  r('status-end', `^${W}(?:醒過來了|用${ITEM}讓自己醒過來了)`, { status: 'slp' }),
  r('status', `^${W}睡著了`, { status: 'slp' }),
  r('cant-move', `^${W}正在呼呼大睡`, { status: 'slp' }),
  r('status-cure-all', /^(?:鈴聲響徹四周|舒緩的香氣擴散開來)/),

  // ---- volatile conditions ----
  r('volatile', `^${W}(?:因精疲力盡而)?混亂了`, { effect: 'confusion' }),
  r('volatile-end', `^${W}(?:的混亂解除了|用${ITEM}治癒了混亂)`, { effect: 'confusion' }),
  r('cant-move', `^${W}陷入了著迷狀態[，,]無法使出招式`),
  r('volatile', `^${W}(?:因${ITEM})?陷入了著迷狀態`, { effect: 'infatuation' }),
  r('volatile-end', `^${W}的著迷狀態痊癒了`, { effect: 'infatuation' }),
  r('volatile', `^${W}對${W2}著迷了`, { effect: 'infatuation' }),
  r('flinch', `^${W}畏縮了`),
  r('cant-move', `^${W}受到了挑釁[，,]無法使出${MOVE}`),
  r('volatile', `^${W}中了挑釁`, { effect: 'taunt' }),
  r('volatile-end', `^${W}的挑釁效果解除了`, { effect: 'taunt' }),
  r('volatile', `^將種子種植在了${W}身上`, { effect: 'leech-seed' }),
  r('volatile-end', `^${W}擺脫了寄生種子的束縛`, { effect: 'leech-seed' }),
  r('volatile', `^${W2}削減了自己的體力[，,]並詛咒了${W}`, { effect: 'curse' }),
  r('volatile', /^聽過滅亡之歌的寶可夢/, { effect: 'perish-song' }),
  r('volatile', `^雙方將在${N}回合後滅亡`, { effect: 'perish-song' }),
  r('perish-count', `^${W}的滅亡計時變成(?<n>${N})`),
  r('volatile-end', `^${W}擺脫了.+?的束縛`, { effect: 'bound' }),
  r('volatile', `^${W}(?:被.+?(?:綁住|束縛住|困住|夾住)了|被困在了.+?之中|陷入了流沙地獄)`, { effect: 'bound' }),
  r('volatile', `^讓${W}產生睡意了`, { effect: 'yawn' }),
  r('volatile', `^${W}開始做惡夢了`, { effect: 'nightmare' }),
  r('volatile', `^${W}陷入了鹽醃狀態`, { effect: 'salt-cure' }),
  r('volatile', `^${W}(?:陷入了滿身糖狀態|變得怕火了)`),
  r('volatile', `^${W}接受了再來一次`, { effect: 'encore' }),
  r('volatile-end', `^${W}的再來一次狀態解除了`, { effect: 'encore' }),
  r('volatile', `^封住了${W}的${MOVE}[！!]`, { effect: 'disable' }),
  r('volatile-end', `^${W}的定身法解除了`, { effect: 'disable' }),
  r('cant-move', `^${W}因(?:定身法|封印|回復封鎖)而無法使出`),
  r('volatile', `^${W}(?:遭到了無理取鬧|的回復行為被封住了|無法使用道具了)`),
  r('volatile', `^${W}.*無法逃走|^下回合無法逃走`, { effect: 'trapped' }),
  r('volatile', `^${W}的替身出現了`, { effect: 'substitute' }),
  r('volatile-end', `^${W}的替身消失了`, { effect: 'substitute' }),
  r('substitute-damage', `^替身代替${W}承受了攻擊`),
  r('volatile', `^${W}想和對手同歸於盡`, { effect: 'destiny-bond' }),
  r('destiny-bond', `^${W}和對手同歸於盡了`),
  r('volatile', `^${W}(?:吵鬧了起來|吵鬧個不停)`, { effect: 'uproar' }),
  r('volatile-end', `^${W}平靜了下來`, { effect: 'uproar' }),
  r('volatile', `^${W}(?:因電磁力浮了起來|被擊落[，,]掉到了地面)|^讓${W}浮在了空中`),
  r('volatile-end', `^${W}的電磁力消失了`),
  r('volatile', `^${W}(?:套上了水環|扎下了根)`),
  r('heal', `^${W}(?:透過水環回復了體力|從根部吸取了養分)`),
  r('volatile', `^${W}(?:蓄力了${N}次|的蓄力效果用完了|正在忍耐|的忍耐被解除了)`),
  r('volatile', `^識破了${W}的原形|^${W}將目標對準了${W2}`),
  r('volatile', `^${W}(?:獲得了魔法反射的效果|正在觀察對手的動向)|^${W}搶奪了${W2}的招式`),
  r('volatile', `^因為怨念[，,]${W}失去了|^削減了${W}的`),
  r('volatile', `^向${W}拋灑了粉塵|^和.+?起了反應[，,]粉塵爆炸了|^因為輸電`),
  r('volatile', `^${W}中了佯攻|^火花也飛濺到了${W}的身上|^金幣散落一地`),

  // ---- weather, terrain, rooms, screens, hazards ----
  r('terrain', /^腳下青草如茵[！!]/, { terrain: 'grassy' }),
  r('terrain', /^腳下傳來了奇妙的感覺[！!]/, { terrain: 'psychic' }),
  r('terrain', /^腳下電[光流]飛閃[！!]/, { terrain: 'electric' }),
  r('terrain', /^腳下霧氣繚繞[！!]/, { terrain: 'misty' }),
  r('terrain-end', /^腳下的(?:青?草|霧|電|奇妙).*(?:消失|恢復)/),
  r('terrain-block', `^${W}正受到(?:電氣|薄霧|精神)場地的保護`),
  // Trick Room: "烏賊王扭曲了時空！" when set, "扭曲的時空復原了！" when it ends (seen in live-2).
  r('trick-room', `^${W}扭曲了時空[！!]`),
  r('trick-room-end', /^扭曲的時空復原了/),
  r('weather', /^開始下雨了[！!]/, { weather: 'rain', resolves: false }),
  r('weather', /^日照變強了[！!]/, { weather: 'sun', resolves: false }),
  r('weather', /^開始[刮颳]沙暴了[！!]/, { weather: 'sand', resolves: false }),
  r('weather', /^開始下雪了[！!]/, { weather: 'snow', resolves: false }),
  r('weather-end', /^(?:雨停了|日照復原了|沙暴停止了|雪停了|雪不下了|冰雹不下了)/),
  r('weather-suppressed', /^天氣的影響消失了/),
  r('tailwind', `^從${TEAM}身後吹起了順風`),
  r('tailwind-end', `^${TEAM}的順風停止了`),
  r('screen', `^(?<screen>反射壁|光牆|極光幕)使${TEAM}的(?:物理|特殊|物理和特殊)抗性提高了`),
  r('screen-end', `^${TEAM}的(?<screen>反射壁|光牆|極光幕)消失了`),
  r('side', `^${TEAM}被(?:白霧|神秘之幕)包圍了|^因幸運咒語的力量`),
  r('side-end', `^包圍${TEAM}的(?:白霧|神秘之幕)消失了|^${TEAM}的幸運咒語解除了`),
  r('side-block', `^${W}正受到(?:白霧|神秘之幕)的保護`),
  r('side', `^${TEAM}周圍被火海包圍了|^彩虹出現在了${TEAM}上空|^${TEAM}周圍開展出了濕地`),
  r('court-change', `^${W}交換了雙方的場地效果`),
  r('gravity', /^重力變強了/),
  r('gravity-end', /^重力復原了/),
  r('cant-move', `^${W}因重力`),
  r('room', /^憑空製造出了/),
  r('room-end', /^(?:奇妙|魔法)空間被解除/),
  r('hazard', `(?:散落著(?:撒菱|毒菱)|周圍開始浮現出尖銳的岩石|腳下張開了黏黏網)`),
  r('hazard-end', `(?:腳下的(?:撒菱|毒菱|黏黏網)|周圍的隱形岩)消失不見了|^大掃除完畢`),

  // ---- abilities with their own line (most only show a banner) ----
  r('ability-note', `^複製了${W}的(?<ability>[^！!]{2,8})[！!]`),
  r('frisk', `^${W}察覺到了${W2}的${ITEM}[！!]`),
  r('ability-note', `^讀取了${W}的${MOVE}[！!]`), // Forewarn
  r('ability', `^${W}發抖了`, { ability: 'Anticipation' }),
  r('ability', `^${W}釋放著壓迫感`, { ability: 'Pressure' }),
  r('ability', `^${W}打破了常規`, { ability: 'Mold Breaker' }),
  r('ability-note', `^${W}釋放著(?:濺射|熾焰|妖精|暗黑)氣場|^${W}壓制了所有氣場`),
  r('ability', `^${W}的火焰威力提高了`, { ability: 'Flash Fire' }),
  r('ability-note', `^${W}吸引了攻擊`), // Lightning Rod / Storm Drain: the banner names it
  r('ability-note', /^畫皮變成了替身/),
  r('ability-end', `^${W}的畫皮脫落了`, { ability: 'Disguise' }),
  r('ability-note', `^${W}作為發號施令者被${W2}吞下去了`),
  r('ability-note', `^${W}受到${MOVE}而充電了`),
  r('item-ability', `^${W}用(?<item>驅勁能量)發動了(?<ability>古代活性|夸克充能)`),
  r('ability-note', `^${W}(?:用大晴天|透過電氣場地)發動了(?:古代活性|夸克充能)`),
  r('ability-note', `^${W}的(?:古代活性|夸克充能)效果消失了`),
  r('ability-note', /使古代的脈動狂暴起來|使未來的機關躍動起來/),
  r('ability-note', `^${TEAM}因太緊張而無法食用樹果`), // Unnerve
  r('item', `^${W}(?:收穫了|撿來了)${ITEM}[！!]`),
  r('ability-note', `^${W}喝光了${W2}泡的茶`),
  r('ability-note', /^(?:周圍充滿了化學變化氣體|化學變化氣體的效果消失了)/),
  r('ability', `^${W}(?:無法拿出|恢復了)平時的水準`, { ability: 'Slow Start' }),
  r('ability-note', `^${W}的蜜散發出甜甜的氣味`),
  r('ability-note', `^因為${W}的災禍之[玉簡劍鼎]`),
  r('ability', `^${W}從被打倒的夥伴那裡得到了力量`, { ability: 'Supreme Overlord' }),
  r('item', `^速擊使${W}行動變快了`),
  r('cant-move', `^${W}無法使用${MOVE}[！!]`), // Armor Tail, Queenly Majesty, Dazzling; generic "can't use"
  r('ability-block', `^${W}(?:正受到(?:芳香幕|花幕)的保護|因甜幕而不會睡著|用吸盤吸住了)|^無法奪取${W}的道具`),
  r('ability-end', `^${W}造成的幻覺解除了`, { ability: 'Illusion' }),
  r('transform', `^${W}的樣子發生了變化`),
  r('type-change', `^${W}(?:變成了|增加了)(?<type>[^屬！!]{1,4})屬性`),
  r('ability-note', `^${W}的特性變成(?<ability>[^！!]{2,8})了|^${W}被染上了甩不掉的氣味|^繼承了${W}的`),
  r('ability-swap', `^${W}互換了各自的特性|^${W}的特性變得無效了`),
  r('ability-note', `^${W}讓[碧礎灶井]之假面綻放光輝`),
  r('ability-note', `^${W}(?:渾身充滿了牽絆之力|變身成了)`),

  // ---- items ----
  r('item-restore', `^${W}用(?<item>[^！!]{2,10}?)復原了能力[！!]`), // White Herb
  r('item', `^${W}使用(?<item>模仿香草)[，,]模仿了對手的能力變化`),
  r('item', `^${W}用(?<item>心靈香草)`),
  r('item', `^${W}靠著(?<item>氣球)浮在了空中`),
  r('item-end', `^${W}的(?<item>氣球)破了`),
  r('heal', `^${W}用${ITEM}回復了(?:少許|體力)`),
  r('item', `^${W}猛地向${W2}出示了(?<item>紅牌)`),
  r('item', `^${W}用(?<item>蘋野果)回復了`),
  r('item', `^${W}用了(?<item>強力香草)後`),
  r('item', `^${W}用了(?<item>釋陀果|先制之爪)後[，,]行動變快了`),
  r('item-remove', `^${W2}拍落了${W}的${ITEM}[！!]`),
  r('item-steal', `^${W2}從${W}那裡(?:奪取|獲得)了${ITEM}[！!]`),
  r('item-steal', `^奪取了${W}的${ITEM}[！!]`),
  r('item-steal', `^${W2}奪取並吃掉了${ITEM}[！!]`),
  r('item-remove', `^${W}的${ITEM}被燒掉了|^${W2}把${W}的${ITEM}融化了`),
  r('item-obtain', `^${W}獲得了${ITEM}[！!]`),
  r('item-note', `^${W}投擲了${ITEM}[！!]`),

  // ---- other moves ----
  r('heal', `^${W}的體力回復了`),
  r('heal', `^${W}的祈願實現了|^治癒之願在${W}身上實現了|^${W}被神秘的月光包圍了|^${W}復活並能夠繼續戰鬥了`),
  r('cant-move', `^${W}因攻擊的反作用力而無法動彈`),
  r('cant-move', `^${W}(?:聚氣時受到干擾|正在偷懶)`),
  r('charging', `^${W}(?:聚精會神了起來|設下了陷阱甲殼|的陷阱甲殼沒有被觸發|開始給鳥嘴加熱了|高高地跳了起來|鑽進了地下|潛入了水中|飛向了高空|的身影瞬間消失了|吸收了光線|正在積蓄力量|把頭縮了進去|被冷光包圍了|被冰凍的空氣包圍了|吸收了電力|湧起了宇宙的力量)|^強光包圍了${W}|周圍的空氣產生了旋渦|將.+?帶上了高空`),
  r('charging', `^${W}(?:變得身輕如燕了|開始充電了|現在幹勁十足|集中了精神)`),
  r('struggle', `^${W}沒有可用來施展的招式`),
  r('pain-split', /^均分了彼此的體力/),
  r('move-note', /^自然之力變成了/),
  r('move-note', `^${W}將${MOVE}反射了回去|^${W}(?:學會了${MOVE}|對.+?進行了寫生)`),

  // ---- end of match ----
  r('win', /^成功戰勝了(?<player>.+?)[！!]/),
  r('lose', /^(?:輸給了|敗給了)(?<player>.+?)[！!]/),
  // A loss can also read "打敗了！" (seen after a forfeit, live-2).
  r('lose', /打敗了[！!]$/),
  r('draw', /^平局/),
  // "有一方選擇了投降。": followed by the win or loss line, which carries the result.
  r('forfeit', /^有一方選擇了投降/),
  { kind: 'wait', re: /^正在等待/, resolves: false },
].flat();

export const STAT_NAMES = { 攻擊: 'atk', 防禦: 'def', 特攻: 'spa', 特防: 'spd', 速度: 'spe', 命中率: 'accuracy', 閃避率: 'evasion' };
// "已經無法再提高了" / "無法再降低了" change nothing (amount 0 is dropped).
export const STAT_AMOUNTS = [
  [/無法再/, 0],
  [/(?:極大幅|顯著)提高/, 3], [/大幅提高/, 2], [/提高/, 1],
  [/(?:極大幅|顯著)降低/, -3], [/大幅降低/, -2], [/降低/, -1],
];
export const TERRAIN_MESSAGES = TEMPLATES.filter((t) => t.kind === 'terrain');
export const WEATHER_MESSAGES = TEMPLATES.filter((t) => t.kind === 'weather');

// The lines that end a game, in both languages.
export const END_KINDS = ['win', 'lose', 'lost', 'forfeit'];
// Whether the lines of the message box, as read, are one of them (zh-TW; the English profiles show no team preview, so
// their reader does not ask). A line with fewer than two Chinese characters or three letters is scenery beside the text.
export function endsGame(lines) {
  const text = lines.map((l) => l.replace(/\s+/g, '')).filter((l) => /[㐀-鿿].*[㐀-鿿]|[A-Za-z]{3}/.test(l)).join('');
  return END_KINDS.includes(TEMPLATES.find((tp) => tp.re.test(text))?.kind);
}
