/**
 * 0.6.11 (owner, 24-12-2026: "geen herhaalde zinnen"): the other wordings of
 * each part of a message, next to the usual one, which stays where the
 * message is made. Every one says the same with the same values in it; what
 * stands between { } is filled in. Which one is used: `wording.ts`. An empty
 * list: always the usual sentence.
 *
 * Only words: no Homey, no state.
 */
export interface Words {
  readonly nl: readonly string[];
  readonly en: readonly string[];
  readonly nlFun: readonly string[];
  readonly enFun: readonly string[];
}

export const WORDINGS = {
  'live.charge': {
    nl: [
      'Het laden begint: de accu haalt {w} uit het net{why}.',
      'Vanaf nu laadt de accu met {w} uit het net{why}.',
      'De accu is begonnen met laden: {w} uit het net{why}.',
      'De accu wordt nu geladen met {w} uit het net{why}.',
      'Om te laden haalt de accu nu {w} uit het net{why}.',
      'De accu gaat nu laden, met {w} uit het net{why}.',
      'Op dit moment laadt de accu met {w} uit het net{why}.',
      'Er gaat nu {w} uit het net naar de accu{why}.',
    ],
    en: [
      'Charging has begun: the battery is taking {w} from the grid{why}.',
      'As of now the battery is charging from the grid at {w}{why}.',
      'The battery is now drawing {w} from the grid to charge{why}.',
      'The battery has started charging from the grid at {w}{why}.',
      'Power from the grid is now charging the battery at {w}{why}.',
      'The battery now starts charging, at {w} from the grid{why}.',
      'Right now the battery is charging at {w} from the grid{why}.',
      'The grid is now sending {w} to the battery{why}.',
    ],
    nlFun: [
      'De accu ontvangt nu met open armen {w} uit het net{why}.',
      'De sluis gaat open: er stroomt nu {w} uit het net de accu in{why}.',
      'De accu vult nu z’n rugzak met {w} uit het net{why}.',
      'Kom maar op met die stroom! De accu haalt nu {w} uit het net{why}.',
      'De accu zuigt nu als een spons {w} uit het net{why}.',
      'Aan tafel! De accu krijgt nu {w} uit het net opgeschept{why}.',
      'De accu slaat nu z’n slag en haalt {w} uit het net{why}.',
      'De accu is aan het hamsteren geslagen: {w} uit het net{why}.',
    ],
    enFun: [
      'With open arms, the battery is now welcoming {w} from the grid{why}.',
      'The floodgates are open: the battery is now taking in {w} from the grid{why}.',
      'The battery is now filling its rucksack with {w} from the grid{why}.',
      'Bring it on! The battery is now taking {w} from the grid{why}.',
      'Like a sponge, the battery is now soaking up {w} from the grid{why}.',
      'Dinner is served! The battery is now tucking into {w} from the grid{why}.',
      'The battery is seizing its chance and taking {w} from the grid{why}.',
      'The battery is on a shopping spree: {w} from the grid{why}.',
    ],
  },
  'live.self': {
    nl: [
      'Het huis krijgt nu hulp van de accu (NOM){why}.',
      'De accu gaat nu het huis helpen (NOM){why}.',
      'Vanaf nu helpt de accu het huis (NOM){why}.',
      'De accu is het huis gaan helpen (NOM){why}.',
      'Op dit moment helpt de accu het huis (NOM){why}.',
    ],
    en: [
      'Keeping the meter near zero is now up to the battery{why}.',
      'The battery has started keeping the meter near zero{why}.',
      'As of now the battery keeps the meter near zero{why}.',
      'The battery now works to keep the meter near zero{why}.',
      'The battery’s job is now to keep the meter near zero{why}.',
    ],
    nlFun: [
      'De accu veert weer mee met het huis: hij helpt waar nodig en houdt de meter rond de 0 W{why}.',
      'De accu is weer badmeester van dienst: hij springt erin waar nodig en houdt het peil rond de 0 W{why}.',
      'De accu strijkt waar nodig de plooien weer glad en houdt de meter strak rond de 0 W{why}.',
      'De accu speelt weer voor butler: hij schiet toe waar nodig en waakt over de 0 W op de meter{why}.',
      'De accu brengt de weegschaal weer in evenwicht: een zetje waar nodig en de meter blijft rond de 0 W{why}.',
    ],
    enFun: [
      'The battery is the house’s shock absorber again, helping where needed and keeping the meter near zero{why}.',
      'The battery is on lifeguard duty again: it jumps in where needed and keeps the meter near zero{why}.',
      'The battery has the iron out again, smoothing wrinkles where needed to keep the meter near zero{why}.',
      'The battery is your butler again, stepping in where needed and keeping the meter near zero{why}.',
      'The battery is in goal again, diving wherever needed to keep the meter near zero{why}.',
    ],
  },
  'live.self_after_hold': {
    nl: [],
    en: [],
    nlFun: [
      'Stilstand is achteruitgang: de accu helpt weer mee waar nodig en houdt de meter rond de 0 W{why}.',
      'De accu kruipt weer uit z’n schulp en helpt waar nodig om de meter rond de 0 W te houden{why}.',
      'Lang genoeg op z’n handen gezeten: de accu steekt ze waar nodig weer uit de mouwen en houdt de meter rond de 0 W{why}.',
      'De bel gaat, pauze voorbij: de accu helpt weer mee waar nodig en mikt op 0 W op de meter{why}.',
      'De accu mag weer van stal: waar nodig trekt hij de kar en houdt hij de meter rond de 0 W{why}.',
    ],
    enFun: [
      'A charge is there to be spent: the battery is helping out again where needed and keeping the meter near zero{why}.',
      'The battery comes out of its shell again, helping where needed and keeping the meter near zero{why}.',
      'Back in the saddle: the battery helps out again where needed and keeps the meter near zero{why}.',
      'The bell rings and the break is over: the battery is pitching in again where needed and keeping the meter near zero{why}.',
      'Time to stretch its legs: the battery is lending a hand again where needed and keeping the meter near zero{why}.',
    ],
  },
  'live.hold': {
    nl: [
      'De lading van de accu blijft nu bewaard{why}.',
      'De accu gaat nu zijn lading bewaren{why}.',
      'Op dit moment bewaart de accu zijn lading{why}.',
      'De accu is zijn lading gaan bewaren{why}.',
      'Vanaf nu bewaart de accu zijn lading{why}.',
      'De accu spaart nu zijn lading{why}.',
      'De accu levert nu niets en bewaart zijn lading{why}.',
      'De lading blijft nu in de accu{why}.',
    ],
    en: [
      'The charge in the battery now stays put{why}.',
      'The battery has switched to holding its charge{why}.',
      'The battery is now saving its charge{why}.',
      'As of now the battery holds its charge{why}.',
      'The battery is now set to hold its charge{why}.',
      'The battery is now keeping its charge{why}.',
      'The battery now supplies nothing and holds its charge{why}.',
      'The charge stays in the battery for now{why}.',
    ],
    nlFun: [
      'Wie wat bewaart, die heeft wat: de accu zet z’n lading opzij voor later{why}.',
      'De accu stopt z’n lading in de weckpot en bewaart hem voor later{why}.',
      'Afblijven! De accu bewaart z’n lading voor later{why}.',
      'De accu let op de kleintjes en bewaart z’n lading voor later{why}.',
      'De accu bewaart z’n lading als een eekhoorn z’n nootjes: voor later{why}.',
      'De accu stopt z’n lading in een oude sok en bewaart hem voor later{why}.',
      'Zuinigheid met vlijt: de accu bewaart z’n lading voor later{why}.',
      'De accu zet een hek om z’n lading en bewaart hem voor later{why}.',
    ],
    enFun: [
      'A penny saved is a penny earned: the battery puts its charge aside for later{why}.',
      'The battery is bottling its charge and saving it for later{why}.',
      'Hands off! The battery is holding its charge for later{why}.',
      'The battery is keeping its powder dry and its charge for later{why}.',
      'The battery is squirrelling its charge away for later{why}.',
      'The battery slips its charge into an old sock and saves it for later{why}.',
      'Patience is a virtue: the battery is saving its charge for later{why}.',
      'The battery puts a fence around its charge and saves it for later{why}.',
    ],
  },
  'live.hold_after_sale': {
    nl: [],
    en: [],
    nlFun: [
      'De accu maakt een buiging na {old} en bewaart de rest voor later{why}.',
      'De gulle bui van {old} is over: de accu houdt de hand weer op de knip en bewaart de rest voor later{why}.',
      'De accu heeft z’n steentje bijgedragen ({old}) en bewaart de rest voor later{why}.',
    ],
    enFun: [
      'The battery takes a bow after {old} and saves the rest for later{why}.',
      'That was {old} of generosity: the battery zips up its purse and saves the rest for later{why}.',
      'The battery has done its bit ({old}) and is holding the rest for later{why}.',
    ],
  },
  'live.hold_short': {
    nl: [
      'De accu schakelt over op bewaren.',
      'De lading van de accu wordt nu bewaard.',
      'De accu gaat zijn lading bewaren.',
    ],
    en: [
      'The battery switches to holding its charge.',
      'The charge now stays in the battery.',
      'The battery now holds on to its charge.',
    ],
    nlFun: [
      'De accu legt z’n lading in de kluis.',
      'Pas op de plaats: de accu laat z’n lading met rust.',
      'Ho maar! De accu blijft van z’n lading af.',
    ],
    enFun: [
      'The battery locks its charge in the safe.',
      'The battery keeps its charge close to its chest.',
      'Drawbridge up: the battery’s charge stays inside.',
    ],
  },
  'live.supply': {
    nl: [
      'De accu is begonnen met leveren: {w}{why}.',
      'Vanaf nu levert de accu {w}{why}.',
      'De accu gaat nu {w} leveren{why}.',
      'Op dit moment levert de accu {w}{why}.',
      'De accu is {w} gaan leveren{why}.',
    ],
    en: [
      'Power is now coming from the battery: {w}{why}.',
      'The battery has started supplying {w}{why}.',
      'As of now the battery supplies {w}{why}.',
      'The battery is now delivering {w}{why}.',
      'The battery is now putting out {w}{why}.',
    ],
    nlFun: [
      'De accu trakteert nu op {w}{why}.',
      'Daar gaat ’ie! De accu levert nu {w}{why}.',
      'De accu komt nu over de brug met {w}{why}.',
      'Drie, twee, één: de accu levert nu {w}{why}.',
      'De accu pakt nu uit met {w}{why}.',
    ],
    enFun: [
      'The battery is bringing {w} to the party{why}.',
      'Here we go! The battery is now supplying {w}{why}.',
      'The battery is now dishing out {w}{why}.',
      'Three, two, one: the battery is now supplying {w}{why}.',
      'The battery is putting {w} on the table{why}.',
    ],
  },
  'live.house': {
    nl: [
      'Het huis krijgt zijn stroom zolang uit het net.',
      'In die tijd haalt het huis zijn stroom uit het net.',
      'Stroom voor het huis komt zolang uit het net.',
      'Het huis draait zolang op stroom uit het net.',
      'Het huis gebruikt zolang stroom uit het net.',
      'Het net levert zolang de stroom voor het huis.',
      'Wat het huis nodig heeft, komt zolang uit het net.',
      'In de tussentijd gebruikt het huis stroom uit het net.',
    ],
    en: [
      'For now the house gets its power from the grid.',
      'The house runs on power from the grid in the meantime.',
      'During this time the house uses power from the grid.',
      'In the meantime power for the house comes from the grid.',
      'The house draws its power from the grid for the moment.',
      'The grid supplies the house in the meantime.',
      'Whatever the house needs comes from the grid for now.',
      'For the time being the house uses power from the grid.',
    ],
    nlFun: [
      'Voor stroom klopt het huis zolang aan bij het net.',
      'Het huis leunt zolang op stroom uit het net.',
      'Stroom haalt ’t huis zolang om de hoek bij het net.',
      'Het net mag het huis zolang van stroom voorzien.',
      'Het huis doet het zolang met stroom uit het net.',
      'Het huis is voor stroom zolang te gast bij het net.',
      'Het net houdt het huis zolang met stroom op de been.',
      'Voor stroom heeft het huis zolang een lijntje met het net.',
    ],
    enFun: [
      'Meanwhile the house knocks on the grid’s door for power.',
      'The house leans on the grid for power in the meantime.',
      'Meanwhile the house pops round to the grid for power.',
      'The grid is on duty and powers the house for now.',
      'The house makes do with power from the grid for now.',
      'For power, the house is a guest of the grid in the meantime.',
      'The grid keeps the house on its feet with power for now.',
      'Meanwhile the house has the grid on speed dial for power.',
    ],
  },
  'live.house_was_self': {
    nl: [],
    en: [],
    nlFun: [
      'Het net neemt het stokje zolang over en geeft het huis stroom; tot nu toe hielp de accu waar nodig.',
      'Tot nu toe kon het huis waar nodig op de accu rekenen; nu komt de stroom zolang uit het net.',
      'Wissel! Het huis krijgt zolang stroom uit het net; tot nu toe speelde de accu mee waar nodig.',
      'Tot nu toe hielp de accu in huis waar nodig; nu mag het net zolang voor de stroom zorgen.',
      'Het huis moet het zolang met stroom uit het net doen; tot nu toe stond de accu klaar waar nodig.',
    ],
    enFun: [
      'The grid takes the baton for a while and powers the house; until now the battery helped where needed.',
      'Until now the house could count on the battery where needed; for now its power comes from the grid.',
      'Substitution! For now the house gets its power from the grid; until now the battery played wherever it was needed.',
      'Until now the battery pitched in where needed; now it is up to the grid to power the house for a while.',
      'The house has to make do with power from the grid for a while; until now the battery was there when needed.',
    ],
  },
  'live.was_charge': {
    nl: [
      'Tot nu toe laadde hij met {old} uit het net.',
      'De accu is gestopt met laden uit het net ({old}).',
      'Zojuist laadde hij nog met {old} uit het net.',
      'Eerst laadde hij met {old} uit het net.',
      'Tot zojuist laadde de accu met {old} uit het net.',
      'Hiervoor laadde de accu met {old} uit het net.',
      'Tot dit moment haalde de accu {old} uit het net.',
      'Vlak hiervoor was de accu nog aan het laden met {old} uit het net.',
    ],
    en: [
      'Until now the battery charged at {old} from the grid.',
      'The battery has stopped charging from the grid ({old}).',
      'Earlier the battery was taking {old} from the grid.',
      'Before that the battery drew {old} from the grid.',
      'Until just now the battery took {old} from the grid.',
      'Just before this the battery charged at {old} from the grid.',
      'Up to this moment the battery was taking {old} from the grid.',
      'The battery was charging from the grid at {old} until this point.',
    ],
    nlFun: [
      'Zo, genoeg geladen ({old} uit het net).',
      'Einde oefening voor het laden ({old} uit het net).',
      'Met dank aan het net: klaar met laden ({old}).',
      'Punt achter het laden ({old} uit het net).',
      'Het laden zit erop ({old} uit het net).',
      'Tot zover het laden ({old} uit het net).',
      'Het laden zwaait af ({old} uit het net).',
      'Het doek valt voor het laden ({old} uit het net).',
    ],
    enFun: [
      'That will do for charging ({old} from the grid).',
      'Tick! Charging is done ({old} from the grid).',
      'With thanks to the grid: done charging ({old}).',
      'Charging has had its turn ({old} from the grid).',
      'Curtain down on charging ({old} from the grid).',
      'So much for charging ({old} from the grid).',
      'Charging takes a bow ({old} from the grid).',
      'That is a wrap for charging ({old} from the grid).',
    ],
  },
  'live.pause_charge': {
    nl: [],
    en: [],
    nlFun: [
      'Het laden ({old} uit het net) staat op pauze.',
      'Even op adem komen van het laden ({old} uit het net).',
      'Het laden gaat even in de ijskast ({old} uit het net).',
    ],
    enFun: [
      'Charging is on pause ({old} from the grid).',
      'Time out for charging ({old} from the grid).',
      'Charging is on the back burner for now ({old} from the grid).',
    ],
  },
  'live.was_self': {
    nl: [
      'Tot nu toe kreeg het huis hulp van de accu (NOM).',
      'Eerst was hij het huis nog aan het helpen (NOM).',
      'Tot zojuist hielp de accu het huis (NOM).',
      'Tot nu toe hielp hij het huis (NOM).',
      'Zojuist hielp hij het huis nog (NOM).',
    ],
    en: [
      'Until now the battery was keeping the meter near zero.',
      'The battery is no longer keeping the meter near zero.',
      'Up to this point the battery kept the meter near zero.',
      'Earlier the battery was keeping the meter near zero.',
      'The battery kept the meter near zero until now.',
    ],
    nlFun: [
      'Daarvoor was hij het manusje-van-alles in huis.',
      'Tot zojuist stond hij het huis bij waar nodig.',
      'Hij was tot nu toe de vliegende keep in huis.',
      'Eerder draafde hij op voor elk klusje in huis.',
      'Zojuist was hij in huis nog de redder in nood.',
    ],
    enFun: [
      'Before that it was the jack of all trades in the house.',
      'Until just now it was stepping in where needed.',
      'Up to now it was the house’s knight in shining armour.',
      'Earlier it was on call for every odd job in the house.',
      'Before that it was the house’s trusty sidekick.',
    ],
  },
  'live.was_hold': {
    nl: [
      'Tot nu toe bleef zijn lading bewaard.',
      'Zojuist bewaarde hij zijn lading nog.',
      'Hij bewaart zijn lading niet langer.',
      'Tot zojuist bewaarde de accu zijn lading.',
      'Eerst was hij zijn lading nog aan het bewaren.',
      'Hiervoor bewaarde de accu zijn lading.',
      'Tot dit moment bewaarde hij zijn lading en leverde hij niets.',
      'Vlak hiervoor was de accu zijn lading nog aan het bewaren.',
    ],
    en: [
      'Until now the battery was holding its charge.',
      'The battery is no longer holding its charge.',
      'Up to now the battery was saving its charge.',
      'Earlier the battery was holding its charge.',
      'The battery held its charge until now.',
      'Just before this the battery was holding its charge.',
      'Until this moment the battery held its charge and supplied nothing.',
      'Up to this point the battery was keeping its charge.',
    ],
    nlFun: [
      'Eerst gold voor z’n lading nog: kijken mag, aankomen niet.',
      'Tot zojuist gaf hij geen watt van z’n lading weg.',
      'Tot dit moment was z’n lading verboden terrein.',
      'Zojuist lag hij nog lekker op z’n lading te luieren.',
      'Daarvoor bleef z’n lading mooi zitten waar hij zat.',
      'Tot nu toe zat z’n lading achter slot en grendel.',
      'Eerder had hij z’n lading nog stevig in de houdgreep.',
      'Tot zojuist lag z’n lading nog in de watten.',
    ],
    enFun: [
      'Before that it was keeping its charge under lock and key.',
      'Until just now it was not giving away a single watt.',
      'Its charge was strictly off limits until now.',
      'A moment ago it was still lounging about on its charge.',
      'Earlier its charge stayed exactly where it was.',
      'Until now it was watching over its charge like a hawk.',
      'Earlier its charge was still wrapped in cotton wool.',
      'Before that it had a firm grip on its charge.',
    ],
  },
  'live.was_supply': {
    nl: [
      'Tot zojuist leverde hij {old}.',
      'Tot nu toe leverde de accu {old}.',
      'Zojuist was hij nog {old} aan het leveren.',
    ],
    en: [
      'Until just now the battery supplied {old}.',
      'Until now the battery was supplying {old}.',
      'Earlier the battery supplied {old}.',
    ],
    nlFun: [
      'Zojuist was de accu nog goed voor {old}.',
      'Tot zojuist leverde hij {old} zonder morren.',
      'Tot dit moment deelde de accu {old} uit.',
    ],
    enFun: [
      'A moment ago it was still good for {old}.',
      'Until now it supplied {old} without a grumble.',
      'Earlier it was still handing out {old}.',
    ],
  },
  'live.faster': {
    nl: [
      'De accu gaat sneller laden: van {old} naar {w} uit het net{why}.',
      'Het laden uit het net gaat nu sneller: {w} in plaats van {old}{why}.',
      'De accu laadt door, maar sneller: {w} uit het net in plaats van {old}{why}.',
      'De accu haalt nu meer uit het net om te laden: {w} in plaats van {old}{why}.',
      'Vanaf nu laadt de accu sneller, met {w} uit het net in plaats van {old}{why}.',
    ],
    en: [
      'Charging from the grid goes up from {old} to {w}{why}.',
      'The battery is now taking more from the grid to charge: {w} instead of {old}{why}.',
      'The battery keeps charging, but faster: {w} from the grid instead of {old}{why}.',
      'Charging from the grid is now faster: {w} instead of {old}{why}.',
      'As of now the battery charges faster: {w} from the grid instead of {old}{why}.',
    ],
    nlFun: [
      'Mag het een onsje meer zijn? De accu laadt nu met {w} uit het net in plaats van {old}{why}.',
      'De accu pakt een dikker rietje: {w} uit het net in plaats van {old}{why}.',
      '’t Mag wat vlotter: de accu haalt nu {w} uit het net in plaats van {old}{why}.',
      'De accu heeft de smaak te pakken: geen {old} maar {w} uit het net{why}.',
      'De accu trekt de stoute schoenen aan: het laden gaat van {old} naar {w} uit het net{why}.',
    ],
    enFun: [
      'A second helping, please! The battery now takes {w} from the grid instead of {old}{why}.',
      'The battery grabs a thicker straw: {w} from the grid instead of {old}{why}.',
      'No time to dawdle: the battery is now charging from the grid at {w} instead of {old}{why}.',
      'The battery has got a taste for it: not {old} but {w} from the grid{why}.',
      'The battery is feeling bold: charging from the grid goes from {old} to {w}{why}.',
    ],
  },
  'live.slower': {
    nl: [
      'De accu haalt nu minder uit het net om te laden: {w} in plaats van {old}{why}.',
      'De accu laadt door, maar langzamer: {w} uit het net in plaats van {old}{why}.',
      'Vanaf nu laadt de accu langzamer, met {w} uit het net in plaats van {old}{why}.',
      'De accu gaat langzamer laden: van {old} naar {w} uit het net{why}.',
      'Het laden uit het net gaat nu langzamer: {w} in plaats van {old}{why}.',
    ],
    en: [
      'The battery is now taking less from the grid to charge: {w} instead of {old}{why}.',
      'The battery keeps charging, but more slowly: {w} from the grid instead of {old}{why}.',
      'As of now the battery charges more slowly: {w} from the grid instead of {old}{why}.',
      'Charging from the grid goes down from {old} to {w}{why}.',
      'Charging from the grid is now slower: {w} instead of {old}{why}.',
    ],
    nlFun: [
      'Het laden gaat op een lager pitje: {w} uit het net in plaats van {old}{why}.',
      'Zachtjes aan, dan breekt het lijntje niet: het laden zakt van {old} naar {w} uit het net{why}.',
      'De dimmer gaat omlaag: de accu laadt nu met {w} uit het net in plaats van {old}{why}.',
      'Alles met mate: de accu haalt nu {w} uit het net in plaats van {old}{why}.',
      'Haastige spoed is zelden goed: het laden gaat van {old} naar {w} uit het net{why}.',
    ],
    enFun: [
      'The battery lets things simmer down: {w} from the grid instead of {old}{why}.',
      'Gently does it: the battery now takes {w} from the grid instead of {old}{why}.',
      'The battery turns the dimmer down: {w} from the grid instead of {old}{why}.',
      'Everything in moderation: charging from the grid goes from {old} to {w}{why}.',
      'More haste, less speed: charging from the grid drops from {old} to {w}{why}.',
    ],
  },
  'why.V': {
    nl: [
      'want het plan is aangepast',
      'omdat het plan intussen is gewijzigd',
      'want dat vraagt het bijgestelde plan',
    ],
    en: [
      'following a change of plan',
      'as the plan has been updated',
      'to match the adjusted plan',
    ],
    nlFun: [
      'want het plan heeft het roer omgegooid',
      'want het plan nam een andere afslag',
      'want het plan heeft zich bedacht',
    ],
    enFun: [
      'because the plan has changed its mind',
      'now that the plan has had a quick tune-up',
      'as the plan has changed course',
    ],
  },
  'why.W': {
    nl: [
      'vanaf het volgende kwartier gaat het vermogen omhoog, want dat vraagt het plan',
      'het plan wil meer vermogen, en dat krijgt het vanaf het volgende kwartier',
      'op verzoek van het plan komt er vanaf het volgende kwartier meer vermogen',
    ],
    en: [
      'from the next quarter of an hour the power goes up, because the plan asks for it',
      'the plan wants more power, and it gets that from the next quarter of an hour',
      'at the plan’s request, there will be more power from the next quarter of an hour',
    ],
    nlFun: [
      'het plan staat al te trappelen: vanaf het volgende kwartier mag er meer vermogen bij',
      'het plan legt de lat hoger en vraagt meer vermogen; dat gaat in vanaf het volgende kwartier',
      'het plan zet hoger in: vanaf het volgende kwartier komt er meer vermogen',
    ],
    enFun: [
      'the plan is itching for more power, and from the next quarter of an hour it gets its way',
      'the plan is raising the bar: more power from the next quarter of an hour',
      'the plan is upping the ante and asks for more power; that starts in the next quarter of an hour',
    ],
  },
  'why.S': {
    nl: [
      'zonder bruikbaar plan regelt de accu het nu zelf',
      'een bruikbaar plan ontbreekt nu; daarom regelt de accu het zelf',
      'omdat er nu geen bruikbaar plan is, regelt de accu het zelf',
    ],
    en: [
      'without a usable plan, the battery runs itself for now',
      'a usable plan is missing right now, which is why the battery runs itself',
      'as there is no usable plan right now, the battery runs itself',
    ],
    nlFun: [
      'een bruikbaar plan ontbreekt even, dus de accu vaart zolang op eigen kompas',
      'er is even geen bruikbaar plan, dus de accu houdt zolang z’n eigen broek op',
      'een bruikbaar plan is even zoek, maar de accu is groot genoeg om het zelf te regelen',
    ],
    enFun: [
      'there is no usable plan in sight, so the battery is flying solo for a while',
      'a usable plan is missing right now, so the battery stands on its own two feet for a while',
      'no usable plan just now, but the battery is big enough to look after itself for a while',
    ],
  },
  'why.D': {
    nl: [
      'er komen geen verse gegevens van de accu binnen, dus die regelt het zelf',
      'zonder verse gegevens van de accu laat de app hem het zelf regelen',
      'de gegevens van de accu zijn niet meer vers; daarom regelt de accu het zelf',
    ],
    en: [
      'no fresh data is coming in from the battery, so it runs itself',
      'without fresh data from the battery, the app leaves it to run itself',
      'the data from the battery is no longer fresh; that is why the battery runs itself',
    ],
    nlFun: [
      'er is even geen vers nieuws van de accu, en op oud nieuws stuurt de app niet: de accu regelt het zolang zelf',
      'de accu neemt de telefoon even niet op; zonder verse gegevens laat de app hem het zolang zelf regelen',
      'de accu houdt z’n verse cijfers even voor zich en mag het zolang zelf regelen',
    ],
    enFun: [
      'the news from the battery has gone stale, and the app does not steer on old news: the battery runs itself for now',
      'the battery is not picking up the phone; without fresh data the app lets it run itself for now',
      'the battery is keeping its fresh figures to itself, so it gets to run its own show for now',
    ],
  },
  'why.O': {
    nl: [
      'om de hoofdzekering te sparen laadt de accu minder',
      'de accu laadt minder, zodat de hoofdzekering het aankan',
      'door minder te laden spaart de accu de hoofdzekering',
    ],
    en: [
      'to spare the main fuse, the battery is charging less',
      'the battery is charging less, so the main fuse can handle it',
      'by charging less, the battery spares the main fuse',
    ],
    nlFun: [
      'beter voorkomen dan genezen: de accu laadt minder en spaart de hoofdzekering',
      'de accu pakt de hoofdzekering met fluwelen handschoenen aan en laadt minder',
      'de accu houdt zich in, zodat de hoofdzekering het niet benauwd krijgt',
    ],
    enFun: [
      'better safe than sorry: charging less spares the main fuse',
      'the battery handles the main fuse with kid gloves and charges less',
      'the battery is holding back, so the main fuse won’t break a sweat',
    ],
  },
  'why.F': {
    nl: [
      'tot het volgende kwartier regelt de accu het zelf, want het huis gebruikte te veel stroom',
      'het stroomverbruik in huis was te hoog; daarom regelt de accu het zelf tot het volgende kwartier',
      'omdat het huis te veel stroom nodig had, regelt de accu het zelf tot het volgende kwartier',
    ],
    en: [
      'until the next quarter of an hour the battery runs itself, because the house used too much power',
      'power use in the house was too high; that is why the battery runs itself until the next quarter of an hour',
      'as the house needed too much power, the battery runs itself until the next quarter of an hour',
    ],
    nlFun: [
      'het huis wilde te veel stroom tegelijk; tot het volgende kwartier regelt de accu het zelf',
      'het huis draaide op volle toeren en vroeg te veel stroom; de accu regelt het zelf tot het volgende kwartier',
      'het huis trok iets te enthousiast aan het net; tot het volgende kwartier regelt de accu het zelf',
    ],
    enFun: [
      'the house went a bit overboard with the power, so the battery runs itself until the next quarter of an hour',
      'the house wanted too much power all at once; until the next quarter of an hour the battery runs itself',
      'the house pulled a little too hard on the grid; until the next quarter of an hour the battery runs itself',
    ],
  },
  'why.X': {
    nl: [
      'iets of iemand buiten de app zette de accu op zelfconsumptie; dat blijft zo tot het volgende kwartier',
      'de opdracht voor zelfconsumptie kwam niet van de app; tot het volgende kwartier blijft de accu zo staan',
      'tot het volgende kwartier blijft de accu op zelfconsumptie, want dat is buiten de app om ingesteld',
    ],
    en: [
      'something or someone outside this app set the battery to self-consumption; it stays that way until the next quarter of an hour',
      'the command for self-consumption did not come from this app; the battery keeps to it until the next quarter of an hour',
      'until the next quarter of an hour the battery stays on self-consumption, because that was set outside this app',
    ],
    nlFun: [
      'wie het eerst komt, het eerst maalt: buiten de app om ging de accu op zelfconsumptie, en dat blijft zo tot het volgende kwartier',
      'de accu is achter de rug van de app om op zelfconsumptie gezet; zand erover, dat blijft zo tot het volgende kwartier',
      'buiten de app om ging de accu op zelfconsumptie, en de app bemoeit zich daar tot het volgende kwartier niet mee',
    ],
    enFun: [
      'first come, first served: the battery was set to self-consumption outside this app, and it stays that way until the next quarter of an hour',
      'the battery was put on self-consumption behind this app’s back; no hard feelings, it stays that way until the next quarter of an hour',
      'the battery is on self-consumption, and that was not this app’s doing; the app keeps out of it until the next quarter of an hour',
    ],
  },
  'why.Z': {
    nl: [
      'tot het volgende hele uur blijft dat zo, omdat de accu uit zichzelf laadde of leverde',
      'de accu begon uit zichzelf te laden of te leveren; daarom bewaart hij zijn lading tot het volgende hele uur',
      'omdat de accu uit zichzelf laadde of leverde, bewaart hij tot het volgende hele uur zijn lading',
    ],
    en: [
      'that lasts until the next full hour, because the battery charged or discharged by itself',
      'the battery started charging or discharging by itself; that is why it holds its charge until the next full hour',
      'as the battery charged or discharged by itself, it now holds its charge until the next full hour',
    ],
    nlFun: [
      'de accu kreeg het op z’n heupen en laadde of leverde uit zichzelf; tot het volgende hele uur bewaart hij z’n lading',
      'de accu laadde of leverde ongevraagd; nu zit ’ie tot het volgende hele uur op het strafbankje z’n lading te bewaren',
      'de accu was eigenwijs en laadde of leverde uit zichzelf; tot het volgende hele uur bewaart hij braaf z’n lading',
    ],
    enFun: [
      'the battery got a bit carried away and charged or discharged by itself; until the next full hour it holds its charge',
      'the battery charged or discharged unprompted; now it sits in the penalty box, holding its charge until the next full hour',
      'the battery went freelance, charging or discharging by itself; until the next full hour it holds its charge',
    ],
  },
  'why.K': {
    nl: [
      'op de groep van de accu in de meterkast is geen ruimte meer, dus de accu laadt minder',
      'de accu laadt minder, want meer kan de groep van de accu in de meterkast niet aan',
      'omdat de groep van de accu in de meterkast aan zijn grens zit, laadt de accu minder',
    ],
    en: [
      'there is no room left on the battery’s circuit in the fuse box, so the battery is charging less',
      'the battery is charging less, because its circuit in the fuse box cannot take any more',
      'with the battery’s circuit in the fuse box at its limit, the battery is charging less',
    ],
    nlFun: [
      'op de groep van de accu in de meterkast is het dringen, dus de accu laadt minder',
      'de groep van de accu in de meterkast zit aan z’n grens, dus de accu haalt de broekriem aan',
      'meer kan de groep van de accu in de meterkast niet aan, dus de accu neemt genoegen met minder',
    ],
    enFun: [
      'it is standing room only on the battery’s circuit in the fuse box, so the battery is charging less',
      'the battery’s circuit in the fuse box is at its limit, so the battery is tightening its belt',
      'the battery’s circuit in the fuse box cannot take any more, so the battery settles for less',
    ],
  },
  'why.P': {
    nl: [
      'jij hebt een grens ingesteld voor wat je huis uit het net haalt (Pieken afvlakken); daarom laadt de accu even minder',
      'de accu laadt even minder, zodat je huis niet meer uit het net haalt dan de grens die jij hebt ingesteld (Pieken afvlakken)',
      'je huis moet onder de grens blijven die jij voor het net hebt ingesteld (Pieken afvlakken), dus de accu laadt even minder',
    ],
    en: [
      'you set a limit for what your house takes from the grid (Peak shaving), so the battery is charging less for now',
      'the battery is charging less for now, so that your house does not take more from the grid than the limit you set (Peak shaving)',
      'your house has to stay under the limit you set for the grid (Peak shaving); that is why the battery is charging less for now',
    ],
    nlFun: [
      'jouw huis, jouw grens (Pieken afvlakken): de accu laadt even minder, zodat je eronder blijft',
      'je huis mag van jou niet door het plafond (Pieken afvlakken), dus de accu laadt even minder',
      'de scherpe kantjes eraf (Pieken afvlakken): de accu laadt even minder, zodat je huis onder jouw grens blijft',
    ],
    enFun: [
      'your house, your limit (Peak shaving): the battery is charging less for now to keep you under it',
      'the battery takes one for the team and charges less for now, so your house stays under your own limit (Peak shaving)',
      'nothing goes through the roof (Peak shaving): the battery charges less for now to keep your house under your own limit',
    ],
  },
  'why.R': {
    nl: [
      'de reserve is bijna bereikt, dus de verkoop is gestopt',
      'de accu verkoopt niet meer, omdat de reserve bijna bereikt is',
      'het verkopen is gestopt, omdat de accu bijna op zijn reserve zit',
    ],
    en: [
      'the reserve is almost reached, so the sale has stopped',
      'the battery is no longer selling, because the reserve is almost reached',
      'selling has stopped, as the battery is almost down to its reserve',
    ],
    nlFun: [
      'rood licht voor de verkoop, want de reserve is bijna bereikt',
      'de reserve is bijna bereikt, en die verkoopt de accu voor geen goud',
      'het is mooi geweest: de reserve is bijna bereikt, dus de verkoop is gestopt',
    ],
    enFun: [
      'red light for the sale, because the reserve is almost reached',
      'the reserve is almost reached, and that will not go for all the tea in China',
      'enough is enough: the reserve is almost reached, so the sale has stopped',
    ],
  },
  'why.T': {
    nl: [
      'de gemeten laadstand van de accu verandert niet meer, dus de verkoop is gestopt',
      'de accu verkoopt niet meer, omdat zijn gemeten laadstand stil blijft staan',
      'het verkopen is gestopt, omdat de gemeten laadstand van de accu gelijk blijft',
    ],
    en: [
      'the battery’s charge reading no longer changes, so the sale has stopped',
      'the battery is no longer selling, because its charge reading is not moving',
      'selling has stopped, as the battery’s charge reading stays the same',
    ],
    nlFun: [
      'de laadstand blijft plakken op één getal, dus de verkoop is gestopt: wat je niet kunt tellen, moet je niet verkopen',
      'liever het zekere voor het onzekere: de laadstand staat stokstijf op hetzelfde getal, dus de verkoop is gestopt',
      'de laadstand verroert geen cijfer, dus de verkoop is gestopt: eerst zien, dan geloven',
    ],
    enFun: [
      'the charge reading is glued to one number, so the sale has stopped: what you cannot count, you should not sell',
      'better to be sure: the charge reading is frozen on one number, so the sale has stopped',
      'the charge reading has not moved a digit, so the sale has stopped: seeing is believing',
    ],
  },
  'held.K': {
    nl: [
      'Nog sneller kan nu niet, want de groep van de accu in de meterkast zit aan zijn grens.',
      'De groep van de accu in de meterkast zit nu aan zijn grens, dus meer kan niet.',
      'Hoger kan nu niet: op de groep van de accu in de meterkast is geen ruimte meer.',
    ],
    en: [
      'It cannot go any faster now, because the battery’s circuit in the fuse box is at its limit.',
      'The battery’s circuit in the fuse box is now at its limit, so more is not possible.',
      'This is the maximum for now: there is no room left on the battery’s circuit in the fuse box.',
    ],
    nlFun: [
      'Tot hier en niet verder: de groep van de accu in de meterkast zit aan z’n grens.',
      'De accu had best harder gewild, maar de groep van de accu in de meterkast zit aan z’n grens.',
      'De rek is uit de groep van de accu in de meterkast, dus hier moet de accu het nu mee doen.',
    ],
    enFun: [
      'This far and no further: the battery’s circuit in the fuse box is at its limit.',
      'The battery would have liked more, but its circuit in the fuse box is at its limit.',
      'There is no more give in the battery’s circuit in the fuse box, so this will have to do for now.',
    ],
  },
  'held.P': {
    nl: [
      'Nog sneller kan nu niet, want dan komt je huis boven de grens die jij voor het net hebt ingesteld (Pieken afvlakken).',
      'Hoger kan nu niet, omdat je huis onder de grens moet blijven die jij voor het net hebt ingesteld (Pieken afvlakken).',
      'Je huis zou anders meer uit het net halen dan de grens die jij hebt ingesteld (Pieken afvlakken), dus meer kan nu niet.',
    ],
    en: [
      'It cannot go any faster now, because your house would then go over the limit you set for the grid (Peak shaving).',
      'This is the maximum for now, so that your house stays under the limit you set for the grid (Peak shaving).',
      'Your house would otherwise take more from the grid than the limit you set (Peak shaving), so more is not possible now.',
    ],
    nlFun: [
      'Nog harder mag nu niet van jou: je huis moet onder jouw eigen grens blijven (Pieken afvlakken).',
      'Afspraak is afspraak: je huis blijft onder jouw eigen grens (Pieken afvlakken), dus hier blijft het nu bij.',
      'Jij trok zelf de streep voor je huis (Pieken afvlakken), dus meer krijgt de accu nu niet.',
    ],
    enFun: [
      'House rules: nothing over your own limit (Peak shaving), so this is as fast as it goes for now.',
      'Any more and your house would shoot past your own limit (Peak shaving), so it stays at this for now.',
      'You drew the line for your house yourself (Peak shaving), so the battery gets no more than this for now.',
    ],
  },
  'held.O': {
    nl: [
      'Om de hoofdzekering te sparen kan er nu niet meer bij.',
      'Hoger kan nu niet: dat is te veel voor de hoofdzekering.',
      'Nog sneller gaat nu niet, om de hoofdzekering te sparen.',
    ],
    en: [
      'To spare the main fuse, it cannot go any faster now.',
      'This is the maximum for now, to spare the main fuse.',
      'The main fuse has to be spared, so more is not possible now.',
    ],
    nlFun: [
      'De hoofdzekering heeft het laatste woord: meer krijgt de accu nu niet.',
      'Daar laat de accu het nu bij, dan houdt de hoofdzekering ’t vol.',
      'Verder gaat de accu nu niet, want ook de hoofdzekering kent grenzen.',
    ],
    enFun: [
      'The main fuse has the last word: the battery gets no more for now.',
      'That will do for now: even the main fuse has its limits.',
      'No more than this for now, to keep the main fuse happy.',
    ],
  },
  'overload.stopped': {
    nl: [
      'De app verwacht {kw} kW uit het net, en dat is te veel: de grens is {max} kW. Daarom stopt de accu met laden; tot het volgende kwartier regelt hij het zelf.',
      'De accu stopt met laden, want er komt te veel stroom uit het net: de app verwacht {kw} kW en de grens is {max} kW. Tot het volgende kwartier regelt de accu het zelf.',
    ],
    en: [
      'The app expects {kw} kW from the grid, and that is too much: the limit is {max} kW. So the battery stops charging; until the next quarter of an hour it runs itself.',
      'The battery stops charging, because too much power is coming from the grid: the app expects {kw} kW and the limit is {max} kW. Until the next quarter of an hour the battery runs itself.',
    ],
    nlFun: [
      'Te veel van het goede: de app verwacht {kw} kW uit het net en de grens is {max} kW. De accu is de wijste, stopt met laden en regelt het zelf tot het volgende kwartier. ⚠️',
      'Het net krijgt het zo wel erg druk: de app verwacht {kw} kW en de grens is {max} kW. De accu houdt het even voor gezien: hij stopt met laden en regelt het zelf tot het volgende kwartier. ⚠️',
    ],
    enFun: [
      'Too much of a good thing: the app expects {kw} kW from the grid and the limit is {max} kW. The battery is the sensible one: it stops charging and runs itself until the next quarter of an hour. ⚠️',
      'That is a tall order for the grid: the app expects {kw} kW and the limit is {max} kW. The battery calls it a day for now: it stops charging and runs itself until the next quarter of an hour. ⚠️',
    ],
  },
  switch_failed: {
    nl: [
      'Het omschakelen naar {to} is niet gelukt, want de accu bevestigt het niet. Elke 5 minuten probeert de app het opnieuw.',
      'De accu gaf geen bevestiging, dus het omschakelen naar {to} is niet gelukt. De app blijft het elke 5 minuten proberen.',
    ],
    en: [
      'The switch to {to} did not work, because the battery does not confirm it. Every 5 minutes the app tries again.',
      'The battery does not confirm the switch to {to}, so it did not work. The app keeps trying, every 5 minutes.',
    ],
    nlFun: [
      'Omschakelen naar {to} lukte niet: de accu doet alsof z’n neus bloedt. De app blijft geduldig en probeert het elke 5 minuten opnieuw. ⚠️',
      'Omschakelen naar {to} lukte niet: de accu zegt geen ja en geen nee. De app belt elke 5 minuten weer aan met dezelfde vraag. ⚠️',
    ],
    enFun: [
      'Switching to {to} failed: the battery is playing dumb. The app stays patient and tries again every 5 minutes. ⚠️',
      'Switching to {to} failed: the battery says neither yes nor no. The app rings the doorbell again every 5 minutes, with the same question. ⚠️',
    ],
  },
  'group.cap': {
    nl: [
      'De groep van de accu in de meterkast trekt {a}, dus de accu laadt nu met niet meer dan {w}. De meeste stroom op die groep gaat naar {by}.{gap} De apparaten blijven gewoon aan.',
      'Om zijn groep in de meterkast te sparen, laadt de accu nu met maximaal {w}. Die groep trekt {a}, vooral door {by}.{gap} Voor de apparaten verandert er niets.',
      'De app begrenst het laden van de accu nu op {w}, want zijn groep in de meterkast trekt {a}. Het grootste deel daarvan gaat naar {by}.{gap} De apparaten draaien gewoon verder.',
    ],
    en: [
      'The battery’s circuit in the fuse box draws {a}, so the battery now charges at {w} at most. Most of the power on that circuit goes to {by}.{gap} The appliances just stay on.',
      'To spare its circuit in the fuse box, the battery now charges at a maximum of {w}. That circuit draws {a}, mainly because of {by}.{gap} Nothing changes for the appliances.',
      'The app now limits the battery’s charging to {w}, because its circuit in the fuse box draws {a}. The largest share of that goes to {by}.{gap} The appliances keep running.',
    ],
    nlFun: [
      'Het wordt druk op de groep van de accu: {a}, vooral door {by}.{gap} De accu schuift een stukje op en laadt nu met niet meer dan {w}; de apparaten merken er niets van. ⚠️',
      'De groep van de accu heeft het zwaar: {a}, en dat ligt vooral aan {by}.{gap} De accu bindt daarom in en laadt nu met maximaal {w}; de apparaten blijven gewoon aan. ⚠️',
      'De groep van de accu zit te vol: {a}, vooral door {by}.{gap} De accu is de beroerdste niet en laadt nu met hoogstens {w}; voor de apparaten verandert er niets. ⚠️',
    ],
    enFun: [
      'It is getting crowded on the battery’s circuit: {a}, mainly thanks to {by}.{gap} The battery moves over and now charges at {w} at most; the appliances will not notice a thing. ⚠️',
      'The battery’s circuit has a lot on its plate: {a}, mostly because of {by}.{gap} So the battery backs off a bit and keeps its charging down to {w}; the appliances just stay on. ⚠️',
      'The battery’s circuit is overbooked: {a}, mainly by {by}.{gap} The battery is a good sport and now limits its charging to {w}; nothing changes for the appliances. ⚠️',
    ],
  },
  'group.stop': {
    nl: [
      'Er loopt {a} door de groep van de accu in de meterkast, dus de accu stopt nu met laden. De hoge stroom komt vooral door {by}.{gap} De apparaten blijven gewoon werken.',
      'De accu laadt nu niet meer, om zijn groep in de meterkast te sparen. Die groep trekt {a}, en dat ligt vooral aan {by}.{gap} Voor de apparaten verandert er niets.',
      'De app laat de accu stoppen met laden, want zijn groep in de meterkast trekt {a}. Dat is vooral het verbruik van {by}.{gap} Er wordt geen apparaat uitgeschakeld.',
    ],
    en: [
      'There is {a} going through the battery’s circuit in the fuse box, so the battery stops charging now. The high current is mainly due to {by}.{gap} The appliances keep working.',
      'The battery is no longer charging, to spare its circuit in the fuse box. That circuit draws {a}, mostly for {by}.{gap} The appliances are not affected.',
      'The app has stopped the battery from charging, because its circuit in the fuse box draws {a}. Most of that is used by {by}.{gap} No appliance is switched off.',
    ],
    nlFun: [
      'Het is proppen op de groep van de accu: {a}, vooral door {by}.{gap} De accu gaat aan de kant en laadt nu niet meer; de apparaten draaien gewoon verder. ⚠️',
      'De groep van de accu heeft z’n handen vol, vooral aan {by}: {a}.{gap} De accu slaat een beurt over en houdt op met laden; de apparaten blijven gewoon werken. ⚠️',
      'De groep van de accu is overboekt: {a}, vooral door {by}.{gap} De accu sluit netjes achteraan aan en laadt zolang niet; de apparaten gaan voor. ⚠️',
    ],
    enFun: [
      'It is a tight squeeze on the battery’s circuit: {a}, mainly thanks to {by}.{gap} The battery steps aside and is no longer charging; the appliances keep going. ⚠️',
      'The battery’s circuit has its hands full, mostly with {by}: {a}.{gap} The battery skips a turn and pauses its charging; the appliances run on as usual. ⚠️',
      'The battery’s circuit is packed: {a}, mainly because of {by}.{gap} The battery joins the back of the queue and holds off charging; the appliances go first. ⚠️',
    ],
  },
  'group.cap_note.self': {
    nl: [
      'De app stuurt de accu zolang zelf en laat hem daarna weer het huis helpen (NOM).',
      'De accu krijgt zijn opdrachten nu tijdelijk van de app; daarna gaat hij weer het huis helpen (NOM).',
    ],
    en: [
      'Meanwhile the app steers the battery itself, and then lets it keep the meter near zero again.',
      'The battery takes its commands from the app for now; after that it goes back to keeping the meter near zero.',
    ],
    nlFun: [
      'De app neemt de accu zolang onder z’n hoede; daarna mag hij weer lekker zelf het huis helpen (NOM).',
      'De app speelt zolang de baas; daarna pakt de accu z’n oude baantje weer op: het huis helpen (NOM).',
    ],
    enFun: [
      'The app chaperones the battery for a while; after that it may keep the meter near zero all by itself again.',
      'The app calls the shots for now; after that the battery goes back to its day job: keeping the meter near zero.',
    ],
  },
  'group.cap_ok': {
    nl: [
      'De accu doet nu toch wat de app vroeg en laadt met hooguit {w}.',
      'Nu is het wel gelukt: de accu laadt met niet meer dan {w}.',
    ],
    en: [
      'The battery did what the app asked after all: it now charges at {w} at most.',
      'This time it did work: the battery is charging at no more than {w}.',
    ],
    nlFun: [
      'Na wat aandringen is de accu om: hij laadt nu met hooguit {w}. ✅',
      'Kijk, nu luistert ’ie wel: de accu laadt met hooguit {w}. ✅',
    ],
    enFun: [
      'A little nagging did the trick: the battery now charges at no more than {w}. ✅',
      'There we go, now it is listening: the battery charges at no more than {w}. ✅',
    ],
  },
  'group.cap_ok_stop': {
    nl: [
      'De opdracht is toch aangekomen: de accu laadt niet meer.',
      'De accu is nu toch gestopt met laden.',
    ],
    en: [
      'The command got through after all: the battery is no longer charging.',
      'The battery has now stopped charging after all.',
    ],
    nlFun: [
      'De accu gaat overstag: hij is nu toch gestopt met laden. ✅',
      'Hèhè, de boodschap is overgekomen: de accu is gestopt met laden. ✅',
    ],
    enFun: [
      'The battery has come round: it has stopped charging after all. ✅',
      'Phew, message received: the battery has stopped charging. ✅',
    ],
  },
  'group.release_room': {
    nl: [
      'De groep van de accu blijft nu weer ruim binnen de grens.',
      'Er is weer ruimte genoeg op de groep van de accu.',
    ],
    en: [
      'The battery’s circuit now stays well within the limit.',
      'There is plenty of room on the battery’s circuit again.',
    ],
    nlFun: [
      'De drukte op de groep van de accu is voorbij: de grens is weer ver weg.',
      'De file op de groep van de accu is opgelost: de stroom blijft weer ruim onder de grens.',
    ],
    enFun: [
      'The rush on the battery’s circuit is over: the limit is a long way off again.',
      'The jam on the battery’s circuit has cleared: the current is well under the limit.',
    ],
  },
  'group.release_idle': {
    nl: [
      'De grens op het laden is opgeheven, want de accu laadt niet meer.',
      'Nu de accu niet meer laadt, is er geen grens op het laden meer nodig.',
    ],
    en: [
      'The limit on charging has been lifted, because the battery is no longer charging.',
      'Now that the battery is not charging any more, no limit on charging is needed.',
    ],
    nlFun: [
      'Begrenzer eraf: de accu laadt toch niet meer.',
      'De accu mag van de riem, want hij laadt niet meer.',
    ],
    enFun: [
      'Off with the limiter: the battery is no longer charging anyway.',
      'The battery is off the leash, as it is no longer charging.',
    ],
  },
  'group.release_stopped': {
    nl: [
      'De app stelt geen grens meer aan het laden van de accu.',
      'De app heeft de grens voor het laden weer weggehaald.',
    ],
    en: [
      'The app puts no limit on the battery’s charging any more.',
      'The app has lifted its limit on charging the battery.',
    ],
    nlFun: [
      'De app doet een stapje terug: er zit geen grens meer op het laden van de accu.',
      'De zijwieltjes gaan eraf: de app stelt geen grens meer aan het laden van de accu.',
    ],
    enFun: [
      'The app takes a step back: there is no limit on the charging of the battery any more.',
      'The stabilisers are off: the app has lifted its limit on the battery’s charging.',
    ],
  },
  'advice.now': {
    nl: [
      'Dit is een gunstig moment om {name} te starten. Een beurt kost nu ± {cost} en is rond {hm} klaar; op het duurste moment van de komende uren is dat {worst}.',
      '{name} nu starten is een goed idee: een beurt kost ongeveer {cost} en is rond {hm} klaar. Wacht je tot het duurste moment van de komende uren, dan wordt het {worst}.',
      'Wil je {name} gebruiken? Dan is nu een goed moment: ± {cost} per beurt, klaar rond {hm}. Op zijn duurst kost het de komende uren {worst}.',
      'Een beurt van {name} is nu gunstig: ± {cost}, klaar rond {hm}. In de komende uren loopt dat op tot {worst}.',
    ],
    en: [
      'This is a favourable moment to start {name}. A run now costs ± {cost} and is done around {hm}; the most expensive start in the coming hours costs {worst}.',
      'Starting {name} now is a good idea: a run costs about {cost} and is done around {hm}. Wait for the most expensive moment of the coming hours and it will be {worst}.',
      'Want to use {name}? Now is a good time: ± {cost} per run, done around {hm}. At its most expensive, a run in the coming hours costs {worst}.',
      'A run of {name} works out well now: ± {cost}, done around {hm}. In the coming hours that goes up to {worst}.',
    ],
    nlFun: [
      'Hup, aan het werk, {name}! Een beurt kost nu ± {cost} en is rond {hm} klaar; wie wacht, betaalt de komende uren tot wel {worst}. ⏰',
      'Groen licht voor {name}: nu starten kost ± {cost} per beurt (klaar ± {hm}). Op zijn duurst wordt dat de komende uren {worst}. ⏰',
      'Smeed het ijzer als het heet is: {name} nu starten kost ± {cost} per beurt (klaar ± {hm}). Wacht je tot het duurste moment van de komende uren, dan tik je {worst} af. ⏰',
      '{name} staat te popelen, en terecht: een beurt kost nu ± {cost} (klaar ± {hm}). Op het duurste moment van de komende uren gaat er {worst} doorheen. ⏰',
    ],
    enFun: [
      'Off to work, {name}! A run costs ± {cost} now and is done around {hm}; those who wait could pay up to {worst} in the coming hours. ⏰',
      'Green light for {name}: start now and a run costs ± {cost} (done ± {hm}). At its dearest, that becomes {worst} in the coming hours. ⏰',
      'Strike while the iron is hot: starting {name} now costs ± {cost} per run (done ± {hm}). Wait for the most expensive moment of the coming hours and you’ll cough up {worst}. ⏰',
      '{name} is raring to go, and rightly so: a run costs ± {cost} now (done ± {hm}). At the most expensive moment of the coming hours it eats up {worst}. ⏰',
    ],
  },
  'advice.now_gain': {
    nl: [
      'Met {name} verdien je nu geld: een beurt levert ± {gain} op en is rond {hm} klaar{dear}.',
      'Start je {name} nu, dan krijg je geld toe: ± {gain} per beurt, klaar rond {hm}{dear}.',
      'Een beurt van {name} levert nu ± {gain} op en is rond {hm} klaar{dear}.',
    ],
    en: [
      '{name} makes you money now: a run earns you ± {gain} and is done around {hm}{dear}.',
      'Start {name} now and you get paid for it: ± {gain} per run, done around {hm}{dear}.',
      'A run of {name} now brings in ± {gain} and is done around {hm}{dear}.',
    ],
    nlFun: [
      'De omgekeerde wereld: {name} nu starten levert je ± {gain} per beurt op (klaar ± {hm}){dear}. ⏰',
      '{name} brengt nu geld in het laatje: ± {gain} per beurt (klaar ± {hm}){dear}. ⏰',
      '{name} wil wel een zakcentje bijverdienen: nu starten levert ± {gain} per beurt op (klaar ± {hm}){dear}. ⏰',
    ],
    enFun: [
      'Topsy-turvy but true: starting {name} now earns you ± {gain} per run (done ± {hm}){dear}. ⏰',
      '{name} is putting money in the till: ± {gain} per run if you start now (done ± {hm}){dear}. ⏰',
      '{name} fancies earning some pocket money: starting now brings in ± {gain} per run (done ± {hm}){dear}. ⏰',
    ],
  },
  'advice.now_plain': {
    nl: [
      'Dit is een goed moment voor {name}.',
      'Je kunt {name} nu prima starten.',
      'Voor {name} komt dit moment goed uit.',
    ],
    en: [
      'This is a good time to run {name}.',
      'You can start {name} now: the moment is right.',
      'Starting {name} now works out well.',
    ],
    nlFun: [
      '{name} is aan de beurt: goedkoper dan nu wordt het de komende uren niet. ⏰',
      'Waar wacht {name} nog op? Goedkoper dan nu krijg je het de komende uren niet. ⏰',
      'Het startschot voor {name} klinkt: lager dan nu wordt de prijs de komende uren niet. ⏰',
    ],
    enFun: [
      'Your turn, {name}: the coming hours will not be any cheaper than now. ⏰',
      'What is {name} waiting for? This is as cheap as it gets in the coming hours. ⏰',
      'On your marks, {name}: nothing in the coming hours beats the price right now. ⏰',
    ],
  },
  'done.run': {
    nl: [
      '{name} is klaar na {dur} en gebruikte {kwh} kWh.',
      'De beurt van {name} zit erop: {dur}, met {kwh} kWh verbruik.',
      '{name} heeft {dur} gedraaid en is klaar. Het verbruik was {kwh} kWh.',
      'Klaar: {name} verbruikte {kwh} kWh in {dur}.',
      '{name} heeft zijn beurt afgerond. Dat kostte {dur} en {kwh} kWh.',
    ],
    en: [
      '{name} finished after {dur} and used {kwh} kWh.',
      'The run of {name} is over: {dur}, with {kwh} kWh used.',
      '{name} has run for {dur} and is now done. Power used: {kwh} kWh.',
      'Done: {name} used {kwh} kWh in {dur}.',
      '{name} has completed its run. That took {dur} and {kwh} kWh.',
    ],
    nlFun: [
      '{name} heeft het ’m weer geflikt: klaar in {dur}, op {kwh} kWh. ✅',
      'Klaar is Kees! {name} draaide {dur} en verorberde {kwh} kWh. ✅',
      '{name} is klaar en mag uitpuffen: {dur} in touw op {kwh} kWh. ✅',
      'Klus geklaard: {name} had {dur} en {kwh} kWh nodig. ✅',
      '{name} is over de finish: {dur} onderweg op {kwh} kWh. ✅',
    ],
    enFun: [
      '{name} has done it again: finished in {dur} on {kwh} kWh. ✅',
      'Job done! {name} was at it for {dur} and gobbled up {kwh} kWh. ✅',
      '{name} is done and can catch its breath after {dur} and {kwh} kWh. ✅',
      'Done and dusted: {name} was busy for {dur} and got by on {kwh} kWh. ✅',
      '{name} has crossed the finish line: {dur} on {kwh} kWh. ✅',
    ],
  },
  'plan.charge_res': {
    nl: [
      'De accu staat op {soc} %. Daarvan is {res} % gereserveerd voor noodstroom.',
      'De accu is voor {soc} % gevuld. De noodstroomreserve van {res} % zit daarbij in.',
      'De lading van de accu is {soc} %, inclusief {res} % die bewaard blijft voor noodstroom.',
      'De accu is {soc} % vol. De laatste {res} % blijft bewaard voor noodstroom.',
      'In de accu zit nu {soc} %, waarvan {res} % bedoeld is voor noodstroom.',
    ],
    en: [
      'The battery is at {soc} %. Of that, {res} % is set aside for backup power.',
      'The battery is charged to {soc} %. That includes the backup reserve of {res} %.',
      'The battery’s charge is {soc} %, including {res} % reserved for backup power.',
      'The battery is {soc} % full. The last {res} % is kept for backup power.',
      'There is {soc} % in the battery now, of which {res} % is meant for backup power.',
    ],
    nlFun: [
      'De accu zit op {soc} %, met {res} % noodstroom als appeltje voor de dorst.',
      'Er zit {soc} % in de accu, met {res} % noodstroom onder een glazen stolp.',
      'De accu heeft {soc} % in huis, en {res} % daarvan is heilig: noodstroom.',
      'De accu staat op {soc} %, met {res} % noodstroom veilig op de plank.',
      'De accu meldt {soc} %; {res} % daarvan ligt als noodstroom onder het matras.',
    ],
    enFun: [
      'The battery is at {soc} %, with {res} % backup power saved for a rainy day.',
      'There is {soc} % in the battery, with {res} % of that under a glass dome as backup power.',
      'The battery has {soc} % on board, and {res} % of that is sacred: backup power.',
      'The battery stands at {soc} %, with {res} % backup power safely on the shelf.',
      'The battery reports {soc} %; {res} % of that is tucked under the mattress as backup power.',
    ],
  },
  'plan.charge_low': {
    nl: [
      'De accu staat op {soc} %, en dat is onder de noodstroomreserve van {res} %.',
      'Met {soc} % heeft de accu minder lading dan de {res} % die hij moet bewaren voor noodstroom.',
      'De noodstroomreserve hoort {res} % te zijn, maar de accu staat nu op {soc} %.',
    ],
    en: [
      'The battery is at {soc} %, which is below the backup reserve of {res} %.',
      'At {soc} %, the battery has less charge than the {res} % it should keep for backup power.',
      'The backup reserve should be {res} %, but the battery is at {soc} % now.',
    ],
    nlFun: [
      'De accu zit op {soc} %, terwijl we {res} % noodstroom hadden afgesproken. Foei, accu!',
      'Met {soc} % zit de accu krap bij kas: voor noodstroom hoort er {res} % in te blijven.',
      'De accu staat op {soc} %. Voor noodstroom hoort er {res} % in te zitten, dus er mag nog een laagje bij.',
    ],
    enFun: [
      'The battery sits at {soc} %, while we had agreed on {res} % for backup power. Naughty battery!',
      'At {soc} %, the battery is a little strapped for cash: {res} % should stay put for backup power.',
      'The battery is at {soc} %. Backup power calls for {res} %, so a little more would be welcome.',
    ],
  },
  'plan.charge': {
    nl: [
      'De accu staat op {soc} %.',
      'De lading van de accu is {soc} %.',
      'De accu is voor {soc} % gevuld.',
    ],
    en: [
      'The battery is at {soc} %.',
      'The battery’s charge is {soc} %.',
      'The battery is charged to {soc} %.',
    ],
    nlFun: [
      'Op de teller van de accu staat {soc} %.',
      'De accu meldt zich present met {soc} %.',
      'De accu heeft nog {soc} % in de benen.',
    ],
    enFun: [
      'The battery’s scoreboard shows {soc} %.',
      'The battery reports for duty with {soc} %.',
      'The battery still has {soc} % in its legs.',
    ],
  },
  'plan.charge_full': {
    nl: [],
    en: [],
    nlFun: [
      'De accu barst van de energie: {soc} %.',
      'De accu zit zo vol als een ei: {soc} %.',
      'De accu glimt van trots: {soc} % vol.',
    ],
    enFun: [
      'The battery is bursting with energy: {soc} %.',
      'The battery is packed to the rafters: {soc} %.',
      'The battery is beaming with pride: {soc} % full.',
    ],
  },
  'plan.charge_empty': {
    nl: [],
    en: [],
    nlFun: [
      'De accu rammelt van de honger: {soc} %.',
      'De procenten zijn dun gezaaid in de accu: {soc} %.',
      'De accu schraapt de restjes bij elkaar: {soc} %.',
    ],
    enFun: [
      'The battery’s stomach is rumbling: {soc} %.',
      'Pickings are slim in the battery: {soc} %.',
      'The battery is down to its last crumbs: {soc} %.',
    ],
  },
  'plan.changed': {
    nl: [
      'Sinds {since} is het plan veranderd.',
      'Dit plan is anders dan het plan in {since}.',
      'Het plan is gewijzigd na {since}.',
      'Er is iets veranderd in het plan sinds {since}.',
    ],
    en: [
      'Since {since}, the plan has been adjusted.',
      'This plan is different from the one in {since}.',
      'The plan was revised after {since}.',
      'Something in the plan changed after {since}.',
    ],
    nlFun: [
      'De puzzel is opnieuw gelegd: dit plan is anders dan in {since}.',
      'Nieuwe ronde, nieuwe kansen: het plan is veranderd sinds {since}.',
      'Bij nader inzien kon het beter: het plan is aangepast sinds {since}.',
      'De app heeft sinds {since} aan het plan zitten sleutelen.',
    ],
    enFun: [
      'The cards have been reshuffled: this plan differs from the one in {since}.',
      'Back to the drawing board: the plan has changed since {since}.',
      'On second thoughts: the plan has been revised since {since}.',
      'The app has been tinkering with the plan since {since}.',
    ],
  },
  'plan.live': {
    nl: [
      'De accu volgt de app (Live).',
      'De accu krijgt zijn opdrachten van de app (Live).',
      'De app bestuurt de accu zelf (Live).',
      'De sturing van de accu staat aan (Live).',
      'De app voert dit plan zelf uit (Live).',
    ],
    en: [
      'The battery follows the app (Live).',
      'The battery gets its commands from the app (Live).',
      'The app controls the battery itself (Live).',
      'Steering of the battery is on (Live).',
      'The app carries out this plan itself (Live).',
    ],
    nlFun: [
      'De app houdt de touwtjes in handen.',
      'De app is de dirigent en de accu speelt mee.',
      'De app zwaait de scepter.',
      'De app zit aan de knoppen.',
      'De app loopt voorop en de accu huppelt mee.',
    ],
    enFun: [
      'The app is pulling the strings.',
      'The app conducts and the battery plays along.',
      'The app rules the roost.',
      'The app is at the controls.',
      'The battery dances to the app’s tune.',
    ],
  },
  'plan.shadow': {
    nl: [
      'Dit plan is alleen berekend: de app stuurt de accu niet (Schaduw).',
      'De app kijkt alleen mee en laat de accu zijn gang gaan (Schaduw).',
      'De accu krijgt geen opdrachten; de app rekent alleen mee (Schaduw).',
    ],
    en: [
      'This plan is only calculated: the app does not steer the battery (Shadow).',
      'The app only looks on and leaves the battery to itself (Shadow).',
      'The battery gets no commands; the app only plans (Shadow).',
    ],
    nlFun: [
      'Schaduwstand: de app zit op de achterbank en blijft van het stuur af.',
      'De app is aan het droogzwemmen (Schaduw): wel een plan, maar de accu merkt er niets van.',
      'Schaduwstand: de app kijkt toe vanaf de tribune en laat de accu met rust.',
    ],
    enFun: [
      'Shadow mode: the app rides in the back seat and stays off the wheel.',
      'This is a dry run (Shadow): there is a plan, but the battery won’t notice a thing.',
      'Shadow mode: the app watches from the stands and leaves the battery in peace.',
    ],
  },
  'plan.sun_expected': {
    nl: [
      'De verwachting voor vandaag is {kwh} zonnestroom.',
      'Naar verwachting geeft de zon vandaag {kwh}.',
      'De app rekent vandaag op {kwh} zonnestroom.',
    ],
    en: [
      'Today’s forecast is {kwh} of solar power.',
      'The sun is expected to give {kwh} today.',
      'The app counts on {kwh} of solar power today.',
    ],
    nlFun: [
      'De zon heeft vandaag {kwh} voor je in petto.',
      'Op het menu van de zon staat vandaag {kwh}.',
      'Als de zon meewerkt, komt er vandaag {kwh} binnen.',
    ],
    enFun: [
      'The sun has {kwh} in store for you today.',
      'On the sun’s menu today: {kwh}.',
      'If the sun cooperates, {kwh} will come in today.',
    ],
  },
  'block.self_first': {
    nl: [],
    en: [],
    nlFun: [
      'houdt {he} het huis uit de wind en de meter rond de 0 W{end}',
      'helpt {he} het huis en balanceert hij als een koorddanser rond de 0 W{end}',
      'past {he} op het huis en houdt hij de meter netjes rond de 0 W{end}',
    ],
    enFun: [
      '{it} has the house’s back and keeps the meter around 0 W{end}',
      '{it} helps the house and balances around 0 W like a tightrope walker{end}',
      '{it} minds the house and keeps the meter neatly around 0 W{end}',
    ],
  },
  'block.self_again': {
    nl: [],
    en: [],
    nlFun: [
      'geeft {he} het huis weer een steuntje in de rug{end}',
      'neemt {he} het huis weer onder z’n vleugels{end}',
      'staat {he} weer paraat voor het huis{end}',
    ],
    enFun: [
      '{it} gives the house a leg-up again{end}',
      '{it} takes the house under its wing again{end}',
      '{it} is there for the house again{end}',
    ],
  },
  'block.charge': {
    nl: [],
    en: [],
    nlFun: [
      'vist {he} {w} uit het net{upto}',
      'doet {he} boodschappen bij het net: {w}{upto}',
      'hamstert {he} {w} uit het net{upto}',
    ],
    enFun: [
      '{it} reels in {w} from the grid{upto}',
      '{it} goes shopping at the grid for {w}{upto}',
      '{it} hoards {w} from the grid{upto}',
    ],
  },
  'block.full': {
    nl: [],
    en: [],
    nlFun: [
      'is {he} vol en zit hij met de armen over elkaar; het huis haalt zijn stroom uit het net',
      'is {he} propvol en legt hij de voeten op tafel; het huis neemt stroom uit het net',
      'hangt {he} het bordje VOL op de deur; het huis draait op stroom uit het net',
    ],
    enFun: [
      '{it} is full and sits there with its arms folded; the house gets its power from the grid',
      '{it} is chock-full and twiddles its thumbs; the house takes power from the grid',
      '{it} puts up the FULL sign; the house runs on power from the grid',
    ],
  },
  'block.reserve': {
    nl: [],
    en: [],
    nlFun: [
      'raakt {he} zijn {res} % noodstroom met geen vinger aan{level}',
      'bewaakt {he} zijn {res} % noodstroom als de kroonjuwelen{level}',
      'loopt {he} met een boog om zijn {res} % noodstroom heen{level}',
    ],
    enFun: [
      '{it} does not lay a finger on its {res} % backup power{level}',
      '{it} guards its {res} % backup power like the crown jewels{level}',
      '{it} gives its {res} % backup power a wide berth{level}',
    ],
  },
  'block.hold': {
    nl: [],
    en: [],
    nlFun: [
      'spaart {he} z’n krachten{level}',
      'draait {he} de kraan even dicht{level}',
      'zet {he} z’n energie even in de wacht{level}',
    ],
    enFun: [
      '{it} saves its strength{level}',
      '{it} turns off the tap for a while{level}',
      '{it} puts its energy on hold, without the music{level}',
    ],
  },
  'block.sun': {
    nl: [],
    en: [],
    nlFun: [
      'ligt {he} te zonnen en laadt hij op tot {pct}',
      'laat {he} zich verwennen door de zon, tot {pct}',
      'zit {he} stil en doet de zon het werk, tot {pct}',
    ],
    enFun: [
      '{it} sunbathes and charges up to {pct}',
      '{it} gets pampered by the sun, up to {pct}',
      '{it} leans back and lets the sun do the work, up to {pct}',
    ],
  },
  'block.supply': {
    nl: [],
    en: [],
    nlFun: [
      'gooit {he} er {w} tegenaan{downto}',
      'schudt {he} {w} uit z’n mouw{downto}',
      'laat {he} z’n spierballen zien met {w}{downto}',
    ],
    enFun: [
      '{it} treats you to {w}{downto}',
      '{it} pulls {w} out of a hat{downto}',
      '{it} flexes its muscles with {w}{downto}',
    ],
  },
  'live.done_supply': {
    nl: [],
    en: [],
    nlFun: [
      'De bestelling van {old} is netjes afgeleverd.',
      'Tot zover de {old} op afroep.',
      'Genoeg gezwoegd met een vaste {old}.',
    ],
    enFun: [
      'The order of {old} has been delivered.',
      'That’s all for {old} on demand.',
      'That’s enough of a steady {old} for now.',
    ],
  },
  'live.supply_after_charge': {
    nl: [],
    en: [],
    nlFun: [
      'Van halen naar brengen: het laden uit het net ({old}) is klaar en de accu levert nu {w}{why}.',
      'De rollen zijn omgedraaid: net laadde de accu nog met {old} uit het net, nu levert hij {w}{why}.',
      'Genoeg gesnoept ({old} uit het net) en de mouwen opgestroopt: de accu levert nu {w}{why}.',
    ],
    enFun: [
      'From taking to giving: charging from the grid ({old}) is done and the battery is now supplying {w}{why}.',
      'The tables have turned: a moment ago the battery was still charging from the grid at {old}, now it is supplying {w}{why}.',
      'Enough snacking ({old} from the grid), sleeves rolled up: the battery is now supplying {w}{why}.',
    ],
  },
  'group.back_self': {
    nl: [
      'Het huis krijgt weer hulp van de accu (NOM).',
      'Daarmee gaat de accu weer het huis helpen (NOM).',
    ],
    en: [
      'The battery is back to keeping the meter near zero.',
      'Keeping the meter near zero is up to the battery again.',
    ],
    nlFun: [
      'De accu pakt de draad weer op en helpt het huis (NOM).',
      'De accu mag de wei weer in: hij helpt het huis waar nodig (NOM).',
    ],
    enFun: [
      'The battery picks up where it left off, keeping the meter near zero.',
      'The battery is off the leash, keeping the meter near zero again.',
    ],
  },
} as const satisfies Record<string, Words>;

export type Slot = keyof typeof WORDINGS;
