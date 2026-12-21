// English battle message templates (Pokémon Champions broadcast, spectator view from one player's side).
// Same kinds as templates.mjs; order matters: first match wins. Collected from the OCR of the 2027 Gdańsk
// Regional Top 8 broadcast (floette/window2.ts), the template audit of 2026-12-17 (workhub M-20261217-03:
// main-series battle text checked against Champions broadcasts) and the Las Vegas final (M-20261217-02).
// OCR noise tolerated: ' or ’, optional spaces, ! or . at the end where the game may use either.
// `resolves`: the message only appears during turn resolution (used to split turns).
// Kinds with no case in parse.mjs are recognised (not "unmatched") and help split turns, but log no event.
const NAME = "[A-Z][A-Za-z0-9.'’%:\\- ]{1,40}?";
const W = `(?<who>(?:[Tt]he opposing )?${NAME})`;
const W2 = `(?<who2>(?:[Tt]he opposing )?${NAME})`;
const S = "['’‘`]s";
const AP = "['’‘`]";
const E = '[!.]';
const STAT = 'Attack|Defense|Sp\\. ?Atk|Sp\\. ?Def|Speed|accuracy|evasiveness';
const STATS = `(?<stats>(?:${STAT})(?:(?:,| and|, and) (?:${STAT}))*)`;
const TEAM = '(?<team>[Yy]our|[Tt]he opposing) (?:team|side)';
const ITEM = "(?<item>[A-Z][A-Za-z'’\\- ]+?)";
const MOVE = "(?<move>[A-Za-z0-9'’\\- ]+?)";
const re = (s) => new RegExp(s);
const r = (kind, src, extra = {}) => ({ kind, re: typeof src === 'string' ? re(src) : src, resolves: true, ...extra });

export const TEMPLATES = [
  { kind: 'leads', re: /^(?<player>.+?) sent out (?<who>.+?) and (?<who2>.+?)!/, resolves: false },
  { kind: 'leads', re: /^Go! (?<who>.+?) and (?<who2>.+?)!/, resolves: false },
  // "…is reacting to Liam's Omni Ring!" (the own player's name may be Japanese and OCR to junk)
  r('mega-trigger', `^${W}${S} (?<item>[A-Za-z ]+?) is reacting to (?<player>.*?)(?:${S})? \\S* ?Ring!`),
  r('mega', `^${W} has Mega Evolved(?: into Mega (?<form>[^!.]+))?`),
  r('move', `^${W} used ${MOVE}!`),
  r('faint', `^${W} fainted${E}`),
  r('withdraw-opp', /^(?<player>.+?) withdrew (?<who>[^!]+)!/),
  r('withdraw-you', /^(?<who>[A-Z][A-Za-z0-9.'’\- ]{1,20}), come back!/),
  // U-turn, Volt Switch, Parting Shot…: "Venusaur went back to Liam!" (a send-out follows)
  r('return', `^${W} went back to (?<player>.+?)!`),
  r('sendout-you', /^(?:Go!|Go for it!|You're in charge,|Just a little more! Hang in there,|Your foe's weak! Get 'em,) (?<who>[^!]+)!/),
  r('sendout-opp', /^(?<player>.+?) sent out (?<who>[^!]+)!/),
  // Roar, Whirlwind, Dragon Tail, Circle Throw, Red Card.
  r('drag-out', `^${W} was dragged out${E}`),
  r('effect', `^It${S} (?:super|extremely) effective on ${W}[!.…]`, { effect: 'super' }),
  r('effect', `^It${S} mostly ineffective on ${W}[!.…]`, { effect: 'resisted' }),
  r('effect', `^It${S} not very effective on ${W}[!.…]`, { effect: 'resisted' }),
  r('effect', `^It doesn${AP}t affect ${W}[!.…]`, { effect: 'immune' }),
  // Without a target (single-target moves): the target is the last move's.
  r('effect-bare', `^It${S} (?:super|extremely|not very) effective[!.…]`),
  r('effect-bare', `^It${S} mostly ineffective[!.…]`),
  r('crit', `^A critical hit on ${W}!`),
  r('crit', /^A critical hit!/),
  r('ohko', /^It['’‘`]s a one-hit KO!/),

  // ---- end-of-turn and status damage: before recoil, which used to take "was hurt by its poisoning" ----
  r('status-damage', `^${W} was hurt by (?:its )?(?<status>poisoning|poison|burn)${E}`),
  r('weather-damage', `^${W} is buffeted by the sandstorm${E}`, { weather: 'sand' }),
  r('hazard-damage', `^Pointed stones dug into ${W}${E}`, { hazard: 'Stealth Rock' }),
  r('hazard-damage', `^${W} (?:was|is) hurt by the spikes${E}`, { hazard: 'Spikes' }),
  r('hazard-trigger', `^${W} was caught in a sticky web${E}`, { hazard: 'Sticky Web' }),
  // Rocky Helmet (the holder is who2) and Sticky Barb / Life Orb (its own item).
  r('item-damage', `^${W} was hurt by ${W2}${S} (?<item>Rocky Helmet)${E}`),
  r('item-damage', `^${W} was hurt by its ${ITEM}${E}`),
  r('volatile-damage', `^${W}${S} health is sapped by Leech Seed${E}`, { cause: 'leech-seed' }),
  r('volatile-damage', `^${W} is afflicted by the curse${E}`, { cause: 'curse' }),
  r('volatile-damage', `^${W} is locked in a nightmare${E}`, { cause: 'nightmare' }),
  r('volatile-damage', `^${W} is tormented${E}`, { cause: 'bad-dreams' }),
  r('volatile-damage', `^${W} is hurt by ${MOVE}${E}`, { cause: 'bound' }),
  r('confusion-damage', /^It hurt itself in its confusion/),
  r('drain', `^${W} had its energy drained${E}`),
  r('crash-damage', `^${W} kept going and crashed${E}`),
  // Rough Skin, Iron Barbs, Aftermath, Innards Out: the banner names the ability.
  r('ability-damage', `^${W} was hurt${E}$`),
  r('recoil', `^${W} (?:lost some of its HP|was damaged by the recoil)`),

  r('item-reveal', `^${W}${S} ${ITEM} (?:lessened the damage|weakened the damage)`),
  r('fail', /^But (?:it failed|nothing happened|there was no target)/),
  r('fail', `^${W}${S} HP is full${E}`),
  // Wide Guard / Quick Guard / Crafty Shield: the set-up line names a side, the block line a Pokémon.
  r('guard-up', `^(?<guard>Wide Guard|Quick Guard|Crafty Shield) protected ${TEAM}${E}`),
  r('protected', `^(?:Wide Guard|Quick Guard|Crafty Shield) protected ${W}${E}`),
  r('protected', `^${W} protected itself${E}`),
  r('protect-up', `^${W} braced itself${E}`),
  r('protect-break', `^It broke through ${W}${S} protection${E}`),
  r('feint', `^${W} fell for the feint${E}`),
  r('miss', `^${W} avoided the attack${E}`),
  r('miss', `^${W}${S} attack missed${E}`),
  r('endured', `^${W} endured the hit${E}`),
  r('item-endure', `^${W} (?:hung on using its|survived thanks to(?: its)?) (?<item>Focus (?:Sash|Band))${E}`),

  // ---- stats ----
  // Rises put the adverb after the verb ("rose sharply"), drops before it ("harshly fell"); OCR may swap a drop's.
  r('stat', `^${W}${S} ?${STATS} ?(?<change>rose(?: sharply| drastically)?|(?:harshly |severely )?fell(?: harshly| severely)?|won${AP}t go any (?:higher|lower))${E}`),
  r('stat', `^${W}${S} ?${STATS} was heightened${E}`, { heightened: true }),
  // Gen 9 item boosts: "The Weakness Policy sharply raised Venusaur's Attack!"
  r('item-stat', `^The ${ITEM} (?<change>(?:sharply |drastically )?raised|(?:harshly |severely )?lowered) ${W}${S} ?${STATS}${E}`),
  r('stat-max', `^${W} (?:cut its own HP and )?max(?:imiz)?ed its (?<stats>Attack)${E}`),
  r('stat-block', `^${W}${S} (?:(?<stats>${STAT}) was|stats were) not lowered${E}`),
  r('stat-clear', /^All stat changes were eliminated/),
  r('stat-clear', `^${W}${S} stat changes were removed${E}`),
  r('stat-invert', `^All stat changes on ${W} were inverted${E}`),
  r('stat-swap', `^${W} switched (?:its Attack and Defense|stat changes with its target|all changes to its .+? with its target|Speed with its target)${E}`),
  r('stat-share', `^${W} shared its (?:power|guard) with the target${E}`),
  r('stat-copy', `^${W} copied ${W2}${S} stat changes${E}`),

  // ---- status ----
  r('status', `^${W} (?:fell asleep|is already asleep|slept and became healthy)${E}`, { status: 'slp' }),
  r('cant-move', `^${W} is fast asleep${E}`, { status: 'slp' }),
  r('status-end', `^${W}${S} ${ITEM} woke it up${E}`, { status: 'slp' }),
  r('status-end', `^${W} woke up${E}`, { status: 'slp' }),
  r('status', `^${W} (?:was burned(?: by the ${ITEM})?|is already burned)${E}`, { status: 'brn' }),
  r('status-end', `^${W}${S} (?:burn was healed|${ITEM} healed its burn)${E}`, { status: 'brn' }),
  r('status', `^${W} is (?:paralyzed, so it may be unable to move|already paralyzed)${E}`, { status: 'par' }),
  r('cant-move', `^${W} is paralyzed${E}`, { status: 'par' }),
  r('cant-move', /^It can['’‘`]t move/),
  r('status-end', `^${W}(?: was cured of paralysis|${S} ${ITEM} cured its paralysis)${E}`, { status: 'par' }),
  r('status', `^${W} (?:was|is already) frozen solid${E}`, { status: 'frz' }),
  r('cant-move', `^${W} is frozen solid${E}`, { status: 'frz' }),
  r('status-end', `^${W}(?: thawed out|${S} ${ITEM} (?:defrosted it|melted the ice))${E}`, { status: 'frz' }),
  r('status', `^${W} was badly poisoned(?: by (?:the )?${ITEM})?${E}`, { status: 'tox' }),
  r('status', `^${W} (?:was poisoned(?: by (?:the )?${ITEM})?|is already poisoned)${E}`, { status: 'psn' }),
  r('status-end', `^${W}(?: was cured of its poisoning|${S} ${ITEM} cured its poison(?:ing)?)${E}`, { status: 'psn' }),
  r('status-cure-all', /^(?:A soothing aroma wafted through the area|A bell chimed)/),

  // ---- volatile conditions ----
  r('volatile', `^${W} grew drowsy${E}`, { effect: 'yawn' }),
  r('volatile', `^${W} (?:became confused(?: due to fatigue)?|is already confused)${E}`, { effect: 'confusion' }),
  r('confused', `^${W} is confused${E}`),
  r('volatile-end', `^${W}(?: snapped out of|${S} ${ITEM} snapped it out of) its confusion${E}`, { effect: 'confusion' }),
  r('volatile', `^${W} (?:fell in love|is in love with .+?)${E}`, { effect: 'infatuation' }),
  r('cant-move', `^${W} is immobilized by love${E}`),
  r('volatile-end', `^${W} got over its infatuation${E}`, { effect: 'infatuation' }),
  r('volatile', `^${W} (?:was (?:wrapped|squeezed) by|became trapped (?:in|by)|has been afflicted with an infestation by|got trapped by a snap trap|got caught in the vortex|was trapped (?:in|by)|was caught in)`, { effect: 'bound' }),
  r('volatile', `^${W2} clamped down on ${W}${E}`, { effect: 'bound' }),
  r('volatile', `^${W} was seeded${E}`, { effect: 'leech-seed' }),
  r('volatile-end', `^${W} was freed from ${MOVE}${E}`),
  r('volatile', `^${W2} cut its own HP and put a curse on ${W}${E}`, { effect: 'curse' }),
  r('volatile', /^All Pok.mon that heard the song will faint in three turns/, { effect: 'perish-song' }),
  r('perish-count', `^${W}${S} perish count fell to (?<n>[0-9])${E}`),
  r('volatile', `^${W} fell for the taunt${E}`, { effect: 'taunt' }),
  r('volatile-end', `^${W} shook off the taunt${E}`, { effect: 'taunt' }),
  r('cant-move', `^${W} can${AP}t use ${MOVE} after the taunt${E}`),
  r('volatile', `^${W} was subjected to torment${E}`, { effect: 'torment' }),
  r('volatile-end', `^${W} is no longer tormented${E}`, { effect: 'torment' }),
  r('volatile', `^${W}${S} ${MOVE} was [Dd]isabled(?: thanks to Cursed Body)?${E}`, { effect: 'disable' }),
  r('volatile-end', `^${W}${S} move is no longer disabled${E}`, { effect: 'disable' }),
  r('volatile', `^${W} was prevented from healing${E}`, { effect: 'heal-block' }),
  r('volatile-end', `^${W}${S} Heal Block wore off${E}`, { effect: 'heal-block' }),
  r('cant-move', `^${W} can${AP}t use ${MOVE} because of (?:Heal Block|gravity)${E}`),
  r('volatile', `^${W} can${AP}t use items anymore${E}`, { effect: 'embargo' }),
  r('volatile-end', `^${W} can use items again${E}`, { effect: 'embargo' }),
  r('volatile', `^${W} levitated with electromagnetism${E}`, { effect: 'magnet-rise' }),
  r('volatile-end', `^${W}${S} electromagnetism wore off${E}`, { effect: 'magnet-rise' }),
  r('volatile', `^${W} (?:planted its roots|is anchored in place with its roots)${E}`, { effect: 'ingrain' }),
  r('heal', `^${W} absorbed nutrients with its roots${E}`),
  r('volatile', `^${W} surrounded itself with a veil of water${E}`, { effect: 'aqua-ring' }),
  r('heal', `^A veil of water restored ${W}${S} HP${E}`),
  r('volatile', `^${W} put in a substitute${E}`, { effect: 'substitute' }),
  r('substitute-damage', `^The substitute took damage for ${W}${E}`),
  r('volatile-end', `^${W}${S} substitute faded${E}`, { effect: 'substitute' }),
  r('volatile', `^${W} must do an encore${E}`, { effect: 'encore' }),
  r('volatile-end', `^${W} ended its encore${E}`, { effect: 'encore' }),
  r('volatile-end', `^${W}${S} encore ended${E}`, { effect: 'encore' }),
  r('volatile', `^${W} sealed any moves its target shares with it${E}`, { effect: 'imprison' }),
  r('cant-move', `^${W} can${AP}t use its sealed ${MOVE}${E}`),
  r('volatile', `^${W} began having a nightmare${E}`, { effect: 'nightmare' }),
  r('volatile', `^${W} can no longer escape(?: because .+?)?${E}`, { effect: 'trapped' }),
  r('volatile', `^${W} (?:is hoping to take its attacker down with it)${E}`, { effect: 'destiny-bond' }),
  r('destiny-bond', `^${W} took its attacker down with it${E}`),
  r('volatile', `^${W} caused an uproar${E}`, { effect: 'uproar' }),
  r('block', /^But the uproar kept .+? awake/),
  r('volatile-end', `^${W} calmed down${E}`, { effect: 'uproar' }),
  r('cant-move', `^The effects of Throat Chop prevent ${W} from using certain moves${E}`),

  // ---- weather, terrain, rooms, screens, hazards ----
  r('terrain', /^Grass grew to cover the battlefield!/, { terrain: 'grassy' }),
  r('terrain', /^The battlefield got weird!/, { terrain: 'psychic' }),
  r('terrain', /^An electric current (?:ran|runs) across the battlefield!/, { terrain: 'electric' }),
  r('terrain', /^Mist swirled (?:about|around) the battlefield!/, { terrain: 'misty' }),
  r('terrain-end', /^The (?:grass|mist|electricity|weirdness) disappeared from the battlefield/),
  r('terrain-block', `^${W} (?:is protected by the (?<terrain>Electric|Psychic|Misty) Terrain|surrounds itself with a protective mist)${E}`),
  r('trick-room', `^${W} twisted the dimensions${E}`),
  r('trick-room-end', /^The twisted dimensions returned to normal/),
  r('weather', /^It started to rain!/, { weather: 'rain', resolves: false }),
  r('weather', /^The sunlight turned harsh!/, { weather: 'sun', resolves: false }),
  r('weather', /^A sandstorm kicked up!/, { weather: 'sand', resolves: false }),
  r('weather', /^It started to snow!/, { weather: 'snow', resolves: false }),
  // End-of-turn reminders: the weather is still up.
  r('weather', /^Rain continues to fall/, { weather: 'rain' }),
  r('weather', /^The sunlight is strong/, { weather: 'sun' }),
  r('weather', /^The sandstorm (?:is raging|rages)/, { weather: 'sand' }),
  r('weather', /^Snow continues to fall/, { weather: 'snow' }),
  r('weather-end', /^(?:The rain stopped|The harsh sunlight faded|The sandstorm subsided|The snow stopped)/),
  r('weather-suppressed', /^The effects of the weather disappeared/),
  r('tailwind', `^(?:A tailwind started blowing on|The [Tt]ailwind blew from behind) ${TEAM}${E}`),
  r('tailwind-end', `^${TEAM}${S} [Tt]ailwind petered out${E}`),
  r('screen', `^(?<screen>Reflect|Light Screen|Aurora Veil) made ${TEAM} stronger against (?:physical|special|physical and special) moves${E}`),
  r('screen-end', `^${TEAM}${S} (?<screen>Reflect|Light Screen|Aurora Veil) wore off${E}`),
  r('screen-break', `^${W} shattered ${TEAM}${S} protections${E}`),
  r('side', `^${TEAM} (?:cloaked itself in a mystical veil|became shrouded in mist)${E}`),
  r('side-end', `^${TEAM} is no longer protected by (?:Safeguard|mist)${E}`),
  r('side', `^Lucky Chant shielded ${TEAM} from critical hits${E}`),
  r('side-end', `^${TEAM}${S} Lucky Chant wore off${E}`),
  r('side-block', `^${W} is protected by (?:Safeguard|the mist)${E}`),
  r('gravity', /^Gravity intensified/),
  r('gravity-end', /^Gravity returned to normal/),
  r('gravity-fall', `^${W} fell from the sky due to (?:the )?gravity${E}`),
  r('room', /^It created a bizarre area in which/),
  r('room-end', /^(?:Wonder|Magic) Room wore off/),
  r('hazard', `^(?:Pointed stones float in the air around|(?:Toxic |Poison )?[Ss]pikes were scattered (?:on the ground )?all around|A sticky web has been laid out (?:on the ground )?around) ${TEAM}${E}`),
  r('hazard-end', `^The (?:pointed stones|spikes|sticky web|toxic spikes|poison spikes) (?:has |have )?disappeared from (?:the ground )?(?:all )?around ${TEAM}${E}`),

  // ---- abilities with their own line (most only show a banner) ----
  r('ability-block', `^${W} (?:is protected by an aromatic veil|surrounded itself with a veil of petals|can${AP}t fall asleep due to a veil of sweetness)${E}`),
  r('ability-block', `^${W}${S} item cannot be removed${E}`),
  r('ability-block', `^${W} is anchored in place with its suction cups${E}`),
  r('cant-move', `^${W} cannot use ${MOVE}${E}`), // Armor Tail, Queenly Majesty, Dazzling block a priority move
  r('type-change', `^${W} transformed into the (?<type>[A-Za-z]+) type${E}`),
  r('type-change', `^${W}${S} (?<ability>[A-Za-z ]+?) made it the (?<type>[A-Za-z]+) type${E}`),
  r('transform', `^${W} transformed into ${W2}${E}`),
  r('ability-end', `^${W}${S} illusion wore off${E}`, { ability: 'Illusion' }),
  r('ability-note', /^Its disguise served it as a decoy/),
  r('ability-end', `^${W}${S} disguise was busted${E}`, { ability: 'Disguise' }),
  r('ability-end', `^${W}${S} ice face was busted${E}`, { ability: 'Ice Face' }),
  r('ability', `^${W} became fully charged due to its bond with its Trainer${E}`, { ability: 'Battle Bond' }),
  r('ability', `^${W} shuddered${E}`, { ability: 'Anticipation' }),
  r('ability-note', `^${W}${S} ${MOVE} was revealed${E}`), // Forewarn
  r('frisk', `^${W} frisked ${W2} and found its ${ITEM}${E}`),
  r('ability-note', `^${TEAM} is too nervous to eat Berries${E}`), // Unnerve
  r('ability', `^${W} is exerting its pressure${E}`, { ability: 'Pressure' }),
  r('ability', `^${W} breaks the mold${E}`, { ability: 'Mold Breaker' }),
  r('ability', `^The (?:harsh sunlight|Electric Terrain) activated ${W}${S} (?<ability>Protosynthesis|Quark Drive)${E}`),
  r('item-ability', `^${W} used its (?<item>Booster Energy) to activate its (?<ability>Protosynthesis|Quark Drive)${E}`),
  r('ability', `^${W} gained strength from the fallen${E}`, { ability: 'Supreme Overlord' }),
  r('ability', `^${W} (?:turned the sunlight harsh|basked in the sunlight), sending its ancient pulse into a frenzy${E}`, { ability: 'Orichalcum Pulse' }),
  r('ability', `^${W} (?:turned the ground into Electric Terrain|used the Electric Terrain to energize its futuristic engine)`, { ability: 'Hadron Engine' }),
  r('ability-note', `^Being hit by ${MOVE} charged ${W} with power${E}`),
  r('ability-note', `^${W} acquired (?<ability>[A-Za-z'’\\- ]+?)${E}`),
  r('ability-note', `^${W} is radiating an? (?:fairy|dark|bursting|blazing) aura${E}`),
  r('ability-note', `^${W}${S} (?<ability>[A-Za-z ]+? of Ruin) weakened the (?:${STAT}) of all surrounding Pok.mon${E}`),
  r('ability-note', /^(?:Neutralizing gas filled the area|The effects of the neutralizing gas wore off)/),
  r('ability', `^${W} can${AP}t get it going${E}`, { ability: 'Slow Start' }),
  r('ability', `^${W} is drowsing${E}`, { ability: 'Comatose' }),
  r('ability-note', `^${W} took the attack${E}`),
  r('ability-swap', `^${W} swapped Abilities with its target${E}`),
  r('ability-swap', `^${W}${S} Ability was suppressed${E}`),

  // ---- items ----
  r('item', `^${W} floats in the air with its (?<item>Air Balloon)${E}`),
  r('item-end', `^${W}${S} (?<item>Air Balloon) popped${E}`),
  r('item', `^\\(?${W} ate its ${ITEM}${E}\\)?`),
  r('item-switch', `^${W} is switched out (?:with|by) the (?<item>Eject (?:Button|Pack))${E}`),
  r('item', `^${W} held up its (?<item>Red Card) against .+?${E}`),
  r('item', `^${W} can act faster than normal, thanks to its ${ITEM}${E}`),
  r('item', `^${W} became fully charged due to its (?<item>Power Herb)${E}`),
  r('item', `^${W} restored PP to its (?:move )?${MOVE} using its ${ITEM}${E}`),
  r('item-restore', `^${W} returned its (?:lowered )?stats to normal using its ${ITEM}!`),
  r('heal', `^${W} restored (?:a little )?HP using its ${ITEM}${E}`),
  r('item-remove', `^${W2} knocked off ${W}${S} ${ITEM}${E}`),
  r('item-steal', `^${W2} stole ${W}${S} ${ITEM}${E}`),
  r('item-remove', `^${W} lost its ${ITEM}${E}`),
  r('item-swap', `^${W} switched items with its target${E}`),
  r('item-obtain', `^${W} obtained an? ${ITEM}${E}`),

  // ---- other moves ----
  r('heal', `^${W}(?:${S} HP was restored| had its HP restored| restored (?:a little )?HP)`),
  r('heal', `^${W}${S} wish came true${E}`),
  r('heal', `^The healing wish came true for ${W}${E}`),
  r('heal', `^${W} became cloaked in mystical moonlight${E}`),
  r('flinch', `^${W} flinched`),
  r('cant-move', `^${W} must recharge${E}`),
  r('charging', `^${W} (?:is storing energy|absorbed (?:sun)?light|began charging power|is tightening its focus|flew up high|dug a hole|hid underwater|sprang up|vanished instantly)${E}`),
  r('cant-move', `^${W} lost its focus and couldn${AP}t move${E}`),
  r('struggle', `^${W} has no moves left${E}`),
  r('hit-count', /^(?:The Pok.mon was hit|Hit) (?<n>[0-9]+) times?/),
  r('helping-hand', `^${W} is ready to help ${W2}${E}`),
  r('move-note', `^${W} took the kind offer${E}`),
  r('move-note', `^${W}${S} move was postponed${E}`),
  r('follow-me', `^${W} became the center of attention${E}`),
  r('pain-split', /^The battlers shared their pain/),
  r('future-attack', `^${W} (?:foresaw an attack|chose Doom Desire as its destiny)${E}`),
  r('future-attack', `^${W} took the (?:Future Sight|Doom Desire) attack${E}`),
  r('move-note', `^${W} (?:snatched .+?${S} move|shrouded itself with Magic Coat|followed .+?${S} instructions|(?:learned|sketched) ${MOVE})${E}`),
  r('move-note', /^(?:Magnitude [0-9]+|Coins were scattered everywhere)/),
  r('ally-switch', `^${W} and ${W2} switched places${E}`),

  // ---- end of match ----
  r('win', /^You defeated (?<player>.+?)!/),
  r('lose', /^You lost to (?<player>.+?)!/),
  r('draw', /^The battle ended in a (?:draw|tie)/),
  r('time-up', /^Time['’‘`]s up/),
  // Broadcast: "Liam lost!" / "Liam won the battle!" and "The battle has ended due to a forfeit." (winner unknown)
  r('won', /^(?<player>[^!]{1,30}) won the battle!/),
  r('lost', /^(?<player>[^!]{1,30}) lost!/),
  r('forfeit', /^The battle has ended due to a forfeit/),
  { kind: 'wait', re: /^Waiting for/, resolves: false },
];

export const STAT_NAMES = { Attack: 'atk', Defense: 'def', 'Sp. Atk': 'spa', 'Sp.Atk': 'spa', 'Sp. Def': 'spd', 'Sp.Def': 'spd', Speed: 'spe', accuracy: 'accuracy', evasiveness: 'evasion' };
export const STAT_AMOUNTS = [
  [/rose drastically|drastically raised/, 3], [/rose sharply|sharply raised/, 2], [/rose|raised/, 1],
  [/severely (?:fell|lowered)|fell severely/, -3], [/harshly (?:fell|lowered)|fell harshly/, -2], [/fell|lowered/, -1],
];
