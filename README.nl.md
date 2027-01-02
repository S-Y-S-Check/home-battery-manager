# HBM for Sunpura

[English](README.md) | **Nederlands**

HBM staat voor Home Battery Manager: een Homey-app (`nl.syscheck.ems`) die voor elk kwartier uitrekent wat een Sunpura-thuisaccu het best kan doen: laden als
stroom goedkoop is of de zon schijnt, bewaren, of aan het huis leveren als de prijs hoog is. De app leest je dynamische prijzen
uit Homey Energie, leert hoeveel stroom het huishouden gebruikt, maakt een eigen zonverwachting en legt in gewone woorden uit
waarom hij iets kiest. Hij praat met de accu via je eigen netwerk, zonder de cloud.

**Wat je nodig hebt:** een Homey met lokale apps (geen Homey Cloud), een contract met dynamische stroomprijzen, en een meter
van het net in Homey, zoals een P1-meter; zie [Eisen en grenzen](#eisen-en-grenzen). De app begint in Schaduw: hij maakt
alleen een plan. Pas als jij Live aanzet, stuurt hij je accu; zie [Status](#status) en [Disclaimer](#disclaimer).

<p align="center">
  <img src="assets/images/xlarge.png" alt="Een thuisaccu van Sunpura met drie modules tegen een houten wand, in de avond" width="640">
</p>

> **Herkomst (fork).** Deze app is begonnen als afsplitsing van
> [AECC Battery](https://github.com/StekkerDeal/aecc-battery-homey) van [StekkerDeal](https://stekkerdeal.nl/). Versie 0.1.0
> was AECC Battery 1.2.4 met een nieuwe app-id (`nl.syscheck.ems`), naam en auteur. De verbinding met de accu, de drivers voor
> de accu en de PV-ingang, het koppelen en de flowkaarten van de accu komen uit die app. Zoals ze in AECC Battery 1.2.4 waren, vallen ze onder de MIT-licentie daarvan. Wat SYSCheck er later aan wijzigde, valt onder PolyForm Noncommercial. Het
> plannen, het sturen, de instelpagina, de widgets en de drivers voor de Smart Socket en de P1-meter zijn voor deze app
> geschreven en vallen onder de licentie PolyForm Noncommercial; zie [Licentie](#licentie). Gebruik deze app en AECC Battery
> niet tegelijk voor dezelfde accu: de accu accepteert één lokale verbinding.

## Status

- **Experimentele versie, in ontwikkeling.** Wat er per versie veranderde staat in het [overzicht van
  wijzigingen](CHANGELOG.nl.md). Hoe je hem installeert staat bij [Installeren](#installeren).
- **Getest op één apparaat.** Eén Sunpura S2400 (de eerste uitvoering) in één huishouden. Schaduw draait al weken; sturen in Live is nog maar kort
  in gebruik. Reken op ruwe randjes. Van elke andere accu zegt de app of hij niet getest of niet ondersteund is, en Live vraagt
  dan eerst een vinkje; zie [Getest, niet getest, niet ondersteund](#getest-niet-getest-niet-ondersteund).
- **De app stuurt echte apparatuur.** In Live geeft de app laad- en ontlaadopdrachten aan een accu die aan het net hangt.
  Gebruik is op eigen risico; zie [Disclaimer](#disclaimer).
- **De app begint in Schaduw.** Na het installeren plant en vergelijkt hij alleen. Sturen begint pas als jij Live aanzet.
- **Onafhankelijk.** Deze app is niet gemaakt door Sunpura.
- **Gericht op Nederland.** De rekenhulp voor de prijs, de energiebelasting en de regels voor
  teruglevering zijn Nederlands. De app werkt mogelijk ook in andere landen waar Homey Energie dynamische
  prijzen geeft, maar dat is niet getest.
- Talen: Nederlands en Engels. De schermafbeeldingen op deze pagina zijn van de Engelse versie.

## Voor wie, en hoe te beginnen

Is een thuisaccu nieuw voor je, neem dan de tijd. Laat de functies rustig tot je doordringen en lees de uitleg op de
pagina's en op tab Hulp voordat je instellingen wijzigt of Live aanzet. Je verliest niets door de app een tijd in
Schaduw te laten staan.

- **Het doel is begrijpen.** De app wil laten zien wat je huis doet en hoe stroom zich over een dag gedraagt. Een thuisaccu
  is niet zozeer een terugverdienmodel, maar een investering in strategisch inzicht: weten wat een dag, een week, een maand
  en een jaar kosten, en die kosten zo laag mogelijk houden.
- **Meten is weten.** Hoe meer Homey weet over je verbruik, hoe beter het inzicht en hoe efficiënter de accu kan werken.
  Een meter op de netaansluiting is de basis; elke extra meter en slimme stekker die Homey kent voegt detail toe, zoals de
  beurten van grootverbruikers en het sluipverbruik.
- **De app leert eerst.** Het plan steunt op wat de eigen database van de app heeft ontvangen. Wat hij daarvoor nodig heeft, legt hij
  elke minuut zelf vast: je meters, en het vermogen en de lading van de accu. Bij Instellen, Opnemen kies je welke waarden erbij
  komen. Voor de tijd voordat hij zelf begon op te nemen, neemt de app de geschiedenis over
  die Homey Insights van die waarden heeft: gemiddelden per uur voor de laatste 14 dagen, en per 6 uur voor dit en het
  vorige kalenderjaar. Reken erop dat het plan in de eerste dagen en weken beter wordt.
- **De database groeit.** Minuutwaarden blijven 90 dagen bewaard, tenzij je iets anders kiest (1 tot 3.650 dagen, bij
  Instellen, Opnemen); de samenvattingen per kwartier, uur en dag blijven altijd bewaard. Afhankelijk van hoeveel je wilt bewaren zijn
  dat jaren aan nuttige gegevens. Bij Instellen, Opnemen zie je hoeveel opslag dat ongeveer kost. Bij Hulp, Systeem exporteer je ze als CSV, per tabel en periode (samenvattingen over lange periodes, ruwe minuutwaarden hooguit 2 dagen per keer). Zet daarvoor Uitgebreid aan.
- **De gegevens blijven lokaal.** De database staat op je eigen Homey. Er wordt niets van verstuurd; zie
  [Privacy](#privacy).

## Ondersteuning en koers

De auteur wil deze app zo lang mogelijk ondersteunen en gemelde bugs oplossen. Er is heel bewust gekozen voor stabiliteit
op de lange termijn, en niet voor veel functies. Om die reden ligt de focus vooralsnog alleen bij de Sunpura-lijn. Andere
merken met hetzelfde protocol werken mogelijk ook (zie [Ondersteunde apparaten](#ondersteunde-apparaten)), maar daar is de
app niet op afgesteld en niet mee getest.

## Wat de app doet

- Maakt een plan per kwartier, voor vandaag en morgen, en rekent dat elke 5 minuten opnieuw uit.
- Gebruikt de dynamische stroomprijzen van Homey Energie, met je eigen kostenformule. Er zijn geen flows en geen andere app
  voor nodig.
- Is gemaakt voor Nederlandse energiecontracten: een rekenhulp voor 16 Nederlandse dynamische leveranciers, de Nederlandse
  energiebelasting en de teruglevering per leverancier.
- Leert het verbruik van het huis over de dag, het sluipverbruik en de beurten van grootverbruikers, uit de meters en slimme
  stekkers die Homey al kent.
- Maakt een eigen zonverwachting per dakvlak, met weer van Open-Meteo, en stelt die bij met wat er gemeten is.
- Biedt zeven strategieën en een handmatig weekschema.
- Legt elk blok van het plan in woorden uit, en laat achteraf zien wat een dag kostte: gemeten, volgens de app, met alleen
  zelfconsumptie (de accu volgt je huis, nul op de meter) en zonder accu.
- Bewaakt de groep in de meterkast waar de accu op zit, en valt terug op zelfconsumptie als er iets mis is.
- Toont alles op een instelpagina met vijf tabbladen en in 9 dashboard-widgets, en stuurt meldingen naar de Homey-tijdlijn of
  naar een flowkaart.

## Hoe het werkt

### 1. Het plan

Elke 5 minuten kijkt de app naar de prijzen, het verwachte verbruik van het huis, de verwachte zon en de stand van de accu, en
rekent uit wat de accu in elk kwartier tot morgen middernacht moet doen: zelfconsumptie, laden uit het net, bewaren, de
reserve voor stroomuitval (noodstroomreserve) bewaren, of leveren. Het plan staat er als zin, als tekening en als lijst
van blokken, elk met de reden erbij. In de tekening staat ook waarom: de prijs waarvoor hij laadt, de prijs op het moment
dat je huis die stroom gebruikt, en wat dat per kWh oplevert.

<p>
  <img src="docs/images/plan-chart.png" alt="Tab Vandaag, de dag van je accu: bovenaan een band met wat hij doet, daaronder hoe vol hij is met de stroomprijs erachter, en de zon met het verwachte verbruik; tot nu gemeten en daarna gepland (hier lichter van kleur: in Schaduw voert de app het plan niet uit)" width="380">
  <img src="docs/images/plan-blocks.png" alt="Tab Vandaag, de blokken van het plan voor vandaag en morgen: tijden, wat de accu doet en hoe vol hij dan is" width="380">
</p>

### 2. Uit, Schaduw of Live

| Stand       | Wat de app doet                                                                            |
| ----------- | ------------------------------------------------------------------------------------------ |
| **Uit**     | Plant niet, stuurt niet                                                                    |
| **Schaduw** | Plant en vergelijkt; een andere app, de accu of de AI stuurt                               |
| **Live**    | Plant en stuurt de accu; ziet hij een probleem, dan gaat de accu terug naar zelfconsumptie |

In Uit en in Schaduw schrijft de planner niets naar de accu. Er zijn uitzonderingen, die je allemaal zelf in de hand hebt: de
groepsbewaking, als je die hebt toegestaan in te grijpen terwijl de app niet stuurt (standaard uit); een onder- of bovengrens
van de laadstand die je bij Instellen, Accu wijzigt; het eenmalig omzetten naar zelfconsumptie als je Live verlaat; en alles
wat je zelf doet met het accu-apparaat of de flowkaarten daarvan. Schaduw is bedoeld om een aantal dagen te kijken hoe het
plan zich verhoudt tot wat er echt gebeurde.

In Live volgt de app elke 5 minuten het plan en controleert hij elke minuut op overbelasting. Als het plan zelfconsumptie
kiest, en bij terugvallen, kies je wat de accu dan doet: **Zelfconsumptie (zonder AI)**, waarbij de accu alleen de meter volgt
(aanbevolen bij Live), of **Sunpura AI**, waarbij de accu zijn eigen schema volgt.

<p>
  <img src="docs/images/steering-mode.png" alt="Kaart Sturing met de standen Uit, Schaduw en Live, hier met de groepsbewaking die mag ingrijpen" width="380">
  <img src="docs/images/overview-now.png" alt="De vijf tabbladen met tab Vandaag open: wat de accu nu doet, waarom, hoe vol hij is en wie stuurt" width="380">
</p>

### 3. Beveiligingen

- **Vergrendeling.** Live wordt geweigerd als een andere sturing aanstaat of de schakelaar daarvan niet te lezen is, als er
  geen schakelaar gekozen is en je bij “Stuurt nog iets anders deze accu?” geen Nee hebt gekozen, als de accu niet
  verbonden is, of als er meer dan één accu is of een Master met Slaves.
- **Vóór Live.** Live kan pas aan als de app weet of de accu een eigen groep in de meterkast heeft en welke
  hoofdaansluiting je huis heeft, als hij de netmeting heeft zien bewegen, en als Homey de prijzen in euro geeft. Wat er
  mist, vraagt of vertelt hij op dat moment. Op een Homey Pro van 2016 tot 2019 kan Live niet: die heeft waarschijnlijk te
  weinig geheugen voor deze app. Stond Live voor een update al aan, dan blijft het aan.
- **Bewaking en terugvallen.** De app zet de accu terug op zelfconsumptie als de gegevens van de accu ouder zijn dan
  2 minuten, als het sturen 15 minuten niet heeft gedraaid, of als het gemeten vermogen 8 minuten of langer meer dan 150 W afwijkt van de opdracht. De app gaat dan zelf terug naar Schaduw en zet
  een melding op de tijdlijn. Er zijn twee uitzonderingen. Een accu op 10 % of minder mag hooguit een uur lang langzaam
  laden. Vanaf 90 % mag een accu die laadt even wachten: de app laadt door tot hij echt vol is.
- **Geen plan.** Kan de app geen plan maken, bijvoorbeeld omdat er geen prijzen zijn, dan zet hij de accu op
  zelfconsumptie. Live blijft aan, en de app gaat vanzelf verder zodra er weer een plan is. Zijn alleen de prijzen van
  morgen er nog niet, dan rekent het plan vanaf 15:00 met een schatting uit de afgelopen weken, en dat staat er dan bij.
  Ontbreekt er een uur in de prijzen, dan schat de app dat uit de uren ernaast. Op een schatting verkoopt hij nooit.
- **Accu onbereikbaar.** De accu volgt nog zijn laatste opdracht en Live wacht. Is hij terug, dan gaat Live verder. Moest
  hij laden of wachten, dan alleen als hij hooguit een dag weg was. Is hij zijn opdracht kwijt, bijvoorbeeld omdat de stroom eraf
  was, dan ziet de bewaking dat binnen ongeveer 10 minuten en valt de app terug.
- **Geen netmeting meer.** Valt de meter van het net weg terwijl Live stuurt, dan gaat de app door met het plan. Je krijgt
  een bericht, meestal binnen een kwartier, en nog een als er weer gemeten wordt. Tot die tijd ziet de app niet of er te veel
  stroom uit het net komt, tenzij de accu zelf een meter leest.
- **Groepsbewaking.** Deelt de accu een groep in de meterkast met andere apparaten, dan controleert de app elke minuut en
  verlaagt of pauzeert hij het laden, zodat de groep onder zijn zekering blijft (10, 13, 16, 20 of 25 A). Dat werkt in Live,
  en in Uit of Schaduw alleen als je het toestaat.
- **Netaansluiting.** Een controle per minuut stopt het laden als het hele huis meer zou vragen dan je hoofdaansluiting
  aankan (bij 1 x 25 A ongeveer 5,2 kW). Die aansluiting kies je bij Instellen, Meterkast; Live vraagt er de eerste keer om.
  “Weet ik niet” telt als 1 x 25 A, in Nederland de kleinste gewone. Bij drie fasen kijkt de app niet per fase: hij rekent
  alsof alles wat je huis gebruikt over de fase van de accu loopt, ook als je zonnepanelen op een andere fase leveren (zolang
  Homey die meet). Dat is veilig, maar hij laadt soms minder dan kan. Zolang je niets hebt gekozen, rekent de app
  met 1 x 35 A.
- **Accubescherming.** Is de accu bijna leeg, dan kan hij zichzelf bijladen. De app herkent dat.

## Strategieën en weekschema

| Strategie                                  | In het kort                                                                                        |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| **Laagste rekening (aanbevolen)**          | Rekent per kwartier uit wat het minst kost: laden uit het net, bewaren of leveren aan het huis     |
| **Nul op de meter**                        | De accu volgt alleen de slimme meter; kijkt niet naar de prijs en laadt niet uit het net           |
| **Goedkoop laden, verder nul op de meter** | Laadt uit het net in de goedkope uren; daarbuiten volgt de accu de slimme meter                    |
| **Handelen met het net**                   | Zoals Laagste rekening, maar mag ook aan het net verkopen als elke kWh een minimale winst oplevert |
| **Bewaren**                                | Onder “Meer keuzes”: de accu levert niets en laadt niet uit het net                                |
| **Niet laden uit het net**                 | Onder “Meer keuzes”: levert aan het huis of bewaart; alleen de zon laadt de accu                   |
| **Niet ontladen**                          | Onder “Meer keuzes”: bewaart of laadt uit het net; levert niets aan het huis                       |

**Zon opslaan tijdens wachten** (tab Sturing, standaard uit): laat het plan de accu wachten, dan volgt hij de
meter niet en gaat de zonnestroom die je overhoudt naar het net. Met deze keuze zet de app de accu op zelfconsumptie zonder
AI zodra er 2 minuten 100 W of meer naar het net gaat, en weer terug als het huis stroom tekortkomt. Vlak bij de
reserve, of als de laatste keren meer lading kostten dan opleverden, is dat 400 W. Onder de reserve begint hij niet. Zakt de lading 1 %, dan
wacht hij weer. Hij kan een paar minuten ontladen als de zon weggaat, wisselt hooguit 6 keer per uur en doet het niet met meer dan één accu. Blijft de stekker van de
accu daarna hangen op een oude waarde, dan krijg je bericht en let de app op de lading van de accu. **Nog niet
gemeten:** of de accu in die stand echt zonnestroom van het dak opslaat. Bij Hulp, Systeem staan de laatste 20 keer, met wat er in en uit
de accu ging. Kan de app de accu niet bereiken terwijl hij zon opslaat, dan blijft de accu in die stand en helpt hij ook het
huis tot de verbinding terug is. Kijk bij een trage accu waarvan de instellingen niet terug te lezen zijn eerst een dag mee.
Het loont pas als teruggeleverde stroom minder oplevert dan stroom kost; voor de meeste mensen in Nederland is dat zo.

**Lege accu binnen een dag een beetje bijladen** (tab Sturing, standaard aan, alleen in Live): op 10 % zit er nog maar weinig
in de accu, en hij verbruikt zelf ook stroom; na een dag of twee kan hij helemaal leeg zijn. Is de accu 12 uur leeg en laadt
het plan, het weekschema, “Laad vannacht” of de zon hem niet binnen 24 uur nadat hij leeg raakte, dan laadt de app hem ongeveer 0,5 kWh bij:
hooguit 1.200 W, meestal een half uur, op het goedkoopste moment voordat die 24 uur om zijn. Laadt het plan de accu binnen 6
uur na dat moment zelf uit het net, dan wacht de app daarop en zegt hij wanneer dat is; 30 uur nadat de accu leeg raakte, laadt hij toch bij.
Dat gebeurt uit het net, ook bij een strategie die verder niet uit het net laadt. Tussen twee keer zit minstens 20 uur, of
minder als er door kou of een drukke groep maar weinig in kwam. De app blijft daarbij onder wat de groep in de meterkast, de
kou en Pieken afvlakken toestaan. Neemt de accu niets op, dan stopt de app met laden, krijg je bericht en probeert hij het
een dag later opnieuw. Nagerekend met de prijzen en het verbruik van één huis: ongeveer 20 keer in 106 winterdagen, samen
minder dan € 1. Met een vaste stroomprijs of Nul op de meter kan het in de winter bijna elke dag zijn.

**Pieken afvlakken** (tab Sturing, standaard uit): je stelt een grens in voor wat het huis uit het net mag halen
(1.500 tot 17.000 W, om te beginnen 3.000 W). Zou het huis door het laden van de accu daarboven komen, dan laat de app de
accu minder laden: huis en laden blijven samen 200 W onder de grens. De app kijkt elke minuut, verlaagt meteen, verhoogt
hooguit elke 10 minuten en stopt met laden als er minder dan 300 W over is. Het plan houdt vooraf rekening met de grens en
kiest zo nodig meer kwartieren om te laden; met een lage grens duurt laden dus langer. Een laadvermogen dat je zelf vastzet
in het weekschema laat de app met rust, en de groep in de meterkast gaat altijd voor. De app grijpt alleen in Live in; in
Schaduw rekent hij het op papier uit. **Ook bijspringen tijdens wachten** telt in deze versie alleen op papier mee: Hulp,
Systeem laat zien wat het had opgeleverd, maar de accu krijgt er geen opdracht voor. Het cijfer zonder deze functie is
een schatting. Een piek van een paar minuten is
voorbij voordat een accu volgt. In Nederland verlaagt Pieken afvlakken je rekening nu niet; in Vlaanderen betaal je voor je
hoogste kwartier en kan het wel schelen. Het werkt nog niet met meer dan één accu in gebruik, of met een Master en Slaves. **Het beveiligt geen zekering** en is geen reden voor een kleinere aansluiting.

Met het **Weekschema (handmatig)** leg je blokken vast per weekdag of voor één datum, per kwartier: laden met een vermogen,
ontladen met een vermogen, of een strategie. Het plan werkt om de blokken heen. Het werkt in Schaduw (alleen op papier) en in
Live.

<p>
  <img src="docs/images/steering-strategy.png" alt="Keuze van de strategie: Laagste rekening, met uitleg" width="380">
  <img src="docs/images/steering-week.png" alt="Weekschema met één blok op werkdagen van 17:00 tot 20:00" width="380">
</p>

## De instelpagina, per tabblad

Bovenaan staan vijf tabbladen, met daaronder de stand van de app (Uit, Schaduw of Live) en de schakelaar **Uitgebreid**. Staat
die uit (Eenvoudig), zoals bij een nieuwe installatie, dan zie je wat je accu doet, waarom, wat het oplevert en wat je kunt
instellen, met alle uitleg erbij: het belangrijkste staat open, de rest is één regel met hoe het staat, en een tik opent die.
Met Uitgebreid komen de lijsten en getallen erbij voor wie meer wil weten, en staan de meeste onderdelen open; **Alles uitklappen**
opent een heel blad, **Alles inklappen** vouwt het dicht, en de app onthoudt dat.

| Tabblad                | Wat je er vindt                                                                                                                                                                                                                   |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Vandaag**            | Wat de accu nu doet en waarom; wat hij de laatste dagen kostte of opleverde; de eerste stappen; de dag van je accu, met prijs, zon en verbruik; zon, prijs en weer; vandaag tot nu; onderaan de knoppen om direct iets te regelen |
| **Sturing**            | Uit, Schaduw of Live, de strategie, de reserve voor stroomuitval, het weekschema en Niet thuis                                                                                                                                    |
| **Inzicht, Kosten**    | Prijs per kwartier, of laden vandaag loont, wat je stroom kostte en waar het verschil met zonder accu vandaan komt, wat elke strategie had gekost, het jaaroverzicht                                                              |
| **Inzicht, Accu**      | De stand nu, het gemeten rendement van vol tot vol, wat erin en eruit ging per dag, week, maand en jaar                                                                                                                           |
| **Inzicht, Zon**       | Verwachte en gemeten zon, het weer, hoe goed de verwachting klopt, zonadvies                                                                                                                                                      |
| **Inzicht, Apparaten** | Grootverbruikers met het goedkoopste moment om te starten, sluipverbruik, verbruik per apparaat, pieken die geen stekker ziet                                                                                                     |
| **Inzicht, Rapport**   | Een dag, week, maand of jaar in gewone zinnen, grafieken en tabellen, om te lezen, af te drukken of te bewaren, en de vinkjes voor een seintje als het klaar is                                                                   |
| **Instellen**          | Een lijst met per onderdeel hoe het staat; een tik opent het                                                                                                                                                                      |
| **Hulp**               | Zoeken in alle uitleg, of de app werkt, wat je doet als er iets misgaat, de uitleg van de kaarten, de begrippen en de widgets, en waarom deze app bestaat                                                                         |
| **Hulp, Systeem**      | Met Uitgebreid: diagnose van de accu's en de app, alleen lezen, en de CSV-export. Schrijft niets naar een accu                                                                                                                    |

| Instellen               | Wat je er vindt                                                                                                      |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------- |
| **Accu**                | De getallen waar het plan mee rekent, zoals de grenzen en vermogens van de accu                                      |
| **Meters en zon**       | Welk Homey-apparaat wat meet, de dakvlakken voor de zonverwachting, de locatie voor het weer                         |
| **Stroomcontract**      | Je leverancier, de rekenhulp voor de prijsformule, de teruglevering                                                  |
| **Meterkast**           | De groep van de accu (eigen of gedeeld, en met welke stekkers) en je hoofdaansluiting                                |
| **Apparaten en lampen** | Wat elke stekker is, lampen zonder meter, een stekker of meter vervangen                                             |
| **Meldingen**           | Per soort melding: Homey-tijdlijn, een flowkaart, of beide (plan in woorden, dag- en weekrapport, problemen, advies) |
| **Opnemen**             | Welke waarden de app elke minuut vastlegt in zijn eigen database (met Uitgebreid)                                    |
| **Weergave**            | Eenvoudig of Uitgebreid, licht of donker, en op welke dag een week begint                                            |
| **Back-up**             | Alles van de app bewaren in één bestand, zo'n bestand nakijken en terugzetten                                        |

**Een vraag van de app.** Heeft de app een vraag voor je, bijvoorbeeld of een nieuwe stekker bij een bekend apparaat hoort,
dan staat die op tab Vandaag, met een knop naar de plek waar je antwoord geeft. Kies je **Later**, dan komt hij daar niet
terug.

Een week begint op maandag, net als de officiële (ISO) week. Bij **Instellen, Weergave** kun je zondag kiezen; de
accutotalen, de kosten per week, de rapporten, het weekschema en de dag van het weekrapport volgen die keuze.

**In een breed venster.** Op een computer, in een browser, opent de knop bovenaan dezelfde pagina in een breed tabblad van
de browser, met meer ruimte voor grafieken en formulieren. Dat tabblad heeft zelf geen toegang: het gebruikt de inlog van
de pagina in Homey, dus het tabblad van Homey moet open blijven staan. Er is geen extra inlog, sleutel of adres, en de app
heeft er geen route voor. Het tabblad laat het venster van Homey los zodra het opent, dus een andere website die je er
later in bezoekt, kan zo niet bij Homey komen.

De knop staat er op my.homey.app en in de webapp van Homey op je eigen netwerk (`http://192.168.1.20:4859/web`, met het
IP-adres van jouw Homey). Vanaf je eigen netwerk opent het tabblad op het beveiligde adres van diezelfde Homey
(`https://192-168-1-20.homey.homeylocal.com:4860`), zodat de browser het gescheiden houdt van de inlog van de webapp.
Sommige routers houden dat adres tegen; dan staat er geen knop, maar een regel die zegt waarom, met een knop naar
my.homey.app.

<p>
  <img src="docs/images/overview-chart.png" alt="Tab Vandaag, dezelfde tekening van nu tot en met morgen, met één schaal voor de prijs" width="380">
  <img src="docs/images/prices-ruler.png" alt="Prijsliniaal die laat zien of laden vandaag en morgen loont" width="380">
</p>
<p>
  <img src="docs/images/costs-chart.png" alt="Kosten per dag: gemeten, de app, alleen zelfconsumptie en zonder accu" width="380">
  <img src="docs/images/battery-now.png" alt="Inzicht, Accu: de stand nu en het gemeten rendement van vol tot vol" width="380">
</p>
<p>
  <img src="docs/images/sun-forecast.png" alt="Grafiek van verwachte tegen gemeten zonne-energie per dag" width="380">
  <img src="docs/images/devices-standby.png" alt="Sluipverbruik van het huis per nacht, verdeeld per slimme stekker" width="380">
</p>

De schermafbeeldingen op deze pagina tonen voorbeeldgegevens uit een testset, geen actuele cijfers. Meer afbeeldingen staan
in [`docs/images`](docs/images).

### Eerlijke cijfers

De app belooft geen besparing. Hij meet. Inzicht, Kosten vergelijkt elke dag met dezelfde dag zonder accu, telt het
eigen verbruik van de accu en de verliezen van laden en ontladen apart mee, en zegt het ook als een dag met accu duurder was
dan zonder. Elke nacht plant de app gisteren opnieuw, om te zien welke instelling het beter had gedaan.

### Verder goed om te weten

- **Grootverbruikers.** De app leert de beurten van apparaten op opgenomen slimme stekkers en zoekt het goedkoopste
  startmoment. Alleen lezen: de app schakelt nooit uit zichzelf een stekker.
- **Een stekker of meter vervangen.** Met “Vervangen door…” bij Instellen, Apparaten en lampen gaan de metingen, de instellingen en de taken
  van een slimme stekker of meter over op het apparaat dat ervoor in de plaats kwam. De app kijkt eerst of het nieuwe
  apparaat past, laat zien wat er meegaat en vraagt het dan. De metingen worden samengevoegd; dat is niet terug te draaien.
- **Pieken zonder stekker.** Kort, groot verbruik dat de slimme meter ziet en geen enkele stekker. Je kunt zo'n piek een
  naam geven. Lijkt een nieuwe stekker dat apparaat te meten, dan vraagt de app of het hetzelfde apparaat is.
- **Niet thuis.** De app rekent dan met het verbruik van een leeg huis, laadt minder uit het net en leert niet van die dagen.
- **Rekenhulp voor de prijs.** Helpt de kostenformule in Homey Energie in te stellen voor 16 Nederlandse dynamische
  leveranciers: ANWB Energie, Budget Energie, easyEnergy, Eneco, EnergyZero, Frank Energie, Greenchoice, Hegg Energy,
  NextEnergy, Oxxio, Pure Energie, Quatt Energy, Tibber, Vandebron, Vattenfall en Zonneplan. Een andere leverancier vul je
  met de hand in.
- **Teruglevering per leverancier.** Het plan en de vergelijkingen rekenen per kwartier met wat je leverancier voor
  teruglevering betaalt.

### Back-up

Bij **Instellen, Back-up** bewaar je al je metingen en instellingen in één bestand (`.hbm`), en zet je zo'n bestand terug.

- **Maken** gaat op een computer. Bij _Bewaar het bestand_ gaat een tabblad open dat het opslaat, want een pagina binnen Homey kan geen bestand bewaren. Op een
  tragere Homey kan het een kwartier duren; de app werkt intussen gewoon door.
- **Nakijken** is het bestand nog een keer kiezen op de gewone pagina. De app kijkt dan of het heel is aangekomen. Er
  verandert niets, en daarna weet je of de back-up goed is.
- **Terugzetten** voegt je oude dagen en je dagen van nu samen: niets telt dubbel en je raakt geen dag kwijt. Het kan alleen
  op dezelfde Homey, ook als de app verwijderd en opnieuw geïnstalleerd is. Je start de app één keer opnieuw; daarna staat hij
  in Schaduw, en de eerste keer zet je Live zelf weer aan. Gaat het mis, dan gaat de app terug naar hoe het was. Gaf je
  over de meterkast intussen een ander antwoord dan toen, dan blijft het voorzichtigste van de twee staan.
- **Wat er niet in zit:** wat Homey zelf bewaart. Na het verwijderen van de app voeg je de apparaten ervan opnieuw toe (de
  app zegt welke instellingen ervan je had veranderd), kies je in flows met een kaart van je accu de accu opnieuw, en
  beginnen de lijnen in Homey Insights opnieuw. Zet de app op Schaduw vóór je hem verwijdert: anders gaat je accu
  door met zijn laatste opdracht, ook met laden.

Aan het bestand is te zien wanneer er iemand thuis is, en soms waar je woont; houd het dus voor jezelf. Er staan geen
wachtwoorden in.

## Widgets

Negen dashboard-widgets, elk in een licht en een donker thema.

<table>
  <tr>
    <td align="center"><img src="docs/images/widget-energy.png" alt="Widget Energie nu met de stromen tussen zon, net, huis en accu" width="250"><br><b>Energie nu</b></td>
    <td align="center"><img src="docs/images/widget-flows.png" alt="Widget Energiestromen: waar de stroom nu heen gaat" width="250"><br><b>Energiestromen</b></td>
    <td align="center"><img src="docs/images/widget-battery.png" alt="Widget Thuisaccu nu met de laadstand, het plan en de cijfers van nu" width="250"><br><b>Thuisaccu nu</b></td>
  </tr>
  <tr>
    <td align="center"><img src="docs/images/widget-plan.png" alt="Widget Energieplan voor de komende 24 uur" width="250"><br><b>Energieplan</b></td>
    <td align="center"><img src="docs/images/widget-prices.png" alt="Widget Stroomprijs met de prijs nu en de goedkoopste twee uur" width="250"><br><b>Stroomprijs</b></td>
    <td align="center"><img src="docs/images/widget-cost.png" alt="Widget Wat kostte een kWh: prijs per kWh per dag, met en zonder accu" width="250"><br><b>Wat kostte een kWh</b></td>
  </tr>
  <tr>
    <td align="center"><img src="docs/images/widget-sun.png" alt="Widget Zon met de opbrengst van vandaag, de verwachting en het weer" width="250"><br><b>Zon</b></td>
    <td align="center"><img src="docs/images/widget-appliances.png" alt="Widget Grootverbruikers met de beste starttijd per apparaat" width="250"><br><b>Grootverbruikers</b></td>
    <td align="center"><img src="docs/images/widget-base.png" alt="Widget Sluipverbruik met het vermogen dat altijd aanstaat, per nacht en per stekker" width="250"><br><b>Sluipverbruik</b></td>
  </tr>
</table>

## Ondersteunde apparaten

### Wat de app aan Homey toevoegt

De app heeft vier soorten apparaten. AECC Battery, de app waar deze uit is voortgekomen, heeft de eerste twee; de Smart
Socket en de P1-meter zijn voor deze app geschreven, zodat meer van de Sunpura-lijn zonder andere app in Homey te lezen is.

| Apparaat                   | Driver    | Klasse       | In AECC Battery | Hoe het verbindt                                                    | Wat het is                                                                                              |
| -------------------------- | --------- | ------------ | --------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| **Sunpura-thuisaccu**      | `battery` | `battery`    | Ja              | Lokaal netwerk, TCP-poort 8080; gevonden door zoeken of op IP-adres | Het hoofdapparaat: laadstand, vermogen, energietotalen en alle bediening                                |
| **PV-ingang Sunpura-accu** | `pv`      | `solarpanel` | Ja              | Via zijn accu; je kiest de accu                                     | De zonnepanelen op een accu die je al hebt toegevoegd, in Homey Energie geteld als opwek                |
| **Sunpura Smart Socket**   | `plug`    | `socket`     | Nee             | Via zijn accu; je kiest de accu en de stekker                       | De Sunpura Smart Socket die in de app van de fabrikant aan de accu gekoppeld is: vermogen en aan of uit |
| **Sunpura P1-meter**       | `p1meter` | `sensor`     | Nee             | Lokaal netwerk, zijn eigen webpagina (poort 80); zoeken of IP-adres | De Sunpura P1-meter, of een andere P1-meter met zo'n zelfde webpagina: netvermogen en tellers           |

- De PV-ingang en de Smart Socket openen geen eigen verbinding: ze gebruiken de sessie van hun accu, en zijn niet
  beschikbaar zolang die accu dat niet is. Voeg de PV-ingang alleen toe als er panelen op die accu zijn aangesloten.
- De Smart Socket wordt standaard via de accu gelezen, en dan alleen gelezen. Koppel hem eerst in de app van de fabrikant
  aan de accu, met de communicatie op “tcp”. Rechtstreeks lezen kan ook; zie
  [Smart Socket: via de accu of rechtstreeks](#smart-socket-via-de-accu-of-rechtstreeks).
- De P1-meter wordt alleen gelezen: één verzoek aan de eigen webpagina van de meter per meting, elke seconde of elke
  10 seconden, afhankelijk van de slimme meter (of een interval dat je zelf kiest). Hij is standaard uitgesloten van Homey
  Energie, omdat hij meestal dezelfde netaansluiting meet als een andere meter; sluit hem op Homey ouder dan 13.6.0 met de
  hand uit in de Energie-instellingen van het apparaat.
- Wat elk apparaat toont staat onder [Capabilities](#capabilities).

### Smart Socket: via de accu of rechtstreeks

De instelling “Verbinding” van het apparaat bepaalt hoe de app de stekker leest. In de app van de fabrikant heeft de
stekker een bijpassende instelling voor zijn communicatie; die kan deze app niet wijzigen.

|                                         | Via de thuisaccu (standaard, aanbevolen)                                                 | Rechtstreeks                                                                       |
| --------------------------------------- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Communicatie van de stekker             | “tcp”                                                                                    | “http”                                                                             |
| Een accu in Homey nodig                 | Ja                                                                                       | Nee: zo is ook een stekker zonder accu toe te voegen                               |
| Toont                                   | Vermogen, aan of uit                                                                     | Vermogen, aan of uit, spanning, stroom, energie                                    |
| Schakelen vanuit Homey                  | Nee                                                                                      | Alleen als je “Schakelen vanuit Homey” aanzet bij de instellingen van het apparaat |
| Wie de stekker kan lezen en schakelen   | De accu, en wie de app van de fabrikant gebruikt                                         | Elk apparaat op je thuisnetwerk: de stekker vraagt geen wachtwoord                 |
| Als de stekker op de andere stand staat | De accu herhaalt oude waarden; vindt de app de stekker op “http”, dan meldt hij dat snel | De verbinding wordt geweigerd; de app meldt dat                                    |

- **Status van “Rechtstreeks”.** Gebouwd naar het integratiedocument van de fabrikant van 22 december 2026 en naar wat een
  echte stekker (SPlug-EC01) die dag antwoordde: zijn meetwaarden, en een opdracht om aan te gaan. Uitschakelen is op een
  echte stekker nog niet geprobeerd, en het document noemt geen minimale firmware. Kies je het, dan leest de app de stekker
  eerst één keer en weigert hij met de reden als dat mislukt; er verandert dan niets.
- **Adres.** Laat het IP-adres leeg, dan zoekt de app de stekker op zijn serienummer, ook als hij een ander adres krijgt.
  Of vul het adres in dat je router toont. Alleen adressen van een thuisnetwerk worden aangenomen. Bij elke meting
  vergelijkt de app het serienummer, dus een ander apparaat op dat adres wordt nooit getoond en nooit geschakeld. Geeft een
  stekker op een zelf ingevuld adres een minuut geen antwoord, dan kijkt de app ook waar het netwerk dat serienummer toont.
- **Elke 10 seconden** leest de app de stekker, één vraag tegelijk. Komt er een minuut geen antwoord, dan is het apparaat
  niet beschikbaar, met de reden erbij. Dat geldt ook als alles wat hij meet, ook de spanning, 10 minuten precies gelijk
  blijft: de spanning van een stekker die werkt, beweegt altijd een beetje, dus dan zijn de waarden blijven hangen. Staat
  hij uit en meet hij minder dan 1 W, dan telt dat niet: of zijn spanning dan nog beweegt, is niet gemeten.
- **Op “http” gezet terwijl de app via de accu leest?** Een stekker op “http” meldt zich op het netwerk. De app vraagt hem
  dan één keer per minuut iets (alleen lezen). Antwoordt hij en staan de waarden van de accu stil, dan zeggen het apparaat
  en tab Vandaag wat je moet kiezen. Er verandert niets vanzelf.
- **Terug naar “tcp”**: zet eerst de stekker om in de app van de fabrikant en koppel hem zo nodig opnieuw aan de accu; kies
  daarna “Via de thuisaccu”. De app weigert dat zolang geen accu deze stekker meldt. Spanning, stroom en energie verdwijnen
  dan van het apparaat; de geschiedenis van het vermogen blijft.
- **Schakelen** staat standaard uit, omdat uitschakelen de stroom weghaalt van alles achter de stekker: ook als je per
  ongeluk op de tegel tikt, en in een flow die alles uitzet. Zet je het aan, dan krijgt het apparaat de aan/uit-knop van Homey
  zelf, met de flowkaarten die Homey daarvoor heeft. Alleen jij en je flows gebruiken die; het plan, de groepsbewaking en
  de rest van de app schakelen de stekker nooit. Na een opdracht leest de app de stekker, ongeveer 5 seconden lang tot hij staat zoals gevraagd, en toont hij wat de
  stekker zelf zegt. Antwoordt die niet, dan toont het apparaat “onbekend” en wordt de opdracht niet herhaald.
- Homey heeft voor stekkers met een aan/uit-knop een instelling “Altijd aan”: Homey weigert dan om de stekker uit te
  zetten. Handig voor een vriezer.

### Getest, niet getest, niet ondersteund

De app is gemaakt en gemeten met één accu. De fabrikant raadt hetzelfde aan: houd de S2400 als uitgangspunt, en test andere
modellen, andere firmware en accu's die samenwerken eerst apart voordat je ze ondersteund noemt.

| Status               | Welke accu                                                                                                                                                                                                                                                                                                                                                    | Wat het betekent                                                                                                                                                                                                       |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Getest**           | Eén losse Sunpura S2400 van de eerste uitvoering, met firmware 1.4.9.9.9.3.8                                                                                                                                                                                                                                                                                  | Plannen en sturen zijn hierop gebouwd en gemeten. De app vraagt je niets extra's                                                                                                                                       |
| **Niet getest**      | De Sunpura-modellen S2400 AC, S4800, U6000, U6000 AC Pro en U8000 AC; een Sunpura waarvan de app het model niet weet; accu's die samenwerken (Master en Slave); een S2400 met andere firmware, of waarvan de app de firmware niet kent; de verbeterde S2400 die Sunpura sinds 19 november 2026 verkoopt (softwareversie 6.31-1.20 in de app van de fabrikant) | Werkt mogelijk goed, maar niemand heeft het met deze app gemeten: niet of de gegevens goed worden gelezen, niet of een opdracht goed wordt opgevolgd, en niet of de grenzen voor laden en ontladen kloppen             |
| **Niet ondersteund** | Accu's van andere merken (de keuze “Ander merk”)                                                                                                                                                                                                                                                                                                              | Je kunt ze toevoegen, maar de plannen, grenzen en laadtabellen zijn gemaakt voor Sunpura. Voor deze accu's is [AECC Battery](https://github.com/StekkerDeal/aecc-battery-homey), de app waar deze uit voortkomt, beter |

**Het vinkje.** Is je accu niet getest of niet ondersteund, dan lees je bij het toevoegen wat we wel en niet weten, en zet je
een vinkje om door te gaan. Hetzelfde vinkje staat bij het model bij Instellen, Accu, en in de vraag als je Live aanzet.

- Zonder vinkje kan Live niet aan. Uit en Schaduw werken altijd.
- Je zet het één keer per accu. De app bewaart de datum, het model en zijn eigen versie. Kies je daarna een ander model dat
  niet getest is, dan vraagt hij het opnieuw. Zet je Live later nog eens aan, dan staat het kort in de vraag.
- Stond Live al aan toen je de app bijwerkte, dan blijft Live aan. De vraag staat dan op tab Vandaag, onder “Moet ik iets
  doen?”.
- Het vinkje betekent alleen dat je dit gelezen hebt en het risico neemt. Het verandert niets aan wat de app doet, en ook
  niets aan de [Disclaimer](#disclaimer) of de [Licentie](#licentie).
- Met één losse S2400 met de geteste firmware zie je hier niets van. Weet de app nog niet welk model je hebt, kies het dan
  bij Instellen, Accu.
- De app leest de firmware, maar niet of je S2400 van de eerste of van de verbeterde uitvoering is. Die staat in de app van
  de fabrikant: softwareversie 6.31-1.20 is de verbeterde. Daarmee is nog niets gemeten.
- Koos je bij het toevoegen Ander merk en later toch het model S2400, dan blijft hij “niet ondersteund”. Is het een
  Sunpura, zet dan in Homey bij de instellingen van de accu het merk op Sunpura.

**Zo meld je een test.** Heb je een accu die niet getest is, dan helpt een meetmoment ons verder:

1. Laat de app in Schaduw. Laat de accu eerst laden, dan ontladen, en dan wachten, met de bediening van het accu-apparaat in
   Homey of met de app van de fabrikant.
2. Tik bij elk van die drie op het accu-apparaat op **Diagnose naar log schrijven**. Elke tik bewaart één meetmoment.
3. Zet bovenaan **Uitgebreid** aan, open Hulp, Systeem, kopje Accu's, en tik op **Meetmomenten tonen**. Kopieer de tekst. Serienummers en adressen staan er
   niet in.
4. Maak een melding ([Issues](../../issues)) met het merk, het model, de firmware, de tekst van de meetmomenten, en wat goed
   ging en wat niet.

Een model gaat pas over naar “getest” als het zo is gemeten, ook in Live.

### Wat er in gebruik is

| Soort apparaat | Merk    | Model        | Status                                                                                   |
| -------------- | ------- | ------------ | ---------------------------------------------------------------------------------------- |
| Thuisaccu      | Sunpura | S2400        | Het ontwikkelapparaat van deze app. Al het plannen en sturen is hierop gebouwd en getest |
| PV-ingang      | Sunpura | S2400        | In gebruik op dezelfde accu                                                              |
| Smart Socket   | Sunpura | Smart Socket | In hetzelfde huishouden gelezen via de S2400; “Rechtstreeks”: zie de status hierboven    |
| P1-meter       | Sunpura | P1-meter     | In gebruik in hetzelfde huishouden                                                       |

Dat is één accu in één huishouden. Sturen in Live is nog maar kort in gebruik; zie [Status](#status).

### Sunpura-modellen die de app kent

Je kiest een van deze modellen bij het instellen, en de app vult dan de capaciteit en het laad- en ontlaadvermogen in volgens
de productpagina's en de handleiding van de fabrikant. De keuze is alleen een beschrijving: het is geen bewijs dat het model
werkt.

| Model        | Status      | Capaciteit per unit | Grootste systeem  | Laadvermogen | Ontlaadvermogen (af fabriek / maximaal) |
| ------------ | ----------- | ------------------- | ----------------- | ------------ | --------------------------------------- |
| S2400        | Getest      | 2,4 kWh             | 4 units, 9,6 kWh  | 2.400 W      | 800 W / 2.400 W                         |
| S2400 AC     | Niet getest | 2,4 kWh             | 4 units, 9,6 kWh  | 2.400 W      | niet opgegeven                          |
| S4800        | Niet getest | 4,8 kWh             | 3 units, 14,4 kWh | 2.400 W      | 800 W / 2.400 W                         |
| U6000        | Niet getest | 6 kWh               | 24 kWh            | 3.500 W      | 800 W / 2.500 W                         |
| U6000 AC Pro | Niet getest | 6 kWh               | 24 kWh            | 3.000 W      | 800 W / 3.500 W                         |
| U8000 AC     | Niet getest | 8 kWh               | niet opgegeven    | 3.680 W      | 800 W / 3.680 W                         |

### Andere merken

De verbinding met de accu komt uit [AECC Battery](https://github.com/StekkerDeal/aecc-battery-homey), een app voor
stekkeraccu's van meerdere merken die hetzelfde lokale protocol gebruiken. Een accu van een ander merk toevoegen kan hier dus
ook, met de keuze **Ander merk (niet getest)**. Uitlezen en bedienen werkt dan mogelijk gewoon, maar niemand heeft dat met
deze app gemeten, en het plannen en sturen is er niet voor gemaakt. AECC Battery is voor zo'n accu de betere keuze; daar
staat ook welke merken en modellen bevestigd zijn.

Vul bij het toevoegen het merk in als je het weet. Een paar merken willen hun opdrachten in een iets andere vorm; kent de app
het merk, dan houdt hij daar rekening mee. Dat is een voorzorg, geen bevestiging. Andere merken op hetzelfde platform worden
pas overwogen als deze app voor Sunpura zo goed mogelijk is afgesteld.

### Doel

Het doel is de hele Sunpura-lijn te ondersteunen. Meldingen van eigenaren van andere modellen zijn welkom: wat werkt, wat
niet, en de meetmomenten van Hulp, Systeem; zie “Zo meld je een test” onder
[Getest, niet getest, niet ondersteund](#getest-niet-getest-niet-ondersteund).

## Meer dan één accu, en Master-Slave-systemen

**Wat deze app doet.** Elke accu met een eigen IP-adres voeg je toe als een eigen Thuisaccu-apparaat. Bij Instellen,
Accu staat onder Fijnafstelling (met Uitgebreid) de regel “Meer dan één accu, of een Master met Slaves?” met de gekoppelde accu's. Daar kies je
welke accu's de app gebruikt, en of een accu een Master met 1 of 2 Slaves is (een parallel systeem van Sunpura, in de app
van de fabrikant als één systeem ingesteld).

| Situatie                     | Plan                                                             | Live                                                                 |
| ---------------------------- | ---------------------------------------------------------------- | -------------------------------------------------------------------- |
| Eén losse accu               | Zoals op deze pagina beschreven                                  | Kan                                                                  |
| Een Master met 1 of 2 Slaves | Rekent met 2 of 3 keer de capaciteit en het vermogen             | Geweigerd: het is nog niet gemeten hoe de Slaves een opdracht volgen |
| Meer dan één accu in gebruik | Plant met de accu's samen en laat zien wat hij per accu zou doen | Geweigerd: de app stuurt nog niet meer dan één accu                  |

- De app vraagt het eerst voordat hij zo'n keuze opslaat. Staat hij op dat moment op Live, dan stopt hij met sturen en
  zet hij de accu terug op zelfconsumptie.
- De dagvergelijking, de vergelijking van strategieën en het rendement rekenen nog met één accu; met meer dan één accu
  kloppen die kaarten nog niet.
- Meldt een accu-apparaat meerdere eenheden, dan zegt de pagina dat en wijst hij naar deze instelling.
- Live wordt ook geweigerd als de app de gekoppelde accu's niet uit elkaar kan houden. De pagina vraagt dan de
  apparaatinstellingen van elke accu te openen en opnieuw op te slaan.

Maakt een accu zijn rol bekend op het netwerk, dan staat in de lijst waaruit je hem toevoegt Master of Slave achter de naam,
met de Master bovenaan.

**Hier niet getest.** De app is gebouwd met één Sunpura S2400 zonder Slaves. Alles hierboven over een Master met Slaves of
een tweede accu volgt uit de code en de tests daarvan, niet uit een echt systeem. Daarom wordt Live geweigerd.

**Achtergrond uit AECC Battery.** Dat project beschrijft hoe zulke systemen zich over de lokale verbinding
gedragen, in zijn [README](https://github.com/StekkerDeal/aecc-battery-homey#multi-unit--master-slave-stacks) en in
[issue 24](https://github.com/StekkerDeal/aecc-battery-homey/issues/24), waar een systeem van drie Sunpura-units is
geprobeerd. In het kort, volgens dat project:

- Een systeem voeg je toe als één apparaat, op het adres van de Master, en de Master meldt de totalen van het hele systeem.
- Een Slave antwoordt niet op de lokale verbinding zolang hij aan een Master gekoppeld is. Als eigen apparaat toegevoegd
  staat hij op niet beschikbaar.
- Een vermogen dat over de lokale verbinding wordt geschreven komt alleen bij de Master aan. De andere units blijven volgen
  wat de app van de fabrikant ze het laatst via de cloud gaf. In het issue volgde bij 1.000 en 1.500 W alleen de Master de laadopdracht, laadden bij de hoogste waarde alle drie de units met elk ongeveer 2 kW, en zette een opdracht van 0 W het systeem niet stil.
- Wie elke unit wil aansturen, krijgt daar het advies elke unit op een eigen account bij de fabrikant te
  registreren, zodat elke unit een eigen IP-adres krijgt en als apart apparaat is toe te voegen.
- Twee apart geregistreerde units die allebei zelf regelen op dezelfde meter werken elkaar tegen.

Niets hiervan is met deze app gemeten. Het past wel bij wat de app doet: hij plant voor het geheel en stuurt
nooit meer dan één unit. De flowkaarten en de schuif van het accu-apparaat blijven beschikbaar; volgens AECC Battery bereiken
die alleen de Master, dus bij een systeem is het gebruik daarvan op eigen risico.

## Capabilities

Wat elk apparaat in Homey toont. “Lezen” betekent dat de app de waarde alleen toont; “lezen en schrijven” dat jij, een flow
of de app hem ook kan zetten. Capabilities met “als gemeld” komen er alleen bij als het apparaat die waarde geeft.

### Sunpura-thuisaccu (12, en tot 3 extra als gemeld)

| Capability               | Naam in Homey                      | Eenheid | Toegang            | Wat hij toont                                                                                      |
| ------------------------ | ---------------------------------- | ------- | ------------------ | -------------------------------------------------------------------------------------------------- |
| `measure_power`          | Accuvermogen                       | W       | Lezen              | Positief bij laden, negatief bij ontladen                                                          |
| `measure_battery`        | Standaardnaam van Homey            | %       | Lezen              | Laadstand                                                                                          |
| `battery_charging_state` | Standaardnaam van Homey            | -       | Lezen              | Laden, ontladen of rust; rust binnen 25 W naar beide kanten                                        |
| `meter_power.charged`    | Geladen energie                    | kWh     | Lezen              | Totaal geladen, door de app geteld uit het vermogen                                                |
| `meter_power.discharged` | Ontladen energie                   | kWh     | Lezen              | Totaal ontladen, door de app geteld uit het vermogen                                               |
| `target_power`           | Doelvermogen (+ laden, − ontladen) | W       | Lezen en schrijven | De opdracht, -2.500 tot 2.500 in stappen van 10: positief laadt, negatief ontlaadt, 0 bewaart      |
| `target_power_mode`      | Standaardnaam van Homey            | -       | Lezen en schrijven | Wie beslist: Sunpura AI, Zelfconsumptie, of Homey-besturing (de opdracht telt)                     |
| `battery_min_soc`        | Ontlaadlimiet (%)                  | %       | Lezen en schrijven | De accu stopt met ontladen bij deze laadstand, 5 tot 50                                            |
| `battery_max_soc`        | Laadlimiet (%)                     | %       | Lezen en schrijven | De accu stopt met laden bij deze laadstand, 50 tot 100                                             |
| `battery_last_update`    | Laatste update                     | -       | Lezen              | Tijd van de laatste goede meting                                                                   |
| `button.reset_meters`    | Meters resetten                    | -       | Knop               | Onderhoudsactie: zet beide energietotalen op nul; dat onderbreekt de geschiedenis in Homey Energie |
| `button.diagnostics`     | Diagnose naar log schrijven        | -       | Knop               | Onderhoudsactie: schrijft wat de accu nu meldt naar het app-log, zonder serienummers en IP-adres   |
| `measure_power.grid`     | Netvermogen                        | W       | Lezen              | Als gemeld                                                                                         |
| `measure_power.backup`   | Noodstroomvermogen                 | W       | Lezen              | Als gemeld                                                                                         |
| `battery_wifi_signal`    | Wifi-signaal                       | dBm     | Lezen              | Als gemeld                                                                                         |

Staat de app in Live, dan zet hij de modus en de opdracht zelf. Wijzig ze dan niet tegelijk met de hand of met een flow.

### PV-ingang Sunpura-accu (4, en tot 2 extra als gemeld)

| Capability            | Naam in Homey     | Eenheid | Toegang | Wat hij toont                                                                                |
| --------------------- | ----------------- | ------- | ------- | -------------------------------------------------------------------------------------------- |
| `measure_power`       | PV-vermogen       | W       | Lezen   | Wat de panelen op de accu nu geven                                                           |
| `meter_power`         | Opgewekte energie | kWh     | Lezen   | Totaal opgewekt, door de app geteld uit het vermogen                                         |
| `battery_last_update` | Laatste update    | -       | Lezen   | Tijd van de laatste goede meting                                                             |
| `button.reset_meters` | Meter resetten    | -       | Knop    | Onderhoudsactie: zet het opgewekte totaal op nul; dat onderbreekt de geschiedenis in Energie |
| `measure_power.pv1`   | PV-string 1       | W       | Lezen   | Als gemeld                                                                                   |
| `measure_power.pv2`   | PV-string 2       | W       | Lezen   | Als gemeld                                                                                   |

### Sunpura Smart Socket (2, en tot 4 extra bij rechtstreeks lezen)

| Capability        | Naam in Homey           | Eenheid | Toegang            | Wat hij toont                                                   |
| ----------------- | ----------------------- | ------- | ------------------ | --------------------------------------------------------------- |
| `measure_power`   | Standaardnaam van Homey | W       | Lezen              | Wat het apparaat op de stekker nu gebruikt                      |
| `plug_on`         | Stekker aan             | -       | Lezen              | Of de stekker aan of uit staat                                  |
| `measure_voltage` | Standaardnaam van Homey | V       | Lezen              | Alleen rechtstreeks                                             |
| `measure_current` | Standaardnaam van Homey | A       | Lezen              | Alleen rechtstreeks                                             |
| `meter_power`     | Energie, totaal         | kWh     | Lezen              | Alleen rechtstreeks; de teller van de stekker zelf              |
| `onoff`           | Standaardnaam van Homey | -       | Lezen en schakelen | Alleen rechtstreeks, en alleen met “Schakelen vanuit Homey” aan |

### Sunpura P1-meter (7, en tot 15 extra als gemeld)

| Capability                           | Naam in Homey                                | Eenheid | Toegang | Wat hij toont                                                         |
| ------------------------------------ | -------------------------------------------- | ------- | ------- | --------------------------------------------------------------------- |
| `measure_power`                      | Netvermogen                                  | W       | Lezen   | Vermogen op de netaansluiting; negatief bij terugleveren              |
| `meter_power.consumed`               | Van het net, totaal                          | kWh     | Lezen   | Teller van de slimme meter                                            |
| `meter_power.returned`               | Naar het net, totaal                         | kWh     | Lezen   | Teller van de slimme meter                                            |
| `meter_power.consumed.t1` / `.t2`    | Van het net, tarief 1 / tarief 2             | kWh     | Lezen   | Tellers per tarief (1 = dal, 2 = normaal)                             |
| `meter_power.produced.t1` / `.t2`    | Naar het net, tarief 1 / tarief 2            | kWh     | Lezen   | Tellers per tarief                                                    |
| `measure_power.l1` / `.l2` / `.l3`   | Vermogen fase 1, 2, 3                        | W       | Lezen   | Als gemeld, per fase in gebruik                                       |
| `measure_current.l1` / `.l2` / `.l3` | Stroom fase 1, 2, 3                          | A       | Lezen   | Als gemeld, per fase in gebruik                                       |
| `measure_voltage.l1` / `.l2` / `.l3` | Spanning fase 1, 2, 3                        | V       | Lezen   | Als gemeld                                                            |
| `p1_phase_load.l1` / `.l2` / `.l3`   | Belasting fase 1, 2, 3 (%)                   | %       | Lezen   | De stroom van de fase tegenover de fasecapaciteit bij de instellingen |
| `p1_tariff`                          | Tarief nu (1 = dal, 2 = normaal)             | -       | Lezen   | Welk telwerk oploopt                                                  |
| `p1_energy_today.import` / `.export` | Van het net, vandaag / Naar het net, vandaag | kWh     | Lezen   | Sinds middernacht, uit de tellers van de meter                        |

## Eisen en grenzen

- **Homey** met firmware 12.13.0 of nieuwer, met lokale apps. De app draait niet op Homey Cloud.
- **Dynamische stroomprijzen in Homey Energie**, met je eigen kostenformule. De app is gericht op Nederland; zie
  [Status](#status).
- **Een meter van het net in Homey**, bijvoorbeeld een P1-meter op je slimme meter, gekozen bij Instellen, Meters en zon. Daaruit leert
  de app je verbruik; zonder die meter komt er geen plan.
- De accu op **hetzelfde netwerk** als Homey, met een vast of door DHCP gereserveerd IP-adres, en **TCP-poort 8080**
  bereikbaar.
- **Eén lokale client per accu.** De accu bedient één lokale verbinding tegelijk. Deze app, de AECC Battery-app, een Home
  Assistant-integratie en een andere Homey dingen allemaal naar die ene plek. Gebruik er één per accu.
- **Laat er één sturen.** De app van de fabrikant gebruikt die lokale verbinding niet en kan dus geïnstalleerd blijven.
  Maar de accu volgt het laatste plan dat hij kreeg, en de app van de fabrikant en Homey hebben geen voorrang op elkaar. Zet
  Sunpura AI uit in de app van de fabrikant als deze app moet sturen, en laat geen eigen flows de accu ernaast sturen.
  Daar tik je op het beginscherm, onder het huis, op _Selecteer AUB Werkmodus_, _Stand-bymodus_ en _Bevestigen_.
- **Geen dodemansknop in de accu.** In onze proef met de S2400 bleef de accu zijn laatste opdracht uitvoeren nadat de app was
  gestopt. Stopt Homey of de app terwijl de accu uit het net laadt, dan gaat de accu door tot hij vol is of tot iets anders
  hem een nieuwe opdracht geeft. De bewaking van de app werkt alleen zolang de app draait. Stopt de app drie keer in 24 uur
  zonder dat iemand dat vroeg (een update, een herstart van Homey of een herstart door jou telt niet), dan zet hij Live uit
  en krijg je een bericht; bij Hulp, Systeem zie je hoe hij stopte.
- **De app weghalen? Zet eerst Live uit.** Homey stopt een app die je verwijdert meteen, en de accu houdt dan zijn laatste
  opdracht aan. Haal je alleen de accu uit Homey, dan zet de app hem eerst terug op zelfconsumptie.
- **Eén accu om te sturen.** Bij meer dan één accu, of een Master met Slaves, weigert de app Live.
- **Gedeelde groep.** Deelt de accu een groep in de meterkast met andere apparaten, vertel dat dan aan de app (Instellen,
  Meterkast) en vink de slimme stekkers op die groep aan. De app kan alleen apparaten meetellen die hij
  kan meten.
- **Ontlaadvermogen.** Af fabriek levert de accu hooguit 800 W. Een hoger getal moet ook in de app van de fabrikant worden
  ingesteld, en is alleen verstandig op een eigen groep.

### Welke apparaten de app mag zien

Vanaf Homey 13.7.1 kies je bij het installeren of een app al je apparaten mag zien, of alleen de apparaten die jij aanwijst.
Later wijzig je dat in Homey, bij de instellingen van de app, onder _Apprechten_. Homey start de app dan
opnieuw.

- **Alle apparaten** is het makkelijkst: de app vindt je meters en stekkers dan zelf. Hij leest ze alleen.
- **Alleen gekozen apparaten** kan ook. Deel dan in elk geval de accu die je met deze app toevoegt, de meter van het net en de
  meter van je zonnepanelen. Let op: wat je later toevoegt, ook de accu, kiest Homey niet vanzelf.
- Deel ook de stekker van de accu, en de stekkers van de apparaten op dezelfde groep. Wat de app niet ziet, telt hij niet
  mee, ook niet als hij de groep bewaakt.
- Een apparaat dat je niet deelt, noemt de app “niet gedeeld”. Zijn metingen blijven bewaard en gaan verder zodra je het
  weer deelt.

### Wat de app nooit doet

- Hij schakelt nooit uit zichzelf een slimme stekker of een ander apparaat. Alles behalve de accu wordt alleen gelezen. De
  enige uitzondering zet je zelf aan: een knop op een Smart Socket die [rechtstreeks wordt
  gelezen](#smart-socket-via-de-accu-of-rechtstreeks), alleen voor jou en je eigen flows.
- In Uit en in Schaduw schrijft de planner niet naar de accu. De uitzonderingen, die je allemaal zelf in de hand hebt, staan
  onder [Uit, Schaduw of Live](#2-uit-schaduw-of-live).
- Hij gebruikt de cloud van de fabrikant niet en leest nooit de wifi-instellingen van de accu.

## Flowkaarten

De app heeft 44 flowkaarten: 17 triggers, 8 voorwaarden en 19 acties.

| Waar                                           | Triggers | Voorwaarden | Acties | Totaal |
| ---------------------------------------------- | -------- | ----------- | ------ | ------ |
| Kaarten van de app                             | 14       | 7           | 13     | 34     |
| Kaarten van het apparaat **Sunpura-thuisaccu** | 3        | 1           | 6      | 10     |
| Totaal                                         | 17       | 8           | 19     | 44     |

De kaarten van de app vind je in de flow-editor onder de app. De kaarten van het accu-apparaat komen uit AECC Battery en
vind je onder het accu-apparaat. De PV-ingang, de Smart Socket en de P1-meter hebben van deze app geen eigen kaarten; net
als de accu krijgen ze de kaarten die Homey zelf voor hun capabilities maakt (bijvoorbeeld “het vermogen is veranderd”).
Een Smart Socket met “Schakelen vanuit Homey” aan krijgt ook de kaarten van Homey om een stekker aan en uit te zetten.

De app heeft nooit een flow nodig om te werken. De kaarten zijn er voor meldingen en voor je eigen automatiseringen.

### Kaarten van de app: triggers (14)

| Kaart                                                             | ID                     | Argumenten                                                                                                                                                                                                                                                            | Tags                                                                                                                                                                                                                                                                                      | Gaat af als                                                                                                                                                                                                        |
| ----------------------------------------------------------------- | ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Een melding van de app: `kind`                                    | `ems_message`          | `kind` (Soort): elke soort, het plan in woorden, dagrapport, weekrapport, sturing (Live), probleem, start, advies grootverbruikers, beurt klaar, groep van de accu (meterkast), netmeter gewisseld, niet thuis, stekker meet niet meer, nieuwe stekker in Homey, weer | `text` (Melding), `kind` (Soort)                                                                                                                                                                                                                                                          | De app een melding van deze soort geeft, als je “Flowkaart” voor die soort hebt aangezet bij Instellen, Meldingen. Bijvoorbeeld om hem met de pushmelding-kaart van Homey naar je telefoon te sturen               |
| De app viel terug op zelfconsumptie                               | `ems_fell_back`        | geen                                                                                                                                                                                                                                                                  | `reason` (Reden)                                                                                                                                                                                                                                                                          | Tijdens Live de bewaking de accu op zelfconsumptie zette en de app op Schaduw, of Live werd geweigerd                                                                                                              |
| De groep van de accu is overbelast                                | `group_overload`       | geen                                                                                                                                                                                                                                                                  | `amps` (Stroom van de groep, A), `watts` (Vermogen van de groep, W), `battery_watts` (Accu laadt, W), `devices` (Grootste apparaten), `text` (Melding)                                                                                                                                    | Het laden de groep van de accu in de meterkast boven de grens brengt. Als de app stuurt, of als je dat hebt toegestaan, verlaagt hij het laden zelf; anders gaat de kaart af na 2 minuten, hooguit elke 30 minuten |
| Een goed moment voor `device` begint                              | `appliance_good`       | `device` (Apparaat): een apparaat dat kan wachten (vaatwasser, wasmachine, droger)                                                                                                                                                                                    | `device` (Apparaat), `text` (Melding), `cost` (Kosten van een beurt, €), `saving` (Scheelt met het duurste moment, €)                                                                                                                                                                     | Voor dat apparaat de goedkoopste start van de komende uren begint, hooguit één keer per dag                                                                                                                        |
| Een beurt van `device` is klaar                                   | `appliance_done`       | `device` (Apparaat): een apparaat dat kan wachten                                                                                                                                                                                                                     | `device` (Apparaat), `text` (Melding), `kwh` (Energie van de beurt, kWh), `minutes` (Duur, min)                                                                                                                                                                                           | De slimme stekker van het apparaat 15 minuten onder 10 W blijft na een beurt van minstens 10 minuten                                                                                                               |
| Niet thuis ging aan                                               | `away_started`         | geen                                                                                                                                                                                                                                                                  | `until` (Tot), `text` (Melding)                                                                                                                                                                                                                                                           | Niet thuis aan gaat: door de pagina, een flowkaart of aan het begin van een geplande periode (binnen vijf minuten)                                                                                                 |
| Niet thuis ging uit                                               | `away_ended`           | geen                                                                                                                                                                                                                                                                  | `hours` (Uren weg), `text` (Melding)                                                                                                                                                                                                                                                      | Niet thuis uit gaat: door de pagina, een flowkaart of op de afgesproken tijd (binnen vijf minuten)                                                                                                                 |
| Een rapport is klaar: `kind`                                      | `report_ready`         | `kind` (Soort): elk rapport, week, maand, jaar                                                                                                                                                                                                                        | `text` (Samenvatting), `period` (Periode), `kind` (Soort), `house_kwh` (Verbruik huis, kWh), `sun_kwh` (Zonnestroom, kWh), `grid_in_kwh` (Van het net, kWh), `grid_out_kwh` (Naar het net, kWh), `costs` (Stroomkosten), `battery` (Voordeel accu, berekend)                              | De week, de maand of het jaar voorbij is en de cijfers compleet zijn, als je er bij Inzicht, Rapport het vinkje voor hebt aangezet. Vanaf het uur van het dagrapport, één keer per periode                         |
| Het huis komt boven de grens van Pieken afvlakken                 | `shave_house_over`     | geen                                                                                                                                                                                                                                                                  | `watts` (Vermogen van het huis, W), `limit` (Jouw grens, W)                                                                                                                                                                                                                               | Het huis meer gebruikt dan jouw grens, zonder wat de accu laadt of levert; alleen als Pieken afvlakken aanstaat, hooguit één keer per 10 minuten                                                                   |
| De accu begint aan een nieuwe stap: `step`                        | `plan_step`            | `step` (Stap): elke stap, laden uit het net, het huis helpen, zijn lading bewaren, leveren met een vast vermogen. Alleen in Live                                                                                                                                      | `step` (Stap), `code` (Stap als code), `watts` (Vermogen, W), `until` (Tot), `minutes` (Duurt nog, min), `soc_end` (Lading aan het eind, %), `price` (Gemiddelde stroomprijs, € per kWh), `text` (Melding)                                                                                | De accu in Live iets anders gaat doen. Niet bij alleen een ander vermogen, en niet als je Live zelf uitzet                                                                                                         |
| `device` begint, en straks is het minstens `cents` cent goedkoper | `appliance_dear_start` | `device` (Apparaat): een apparaat dat kan wachten; `cents` (1 tot 500)                                                                                                                                                                                                | `device` (Apparaat), `text` (Melding), `saving` (Wachten scheelt, €), `cost_now` (Kosten nu, €), `cost_best` (Kosten straks, €), `best_time` (Beste moment)                                                                                                                               | Het apparaat een paar minuten draait en wachten minstens zoveel scheelt. Eén keer per beurt; niet in Uit en niet zonder geleerde beurt                                                                             |
| De app stuurt de accu niet meer                                   | `steering_stopped`     | geen                                                                                                                                                                                                                                                                  | `reason` (Reden), `since` (Sinds)                                                                                                                                                                                                                                                         | De app de accu in Live een kwartier niet kan sturen, of meteen als de app zelf terugvalt. Niet als je zelf Schaduw of Uit kiest                                                                                    |
| De app stuurt de accu weer                                        | `steering_back`        | geen                                                                                                                                                                                                                                                                  | `minutes` (Duurde, min)                                                                                                                                                                                                                                                                   | Live de accu daarna weer stuurt                                                                                                                                                                                    |
| De cijfers van gisteren zijn klaar                                | `day_result`           | geen                                                                                                                                                                                                                                                                  | `date` (Datum), `cost` (Stroomkosten, accu meegerekend, €), `saved` (Voordeel van de accu, €), `cost_kwh` (Kosten per kWh, €), `price` (Gemiddelde stroomprijs, € per kWh), `house_kwh` (Verbruik huis, kWh), `battery_kwh` (Uit de accu, kWh), `measured` (Gemeten), `text` (Dagrapport) | De cijfers er zijn, één keer per dag vanaf het uur van het dagrapport. Niet in Uit en niet na een dag die niet volledig gemeten is                                                                                 |

#### Een pushmelding als een rapport klaar is

1. Zet onderaan **Inzicht, Rapport** een vinkje aan bij week, maand of jaar.
2. Maak in Homey een nieuwe flow. Kies bij **Als** de app HBM for Sunpura, de kaart “Een rapport is klaar” en daarin
   “elk rapport”.
3. Kies bij **Dan** onder **Mobile** de gewone kaart “Stuur een pushmelding” (op een pc: Stuur, je bericht, naar,
   gebruiker). Kies jezelf als gebruiker.
4. Zet in het bericht de tag **Samenvatting** en sla de flow op.

E-mail kan alleen met een aparte Homey-app die het wachtwoord van je mailaccount nodig heeft; Homey en deze app kunnen
zelf geen e-mail sturen.

### Kaarten van de app: voorwaarden (7)

| Kaart                                                   | ID                   | Argumenten                                                                                                                                                  | Controleert                                                                                                                                        |
| ------------------------------------------------------- | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| De sturing van de app staat / staat niet op `mode`      | `ems_mode_is`        | `mode` (Sturing): Uit, Schaduw of Live                                                                                                                      | In welke van de drie standen de app staat                                                                                                          |
| Nu is / is geen goed moment voor `device`               | `appliance_good_now` | `device` (Apparaat): een apparaat dat kan wachten                                                                                                           | Of nu starten hooguit € 0,02 of 5 % meer kost dan de goedkoopste start van de komende uren, op de prijs per kwartier en het verwachte zonoverschot |
| Niet thuis staat aan / staat uit                        | `away_is_on`         | geen                                                                                                                                                        | Of er nu een periode Niet thuis van de app loopt                                                                                                   |
| Pieken afvlakken staat aan / staat uit                  | `shave_is_on`        | geen                                                                                                                                                        | Of je Pieken afvlakken hebt aangezet                                                                                                               |
| De accu gaat / gaat niet `when` `step`                  | `plan_within`        | `when` (Wanneer): nu, of binnen 1, 2, 3, 6 of 12 uur; `step` (Stap): laden uit het net, het huis helpen, zijn lading bewaren, leveren met een vast vermogen | Nu: wat de accu doet; binnen zoveel uur: wat het plan zegt. Weet de app het niet, dan geeft de kaart een fout, en dus geen ja of nee               |
| De accu kan nog minstens / minder dan `kwh` kWh leveren | `battery_has`        | `kwh` (0,5 tot 100)                                                                                                                                         | Wat er nog uit kan voor het huis, tot de onderste grens of de reserve, met het verlies bij ontladen eraf                                           |
| De app stuurt de accu nu wel / niet                     | `steers_now`         | geen                                                                                                                                                        | Of de app op Live staat en de accu ook echt stuurt                                                                                                 |

### Kaarten van de app: acties (13)

| Kaart                                          | ID                 | Argumenten                                                                                                                                                                          | Wat hij doet                                                                                                                                                                                                                          |
| ---------------------------------------------- | ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Zet de sturing van de app op `mode`            | `ems_set_mode`     | `mode` (Sturing): Uit, Schaduw of Live                                                                                                                                              | Uit: geen plan. Schaduw: plant en vergelijkt, schrijft niets. Live: stuurt de accu, alleen als de vergrendeling het toelaat                                                                                                           |
| Zet de strategie op `strategy`                 | `ems_set_strategy` | `strategy` (Strategie): Laagste rekening (aanbevolen), Nul op de meter, Goedkoop laden verder nul op de meter, Handelen met het net, Bewaren, Niet laden uit het net, Niet ontladen | Verandert hoe de accu werkt buiten de blokken van het weekschema. De blokken blijven staan                                                                                                                                            |
| Zet Niet thuis aan                             | `away_on`          | geen                                                                                                                                                                                | De app rekent met het verbruik van een leeg huis tot je het uitzet. Voor een vakantie of een weekend weg, niet voor elke werkdag                                                                                                      |
| Zet Niet thuis aan voor `amount` `unit`        | `away_on_for`      | `amount` (Hoe lang, 1 tot 365), `unit` (uur of dagen)                                                                                                                               | Als hierboven, en Niet thuis gaat na deze tijd vanzelf uit                                                                                                                                                                            |
| Zet Niet thuis uit                             | `away_off`         | geen                                                                                                                                                                                | De app rekent weer met je gewone verbruik. Periodes die voor later gepland zijn blijven staan                                                                                                                                         |
| Zet Zon opslaan tijdens wachten aan            | `sun_hold_on`      | geen                                                                                                                                                                                | Laat het plan de accu wachten, dan slaat hij de zonnestroom op die je overhoudt                                                                                                                                                       |
| Zet Zon opslaan tijdens wachten uit            | `sun_hold_off`     | geen                                                                                                                                                                                | De accu wacht weer gewoon als het plan dat zegt                                                                                                                                                                                       |
| Zet Pieken afvlakken aan                       | `shave_on`         | geen                                                                                                                                                                                | De accu laadt minder uit het net als het huis bij jouw grens komt                                                                                                                                                                     |
| Zet Pieken afvlakken uit                       | `shave_off`        | geen                                                                                                                                                                                | De accu laadt weer zoals het plan wil                                                                                                                                                                                                 |
| Zet de grens van Pieken afvlakken op `watts` W | `shave_limit`      | `watts` (Grens, 1.500 tot 17.000, in stappen van 100)                                                                                                                               | Verandert jouw grens; zet Pieken afvlakken niet aan                                                                                                                                                                                   |
| Zet de reserve voor stroomuitval op `pct` %    | `reserve_set`      | `pct` (0 tot 100, in stappen van 5)                                                                                                                                                 | Hetzelfde als de knop op Vandaag. Telt alleen in Live, en niet in een blok van je weekschema dat nul op de meter houdt of ontlaadt. Verlagen kan hooguit vier keer per tien minuten, zodat twee flows elkaar niet blijven tegenwerken |
| Zet de reserve voor stroomuitval terug         | `reserve_back`     | geen                                                                                                                                                                                | Terug naar wat de reserve was voordat een flow of de knop hem veranderde                                                                                                                                                              |
| Laad de accu vannacht vol                      | `charge_tonight`   | geen                                                                                                                                                                                | Hetzelfde als de knop Laad vannacht: één keer vol, in de goedkoopste uren tussen 22:00 en 07:00. Alleen in Live                                                                                                                       |

De app schakelt nooit uit zichzelf een slimme stekker: de kaarten voor apparaten vertellen alleen wanneer een moment goed is
of een beurt klaar is.

### Slimme flows: voorbeelden

Deze voorbeelden staan ook in de app, bij Hulp. Maak in Homey een nieuwe flow en zoek de kaarten op naam. De kaarten van deze app schakelen nooit zelf een ander apparaat: dat doet jouw flow.

**Weten als er iets mis is**

- **Als** De app stuurt de accu niet meer
- **Dan** Stuur een pushmelding, met de tag Reden

Maak deze als eerste.

**Wacht even met de droger**

- **Als** [Droger] begint, en straks is het minstens 10 cent goedkoper
- **Dan** Stuur een pushmelding, met de tag Melding

Je krijgt hem een paar minuten nadat je de droger aanzet.

**Boiler aan als stroom goedkoop is**

- **Als** Een goed moment voor [Boiler] begint
- **Dan** zet de stekker van de boiler aan

Tweede flow:

- **Als** Een beurt van [Boiler] is klaar
- **Dan** zet de stekker van de boiler uit

Kies eerst bij Instellen, Apparaten en lampen voor de boiler “Grootverbruiker”. Laat zijn stekker aan tot de app een paar beurten heeft gezien. Zorg dat hij elke dag een keer heet wordt, bijvoorbeeld met een derde flow op een vaste tijd.

**Elektrische auto: de accu niet in de auto leeg laten lopen**

- **Als** je laadpaal begint
- **Dan** Zet de strategie op Niet ontladen

Tweede flow:

- **Als** je laadpaal stopt
- **Dan** Zet de strategie op wat je nu hebt, meestal Laagste rekening

Vergeet de tweede niet, anders levert de accu ook daarna niets.

**Auto en accu niet samen voluit laden**

- **Als** De accu begint aan een nieuwe stap: laden uit het net
- **Dan** zet je laadpaal lager

Tweede flow:

- **Als** De accu begint aan een nieuwe stap: elke stap
- **En** De accu gaat niet nu laden uit het net
- **Dan** zet je laadpaal weer hoger

Dit is een hulpmiddel, geen beveiliging van je hoofdzekering. Stopt de app met sturen, of zet je hem op Schaduw of Uit, zet je laadpaal dan zelf weer hoger.

**De vaatwasser op stroom uit de accu**

- **Als** je drukt op een knop
- **En** De accu kan nog minstens 2 kWh leveren
- **Dan** start de vaatwasser

**Storm op komst**

- **Als** je weer-app waarschuwt voor storm
- **Dan** Zet de reserve voor stroomuitval op 80 %

Tweede flow:

- **Als** de waarschuwing is voorbij
- **Dan** Zet de reserve voor stroomuitval terug

De accu vult niet meteen bij: dat kan een dag duren. Het werkt alleen als de app op Live staat.

**Morgen een drukke dag**

- **Als** je drukt op een knop
- **Dan** Laad de accu vannacht vol

Niet voor elke avond: het plan laadt zelf al als dat loont.

**Alleen iets horen na een dure dag**

- **Als** De cijfers van gisteren zijn klaar
- **En** de tag Stroomkosten, accu meegerekend, is groter dan 4 (kaart van Logica)
- **Dan** Stuur een pushmelding, met de tag Dagrapport

Liever niet: een flow die Live weer aanzet nadat de app terugviel. De app deed dat met een reden. En gebruik de kaarten “Laad met” en “Ontlaad met” van het accu-apparaat niet terwijl de app op Live staat: dan sturen er twee tegelijk.

### Kaarten van het apparaat Sunpura-thuisaccu: triggers (3)

| Kaart                     | ID                        | Tags                                                        | Gaat af als                                                                                                   |
| ------------------------- | ------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Opdracht aan accu mislukt | `control_write_failed`    | `operation` (Opdracht), `attempts` (Pogingen)               | Alle pogingen op zijn zonder bevestiging van de accu                                                          |
| Opdracht in accu hersteld | `control_drift_corrected` | `expected` (Verwacht vermogen), `found` (Gevonden vermogen) | De opdracht in de accu niet meer gelijk was aan wat het laatst geschreven is, en de app die heeft hersteld    |
| Metingen verouderd        | `readings_became_stale`   | `seconds` (Seconden sinds laatste meting)                   | Het uitlezen geen verse gegevens meer geeft. Eén keer, niet steeds opnieuw zolang de accu onbereikbaar blijft |

### Kaarten van het apparaat Sunpura-thuisaccu: voorwaarden (1)

| Kaart                                             | ID                   | Argumenten                                       | Controleert                                                    |
| ------------------------------------------------- | -------------------- | ------------------------------------------------ | -------------------------------------------------------------- |
| Meting is / is niet jonger dan `seconds` seconden | `readings_are_fresh` | `seconds` (Seconden, 5 tot 3.600, stappen van 5) | Of er binnen zoveel seconden een goede meting is binnengekomen |

### Kaarten van het apparaat Sunpura-thuisaccu: acties (6)

| Kaart                                                         | ID                    | Argumenten                                                                                                | Wat hij doet                                                                                                                                                        |
| ------------------------------------------------------------- | --------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Laad met `power`                                              | `set_charge_power`    | `power` (Vermogen, 0 tot 2.500 W, stappen van 10)                                                         | Zet de modus op Homey-besturing en laadt met dit vermogen. Meer dan Max. laadvermogen van het apparaat kan niet                                                     |
| Ontlaad met `power`                                           | `set_discharge_power` | `power` (Vermogen, 0 tot 2.500 W, stappen van 10)                                                         | Zet de modus op Homey-besturing en ontlaadt met dit vermogen. Meer dan Max. ontlaadvermogen van het apparaat kan niet                                               |
| Stop                                                          | `stop_battery`        | geen                                                                                                      | De accu laadt en ontlaadt niet (0 W) en blijft onder Homey-besturing. Dat is iets anders dan zelfconsumptie, waarbij de accu zelf beslist                           |
| Stel ontlaadlimiet in op `min_soc` en laadlimiet op `max_soc` | `set_soc_limits`      | `min_soc` (Ontlaadlimiet, 5 tot 50 %, stappen van 5), `max_soc` (Laadlimiet, 50 tot 100 %, stappen van 5) | Zet beide grenzen van de laadstand in één kaart                                                                                                                     |
| Opdracht opnieuw geven                                        | `reapply_setpoint`    | geen                                                                                                      | Stuurt de accu nog een keer wat zijn tegel toont: zelfconsumptie, of het doelvermogen. Handig na een mislukte opdracht of een stroomstoring                         |
| Lees hoe de accu is ingesteld                                 | `measure_settings`    | geen                                                                                                      | Leest de eigen instellingen van de accu (zoals AI aan of uit) en zijn vermogens, en geeft ze als één teksttag. Verandert niets. Hulp, Systeem bewaart de laatste 30 |

Op de laatste na sturen de actiekaarten van het accu-apparaat de accu rechtstreeks. Gebruik ze niet terwijl de app in Live staat: de app en
je flow schrijven dan allebei naar de accu.

## Installeren

**Uit de Homey App Store.** Staat de app daar als testversie, open dan de testlink en kies **Installeren**. Homey noemt zo'n
versie experimenteel, en dat is hij ook.

**Met de Homey CLI,** voor ontwikkelaars. Je hebt Node.js 24 of nieuwer nodig.

```
npm i -g homey
```

Daarna, in een kloon van deze repository:

```
npm install
homey login
homey select
homey app install
```

Met `homey select` kies je de Homey waarop je installeert. `npm run dev` is in deze repository met opzet uitgeschakeld;
gebruik alleen `homey app install`.

Na het installeren:

1. Voeg een apparaat toe, kies **HBM for Sunpura** en dan **Sunpura-thuisaccu**, en laat de app je accu zoeken. Alleen als hij
   niets vindt, vul je het IP-adres in. Kies het merk en, bij een Sunpura, het model. Is die accu niet getest, dan lees je
   eerst wat dat betekent en zet je een vinkje.
2. Open de instellingen van de app: in de Homey-app bij **Meer, Apps, HBM for Sunpura**. De kaart “Begin hier” op tab
   Vandaag neemt je mee door zes stappen. Dat kost ongeveer een kwartier. Bij stap 3 vraagt de app of je iets op de
   noodstroomuitgang van je accu hebt aangesloten. Zo niet, dan bewaart hij niets voor stroomuitval; zo ja, dan stelt hij
   een reserve voor, met hoe lang je daarmee doet.
3. Het eerste plan komt na de eerste volledige dag met metingen. Laat de app een aantal dagen in Schaduw staan en vergelijk
   het plan met wat er gebeurde. Zet Live aan op tab Sturing als je tevreden bent.

<p>
  <img src="docs/images/start-card.png" alt="Startkaart met de zes eerste stappen, waarvan vijf afgevinkt" width="380">
</p>

Meer voor ontwikkelaars (Engels): [`docs/development.md`](docs/development.md) en [`docs/protocol.md`](docs/protocol.md).
Delen van die twee bestanden zijn nog de tekst van AECC Battery.

Voor AI-assistenten: zie [AGENTS.md](AGENTS.md) (Engels), een korte gids bij deze repository voor AI-assistenten en voor
mensen die ermee helpen.

## Problemen oplossen

### Verbinding en apparaten

| Wat je ziet                                                      | Waarschijnlijke oorzaak                                                                                                                                                                                        | Wat te doen                                                                                                                                                                                                                                                                                                |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| De accu is niet beschikbaar, of toevoegen mislukt                | De accu heeft geen stroom, geen wifi of een ander netwerkadres. Is dat in orde, dan houdt iets anders de ene lokale verbinding van de accu bezet                                                               | Kijk of de accu aanstaat en in je router te zien is, op het adres dat in Homey staat. Zet daarna elke andere lokale client voor die accu uit: de AECC Battery-app, een Home Assistant-integratie, een andere Homey. De app van de fabrikant gebruikt deze verbinding niet; die sluiten verandert dus niets |
| De accu is onbereikbaar en laadt intussen                        | De accu regelt dit zelf, of hij volgt nog een eerdere opdracht. Tab Vandaag zegt het als de stekker van de accu het laden meet                                                                                 | De app kan het laden nu niet verlagen. Wees voorzichtig met zware apparaten op dezelfde groep                                                                                                                                                                                                              |
| Een melding dat de accu onder 8 % staat en al een uur niet laadt | Onder 8 % hoort de accu zichzelf bij te laden (volgens de fabrikant). Doet hij dat niet, dan kan hij een storing hebben die de app niet ziet                                                                   | Kijk in de app van de fabrikant of er een storing staat. Deze melding komt hooguit één keer per 12 uur, in Schaduw en in Live                                                                                                                                                                              |
| Een melding dat de accu al meer dan een dag leeg is              | Het plan ziet in de komende 12 uur geen moment waarop laden loont. Een accu gebruikt zelf ook wat stroom. In Live laadt de app hem binnen een dag een beetje bij, als dat aanstaat en kan                      | Zet een blok Laden in het weekschema, of kies een hogere reserve voor stroomuitval: het plan laadt dan tot die reserve. Deze melding komt hooguit één keer per 24 uur                                                                                                                                      |
| De accu laadt een half uur, ook al is stroom niet goedkoop       | De accu was al meer dan 12 uur leeg of bijna leeg. De app laadt hem dan een beetje bij, zodat hij niet helemaal leeg raakt                                                                                     | Niets. Wil je dit niet, zet dan op tab Sturing “Lege accu binnen een dag een beetje bijladen” uit                                                                                                                                                                                                          |
| Hulp zegt “Ja, de app zelf werkt”, maar de accu doet het niet    | Die regel gaat over de app. De accu meldt een storing niet altijd aan de app                                                                                                                                   | Kijk in de app van de fabrikant                                                                                                                                                                                                                                                                            |
| Zoeken vindt de accu niet                                        | Zoeken kan mislukken over netwerkdelen of een mesh-netwerk heen                                                                                                                                                | Kies “Niet gevonden? Vul het IP-adres in”. Geef de accu een vast of gereserveerd IP-adres en controleer dat TCP-poort 8080 vanaf Homey bereikbaar is                                                                                                                                                       |
| De accu blijft onbereikbaar nadat de andere client uitstaat      | Volgens [AECC Battery](https://github.com/StekkerDeal/aecc-battery-homey#troubleshooting) laat de accu een nieuwe lokale client alleen kort na een herstart van zijn datalogger toe. Niet met deze app gemeten | Zorg dat maar één client het probeert en herstart dan de datalogger vanuit de app van de fabrikant                                                                                                                                                                                                         |
| De Smart Socket wordt niet aangeboden, of is niet beschikbaar    | Hij wordt via de accu gelezen                                                                                                                                                                                  | Voeg eerst de accu toe. Koppel de stekker in de app van de fabrikant aan de accu, met de communicatie op “tcp”. Zolang de accu niet beschikbaar is, is de stekker dat ook niet                                                                                                                             |
| De Smart Socket is niet rechtstreeks te lezen                    | De melding zegt welke van deze het is: de verbinding wordt geweigerd (de stekker staat op “tcp”), geen antwoord, code 404 (zijn firmware kent het adres niet), of er antwoordt een andere stekker              | Zet de communicatie in de app van de fabrikant op “http” en wacht een paar minuten, controleer het IP-adres, of ga terug naar “Via de thuisaccu”                                                                                                                                                           |
| De PV-ingang toont de hele dag 0 W                               | Geen panelen op die accu, of de accu meldt geen zonvermogen                                                                                                                                                    | Voeg de PV-ingang alleen toe voor een accu waar panelen op zijn aangesloten                                                                                                                                                                                                                                |
| Homey Energie telt het net dubbel                                | De P1-meter en een andere meter meten dezelfde aansluiting                                                                                                                                                     | Op Homey 13.6.0 of nieuwer telt de P1-meter standaard niet mee. Sluit hem op oudere firmware uit in de Energie-instellingen van het apparaat                                                                                                                                                               |

### Plannen en sturen

| Wat je ziet                                              | Waarschijnlijke oorzaak                                                                                                                                                                                                                                                                                                                                                                                     | Wat te doen                                                                                                                                                                                              |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| “Live kan nu niet”                                       | De vergrendeling. De kaart noemt de reden: de schakelaar van een andere sturing staat aan of is niet te lezen; er is geen schakelaar gekozen en het antwoord op “Stuurt nog iets anders deze accu?” is geen Nee; de accu is niet verbonden; er is meer dan één accu in gebruik, of een Master met Slaves                                                                                                    | Los de genoemde reden op. De schakelaar kies je bij Instellen, Meters en zon, de vraag staat op tab Sturing. Voor meer dan één accu zie [Meer dan één accu](#meer-dan-één-accu-en-master-slave-systemen) |
| “Live kan nu nog niet aan” of “Live staat nog niet aan”  | De app weet nog niet wat er op de groep van de accu zit, welke hoofdaansluiting je huis heeft, of hij zag de netmeting nog niet bewegen. “Live kan hier niet aan” staat er bij prijzen in een andere munt dan de euro en op een Homey Pro van 2016 tot 2019                                                                                                                                                 | Tik in de app op tab Sturing op Live: daar staat wat er mist, met de knop erheen. Zie “Vóór Live” bij [Beveiligingen](#3-beveiligingen)                                                                  |
| Geen prijzen                                             | Inzicht, Kosten zegt “Nog geen prijzen van Homey Energie gelezen”: Homey Energie heeft geen dynamische prijs                                                                                                                                                                                                                                                                                                | In de Homey-app: Energie, stroomprijs, Dynamische prijs, met je eigen formule. De rekenhulp bij Instellen, Stroomcontract geeft de formule. De prijzen van morgen komen meestal na 13:00                 |
| Er gebeurt niets direct na een wijziging                 | Het plan wordt elke 5 minuten opnieuw uitgerekend, en een zwaardere stap (van zelfconsumptie naar bewaren, of naar laden) begint pas aan het begin van een kwartier. Een lichtere stap gaat direct in                                                                                                                                                                                                       | Wacht tot het volgende kwartier. Tab Vandaag laat zien wat de accu nu doet en wie er stuurt                                                                                                              |
| De app ging vanzelf terug naar Schaduw                   | De bewaking viel terug: de gegevens van de accu waren ouder dan 2 minuten, het sturen had 15 minuten niet gedraaid, of de accu volgde de opdracht 8 minuten niet. Een plan dat ontbreekt is geen reden: dan blijft Live aan. Of de app stopte drie keer in 24 uur zonder dat iemand dat vroeg                                                                                                               | Lees de melding op de tijdlijn (of de Reden van de kaart “De app viel terug op zelfconsumptie”). De accu staat op zelfconsumptie. Los de oorzaak op en zet Live daarna weer aan                          |
| Een melding dat een opdracht niet goed in de accu staat  | De accu bevestigde de opdracht, maar nam hem niet over, of iets anders veranderde hem daarna. Bij een Sunpura leest de app na elke opdracht na wat er in de accu staat. Een opdracht die er nooit goed in stond, geeft de app na 1 minuut nog een keer en na 4 minuten nog een keer; wat iemand later zelf verandert, laat de app staan. Dat opnieuw geven kun je uitzetten bij de instellingen van de accu | Kijk of een andere app de accu ook bedient. Hulp, Systeem, kaart Accu's laat zien wat er anders staat en hoe vaak de app de opdracht opnieuw gaf                                                         |
| Een melding dat de accu anders staat dan zijn tegel zegt | In zelfconsumptie vraagt de app een Sunpura elke 10 minuten of hij nog zo staat: AI uit, meter aan, geen eigen periode. Iets of iemand anders heeft dat veranderd. De app zet het niet terug; bij zijn volgende opdracht zet hij alles weer goed                                                                                                                                                            | Kijk in de app van de fabrikant. Staat Sunpura AI aan, zet hem dan uit: anders sturen er twee tegelijk                                                                                                   |
| Een melding over register 3020 (3 of 6)                  | De app zet bij een eigen opdracht register 3020 van een Sunpura op 3, zoals de fabrikant. Volgt de accu de opdracht dan niet, dan geeft de app hem nog één keer met 6. Werkt dat, dan gebruikt de app 6, eerst een dag en na een tweede keer tot er andere firmware in de accu staat                                                                                                                        | Niets. Zelf kiezen kan ook: de accu in Homey, het tandwiel, Geavanceerd, “Basisregeling bij een opdracht van de app”                                                                                     |
| De accu laadt met minder vermogen dan het plan zei       | De groepsbewaking verlaagde of pauzeerde het laden om de groep van de accu onder zijn zekering te houden; of de controle op de huisaansluiting deed dat; of Pieken afvlakken houdt huis en laden onder jouw grens; of de accu laadt zelf trager, als zijn cellen koud zijn of als hij bijna leeg is (dan begint hij langzaam)                                                                               | Niets, als het de bewaking is: die verhoogt het vermogen weer als de andere apparaten ruimte laten. De soort melding “groep van de accu” vertelt wanneer het gebeurt                                     |
| De accu laadt uit het net terwijl niets daarom vroeg     | Onder 8 % laadt de accu zichzelf uit het net, om zijn cellen te beschermen (volgens de fabrikant). De app herkent dit en ziet het niet als een fout                                                                                                                                                                                                                                                         | Houd de ondergrens op 10 % of meer (Instellen, Accu)                                                                                                                                                     |
| De accu ontlaadt niet bij een lage laadstand             | De ontlaadlimiet is bereikt, of het plan houdt een noodstroomreserve aan                                                                                                                                                                                                                                                                                                                                    | Bekijk de ondergrens bij Instellen, Accu, de noodstroomreserve op tab Sturing en de reden van het huidige blok op tab Vandaag                                                                            |
| Ontladen komt nooit boven 800 W                          | Af fabriek levert de accu hooguit 800 W                                                                                                                                                                                                                                                                                                                                                                     | Een hoger getal moet ook in de app van de fabrikant worden ingesteld, en is alleen verstandig op een eigen groep; zie [Disclaimer](#disclaimer)                                                          |

### De pagina, widgets en gegevens

| Wat je ziet                                    | Waarschijnlijke oorzaak                                                                                                                                                                                                                        | Wat te doen                                                                                                                                                                                                                                                                         |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Een widget toont “Nog geen gegevens”           | De widget vraagt zijn cijfers aan de app. Terwijl de app herstart, bijvoorbeeld na een update, zijn die er niet                                                                                                                                | Wacht: een widget vraagt het vanzelf opnieuw. Blijft het zo, open dan de instellingen van de app: tab Vandaag zegt wat er nog nodig is. Dashboards zitten in de Homey-app op telefoon of tablet, niet in de webapp                                                                  |
| Het plan of de vergelijkingen zijn eerst mager | De app heeft nog weinig eigen gegevens                                                                                                                                                                                                         | Geef het dagen tot weken; zie [Voor wie, en hoe te beginnen](#voor-wie-en-hoe-te-beginnen). Vink bij Instellen, Opnemen de meters en stekkers aan die ertoe doen                                                                                                                    |
| De app herstart, of Homey stopt hem            | Geheugen. Homey waarschuwt als een app boven ongeveer 150 MB komt en stopt hem als dat langer dan ongeveer 50 seconden duurt (meteen boven ongeveer 300 MB). Athom heeft deze grens niet gepubliceerd; dit zijn waarnemingen van ontwikkelaars | Hulp, Systeem toont het JavaScript-geheugen nu, de hoogste piek sinds de start, een lijn van de laatste 48 uur en de piek per taak. Exporteer ruwe minuutwaarden in kleine periodes (de pagina staat 2 dagen per keer toe). Meld het met die geheugenregels als het blijft gebeuren |
| De database wordt groot                        | Veel waarden per minuut opgenomen                                                                                                                                                                                                              | Instellen, Opnemen toont de schatting. Neem minder waarden op, of bewaar de ruwe minuutwaarden minder dagen. De samenvattingen per kwartier, uur en dag blijven                                                                                                                     |

### Waar vind je wat

| Wat                             | Waar                                                                                                      |
| ------------------------------- | --------------------------------------------------------------------------------------------------------- |
| **Diagnose naar log schrijven** | Op het accu-apparaat in Homey: het tandwiel, bij de onderhoudsknoppen                                     |
| De diagnose-export              | Instelpagina, Hulp, Systeem, kaart Accu's, **Exporteren** bij “Laatste diagnose”                          |
| De CSV-export van de database   | Instelpagina, Hulp, Systeem, onder Export: kies een tabel en een periode                                  |
| Een back-up van alles           | Instelpagina, Instellen, Back-up                                                                          |
| Hoe de accu zelf is ingesteld   | Instelpagina, Hulp, Systeem (alleen lezen)                                                                |
| De laatste opdracht, nagelezen  | Instelpagina, Hulp, Systeem, kaart Accu's: of hij zo in de accu staat, en hoe vaak de app hem opnieuw gaf |
| Uitleg van kaarten en begrippen | Instelpagina, tab Hulp, met een zoekveld                                                                  |

## Privacy

- De app praat met de accu via het lokale netwerk: gewone TCP op poort 8080, geen cloud. Die verbinding heeft geen
  versleuteling en geen aanmelding; houd de accu dus op een netwerk dat je vertrouwt.
- Een Smart Socket die rechtstreeks wordt gelezen, krijgt zijn vragen via gewone HTTP op je thuisnetwerk. Ook dat heeft
  geen aanmelding, dus elk apparaat op dat netwerk kan de stekker uitlezen en schakelen zolang hij op “http” staat. De app
  kan dat niet veranderen; via de accu is de standaard. De app zelf opent geen nieuwe ingang, en zet geen serienummer of
  adres van de stekker in zijn logboek, exports of berichten.
- Prijzen, meters en slimme stekkers worden uit Homey zelf gelezen, alleen lezen.
- De app houdt op je Homey een eigen database bij met je meters, het vermogen en de lading van de accu, en de waarden die je bij
  Instellen, Opnemen hebt gekozen, per minuut, plus de plannen en de dagresultaten. Je kunt die als CSV exporteren bij Hulp, Systeem, en alles in één keer bewaren bij Instellen, Back-up. Niets daarvan wordt ergens heen gestuurd.
- Er wordt één dienst van buiten gebruikt: Open-Meteo, voor het weer. De app stuurt je locatie afgerond op ongeveer 1 km.
- **Wat de app in Homey mag.** Hij vraagt vier leesrechten: apparaten, zones, Insights en Homey Energie, en de locatie van
  je Homey voor het weer. Hij kan in Homey niets schakelen of veranderen, behalve zijn eigen apparaten. Vanaf Homey 13.7.1
  zie je dat bij het installeren, en kies je zelf welke apparaten hij mag zien; zie
  [Welke apparaten de app mag zien](#welke-apparaten-de-app-mag-zien). Een oudere Homey kent die losse rechten nog niet en
  noemt het “volledige toegang”. De app vraagt ook daar alleen gegevens op.
- Uit een diagnose-export zijn serienummers en het IP-adres verwijderd.

## Een probleem melden

Vragen en ervaringen zijn welkom in het [onderwerp op het Homey-forum](https://community.homey.app/t/164395). Werkt er iets niet, maak dan een issue aan
in deze repository ([Issues](../../issues)), of mail naar info@syscheck.nl, met:

- de firmwareversie van Homey en de versie van deze app;
- het merk en model van de accu, en wat de app erover zegt: getest, niet getest of niet ondersteund (Hulp, Systeem, kopje
  Accu's);
- wat je deed, wat je verwachtte en wat er gebeurde;
- de code van een diagnostisch rapport: in Homey bij **Meer, Apps, HBM for Sunpura**, tandwiel, **Diagnostisch rapport
  maken**. Doe dat zo snel mogelijk nadat het misging. Homey toont die knop alleen bij een app uit de Homey App Store (ook bij een testversie);
- een diagnose-export: zet **Uitgebreid** aan, open Hulp, Systeem, kopje Accu's, en tik op **Exporteren** bij “Laatste diagnose”. Tik eerst op het accu-apparaat op
  **Diagnose naar log schrijven**, terwijl het probleem zich voordoet. In de export zijn serienummers, id's en het
  IP-adres vervangen door `**REDACTED**`, dus je kunt hem zo bijvoegen;
- bij een vraag over het plan of de kosten: een CSV-export van de betreffende dagen (Hulp, Systeem, onder Export). Kijk hem
  door voordat je hem bijvoegt: er staan je verbruikscijfers in.

Kijk eerst onder [Problemen oplossen](#problemen-oplossen).

## Met dank aan

- De verbinding met de accu, de accu-driver en de driver voor de PV-ingang komen uit
  [AECC Battery](https://github.com/StekkerDeal/aecc-battery-homey) van StekkerDeal.
- Het lokale protocol is uitgezocht voor de Home Assistant-integratie
  [`aecc-battery-local`](https://github.com/StekkerDeal/aecc-battery-local).
- Weergegevens van [Open-Meteo](https://open-meteo.com/).
- HBM for Sunpura is gemaakt door en wordt onderhouden door SYSCheck.
- Hoe de app gemaakt is: de voorbereiding, de ontwerpkeuzes, het vergaren van informatie, het uitwerken op papier, design,
  ontwerp, testomgeving en eigendom liggen bij de auteur (SYSCheck). De meeste code is geschreven met Claude als
  programmeerassistent, waarbij consistent metingen zijn verricht en tests zijn uitgevoerd om in ieder geval grotendeels te
  kunnen garanderen dat de app in een vergelijkbare opstelling werkt.

## Disclaimer

Dit is een onafhankelijk project. Het is niet verbonden met, goedgekeurd door of ondersteund door Sunpura, AECC of een van de
genoemde accumerken; die namen staan er alleen om te beschrijven waarmee de app samenwerkt.

**Gebruik is op eigen risico.** De app geeft laad- en ontlaadopdrachten aan apparatuur die aan het net hangt, via een lokaal
protocol dat door een firmware-update zonder waarschuwing kan veranderen. Met hogere vermogensgrenzen kan er meer stroom gaan
lopen dan je bedrading, zekering of stopcontact aankan. Het is je eigen verantwoordelijkheid dat je installatie het ingestelde
vermogen kan dragen; vraag bij twijfel een erkend installateur.

Geleverd zoals het is, zonder enige garantie, zoals beschreven in [LICENSE](LICENSE).

## Licentie

De broncode van dit project is in te zien (“source-available”), maar het is geen open source. Er gelden twee licenties; de
volledige teksten staan in [LICENSE](LICENSE).

| Deel                                                                                                                                                          | Licentie                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Alles wat SYSCheck voor HBM for Sunpura heeft geschreven: plannen, sturen, instelpagina, widgets, de drivers voor de Smart Socket en de P1-meter              | [PolyForm Noncommercial 1.0.0](https://polyformproject.org/licenses/noncommercial/1.0.0) |
| De delen uit AECC Battery 1.2.4 van StekkerDeal: de verbinding met de accu, de drivers voor de accu en de PV-ingang, het koppelen, de flowkaarten van de accu | MIT                                                                                      |

De MIT-licentie geldt voor die delen zoals ze in AECC Battery 1.2.4 waren. Latere wijzigingen van SYSCheck in die bestanden
vallen onder PolyForm Noncommercial.

Voor het deel van SYSCheck:

- Je mag het lezen, installeren, aanpassen en delen voor niet-commerciële doelen.
- Voor commercieel gebruik is toestemming van de auteur nodig. Vraag die met een
  [issue](https://github.com/S-Y-S-Check/home-battery-manager/issues).
- Als je het deelt, geef je de licentietekst mee en de regel die begint met `Required Notice:` in [LICENSE](LICENSE).
