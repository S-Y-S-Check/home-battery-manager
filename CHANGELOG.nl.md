# Overzicht van wijzigingen

Wat er veranderde in Home Battery Manager, vanaf de allereerste versie. De nieuwste versie staat bovenaan. English: [CHANGELOG.md](CHANGELOG.md).

De app begon met [AECC Battery](https://github.com/StekkerDeal/aecc-battery-homey) 1.2.4 van StekkerDeal (MIT); wat daarvóór veranderde staat daar beschreven.
Tot en met 0.5.6 heette de app "Thuisaccu Manager". Een nummer dat ontbreekt (zoals 0.2.8 en 0.6.1) is nooit los uitgebracht.

[0.7](#series-07) · [0.6](#series-06) · [0.5](#series-05) · [0.4](#series-04) · [0.3](#series-03) · [0.2](#series-02) · [0.1](#series-01)

<a id="series-07"></a>

## 0.7

Vijf tabbladen in plaats van veertien: eenvoudig voor wie begint, uitgebreid voor wie alles wil zien.

### 0.7.8 — Een nieuwe naam, en de stekker van de accu

_2 januari 2027_

**Nieuw**

- De app heet nu HBM for Sunpura, omdat hij voor dat merk gemaakt is. HBM staat nog steeds voor Home Battery Manager. Het is dezelfde app: je gegevens, instellingen en flows blijven.
- Het merk staat ook voor de apparaten van de app, in de lijst waar je er een toevoegt: Sunpura-thuisaccu, PV-ingang Sunpura-accu, Sunpura Smart Socket en Sunpura P1-meter. Apparaten die je al hebt, houden hun eigen naam.
- Een onderwerp op het Homey-forum voor vragen en ervaringen. De pagina van de app in de Homey App Store wijst ernaar, en Hulp en de README ook.

**Beter**

- De app zelf neemt ongeveer een kwart minder ruimte in op je Homey: bestanden die alleen bij het bouwen nodig waren, gaan niet meer mee. Je eigen metingen worden bewaard zoals eerst.
- Een stekker of meter vervangen: bovenaan Instellen, Apparaten en lampen staat nu één knop, “Kies wat je vervangen hebt”. Je ziet daar ook de kamer en de taak van het oude apparaat.
- Bij een nieuwe stekker vraagt de app of hij een andere vervangt, ook in het bericht. Opnemen hoeft dan niet.
- Een stekker die je net opneemt, staat meteen bij Apparaten en lampen. Verhuis je een apparaat in Homey naar een andere kamer, dan volgt de lijst zodra je hem opent.

**Hersteld**

- Kon Homey de slimme stekker van de accu niet meer bereiken, dan rekende de app door met zijn laatste waarde. Live kon dan zonder reden stoppen, of de app zag niet dat de accu niets deed. Nu kijkt hij naar wat de accu zelf zegt, ook bij het bewaken van de groep in de meterkast.
- Een stekker die uit het stopcontact is, kon je soms niet vervangen: de app zei dat hij nog mat. Dat kwam doordat de app van die stekker foutmeldingen bleef schrijven (gezien bij HomeWizard).
- Vervang je een stekker die al uit Homey is verwijderd, dan blijven ook de meterstanden bewaard die hij nog gaf nadat je zijn vermogen had uitgevinkt, of terwijl zijn vermogen dagenlang gelijk bleef.

### 0.7.7 — Een rapport van één dag, en licht of donker naar keuze

_2 januari 2027_

**Nieuw**

- Een rapport van één dag, naast week, maand en jaar (Inzicht, Rapport). Per uur waar je stroom vandaan kwam en wat het kostte, per kwartier de prijs met wat de accu deed, en wanneer de grootste apparaten draaiden. Onderaan Vandaag staat een knop: Rapport van gisteren.
- Licht, donker of automatisch: je kiest het bij Instellen, Weergave. Automatisch volgt je telefoon of computer, zoals het altijd ging.
- Elf flowkaarten erbij. Bijvoorbeeld: de accu begint aan een nieuwe stap, een apparaat begint op een duur moment, de app stuurt de accu niet meer, en de reserve voor stroomuitval op een percentage zetten. In Hulp, bij flows, staan negen getekende voorbeelden om na te maken.
- Hulp legt uit hoe je een fout meldt met een diagnostisch rapport van Homey.
- "Bewaar als bestand" naast Exporteren (Hulp, Systeem). Eén klik, en je browser bewaart het bestand. Vanuit Homey gaat er een breed venster open dat dit zelf doet. Niet in de app op je telefoon: daar kopieer je de tekst, zoals eerst.

**Beter**

- Het bericht over gisteren noemde twee gemiddelden door elkaar. Nu staat er wat jouw stroom gemiddeld kostte, met de accu meegerekend, en apart wat de stroomprijs zelf die dag gemiddeld was. In het weekrapport ook.
- In de toon Kort zegt een bericht over de sturing tot wanneer, bijvoorbeeld “De accu laadt tot 05:00: 2.400 W uit het net.”
- De app vraagt je om Sunpura AI uit te zetten, en zegt nu ook waar: in de app van de fabrikant, met de namen van de knoppen.
- Bij de zon van vandaag staat wat er kwam naast wat er verwacht werd, bijvoorbeeld "0,39 van 1,48 kWh".
- Hulp en de pagina over hoe de app stopte zeggen nu wat je doet als de app of Homey lang wegvalt: zet de accu in de app van de fabrikant op zelfconsumptie.
- De Rekenhulp bij Stroomcontract noemt de bedragen van 2026 niet meer.
- De plaatjes van de app en de apparaten zijn nu foto's in plaats van tekeningen.
- Waar je het ontlaadvermogen instelt, staat nu: boven 800 W alleen op een eigen groep, met bekabeling die het aankan. Nog zo'n vijftien teksten zijn duidelijker, zoals de eerste stappen: de app kijkt vijf dagen mee voordat je Live kiest.

**Hersteld**

- Een goede prijsformule in Homey Energie heette anders als de marktprijs vooraan stond, zoals in ([[price]] + 0.1045) * 1.21. De app vergelijkt nu wat eruit komt. Je plan en je kosten klopten altijd al.
- Flowkaart "Een goed moment voor een apparaat begint": het label over besparen was altijd 0. Nu zegt het wat je bespaart ten opzichte van het duurste moment. Een flow die wacht op meer dan 0 gaat nu dus wel lopen.
- In de Nederlandse app volgden sommige tijden en datums de taal van de browser, zoals "9:51 PM".
- Hulp, Formules: de regel voor wanneer laden uit het net loont stond er fout. Het plan gebruikte altijd de goede.

### 0.7.6 — Kortere berichten, en vooraf advies voor grootverbruikers

_1 januari 2027_

**Nieuw**

- Advies voor grootverbruikers komt nu vooraf: ’s avonds voor de nacht, ’s ochtends voor overdag. Per apparaat lees je wanneer starten het goedkoopst is en wat dat scheelt. De melding op het goede moment zelf is weg; de flowkaart blijft.
- Een derde toon voor de berichten: Kort. Bijvoorbeeld: “De accu laadt: 2.400 W uit het net.” Je kiest hem bij “Toon van de berichten”. Hij geldt voor de sturing, het plan en het advies voor grootverbruikers.

**Beter**

- Heeft het plan meer dan 8 blokken, dan vat het planbericht het samen. In Kort gebeurt dat altijd. Alle tijden staan bij Vandaag, De dag van je accu.
- Berichten over de sturing zeggen niet meer dat iets volgens plan gaat. Een echte reden staat er nog wel bij.
- De kaart en de uitleg over het einde van de saldering zijn weg. Dagen van vóór 2027 blijven gerekend zoals ze waren.
- Rekent je terugleverformule in Homey Energie nog met de inkoopprijs, dan legt Stroomcontract uit wat je invult als je contract nog saldeert.
- Heb je geen zonnepanelen ingesteld, dan staat er geen zonverwachting meer in het planbericht.
- Is stroom duur en bewaart de accu toch zijn lading, dan zegt Vandaag nu waarom: stroom wordt straks nog duurder, of weer bijladen zou meer kosten. De uitleg eronder noemt de bedragen.

### 0.7.5 — Hoe je de maker bereikt

_27 december 2026_

**Nieuw**

- Een e-mailadres en een website bij de app in de Homey App Store: info@syscheck.nl en syscheck.nl. Fouten en wensen kunnen ook nog steeds naar GitHub.

### 0.7.4 — Duidelijker na het terugzetten van een back-up

_27 december 2026_

**Beter**

- Na het terugzetten zegt Vandaag dat alleen Live nog over is, en vanaf hoe laat dat kan, in plaats van “Nog 1 ding te doen”.
- Bij “Terug naar hoe het was” staat dat de metingen in die kopie ook in je gegevens van nu staan. Je hebt hem alleen nodig om terug te gaan.

**Hersteld**

- Ging er in huis iets uit en liep er een paar seconden wat stroom naar het net, dan toonde de app “anders” en zei hij dat hij niet wist waarom.

### 0.7.3 — Een accu toevoegen met zijn adres, en een back-up bewaren met één tik

_27 december 2026_

**Beter**

- Een back-up maak je in het gewone venster. “Bewaar het bestand” opent een tabblad dat het vanzelf opslaat; daarna mag het dicht.
- Is een back-up gemaakt en nog niet nagekeken, dan zegt de app dat, met de datum, in plaats van “Je hebt nog geen back-up”.
- Kies je het bestand dat je net bewaarde, dan kijkt de app het meteen na, zonder te vragen of het een ander bestand is.
- Het hoofdstuk in Hulp over waar alles stond vóór versie 0.7.0 is weg.

**Hersteld**

- Na het intikken van het IP-adres van een accu sloot het laatste scherm en kwam er geen accu bij. Het merk en de vermogens die je kiest, gaan nu altijd mee.

### 0.7.2 — Een back-up, een rustiger Vandaag, en klaar voor meer huizen

_27 december 2026_

**Nieuw**

- Back-up (Instellen, Back-up): alle metingen, prijzen, rapporten, namen en instellingen in één bestand. De app kijkt het bestand voor je na. Je maakt en bewaart hem in een breed venster op een computer, niet op een telefoon.
- Terugzetten kan ook in een app die je net opnieuw hebt geïnstalleerd. De dagen uit de back-up en de dagen van nu komen dan bij elkaar: niets telt dubbel en je raakt geen dag kwijt. Daarna kijkt de app tien minuten of alles goed gaat; zolang kan Live nog niet aan. De gegevens van ervoor blijven tot je ze weggooit, dus je kunt terug. Terugzetten kan alleen op de Homey waar de back-up gemaakt is.
- Voor Live vraagt de app op welke groep de accu zit en hoe groot je hoofdaansluiting is, en rekent met allebei. De netmeter moet de laatste drie uur echt bewogen hebben. Stopt de app drie keer onverwacht in 24 uur, dan zet hij Live uit en de accu op zelfconsumptie, en krijg je bericht.
- Een nieuwe gebruiker kiest of de accu iets bewaart voor als de stroom uitvalt. De app stelt het laagste percentage voor waarop het huis vier uur draait. Had je de app al, dan blijft je reserve zoals hij is.
- Is een stekker weg of meet hij niets meer, dan vraagt de app of een piek zonder naam dat apparaat is. Na jouw ja loopt Verbruik per apparaat door onder dezelfde naam.
- Je eigen accu op Vandaag, met zijn aantal modules, hoe vol hij is en de streep van je reserve. Ook in de widget en bij Inzicht.
- De dag van je accu in één tekening: het plan als band bovenin, hoe vol de accu is, de prijs, de zon en het verwachte verbruik, met de volledige legenda eronder.
- “1 vraag voor je” op Vandaag: zolang de app iets van je wil weten, staat het daar.
- In Hulp een hoofdstuk over waarom deze app bestaat.

**Beter**

- Eenvoudig heeft ongeveer half zo veel woorden, en ook daar staan alle grafieken open. Alle uitleg is er nog, achter “Meer uitleg”.
- Een lege accu wacht op het plan als dat binnen zes uur laadt. Anders krijgt hij binnen een dag een beetje lading, zoals het al was, en uiterlijk 30 uur nadat hij leeg was.
- Geeft de netmeter niets meer, of steeds hetzelfde getal, dan krijg je na 7 tot 12 minuten bericht. De accu gaat door met het plan.
- Bij het bedrag op Vandaag staat over hoeveel dagen het geteld is, en ook als het duurder was dan zonder accu.
- Een accu toevoegen gaat in gewone woorden: Sunpura of “Ander merk (niet getest)”, en wat je doet als hij niet gevonden wordt. Bij een vast contract zegt de app vooraf dat er geen plan komt.
- Na Stop kijkt de app of de accu echt stopt. Laadt hij door, dan krijg je bericht.
- Het advies om in Schaduw te blijven kijkt naar de laatste 14 dagen.
- De app vraagt Homey of hij apparaten, kamers, Inzichten en energie mag lezen, en geen toegang meer tot Power by the Hour.
- Nieuwe plaatjes van de accu in Homey en in de winkel.

**Hersteld**

- Voegde je een tweede accu toe zonder er een te kiezen, dan kon de app met de nieuwe verdergaan en de eerste op zijn laatste opdracht laten staan. Nu blijft hij bij de accu die hij had, tot je zelf kiest.
- Bij een accu die net was toegevoegd, deed Live niets.
- Zonder slimme stekker bij de accu telde wat de accu zelf verbruikt dubbel in “zonder accu”. Dat leek ongeveer € 0,30 per dag te duur.
- Viel de netmeter stil terwijl de accu het huis hielp, dan stopte de accu telkens. Nu blijft hij helpen.
- Een accu op zijn bovengrens die de zon van zijn eigen panelen doorgaf, telde als “volgt niet”, en dan ging Live uit.
- Het kopje “Stuurt nog iets anders deze accu?” volgde je antwoord pas als je de pagina opnieuw opende.

### 0.7.1 — De app kijkt na of de accu het ook echt doet

_26 december 2026_

**Nieuw**

- De app kijkt na elke opdracht wat een Sunpura-accu ermee deed. Bevestigde de accu de opdracht, maar nam hij hem niet over, dan geeft de app dezelfde opdracht opnieuw, na één of vier minuten en hooguit twee keer. Wat jij of een andere app later verandert, laat de app staan. Bij elkaar geeft de app hooguit 10 keer per dag iets opnieuw.
- Bij een opdracht van de app staat register 3020 van een Sunpura nu op 3, zoals de fabrikant het doet, en niet meer op 6. Volgt de accu dat niet, dan probeert de app het één keer met 6, onthoudt hij wat werkt en vertelt hij het je. Je kunt de waarde zelf kiezen en het opnieuw geven uitzetten: bij de accu in Homey, het tandwiel, Geavanceerd.
- In zelfconsumptie vraagt de app een Sunpura elke 10 minuten of hij nog zo staat. Heeft iets anders dat veranderd, bijvoorbeeld de app van de fabrikant, dan krijg je één bericht. De app verandert dan zelf niets.
- Een lege accu krijgt binnen een dag een beetje lading, niet pas na 2 dagen: ongeveer 0,5 kWh uit het net, op het goedkoopste moment tussen 12 en 24 uur na leeg. Bij 10 % zit er nog maar weinig in, en een accu verbruikt zelf ook stroom. Uitzetten kan op tab Sturing.
- De export bij Hulp, Systeem laat nu ook zien waarop de accu stond: laden, bewaren, leveren of zelfconsumptie (tabel context, sleutel battery_state).

**Beter**

- Is een slimme stekker of een meter uit Homey verdwenen, of mag de app hem niet meer zien, dan blijft de app elke minuut bewaken: met de volgende netmeter, of met wat de accu zelf meldt. Je krijgt één bericht met wat er mist en waar je een ander kiest.
- De app neemt het vermogen en de lading van de accu zelf nu altijd op. Zonder slimme stekker bij de accu krijg je daardoor ook een plan, na de eerste volle dag, en een oordeel na vijf dagen.
- Geeft een Sunpura geen antwoord op een opdracht, dan vraagt de app eerst of de accu hem al heeft, in plaats van hem meteen opnieuw te sturen.
- Overal staat dat alleen de Sunpura S2400 echt getest is: als je een accu toevoegt, bij Instellen, in Hulp en in de vraag van Live. Een S2400 met andere firmware dan waarmee de app getest is, vraagt nu ook eerst een vinkje. Live dat al aanstaat, blijft aan.
- Is een meter die je koos uit Homey verdwenen, dan staat hij bij Instellen, Meters en zon met zijn naam en een waarschuwing, en kun je hem daar weghalen.
- De koppen van elk onderwerp zijn weer blauw met een lijn eronder, nu ook op Vandaag.
- De dag van je accu, op tab Vandaag, laat nu ook de zon zien: tot nu gemeten, daarna verwacht, met het totaal van de dag erbij. Voor vandaag en morgen, en ook in Eenvoudig.
- De stroomprijs heeft daar nu dezelfde kleuren als bij Inzicht: groen is goedkoop, oranje en rood zijn duur, en een geschatte prijs is gestreept.
- Hulp legt nu uit wat Nul op de Meter (NOM) is.

**Hersteld**

- Was de stekker van de accu of de netmeter in gebruik uit Homey verwijderd, dan viel de controle van elke minuut stil, zonder dat iets dat zei.
- Een accu die leeg was geweest en nog niet leverde, kon het bericht geven dat hij de slimme meter niet volgt.
- Een paar uitleggen klopten niet meer: onder 8 % laadt een accu zichzelf niet altijd bij, en niet elke 5 minuten gaat er iets naar de accu, alleen als er iets verandert.
- Kwam een stekker terug in Homey, dan gaf de app het bericht dat er een nieuwe stekker was.
- Het tijdstip van het eerste plan klopte niet altijd: een dag te vroeg als de accu er later op de dag bij kwam, en een dag te laat vlak na middernacht.

### 0.7.0 — Vijf tabbladen, en één tik is genoeg

_26 december 2026_

**Nieuw**

- Vijf tabbladen in plaats van veertien: Vandaag, Sturing, Inzicht, Instellen en Hulp. Alles is er nog; in Hulp staat een lijst waar elk oud tabblad heen is.
- Vandaag: de dag van je accu als één vorm. De hoogte is hoe vol hij is, de kleur wat hij doet, de prijs staat eronder. Tik op een moment voor dat kwartier in gewone woorden, of op een blok voor het waarom.
- Eenvoudig of Uitgebreid: een schakelaar bovenin. In Eenvoudig staat het belangrijkste open en is de rest één regel met hoe het staat; een tik opent die. Een uitleg, een storing of een waarde die jij zelf instelde valt nooit weg. In Uitgebreid staan de meeste onderdelen open, met per blad twee knoppen om alles uit of in te klappen. Nieuwe gebruikers beginnen met Eenvoudig; gebruikte je de app al, dan begin je op Uitgebreid.
- Instellen is één lijst met bij elk onderdeel hoe het staat: je accu, meters en zon, stroomcontract, meterkast, apparaten, meldingen, opnemen en weergave. Wat daar nog van jou gevraagd wordt, staat ook op Vandaag, met een knop.
- Hulp: een zoekveld dat de hoofdstukken en alle uitleg in de app vindt, ook met gewone woorden, en je erheen brengt.
- Hulp heeft een hoofdstuk voor als er iets misgaat: geen contact met de accu, geen plan, geen prijzen, of een accu die iets anders doet, en hoe je de app opnieuw start in Homey.

**Beter**

- Een keuze telt zodra je tikt, een getal als je het veld verlaat. Onderin lees je wat er veranderde, met Terug. Alleen wat echt veranderde wordt bewaard, dus een pagina die op een ander toestel openstaat overschrijft geen nieuwere keuze meer.
- Live, de grenzen van de accu en iets weghalen vragen nog steeds eerst om bevestiging.
- "Waarom doet hij dit?" begint met de reden in één zin, en "Waarom anders?" zegt wat de app vroeg en wat er in de accu staat.
- Bij wat de accu kost of oplevert staan een muntje en het woord duurder of goedkoper naast de kleur; een waarschuwingsteken is er alleen bij een storing. Het bedrag van de afgelopen dagen staat bovenaan Vandaag, en je kunt het narekenen: bij elk deel staan de kWh en de prijs.
- Antwoordt je Homey traag, dan wacht een blad tot alles binnen is, zodat er geen knop onder je vinger verschuift. Geeft de app geen antwoord, dan zegt elk blad dat met dezelfde woorden en probeert het vanzelf opnieuw.
- Tijden en datums zijn overal die van je Homey, ook als je telefoon of laptop in een andere tijdzone staat.
- Berichten beginnen niet meer met de naam van de app, en grote getallen lees je makkelijker: 2.286 W.

**Hersteld**

- Ontbrak er een uur in de prijzen, dan stonden de prijzen daarna te vroeg in de grafieken, en vergat het plan in dat uur de prijzen die wel bekend waren. Nu houdt het die, en schat het ontbrekende uur uit de uren ernaast.
- Een getal dat je als 2.400 typte, werd in een paar velden (de inhoud van de accu, een dakvlak, een lamp) als 2,4 gelezen. Nu is het 2.400, of de pagina zegt waarom dat niet kan.
- Zonder contact met de accu kon het tijdstip van de laatste gegevens meeschuiven met elke mislukte poging.
- Vlak na Uit kon Vandaag een tijdje leeg blijven.

<a id="series-06"></a>

## 0.6

Klaar om echt te sturen: duidelijker teksten, het rapport, het brede venster en minder geheugen.

### 0.6.11 — Berichten die niet in herhaling vallen

_24 december 2026_

**Beter**

- Elk bericht over het sturen heeft nu meerdere zinnen, in beide tonen, met steeds dezelfde feiten: het vermogen, de tijd en de reden. De app neemt de zin die het langst niet gebruikt is en onthoudt dat na een herstart. Dezelfde zin komt op een dag dus pas terug als alle andere aan de beurt zijn geweest.
- Dat geldt ook voor de groep in de meterkast, een goed moment om te starten, een beurt die klaar is en het planbericht. In de speelse toon wisselen ook de stappen van het plan; in de gewone toon blijven die een lijst met vaste woorden.
- Sluipverbruik en Verbruik per apparaat noemen een stekker achter een andere niet meer als hij niets gebruikte ("waarvan lamp 0,00 kWh").

**Hersteld**

- De reden "het laadvermogen volgt het plan" stond soms bij een bericht terwijl de accu helemaal niet laadde.

### 0.6.10 — Berichten zoals jij ze wilt: gewoon of speels

_24 december 2026_

**Nieuw**

- Tab Meldingen: kies de toon van alles wat de app schrijft, gewoon of speels. Dat geldt voor de tijdlijn, pushberichten en de uitleg bij het plan. Een speels bericht heeft een of twee emoji.
- Weerberichten: morgen grijs of zonnig, meer of minder zon dan verwacht, een koude accu, vorst, sneeuw, mist, hitte, onweer terwijl je een reserve bewaart, en een weerbericht dat wegblijft. Het belangrijkste komt in het planbericht; de andere komen als eigen bericht, hooguit twee per dag, met een eigen vinkje op tab Meldingen.
- Een nieuwe stekker: na het toevoegen vraagt de app meteen of hij achter een andere stekker zit, en zegt hij of je hem moet aanvinken bij de groep van de accu.
- Sluipverbruik en Verbruik per apparaat laten zien wat er achter een andere stekker zit, bijvoorbeeld "waarvan CV ketel 6 W".

**Beter**

- Alle berichten, rapporten en redenen bij het plan zijn herschreven in gewone woorden, en beginnen met "HBM" en de tijd.
- Zelfconsumptie heet zoals het is: de accu helpt het huis en houdt de meter rond nul (NOM, nul op de meter).
- Stilhouden heet nu overal hetzelfde: Bewaren, niet de ene keer Vasthouden en de andere keer Bewaren.
- Een stekker die je net toevoegde staat meteen in de lijst van de groep van de accu, en niet pas na het volgende plan.
- Nieuwere firmware van een Sunpura-accu kan de AI zelf aanzetten als de app zelfconsumptie zonder AI kiest. De app leest dat na en zet hem weer uit, hooguit drie keer; een AI die jij zelf aanzet blijft aan.

**Hersteld**

- Stekkers achter een andere stekker ontbraken in de verbruikslijsten zonder dat dat erbij stond.
- Een vinkje bij de groep van de accu kon verdwijnen als de pagina ook op een ander toestel openstond.

### 0.6.9 — Eerlijk en makkelijk: drie knoppen op Overzicht

_24 december 2026_

**Nieuw**

- Laad vannacht: de app kiest één stuk tussen 22:00 en 07:00 waarin de accu het goedkoopst vol komt, en toont de tijd, het vermogen en de kosten bij benadering voordat je ja zegt. Het gaat vóór het plan en vóór je weekschema, alleen die nacht. Met één tik draai je het terug. Het gaat door tot de accu echt vol is, uiterlijk tot 07:00. Het werkt alleen in Live; in Schaduw of Uit zegt de knop dat en zet hij niets klaar.
- Bewaar stroom voor uitval: kies 30, 50, 80 of 100 %. Er staat bij wat de reserve wel en niet doet: de app laadt ook uit het net tot die stand, en bij sommige strategieën telt hij niet mee. Met één tik terug naar de oude waarde.
- Stop de app: de accu gaat terug naar zelfconsumptie en de app kijkt alleen nog mee (Schaduw). Je ziet wanneer de accu is teruggegeven, ook als hij op dat moment niet bereikbaar is.
- Tab Overzicht waarschuwt als het opnemen stilstaat, als de opslag kapot is en als het plan blijft mislukken na een eerder goed plan.
- Late prijzen: zijn de prijzen van morgen er om 15:00 nog niet, dan plant de app op een verwacht patroon: half vandaag, half dezelfde soort dag in de afgelopen vier weken. Op de pagina zijn ze lichter en heten ze geschat; ze worden nooit bewaard, tellen nooit mee in je kosten, en er wordt niets op verkocht. Is er te weinig geschiedenis, dan gaat de accu op zelfconsumptie en blijft Live aan.
- Een lege accu die twee dagen geen lading krijgt, wordt een klein beetje bijgeladen (ongeveer 0,5 kWh) in de goedkoopste uren. Neemt hij niets op, dan stopt de app ermee, vertelt hij dat, en blijft Live aan. De schakelaar staat op tab Sturing en schema.
- Op 1 januari vertelt de app je één keer dat de energiebelasting in je inkoopformule is veranderd, met de nieuwe formule om over te nemen.

**Beter**

- Sla je iets op dat alleen in Live werkt, dan staat dat er in Schaduw en Uit nu direct bij, onder wat je aantikte.
- De noodstroomreserve heeft een eigen kaart op tab Sturing en schema, in plaats van verstopt onder Instellingen.
- De tabs Instellingen, Systeem en Sturing zeggen nu hetzelfde over of je accu getest is en of Live aan kan.
- Tab Prijzen en kosten zegt overal "duurder" of "goedkoper", noemt de periode in de zin, en geeft pas een oordeel na 5 dagen (de app tegen de sturing van toen) of 3 dagen (de andere sommen).
- Het plan zegt hoeveel goedkoper het is dan alleen zelfconsumptie.
- De widget met de kosten van een kWh telt dezelfde dagen als de pagina.
- Vanaf 90 % mag de accu tijdens het laden even wachten: Live blijft aan en de opdracht blijft staan, tot hij echt vol is.
- Een volle accu heet vol in plaats van laden, in de grafieken, het plan en de berichten, en de prijs van een lading telt alleen wat er echt in gaat.
- Kosten per dag: wat er in de accu overblijft, telt tegen de prijs van de dag waarop het gebruikt wordt, een gat in de meting vertekent de dag niet meer, en vanaf 2027 tellen afname en teruglevering binnen een kwartier apart.
- De prijs van nu is echt de prijs van nu, ook als de app uit staat en vlak na middernacht.
- Huizen met meer dan 3 kWp op het dak of een snelle autolader krijgen nu ook een plan.
- De app start en antwoordt sneller met een database van een jaar.
- Accu: na een stroomuitval kan hij terugkomen met zijn aansturing uit en dan niets doen; in Live merkt de app dat nu en geeft hij zijn opdracht opnieuw.
- Accu: de tegel in Homey volgt elke opdracht die de accu bevestigde, ook die van een flowkaart; je laad- en ontlaadgrens blijven bewaard na een herstart, en een nieuwe grens bereikt ook een opdracht die al loopt.
- Smart Socket: schakelen wacht op een trage stekker in plaats van een fout te melden, een stekker die uit staat heet niet meer vastgelopen, en een verkeerde kWh-stand komt niet meer in Homey.
- P1-meter: een pagina die steeds dezelfde waarden geeft valt binnen een paar minuten op, een nieuw netwerkadres wordt teruggevonden, en de tweede meter neemt het voor de controle op overbelasting in dezelfde minuut over.

**Hersteld**

- Vlak na een herstart van de app zeiden de pagina en de widgets Schaduw terwijl Live aan stond, en een tik op Schaduw deed niets. Nu tonen ze meteen de echte stand.
- Een blok van het weekschema over de nacht van de klokwissel stopte te vroeg of liep ook al een dag eerder.
- Koos je Uit of Schaduw terwijl de app net een plan uitrekende, dan kon er nog één laadopdracht achteraan komen.
- Een getal met een komma ging in een Engelstalige Firefox verloren terwijl er Opgeslagen stond, en een Engelstalige Edge las 4,8 als 48.
- De lijn die laat zien wat je aantikt in een grafiek, liep door de tekst erboven en stopte boven de balken; op de prijsliniaal was hij niet te zien.
- Eén vreemd antwoord van de accu kon het lezen voorgoed stoppen; een volle of beschadigde database kon de app laten stoppen; een vraag aan Homey zonder antwoord kon alles ophouden.
- Bij een meetinterval van een minuut of meer stonden de kWh-tellers van de accu stil.
- De balans van de accu miste wat erin ging terwijl de accu zelf niet bereikbaar was.

### 0.6.8 — Pieken afvlakken: minder laden als het huis veel vraagt

_23 december 2026_

**Nieuw**

- Pieken afvlakken (standaard uit): je stelt een grens in voor het vermogen uit het net, bijvoorbeeld 3000 W. Komen het huis en het laden samen daarboven, dan laadt de accu meteen minder, en hooguit elke 10 minuten weer meer. Het plan houdt er vooraf rekening mee en kiest zo nodig meer kwartieren om te laden.
- In Nederland verlaagt dit je rekening nu niet. In Vlaanderen betaal je voor je hoogste kwartier, dus daar kan het schelen. Het beschermt je zekering niet; de groep in de meterkast gaat altijd voor.
- Bijspringen bij een piek terwijl de accu wacht, telt de app alleen op papier. Zo zie je wat het zou hebben gedaan.
- Tab Systeem toont de laatste 20 keer, de cijfers per dag en het hoogste kwartier per maand. Het cijfer zonder deze functie is een schatting.
- Vijf flowkaarten: aan- en uitzetten, de grens instellen, een voorwaarde, en een trigger als het huis boven de grens komt.
- Twee nieuwe waarschuwingen: de accu staat onder 8 % en heeft al een uur niet geladen, of hij is al meer dan een dag leeg en het plan laadt niet binnen 12 uur.
- Tab Systeem vraagt nu "Werkt de app?" en geeft de accu een eigen regel. Ook tab Overzicht waarschuwt als de accu niet bereikbaar is, oude gegevens geeft, of onder 8 % staat en niet laadt.

**Hersteld**

- Een bijna lege accu die langzaam begint te laden, krijgt daar nu een uur voor; pas daarna stopt Live.
- Was de accu onbereikbaar terwijl Live hem liet laden of wachten, dan gaat Live verder zodra hij terug is, in plaats van terug te vallen naar Schaduw.
- Onder de 8 % zegt de app niet meer dat de accu uit het net laadt terwijl hij zonnestroom opslaat.
- Stopte de app zelf het laden bij dreigende overbelasting, vlak voor een nieuw kwartier, dan wijst hij daarna niet meer naar iemand anders en laadt hij in het nieuwe kwartier gewoon weer.

### 0.6.7 — Smart Socket rechtstreeks, opdrachten nagelezen, en zon opslaan tijdens wachten (proef)

_23 december 2026_

**Nieuw**

- Zon opslaan tijdens wachten (standaard uit, om te testen): laat het plan de accu wachten en gaat er zonnestroom naar het net, dan laat de app de accu die opslaan en daarna weer wachten. Nog niet gemeten is of de accu dat echt doet; tab Systeem toont per keer het resultaat. Met twee flowkaarten om het aan en uit te zetten.
- De Smart Socket kan rechtstreeks via je thuisnetwerk worden gelezen (apparaatinstelling 'Verbinding'), met spanning, stroom en een kWh-meter. De stekker moet dan in de app van de fabrikant op 'http' staan. Lezen via de accu blijft de standaard.
- De stekker schakelen vanuit Homey kan op die rechtstreekse verbinding, en staat uit tot je het aanvinkt. Het plan schakelt hem nooit.
- De app leest nu op naam na wat een opdracht in de accu heeft achtergelaten, en toont op tab Systeem wat er gevraagd is en wat er staat. Is dat na vier minuten nog anders, dan krijg je één melding.
- Bij het toevoegen van een accu, bij de modelkeuze en bij het aanzetten van Live zegt de app of dat model getest is. Voor een niet-geteste of niet-ondersteunde accu vink je eerst aan dat je het risico accepteert.
- Het breed venster opent ook vanuit de lokale web-app van Homey.
- Een melding als de accu nieuwe firmware heeft, en Master of Slave achter een accu bij het toevoegen.

**Beter**

- Gegevens die de accu zelf oud noemt, tellen niet meer als vers, ook niet vlak nadat hij onbereikbaar was.
- In Live wacht de app na elke opdracht een halve seconde in plaats van 4 tot 7 seconden bij een accu die niet op registernummer antwoordt.
- Een nieuwe accu wordt elke 10 seconden uitgelezen, zoals de fabrikant adviseert. Bestaande apparaten houden hun instelling.
- Staat Homey op Engels, dan zijn het plan, de redenen en alle meldingen nu helemaal Engels.
- De opgeslagen laadgrens van een Sunpura-accu (register 3039) volgt alleen het laadvermogen; andere merken blijven zoals ze waren.
- Zonnestroom die de accu alleen doorgeeft, staat er nu ook zo, in plaats van als leveren.
- Formulieren worden opnieuw gelezen als je hun tabblad opent, zodat Opslaan nooit terugzet wat je op een ander scherm veranderde.

**Hersteld**

- Een Smart Socket op 'http' die via de accu wordt gelezen, toonde zijn laatste waarde als actueel. Het apparaat zegt nu wat je moet kiezen.
- Na een uitval waarin de accu alleen oude antwoorden gaf, kon Live een lopende lading niet stoppen.
- De tijd 'leeg om' kon na laden boven 80 % tot een uur te vroeg zijn. De app zegt dan nu 'niet eerder leeg dan'.
- De kaart 'Oudere meldingen' zegt hoeveel het er zijn.

### 0.6.6 — Breed venster: altijd de nieuwste instellingen

_22 december 2026_

**Nieuw**

- Tab Systeem toont na 'Diagnostics naar log schrijven' de schakelaars van de accu zelf: Sunpura AI, meter volgen, niet terugleveren, en de firmware.
- Elke druk, en elke keer dat de nieuwe flowkaart loopt, bewaart een meetmoment (de laatste 30): wat de accu had ingesteld, zijn vermogens en de laatste opdracht van de app, als tekst zonder serienummers of adressen die je naar de fabrikant kunt sturen.
- Flowkaart 'Lees wat de accu heeft ingesteld': geeft dezelfde tekst als tag. De kaart leest alleen.

**Hersteld**

- Het breed venster kon na een wijziging oude instellingen tonen. Opslaan kon daar eerdere wijzigingen terugzetten of andere instellingen wissen. Het leest nu altijd de nieuwste instellingen uit de app.
- Kon een instelling niet worden gelezen, dan toonde de pagina een leeg formulier en bewaarde Opslaan dat. Het weekschema, de dakvlakken, de vinkjes en bewaartijd van tab Opnemen, de perioden en het tarief blijven nu staan zoals ze waren, met een knop om het opnieuw te proberen.
- Het weekschema wordt opnieuw gelezen als je het tabblad opent, zodat Opslaan een strategie die een flow of je telefoon intussen koos niet meer terugzet.

### 0.6.5 — Onderhoud en een duidelijk overzicht

_22 december 2026_

**Nieuw**

- Dit overzicht van wijzigingen, vanaf de eerste versie, in het Nederlands en Engels.

**Beter**

- Het gereedschap waarmee de app gebouwd wordt is weer bijgewerkt; niets daarvan zit in de app op je Homey.
- Elke versie wordt nu ook getest op de Node-versie die Homey gebruikt, en als op een computer die Engels staat ingesteld.

**Hersteld**

- Een test mislukte op computers die Engels staan ingesteld, waardoor de installatie vanuit de broncode stopte.

### 0.6.4 — Apparaat vervangen, metingen blijven bewaard

_22 december 2026_

**Nieuw**

- Tab Apparaten: "Vervangen door…" voor een slimme stekker of een meter; de metingen, instellingen en taken gaan mee naar de nieuwe.
- De app kijkt eerst of het nieuwe apparaat past; zo niet, dan zegt hij in gewone woorden waarom.
- Lijkt een nieuwe stekker een apparaat te meten dat je bij Pieken zonder stekker een naam gaf, dan vraagt de app of het hetzelfde is.
- Op een computer kun je de instellingen vanuit my.homey.app openen in een breed venster, met meer ruimte voor grafieken en formulieren.
- Dat venster gebruikt de inlog van de pagina in Homey en heeft zelf geen toegang, dus laat het tabblad van Homey openstaan.

### 0.6.3 — Kies wanneer je week begint

_uitgekomen samen met 0.6.4_

**Nieuw**

- Kies of een week op maandag of op zondag begint; dat telt in de hele app hetzelfde.

**Beter**

- De app gebruikt minder geheugen, en tab Systeem toont het geheugen zoals Homey het zelf meet.
- De schatting "leeg rond" is voorzichtiger.
- Tab Rapport begint met de laatste periode die genoeg metingen heeft.
- Tab Rapport legt uit hoe je een pushmelding krijgt als een rapport klaar is.
- In de Homey-app op de telefoon lees je het rapport in de app; bewaren kan op een computer.

**Hersteld**

- Knoppen worden geen grijze blokken meer.
- Stand-by van een lege accu lijkt niet meer op laden.

### 0.6.2 — Nieuw tabblad Rapport: week, maand of jaar

_22 december 2026_

**Nieuw**

- Nieuw tabblad Rapport: een week, maand of jaar in cijfers, grafieken en gewone zinnen.
- Open het rapport groot in een browsertab om het af te drukken of als PDF te bewaren.
- Nieuwe flowkaart "Een rapport is klaar"; je zet hem aan op tab Rapport.
- Nieuw in beeld: het verwachte verbruik op het Overzicht, een weekrooster van het schema en een lijn van het geheugengebruik van de app.
- Je krijgt een melding als een stekker niet meer meet, en als er een nieuwe stekker is.

**Beter**

- De app zegt het als de accu leeg is (minimum bereikt) en schat beter wanneer dat zover is.
- Nieuwe gebruikers zien wat er nog mist, waarom, en wanneer het eerste plan komt.
- De app leest het schema van de accu minder vaak als dat niet nodig is.
- Uitgeklapte delen klappen weer in als je van tab wisselt.

### 0.6.0 — Duidelijkere teksten en een nieuwe licentie

_20 december 2026_

**Beter**

- Tijdsduur staat in uren en minuten, en bij de plek van de prijs staat hoeveel kwartieren van vandaag goedkoper zijn.
- De pagina spreekt nu van de fabrikant en de app van de fabrikant.
- Vragen, zoals bij Live aanzetten, stelt de pagina nu zelf.
- De kaart Nu zegt het als de accu alleen zijn zonnestroom doorgeeft.
- Het app-icoon vult nu zijn tegel.
- Licentie: PolyForm Noncommercial 1.0.0 voor het werk van SYSCheck; de delen uit AECC Battery blijven MIT.

**Hersteld**

- Het startadvies, de redenen van het plan en de meldingen van Live en de groepsbewaking zijn er nu ook in het Engels.
- De Engelse pagina gebruikt de Engelse schrijfwijze van getallen.

<a id="series-05"></a>

## 0.5

Meer apparaten en strategieën: een eigen P1-meter en slimme stekkers, handelen met het net, meerdere accu’s, en de naam Home Battery Manager.

### 0.5.9 — Melding als de accu onbereikbaar is

_20 december 2026_

**Nieuw**

- Stuurt de app (Live) en is de accu niet bereikbaar, dan zeggen de pagina en de widgets dat, en sinds wanneer.
- Je krijgt één melding na 15 minuten, en één als de accu terug is.

**Beter**

- De app heeft een nieuw icoon (een huis met HBM) en een app-afbeelding bij daglicht.

### 0.5.8 — Startadvies per apparaat, duidelijker opslaan

_20 december 2026_

**Nieuw**

- Je kunt het startadvies direct bij een apparaat op tab Apparaten uitzetten.
- Tik op de prijsliniaal of het verbruiksprofiel om een waarde te lezen.

**Beter**

- Tab Systeem toont de stuurinstellingen van de accu zoals de app ze zelf elk uur leest.
- Opslaan is nu een gevulde knop, en de opslaanbalk blijft onder in beeld.

**Hersteld**

- De flowkaart "Een goed moment voor een apparaat begint" gaat niet meer af voor verborgen apparaten of apparaten zonder advies.
- Rapporten en meldingen zijn in het Engels als Homey niet op Nederlands staat.

### 0.5.7 — Nieuwe naam: Home Battery Manager

_19 december 2026_

**Nieuw**

- Je kunt apparaten verbergen die je niet gebruikt.
- Je kiest per grootverbruiker of je startadvies krijgt.
- Je kunt op tab Instellingen je accumodel kiezen.
- Tik op een grafiek om de waarde op dat punt te lezen.

**Beter**

- De app heet nu in elke taal Home Battery Manager (HBM), met een nieuw icoon en bijpassende kleuren.
- Het narekenen van voorbije dagen gebruikt minder geheugen.

### 0.5.6 — Duidelijker voor nieuwe en ervaren gebruikers

_19 december 2026_

**Nieuw**

- Er is een nieuwe kaart Begin hier voor nieuwe gebruikers.
- De app stelt een vraag voordat hij instellingen verandert die naar de accu gaan.
- Nieuwe optie Niet thuis, voor als je weg bent.
- De app rekent instellingen na op voorbije dagen.
- De app kan plannen voor meer dan één accu; sturen blijft bij één.
- De app heeft een eigen icoon en eigen plaatjes.

**Beter**

- Het Overzicht zegt eerst wat de accu echt doet.
- De tabbladen zijn korter, met de details achter uitklappers.
- Het verbruiksprofiel is rustiger, en de app gebruikt minder geheugen.

### 0.5.5 — Kou, celbescherming en waarschuwingen over schema's

_19 december 2026_

**Nieuw**

- De app waarschuwt als de ondergrens van de accu onder 10 % staat.
- Staat Live aan, dan waarschuwt de app als Sunpura ook een schema stuurt; de accu volgt het laatst ontvangen plan.
- In Schaduw toont tab Sturing welk schema de accu volgt.
- Tab Accu toont het rendement van de maker naast het gemeten rendement, en wanneer de accu voor het laatst vol was.

**Beter**

- Bij kou rekent het plan met Sunpura's gegevens over de accucellen in plaats van met eigen metingen van de app; tab Instellingen legt dit uit.
- De rest in de balans per dag van de accu heet nu verlies en meetverschil.
- De prijsliniaal heeft een kleinere schaal en rekent met het gemeten rendement en de gemeten stand-by waar die bekend zijn.

**Hersteld**

- Onder 8 % laadt de accu uit het net om zijn cellen te beschermen; de app noemt dat geen fout of andere app die stuurt meer.
- Overzicht: bij een lege accu staat nu dat hij stilstaat, en de balken van Vandaag tot nu tellen op tot de tegels.

### 0.5.4 — Grafieken die kosten en redenen tonen

_18 december 2026_

**Nieuw**

- Tab Prijzen en kosten: een kostenbrug laat stap voor stap zien waar het verschil tussen met en zonder accu vandaan komt.
- Een prijsliniaal laat zien of het prijsverschil van vandaag en morgen groot genoeg is om laden te laten lonen.
- Tab Plan: aantekeningen in de grafiek tonen wanneer de app laadt en voor welke dure uren, en een kaart gaat over gisteren.
- Overzicht: balken laten zien waar de stroom van het huis vandaan komt, nu en vandaag.
- Tab Accu toont per dag waar de stroom bleef; tab Apparaten toont de stand-by van de accu per jaar in Sluipverbruik.

**Beter**

- Tab Prijzen en kosten: een korte conclusie en een rij stippen per dag; de oude brede tabel staat nu in een uitklapper.
- Prijsstaven hebben de kleur van hoe goedkoop of duur elk kwartier binnen zijn dag is.
- Overzicht: de kaart Nu toont wat de accu doet naast wat de app zou doen, en waarom.
- De widgets tonen deze veranderingen ook, waar het past.

### 0.5.3 — Duidelijkere teksten, opdrachten zorgvuldiger bevestigd

_18 december 2026_

**Beter**

- Op de Nederlandse pagina hebben de standen in het accuschema nu de namen uit de Nederlandse Sunpura-app: Piek, Dal en Slimme koppeling.
- Per stand zie je alleen de grens die ertoe doet, met een korte regel over wat de stand doet.
- Zolang de app niet stuurt (Schaduw, Uit, of Live dat wacht), zegt de kaart Nu dat het om het plan van de app gaat.
- De statusregel en de widget Thuisaccu zeggen dit nu ook.

**Hersteld**

- Een antwoord van de accu op een andere vraag telt niet meer als bevestiging van een opdracht.
- De app stuurt de opdracht dan opnieuw; komen de antwoorden op tijd, dan verandert er niets.

### 0.5.2 — Euromunt als prijssymbool, schema van de accu

_18 december 2026_

**Nieuw**

- De app leest elk uur het eigen schema van de accu (alleen lezen) en bewaart elke verandering.
- Tab Systeem toont deze veranderingen in gewone woorden, met tot wanneer elk schema geldt.

**Beter**

- Het prijssymbool is nu een euromunt, van donkergroen (heel goedkoop) via grijs (gemiddeld) naar rood (heel duur).
- Vindt het koppelen geen Smart Socket, dan zegt de melding wat je doet: hem in de Sunpura-app opnieuw aan de accu koppelen, op tcp.

### 0.5.1 — P1 meter en Smart Socket verbeterd

_18 december 2026_

**Nieuw**

- De P1 meter toont ook stroom en belasting per fase, het tarief nu, en wat er vandaag in en uit ging.
- Tab Prijzen en kosten toont een prijssymbool per dag, met alle dagen vergeleken met dezelfde afgelopen 4 weken.

**Beter**

- De twee nieuwe apparaten heten nu P1 meter en Smart Socket, met een foto van het apparaat.
- De P1 meter leest elke 10 s, of elke seconde bij een DSMR 5-meter; je kunt het interval instellen.
- De Smart Socket staat in de apparatenlijsten en meldt het als de accu steeds dezelfde oude waarde doorgeeft.
- De tijdlijn geeft de reden als de app een verkoop stopt; in zeldzame gevallen eindigt een verkoop iets onder de reserve.
- Het rendement per dag telt nu de verandering van de laadstand mee.

**Hersteld**

- Na een herstart of een overbelast Open-Meteo bewaart de app de laatste zon- en weersverwachting en probeert hij het sneller opnieuw.
- Een gestopte verkoop aan het net blijft gestopt, ook als de laadstand heen en weer springt.

### 0.5.0 — Nieuw uiterlijk en handelen met het net

_17 december 2026_

**Nieuw**

- Nieuwe apparaten: een P1-meter die zijn waarden op een eigen webpagina toont, en een slimme stekker die aan je accu gekoppeld is (alleen lezen).
- Tab Bronnen: de netmeting kan een reserve hebben, die het overneemt als de eerste meter uitvalt; de app meldt dat elke keer.
- Nieuwe strategie Handelen met het net: de app mag in dure kwartieren stroom uit de accu verkopen.
- Je stelt het verkoopvermogen in (standaard 800 W, daarboven een waarschuwing bij een gedeelde groep); verkopen stopt net boven de reserve.
- Tab Systeem toont de eigen stuurinstellingen van de accu en exporteert de laatste diagnose als bestand, met serienummers verborgen.

**Beter**

- De tabs Plan en Overzicht zien er nieuw uit: één zin, één grafiek tot het eind van de bekende prijzen, het waarom achter een tik.
- Dezelfde symbolen voor weer, zon, prijs en accu staan op vijf tabs en in vijf widgets; tab Uitleg en hulp legt ze uit.
- Stekkers en lampen staan per kamer, en een nieuwe uitlegkaart gaat over lampen, stekkers en Homey Energie.
- De grafiek Plan per kwartier toont de zon, en een nieuwe accu krijgt niet meer zijn serienummer als naam.

<a id="series-04"></a>

## 0.4

De app kan de accu sturen (Live), laat zien wat het kost en oplevert, bewaakt de groep in de meterkast en kreeg widgets.

### 0.4.29 — Feestdagen, jaaroverzicht en lampen

_16 december 2026_

**Nieuw**

- Op 1 januari krijg je een jaaroverzicht, als melding en als kaart.
- Tab Apparaten toont het verbruik per apparaat ook voor vandaag.
- Lampen zonder meter kunnen ook meetellen, met het aantal watt dat je invult (of overneemt uit Homey) en de helderheid.
- Tab Apparaten toont pieken die geen enkele stekker ziet, zoals een waterkoker, en je kunt ze een naam geven.

**Beter**

- Nederlandse feestdagen tellen als weekenddag in het verwachte verbruik van het huis.
- De afname van het net en de teruglevering van vandaag komen rechtstreeks van de tellers van de slimme meter.
- De rekenhulp kent de energiebelasting van 2027.
- De zware berekeningen 's nachts werken in kleinere stukken, en tab Systeem legt het hoogste geheugengebruik uit.
- Bij „Wie stuurde de accu?” zegt een periode zonder dagen waarom; kleinere teksten en de widgets zijn duidelijker.

### 0.4.28 — Het plan in gewone woorden

_15 december 2026_

**Nieuw**

- Het plan zegt in gewone woorden wat het huis vraagt en wat de accu daarvan levert, ook met een draaiende wasmachine of vaatwasser.
- Het zegt ook voor welke dure uren de lading bewaard blijft, en waarom laden niet loont als dat zo is.
- Kosten, strategieën en verbruik zeggen welke dagen niet meetellen, en waarom.
- Tab Apparaten toont het drukste kwartier, heeft staven in verhouding, en zegt eerlijk wanneer wachten bijna niets scheelt.

**Beter**

- Teruglevering komt nu uit de teller van de slimme meter.
- Meet een voorste stekker niets, of minder dan wat erachter zit, dan telt alles mee en vraagt de app of de instelling klopt.
- Veel teksten zijn duidelijker, kleuren kloppen ook in het donkere thema, en de gebeurtenissen op tab Systeem hebben geen geheugenregels meer.

**Hersteld**

- In de groep van de accu telt een stekker achter een andere stekker niet meer dubbel, zodat de app het laden niet onnodig verlaagt.
- De melding zegt alleen nog dat het plan is bijgesteld als het echt anders is.

### 0.4.27 — Rustiger plan, leveranciers en nieuwe strategie

_15 december 2026_

**Nieuw**

- De rekenhulp kent de teruglevering vanaf 2027 van 16 dynamische leveranciers, zoals Zonneplan, Tibber en ANWB; de app rekent met jouw keuze.
- Er is een nieuwe strategie, „Goedkoop laden, verder nul op de meter”; de strategieën hebben nieuwe namen en een kaart vergelijkt hun kosten.
- Tab Overzicht toont de kosten over gisteren, 7 of 14 dagen, en waar het verschil vergeleken met geen accu vandaan komt.
- Ook nieuw: rendement van de accu gemeten van vol tot vol, een grafiek van het verbruik over de dag, en widgets in het Engels.

**Beter**

- Het plan begint bij wat de accu doet en wisselt daardoor ongeveer drie keer per dag in plaats van negen (drempel € 0,01).
- Het plan weet wanneer een koude accu is opgewarmd, en corrigeert de zonverwachting per stand van de zon als dat beter is.
- Het plan rekent een beurt mee die klaarstaat, het advies kijkt naar de groep in de meterkast, en de app kan de stekkers daarop vinden.

**Hersteld**

- Een opdracht die de accu niet bevestigt, wordt opnieuw gestuurd; na een herstart gaat de accu terug naar wat hij deed voordat de groepsbewaking ingreep.
- 0 % van de zonverwachting meetellen telt nu echt geen zon mee, en de waarschuwing over de formule verschijnt niet meer bij getallen van volgend jaar.

### 0.4.26 — Teruglevering Zonneplan en belasting voor 2027

_13 december 2026_

**Beter**

- Uitleg en hulp en de rekenhulp geven de teruglevering van Zonneplan vanaf 2027 zoals Zonneplan die noemt: marktprijs plus de Zonnebonus.
- De Zonnebonus is de inkoopvergoeding van € 0,0165 zonder btw, plus 10 % over marktprijs en vergoeding samen.
- De bonus geldt alleen overdag, tot 7 500 kWh per jaar.
- De formule hiervoor is {{ ([[price]] + 0.0165) * 1.1 }}.
- De energiebelasting voor 2027 is het bedrag dat Zonneplan bevestigt.
- De teksten gebruiken de eigen namen in Homey Energie: Tarief en belasting, Gebaseerd op, Verschil, Formule.

### 0.4.25 — Plan kijkt vooruit op de accugroep

_13 december 2026_

**Nieuw**

- Het plan kijkt vooruit op de groep van de accu in de meterkast zolang daar een wasmachine of vaatwasser op draait.
- In die kwartieren laadt het hooguit wat er onder de stop overblijft: de grens min de beurt min 200 W.
- De rest van het laden schuift naar andere kwartieren, en tab Plan zegt dat.

**Beter**

- De keuzeknoppen (Uit, Schaduw, Live, zelfconsumptie) hebben hun eigen kleur en gewone letters, leesbaar in het donkere thema.

### 0.4.24 — Tarief verplaatst, plan rekent draaiende machines mee

_13 december 2026_

**Nieuw**

- Het plan houdt rekening met een draaiende wasmachine of vaatwasser: wat de geleerde beurt nog gebruikt, per kwartier.
- Je ziet dit op tab Plan.

**Beter**

- Het tarief (einde saldering en de vaste terugleverprijs daarna) is verplaatst van tab Instellingen naar tab Prijzen en kosten.
- Het is een kaart met een eigen Opslaan, bij de prijzen en de kaart „Einde saldering”; tab Instellingen verwijst ernaar.
- Tekst bij vinkjes en velden heeft nu de gewone tekstkleur en gewone letters.
- Eerst waren het kleine grijze hoofdletters, slecht leesbaar in het donkere thema.

### 0.4.23 — Plaatjes van widgets en duidelijke vinkjes

_13 december 2026_

**Beter**

- De voorbeelden van de widgets in Uitleg en hulp zijn nu kleine plaatjes (licht of donker), twee naast elkaar.
- Tik op een plaatje om een grotere versie te zien en wat de widget toont.
- Vinkjes zijn in beide thema's duidelijk: leeg met een lichte rand, aangevinkt groen met een dik vinkje.

**Hersteld**

- De levende voorbeelden van 0.4.22 bleven leeg in de Homey-app op de telefoon; de plaatjes vervangen ze.
- In het donkere thema lijkt een aangevinkt vakje niet meer op een leeg vakje.

### 0.4.22 — Klaar voor het einde van de saldering

_13 december 2026_

**Nieuw**

- Uitleg en hulp toont de negen widgets als levend voorbeeld met voorbeeldgetallen, bij de kaart „Widgets op het dashboard”.
- De app bewaart nu ook de marktprijs per kwartier.
- Op de einddatum van de saldering krijg je één keer een herinnering als Homey Energie nog saldeert.

**Beter**

- Vanaf 1 januari 2027 berekent de app voorbije dagen met de terugleverformule van Homey Energie op de bewaarde marktprijs.
- Zolang de formule nog de inkoopprijs gebruikt, rekent de app met de vaste terugleverprijs.
- De app rekent een dag opnieuw uit als de formule verandert.
- De kaart „Einde saldering” rekent met de formule en zegt dat.

### 0.4.21 — Waarde van teruglevering na de saldering

_13 december 2026_

**Beter**

- Na het einde van de saldering (1 januari 2027) berekent het plan de teruglevering per kwartier met de terugleverformule van Homey Energie.
- Die formule werkt op de marktprijs; bij Zonneplan is dat bijvoorbeeld marktprijs + € 0,02 en 10 %.
- Zolang die formule nog met de inkoopprijs rekent (saldering), gebruikt het plan de vaste terugleverprijs van tab Instellingen.
- Tab Prijzen en kosten zegt welke van de twee het plan gebruikt.
- De melding na een update is één korte regel.
- De teksten over de groep spreken nu van de stop die uitschakelt.

### 0.4.20 — Kosten per week, maand en jaar

_13 december 2026_

**Nieuw**

- Wat een kWh kostte zie je nu ook per week, maand en jaar: echte totalen van de uitgerekende dagen, geen schatting.

**Beter**

- De kostprijs van de accustroom is rood als die stroom meer kostte dan hij waard was.
- De kaart „Groep van de accu” werkt elke 30 seconden bij zolang het tabblad open is.
- Die kaart zegt duidelijk wanneer de accu stroom in de groep levert, en dat er niets te doen is.
- De kaarten in Uitleg en hulp staan in de volgorde van de inhoud, onder kopjes per groep.
- Met een noodstroomreserve van 0 % neemt de vergelijking de eigen ondergrens van de accu als bodem.

### 0.4.19 — Vergelijking werkt met elke sturing

_13 december 2026_

**Nieuw**

- Tab Prijzen en kosten heeft „Wie stuurde de accu?”, waar je perioden een naam geeft, bijvoorbeeld Sunpura AI sinds 13-12 14:05.
- Per periode zie je de app tegen die werkelijke sturing.
- Je ziet ook de criteria: genoeg dagen, de app niet duurder, geen veel duurdere dag, en het model klopt met de meter.

**Beter**

- De vergelijking werkt nu altijd, wie de accu ook stuurde: de eigen AI, een andere app, flows of jijzelf met de hand.
- Wat de accu echt deed per kwartier komt nu uit de meting: laden uit het net, zelfconsumptie, vasthouden of ontladen.
- Alle dagen worden opnieuw uitgerekend.
- De teksten over de EMS-scripts zijn weg, en ook de tweede berekening op papier, die alleen het wisselen mat.

### 0.4.18 — Startadvies in woorden en een rekenhulp

_13 december 2026_

**Nieuw**

- Tab Prijzen en kosten heeft een rekenhulp voor de stroomprijs, met energiebelasting, opslag van de leverancier en btw.
- Die geeft de formule voor Homey Energie en de getallen voor Power by the Hour, en kijkt de formule na die de app nu leest.
- Uitleg en hulp heeft een kaart over hoe je elk jaar de prijzen instelt, en een inhoudsopgave.

**Beter**

- Het startadvies voor grootverbruikers staat in woorden, zoals „vannacht 03:30” of „morgenmiddag 13:15”.
- Bij „nu is een goed moment” staat tot wanneer dat geldt, of dat de prijzen van morgen nog komen.
- Draait een apparaat al, dan staat dat bij het advies.
- De knoppen Weghalen (tab Bronnen) en Stuur (tab Meldingen) en de keuzelijsten hebben de stijl van de andere knoppen.

### 0.4.17 — Bewaking van de groep van de accu

_13 december 2026_

**Nieuw**

- Zit de accu met andere apparaten op een groep in de meterkast, dan telt de app die groep elke minuut op (tab Sturing en schema).
- Het laden duwt de groep nooit over de automaat (16 A ≈ 3 680 W): de accu neemt wat er over is, de apparaten draaien door.
- Bij Live werkt dit altijd; in Schaduw of onder Sunpura AI alleen als optie, anders krijg je een melding.
- De app meldt het ook als die groep lijkt te zijn uitgevallen.
- Er is een nieuwe meldingssoort, „Groep van de accu”, en een nieuwe flowkaart, „De groep van de accu is overbelast”.
- Uitleg en hulp legt groepen in de meterkast uit, en hoe je een apparaat automatisch laat starten.
- Het advies op tab Apparaten noemt het uitstel dat je instelt voor de uitgestelde start van de machine.

**Beter**

- De widget „Energiestromen” toont bij vandaag ook de stekkers; in „Energie nu” lopen de lijntjes sneller bij meer vermogen.
- Schaduw is duidelijker omschreven: het plant en vergelijkt, terwijl een andere app, de accu of de AI stuurt.

### 0.4.16 — Melding als een machine klaar is

_12 december 2026_

**Nieuw**

- De app meldt het als de wasmachine, vaatwasser of droger (een apparaat dat kan wachten) klaar is.
- Dit is een nieuwe meldingssoort, „Beurt klaar”, die standaard op de tijdlijn komt.
- Een nieuwe flowkaart start je flow: „Een beurt van [apparaat] is klaar”, met de energie en de duur.
- De app kijkt elke minuut naar de stekker; een korte pauze telt niet als klaar.
- Uitleg en hulp laat nu in beeld zien hoe je het plan leest.
- Uitleg en hulp heeft ook een kaart over energiestromen, zelfvoorzienend en eigen zon gebruikt.

### 0.4.15 — Vandaag tot nu, en na de saldering

_12 december 2026_

**Nieuw**

- Tab Overzicht toont vandaag tot nu: zon, net, huis en accu in kWh.
- Je ziet er ook „zelfvoorzienend” (het deel van het huis uit eigen zon en accu) en „eigen zon gebruikt”.
- Tab Prijzen en kosten toont uit je eigen metingen wat het einde van de saldering betekent: extra kosten per maand, en wat de accu dan waard is.
- De widget „Energiestromen” kan vandaag in kWh tonen, en „Energie nu” toont de twee percentages van vandaag.
- Tik bij sluipverbruik op een nacht om te zien wat er toen aanstond.
- Uitleg en hulp heeft een kaart over sluipverbruik en verbruik per apparaat.

**Hersteld**

- Voor ontwikkelaars: een trage test maakt de controle op GitHub niet meer af en toe rood.

### 0.4.14 — Sluipverbruik en verbruik per apparaat

_12 december 2026_

**Nieuw**

- Tab Apparaten toont sluipverbruik: wat het huis altijd gebruikt, uit de 4 stilste kwartieren tussen 00:00 en 06:00.
- Je ziet het per jaar in kWh en euro, met een staaf per nacht en wat er dan per stekker aanstaat.
- Verbruik per apparaat gaat over gisteren of de laatste 7 dagen, in kWh en in euro met de prijs van elk kwartier.
- Je ziet ook het deel van het huis per apparaat, de rest van het huis en het vermogen nu.
- Er is een nieuwe widget: „Sluipverbruik”.

**Hersteld**

- In het donkere thema hebben Gemeten en App niet meer hetzelfde groen.

### 0.4.13 — Nieuwe vormgeving en een donker thema

_12 december 2026_

**Nieuw**

- De instelpagina heeft een donker thema als je telefoon op donker staat, met eigen kleuren en grafieken.

**Beter**

- De standen Uit, Schaduw en Live zijn gekleurde knoppen die zeggen wat elke stand doet.
- De keuze voor zelfconsumptie en de dagen van een schemablok zijn ook knoppen.
- Knoppen zijn afgerond, en Opslaan is gevuld met kleur.
- Elk tabblad heeft kopjes, zoals tab Uitleg en hulp.

### 0.4.12 — Minder geheugen voor de instelpagina

_12 december 2026_

**Beter**

- De app controleert de tijdzone één keer en hergebruikt de tijdzone-opmakers, ook voor de Laatste update van de accu (elke 5 seconden).

**Hersteld**

- De instelpagina openen kostte ongeveer 20 MB geheugen dat in gebruik bleef; dat is opgelost.
- Voor ontwikkelaars: elke datumomrekening bouwde een nieuwe tijdzone-opmaker, duizenden bij een pagina met 7 dagen planruns.
- Geheugen per taak telt een stijging niet meer dubbel.

### 0.4.11 — Geheugengebruik per taak gemeten

_12 december 2026_

**Nieuw**

- De app meet welke taak zijn geheugenpiek verhoogt, zoals een planrun, een widget of de instelpagina.
- Je ziet dit op tab Systeem („Geheugen per taak”) en bij de gebeurtenissen.

**Beter**

- De widget „Energiestromen” wordt hoger bij 8 stekkers, in plaats van heel dunne lijntjes te tekenen.

**Hersteld**

- De widget „Thuisaccu nu” toont de stekker van de accu (het eigen verbruik, ongeveer 36 W) in plaats van 0 W.

### 0.4.10 — Widgets tonen stromen en stekkers goed

_12 december 2026_

**Nieuw**

- De widget „Energiestromen” heeft een instelling om 3, 5 of 8 stekkers te tonen.

**Beter**

- In Uitleg en hulp staat het weekschema nu direct na de modi.

**Hersteld**

- De widget „Energie nu” werkt weer met de nieuwe stromen (eigen verbruik en stekkers).
- De widget „Energiestromen” toont de stekkers in huis; hun laatste waarde gold ten onrechte als te oud.
- De teksten in twee plaatjes in Uitleg en hulp passen nu.

### 0.4.9 — Duidelijkere energiestromen, vastgelopen zonnemeting herkend

_12 december 2026_

**Nieuw**

- Energiestromen toont het eigen verbruik van de accu (stand-by) apart van laden, en splitst het huis op in de grootste stekkers.
- Een tabblad met niet-opgeslagen wijzigingen vraagt eerst of je weg wilt gaan.
- De uitleg heeft plaatjes bij de modi, de kosten en een vastgelopen meting, en een kaart met formules.
- De tekening van het rondgangsrendement in de uitleg is beter en toont meterstanden.

**Beter**

- Een zonnemeting boven 0 W die 30 minuten niet verandert telt als vastgelopen, bij elke omvormer.
- Voor grootverbruikers leert de app ook uit de Insights-geschiedenis die hij inhaalde, niet alleen uit eigen kwartieren.
- Prijzen van een beurt zeggen "per beurt", en dagen met te weinig uit de accu zeggen dat.
- De knop om te bewaren heet overal "Opslaan" ("Save" in het Engels).
- De app ruimt elke 2 minuten zijn geheugen volledig op.

### 0.4.8 — Twee energiewidgets en minder geheugengebruik

_12 december 2026_

**Nieuw**

- Nieuwe widget Energie nu: zon, net, accu en huis als cirkels, met bewegende lijnen waar stroom loopt.
- Nieuwe widget Energiestromen: waar de stroom nu vandaan komt en heen gaat.
- Overzicht toont de zon, en de uitleg heeft voorbeeldplaatjes.

**Beter**

- Widgets worden zo hoog als wat ze tonen en tonen hun labels meteen; hun zon is het dak plus de zon op de accu.
- De app gebruikt minder geheugen: de instelpagina vraagt alleen op wat het open tabblad toont.
- Bij de rendementen staat niet meer dat ze gemeten zijn; je ziet heen-en-terug en de stand-by per dag terwijl je ze aanpast.
- Het standaard ontlaadvermogen is 800 W; een app die al liep houdt zijn waarde.
- Tab Apparaten heeft duidelijkere rollen (Grootverbruiker) en toont ook stekkers die nog niet worden opgenomen.
- De zon wordt elke nacht teruggerekend, en een lege dag- of uurexport zegt waarom.

### 0.4.7 — Widgets en advies over grootverbruikers

_12 december 2026_

**Nieuw**

- Widgets voor het dashboard, licht en donker: Thuisaccu nu, Energieplan, Stroomprijs, Wat kostte een kWh, Zon en Grootverbruikers.
- Op de nieuwe tab Apparaten leert de app uit je slimme stekkers wat een beurt van de vaatwasser, wasmachine of droger is.
- Daarna rekent hij de goedkoopste start van de komende uren uit.
- Andere stekkers helpen je stroomverbruik te verklaren, en een stekker achter een andere telt niet dubbel.
- Nieuwe flowkaarten: "Een goed moment voor … begint" en "Nu is een goed moment voor …", plus een soort melding voor dit advies.
- Elk planblok zegt waarom het laadt, vasthoudt of zelfconsumptie kiest.
- Tab Meldingen kan per soort een proefmelding sturen.

**Beter**

- De uitleg vertelt waarom het plan dit doet, over grootverbruikers en widgets, en hoe je zelf het rondgangsrendement meet.

**Hersteld**

- De kostprijs van de accustroom laat geen dag meer weg door een paar ontbrekende kwartieren.

### 0.4.6 — Kies zelf welke meldingen je krijgt

_11 december 2026_

**Nieuw**

- Op de nieuwe tab Meldingen kies je per soort melding: op de tijdlijn van Homey, via een flowkaart, of allebei.
- Met de nieuwe flowkaart "Een melding van de app" stuur je met één eigen flow een pushmelding naar je telefoon.
- Elke ochtend zegt een dagrapport wat een kWh gisteren kostte: gemeten, met de app, alleen zelfconsumptie en zonder accu.
- Het dagrapport zegt ook wat de stroom uit de accu kostte.
- Op maandag komt er een weekrapport.
- Je kunt het plan in woorden krijgen op uren die je kiest.
- De tab toont de laatste meldingen.

**Beter**

- "Gemeten" zegt niet meer dat de scripts stuurden.

### 0.4.5 — Grafieken voor prijzen, zon, kosten en accu

_11 december 2026_

**Nieuw**

- Een grafiek toont de prijs per kwartier voor vandaag en morgen, met het goedkoopste en duurste kwartier gemarkeerd.
- Een grafiek toont de zon per dag: wat een dag vooraf verwacht was tegenover wat gemeten is.
- Grafieken tonen wat een kWh kostte, de euro's per dag, en de kostprijs van de stroom uit de accu tegenover de waarde.
- Tab Accu heeft een grafiek en kaarten per dag: AC erin, AC eruit, zon op de accu en wat de accu meldt.

**Beter**

- Oudere dagen op tab Accu zijn ingeklapt.
- De gegevens die elke accu verstuurt, staan nu op tab Systeem.

### 0.4.4 — Wat kostte een kWh?

_11 december 2026_

**Nieuw**

- Overzicht toont de kosten per kWh van gisteren als staven: gemiddelde prijs, zonder accu, alleen zelfconsumptie, met de app, en gemeten.
- Tab Prijzen en kosten toont dit per dag, met de euro's per dag, die verhuisd zijn van tab Plan.
- Die tab toont ook de kostprijs van de stroom uit de accu tegenover de waarde bij gebruik.

**Beter**

- Voor een eerlijke vergelijking houden "zonder sturing" en "alleen zelfconsumptie" dezelfde noodstroomreserve vast als het plan.
- Zelfconsumptie bij Live en na een terugval is nu standaard zonder AI.
- Wat de app kan staat nu bovenaan tab Bronnen.
- Tab Plan is korter, met woorden in plaats van codes; datums en getallen staan er op z'n Nederlands.

**Hersteld**

- Een vastgelopen zonnemeting, bijvoorbeeld de hele nacht 39 W, telt na zonsondergang niet meer mee.
- Overdag telt een meting niet mee als het vermogen een uur gelijk blijft terwijl de kWh-teller stilstaat.

### 0.4.3 — Grafiek van de hele dag, nieuwe modusnamen

_10 december 2026_

**Nieuw**

- De grafiek op Overzicht toont een hele dag: vóór nu gemeten, daarna het plan, voor Vandaag en Morgen.
- De grafiek heeft labels bij de reserve en de laadstand nu.
- Het gemeten stand-byverbruik staat naast de instelling voor het eigen verbruik van de accu.
- Tab Uitleg en hulp toont de kleuren, een voorbeeldgrafiek en hoe het rendement berekend wordt.

**Beter**

- De modi heten nu Sunpura AI, Zelfconsumptie en Homey besturing.
- Op Overzicht heeft de sturing een eigen regel, en "Nu" wordt elke 10 seconden bijgewerkt.
- Bij vasthouden staat het er nu bij als de zon op de accu toch bijlaadt.

**Hersteld**

- Tabellen breken woorden niet meer af.
- De export gaat in delen, zodat de app er niet meer door herstart.

### 0.4.2 — Nieuwe vormgeving met grafiek van het plan

_10 december 2026_

**Nieuw**

- Tab Overzicht toont de situatie nu, het plan per kwartier in een grafiek, de kerngetallen en de komende blokken.
- Het deel van de zonverwachting dat meetelt en beide rendementen hebben ook een schuifregelaar.

**Beter**

- De tabbladen staan in drie groepen: Vandaag, Instellen en Meer.
- De hoofdschakelaar Uit/Schaduw/Live heeft een eigen tabblad, Sturing en schema.
- Elke actie heeft één kleur: zelfconsumptie groen, laden uit het net blauw, vasthouden grijs, reserve gestreept, ontladen paars.
- Het einde van de saldering staat er als informatie, en de kopjes zijn duidelijker.

**Hersteld**

- De sturing weet nu hoe oud de accugegevens zijn, zodat Live kan laden.

### 0.4.1 — Weekschema, uitleg en flowkaarten

_9 december 2026_

**Nieuw**

- Op het nieuwe tabblad Schema maak je een eigen weekschema, zoals in de Sunpura Plus app.
- Per dag en tijd laadt of ontlaadt een blok op een ingesteld vermogen, of volgt het een strategie.
- De strategieën zijn: het EMS maakt het plan, alleen zelfconsumptie, bewaren, niet laden uit het net, en niet ontladen.
- Buiten de blokken geldt een standaardstrategie.
- Het plan rekent om de blokken heen, in Schaduw en in Live.
- Het nieuwe tabblad Uitleg gaat over de app, Uit/Schaduw/Live, het plan, de instellingen, het schema, en flows gebruiken of alles in de app doen.
- Nieuwe flowacties zetten de sturing van de app (Uit/Schaduw/Live) en de standaardstrategie.
- Een nieuwe flowvoorwaarde controleert "de sturing van de app staat op …".
- De nieuwe flowtrigger "de app viel terug naar zelfconsumptie" geeft de reden mee, voor een pushbericht.

### 0.4.0 — De app kan de accu zelf sturen

_uitgekomen samen met 0.4.1_

**Nieuw**

- Tab Plan heeft een hoofdschakelaar: Uit, Schaduw of Live.
- Standaard staat hij op Schaduw: er verandert niets tot je Live kiest.
- In Live stuurt de app met dezelfde regels als de EMS-scripts, via de eigen opdrachten van het accu-apparaat.
- Elke minuut controleert de app op overbelasting, en een bewaking let op problemen.
- Bij een probleem gaat de accu op zelfconsumptie en de app terug naar Schaduw, met een melding op de tijdlijn.
- Live is vergrendeld zolang een ander EMS kan sturen: kies de schakelaar daarvan op tab Bronnen en zet die eerst uit.
- Je kunt kiezen voor zelfconsumptie met of zonder AI.
- Als je Live verlaat, gaat de accu terug naar zelfconsumptie.

<a id="series-03"></a>

## 0.3

Een eigen zonverwachting, instellingen voor het plan, een weekschema en duidelijker pagina’s.

### 0.3.9 — Sturen eerst op papier geprobeerd

_uitgekomen samen met 0.4.1_

**Nieuw**

- Elke 5 minuten bepaalt de app wat hij naar de accu zou schrijven als hij zelf stuurde; hij schrijft niets.
- Hij volgt de stuurregels van de EMS-scripts; een test met 1.440 berekende plannen gaf dezelfde uitkomsten.
- Bij de regels horen laden pas vanaf het begin van een kwartier, de hoofdzekering, en een veilige stand bij oude gegevens.
- Een bewaking controleert na elk besluit het plan en de accugegevens.
- Tab Plan toont wat de app nu zou schrijven en per dag hoe vaak dat gelijk was aan de scripts.
- Een tweede proef op papier begint bij wat de accu nu doet, om minder te wisselen; tab Plan toont de wissels per dag.
- Tab Instellingen heeft een schuifregelaar naast het getal voor de Ontlaadlimiet, de Oplaadlimiet en de noodstroomreserve.

**Beter**

- Bij de bruikbare capaciteit staat uitleg over 2,4 kWh per module.
- Bij de bovengrens staat geen regel "harde grens" meer.

### 0.3.8 — Accugrenzen terug op tab Instellingen

_8 december 2026_

**Beter**

- Je kunt de Ontlaadlimiet en Oplaadlimiet weer instellen op tab Instellingen, in stappen van 1%.
- Dit zijn de eigen grenzen van de accu in Homey, los van de Sunpura Plus app.
- Opslaan op tab Instellingen stuurt ze naar de accu, net als de schuifregelaar van het apparaat.

**Hersteld**

- Het open tabblad heeft weer kleur.
- Labels breken niet meer midden in een woord.

### 0.3.7 — Accurendement per week, maand en jaar

_8 december 2026_

**Nieuw**

- Tab Accu toont de balans en het rendement van de accu ook per week (zondag t/m zaterdag), maand en jaar.

**Beter**

- De onder- en bovengrens van het plan volgen de Ontlaadlimiet en Oplaadlimiet van het accu-apparaat in Homey.
- De Sunpura Plus app houdt de harde grenzen.
- De startmelding op de tijdlijn staat in gewone woorden, en zegt niet meer "Let op" als alles werkt.
- Zelfconsumptie is nu groen en laden uit het net oranje.
- De tabbladen zijn afgerond met het open tabblad gevuld, en de inhoud van elk tabblad heeft een lichte rand.

**Hersteld**

- De schuifregelaars Ontlaadlimiet en Oplaadlimiet tonen het goede percentage; ze toonden "1.000 %" en "10.000 %".

### 0.3.6 — Duidelijker plan in kleur en woorden

_8 december 2026_

**Beter**

- De blokken van het plan hebben kleur en woorden: laden uit het net groen, zelfconsumptie oranje, vasthouden grijs, noodstroomreserve blauw.
- Het plan toont de datum als dag-maand en de laadstand aan het eind van elk blok.
- De afkorting "kw" staat voluit als kwartieren, en het verbruiksprofiel staat in woorden.
- De onder- en bovengrens staan vast op de uiterste waarden van de Sunpura Plus app; deze app kan de eigen grenzen van de accu niet uitlezen.
- Een regel zegt dat de Sunpura Plus app altijd leidend is voor de grenzen, het laadvermogen en het uitgangsvermogen.
- Het plan zelf verandert niet.

### 0.3.5 — Geheugencrashes en vergelijking hersteld

_7 december 2026_

**Beter**

- Terwijl de app start, toont de pagina een duidelijke regel die dat zegt.

**Hersteld**

- De crashes door de geheugenlimiet zijn hersteld: de app leest niet langer grote delen van de database.
- De tijdstempel van de accu, die bij elke meting veranderde, was deel van de oorzaak en wordt niet meer bewaard.
- De vergelijking per kwartier met de EMS-scripts, die nooit verscheen, werkt nu.
- De kolom scripts per dag klopt nu, en voorbije dagen worden opnieuw uitgerekend.

### 0.3.4 — Scripts en app vergeleken, in euro's

_6 december 2026_

**Nieuw**

- De app rekent de kosten uit van elke dag in de laatste twee weken waarop hij in schaduw plande.
- Hij vergelijkt de EMS-scripts, het eigen plan van de app, alleen zelfconsumptie, en geen thuisaccu.
- Alle vier gebruiken hetzelfde accumodel met het echte verbruik, de echte zon en prijzen; wat in de accu overbleef telt mee.
- Ernaast zie je wat de meter echt zei.
- Tab Plan toont de dagen en het totaal; Overzicht toont gisteren.
- De app leest daarvoor alleen wat hij al had vastgelegd.

### 0.3.3 — Nieuw tabblad Instellingen voor het plan

_6 december 2026_

**Nieuw**

- Het nieuwe tabblad Instellingen bevat de getallen waarmee het plan rekent, elk met uitleg en een standaardwaarde.
- Voor de accu stel je capaciteit, grenzen, vermogens, rendement, eigen verbruik, noodstroomreserve en het laadplafond bij kou in.
- Voor het plan stel je in hoeveel van de zonverwachting meetelt, de minimale winst per kWh en de drempel om te wisselen.
- Ook stel je de voorkeur om zon op te slaan, het einde van de saldering en de terugleververgoeding daarna in.
- De standaardwaarden zijn die van de EMS-scripts, de scripts die de accu toen stuurden.
- Voorlopig veranderen de instellingen alleen het plan in schaduw; tab Plan noemt de instellingen die afwijken van de scripts.
- Elke ochtend bewaart de app de prijsverwachting van Power by the Hour voor morgen, om die later met de echte prijzen van Homey Energie te vergelijken.

**Beter**

- De vergelijking met wat de EMS-scripts deden beslaat nu 7 dagen.

### 0.3.2 — Instelpagina met tabbladen, weer en prijzen

_6 december 2026_

**Nieuw**

- De instelpagina heeft tabbladen: Overzicht, Plan, Zon/Weer, Prijzen, Accu, Bronnen, Opnemen en Systeem.
- Er is een weersverwachting van Open-Meteo: temperatuur, bewolking, soort weer en neerslag.
- Je ziet de prijzen van vandaag en morgen, met het goedkoopste en duurste kwartier en de rang van het huidige kwartier.
- Tab Bronnen toont de locatie voor zon en weer, afgerond op ongeveer 1 km.
- Je kunt daar ook zelf coördinaten of een Google Maps-link invullen.

**Beter**

- De flowkaarten van Power by the Hour zijn weg, omdat Homey die aan apps weigert; de app leest nu alleen.
- Ook weggehaald omdat het niet werkte: de zonverwachting van Power by the Hour als terugval, de bronnenproef en het weer van Homey.
- Ook de registerwacht is weg, omdat de accu er nooit op antwoordde.
- Zonder eigen zonverwachting rekent het plan zonder zon, en meldt dat.
- De terugval op de prijzen van Power by the Hour gebruikt alleen marktprijzen.

### 0.3.1 — Eigen zonverwachting per dakvlak

_6 december 2026_

**Nieuw**

- De app maakt een eigen zonverwachting, zonder andere apps of flows.
- Op tab Bronnen vul je elk dakvlak in: vermogen, helling, richting, AC of DC, en de meter die het meet.
- Elk half uur vraagt de app bij Open-Meteo de zon op elk dakvlak op, volgens vijf weermodellen.
- De app leert uit je eigen meting hoeveel elk model afwijkt en weegt de modellen naar hoe goed ze het deden.
- Eén keer per dag kijkt de app 5 weken terug en vergelijkt de verwachting van een dag vooraf met wat je panelen gaven.
- Nieuwe toestemming: de locatie van Homey, afgerond op ongeveer 1 km voordat ze naar Open-Meteo gaat, nergens getoond of gelogd.
- Tab Data toont de verwachting per dakvlak voor vandaag en morgen, de weging en het terugrekenen per dag.

**Beter**

- Het schaduwplan rekent met deze verwachting in plaats van die van Power by the Hour, zonder de vaste factor 0,9.
- Bedragen staan er met twee decimalen.

### 0.3.0 — Prijzen rechtstreeks uit Homey Energie

_6 december 2026_

**Nieuw**

- De app leest de dynamische stroomprijzen uit Homey Energie (alleen lezen), met de kostenformule die je daar invult, zoals tarief en belasting.
- De app leest de prijzen voor vandaag en, zodra ze in de middag bekend zijn, voor morgen.
- Tabblad Data toont de netto kosten van het plan naast die van alleen zelfconsumptie; de waarde van wat in de accu overblijft telt mee.

**Beter**

- Een prijsapparaat of andere app is niet meer nodig; een Power by the Hour-prijsapparaat dient alleen als terugval.
- Het plan rekent niet meer met voorspelde prijzen voordat de prijzen van morgen bekend zijn.
- De bronnenproef controleert de formule tegen het gemiddelde van Homey en vergelijkt Homey Energie per kwartier met Power by the Hour.
- De app stuurt nog steeds niets; hij plant alleen in schaduw.

<a id="series-02"></a>

## 0.2

De basis: een eigen database, het vastleggen van de waarden die je kiest, en een eerste plan in Schaduw (rekent mee, stuurt niet).

### 0.2.13 — Schaduwplanner werkt zonder flows

_6 december 2026_

**Nieuw**

- Nieuwe permissie homey:app:com.gruijter.powerhour: de app haalt prijzen nu rechtstreeks uit de app Power by the Hour (alleen lezen).
- Het tabblad Data toont hoe prijzen en zonverwachting gelezen zijn.
- Een bronnenproef op het tabblad Data laat zien welke wegen naar prijzen en verwachtingen antwoorden.
- Die test Power by the Hour, de flowkaart, de dynamische prijzen van Homey Energie en de weersverwachting van Homey.

**Beter**

- Voor de zonverwachting probeert de app eerst de flowkaart, op twee manieren (via het token en via de SDK).
- Lukt dat niet, dan gebruikt hij de verwachte waarden van het zonapparaat voor de komende 3 uur.

**Hersteld**

- De schaduwplanner heeft voor prijzen geen flowkaarten meer nodig; Homey laat een app die niet draaien ("Missing Scopes").

### 0.2.12 — Duidelijker waarom Homey iets weigert

_5 december 2026_

**Beter**

- Als Homey een verzoek weigert, toont de app nu ook de reden die Homey zelf geeft, naast de HTTP-status.
- Je ziet dit bijvoorbeeld op het tabblad Data bij "EMS in schaduw".
- Dit is nodig om uit te zoeken waarom Homey HTTP 403 geeft als de schaduwplanner Power by the Hour om de komende prijzen vraagt.

### 0.2.11 — Kortere lijst op het tabblad Opnemen

_5 december 2026_

**Beter**

- Het tabblad Opnemen toont standaard alleen nog apparaten en waarden die de app kan gebruiken.
- Dat zijn energie, thuisaccu, zon, prijs- en zonverwachting, temperatuur en weer, verwarming en gas.
- Telefoons, lampen zonder meter, media en rookmelders staan nu onder "Toon alles".
- Kostenoverzichten, verbindingskwaliteit en apparaatinstellingen staan daar ook.
- Wat je al aangevinkt hebt, blijft altijd zichtbaar.
- Het voorstel voor energie (met een ster) vinkt de meters van kostenoverzichten niet meer aan, omdat die een andere meter kopiëren.

### 0.2.10 — Meer dagen voor het verbruiksprofiel

_5 december 2026_

**Nieuw**

- Het tabblad Data toont hoeveel dagen van het profiel uit Homey Insights kwamen.

**Beter**

- Het verbruiksprofiel van EMS in schaduw gebruikt nu ook uurwaarden uit Homey Insights, van vóór de eigen opname.
- Het profiel heeft daardoor meer dagen om van te leren, voor werkdagen en voor weekenden.

### 0.2.9 — Drie accumodi en plannen in schaduw

_5 december 2026_

**Nieuw**

- De accu heeft drie modi: Zelfconsumptie (met AI), Zelfconsumptie (zonder AI) en Homey-besturing.
- "Met AI" is het AI-schema van de fabrikant, zoals voorheen.
- "Zonder AI" is de eigen regeling van de accu op de meter, met de AI uit (registerset van Sunpura).
- EMS in schaduw: elke 5 minuten maakt de app een eigen plan per kwartier, maar hij stuurt niets.
- Het plan gebruikt een verbruiksprofiel dat de app leert uit zijn eigen database.
- Het tabblad Data toont het plan, of elk kwartier overeenkomt met wat de accu kreeg, en de zonverwachting naast de echte opbrengst.
- Voor prijzen en zonverwachting draait de app twee flowkaarten van Power by the Hour (prices_json, solar_json), de enige uitzondering op alleen lezen.

**Beter**

- Een stuuropdracht geeft nu antwoord zodra de accu hem bevestigt, en de app legt vast hoe lang elke opdracht duurde.
- De startmelding komt nu alleen nog op de tijdlijn na een installatie of update, of als er bij het starten iets misging.

### 0.2.7 — Resultaten van de accu per dag

_3 december 2026_

**Nieuw**

- Het tabblad Data toont voor de laatste 7 dagen wat er aan de AC-kant in en uit de accu ging.
- Dat staat naast wat de accu zelf meldt.
- Je moet hiervoor een extra AC-meter bij die accu hebben gekozen.
- Je ziet ook de zon aan de DC-kant, het stand-by-verbruik als de accu stilstaat, en het laadniveau aan begin en eind.
- Ook zie je een ruw rendement: AC eruit ÷ (AC erin + PV-DC).

### 0.2.6 — Kies je bronnen per rol

_uitgekomen samen met 0.2.7_

**Nieuw**

- Op het nieuwe tabblad Bronnen kies je per rol welk apparaat de app gebruikt.
- Rollen voor energie: netmeting (met reserve), een optionele extra AC-meter per accu, en zonnepanelen (AC-kant, of DC op de accu).
- Andere rollen: stroomprijs, één of meer zonverwachtingen, en temperatuur bij de accu, van de omgeving en buiten.
- De app stelt een keuze voor uit je apparaten en onthoudt vanaf wanneer elke bron gebruikt wordt.
- Apparaten van Power by the Hour kopiëren een andere meter; je kunt ze kiezen voor prijs en verwachting, nooit als energiebron.
- Wat een rol vult, wordt automatisch opgenomen.
- Onder "Wat kan de app nu?" zie je wat elke rol mogelijk maakt, of wat je zonder die rol mist.

**Beter**

- De teksten in de app-store noemen het AECC-platform niet meer.
- De discovery en de diagnosemarker hebben nieuwe namen (BATTERY_DIAGNOSTICS).

### 0.2.5 — Geschiedenis van vervangen apparaten, schatting van opslag

_uitgekomen samen met 0.2.7_

**Nieuw**

- Heb je een oud apparaat samengevoegd met zijn opvolger, dan komt nu ook zijn geschiedenis uit Homey Insights mee.
- Het tabblad Opnemen schat hoeveel opslag ruwe minuutwaarden kosten bij 30, 90, 180 of 360 dagen bewaren.
- Je ziet dit voor je huidige keuze en voor alleen de energiewaarden met een ster.
- Je ziet ook wat de samenvattingen per jaar toevoegen en hoeveel ruimte er vrij is, met een waarschuwing als het krap wordt.

**Beter**

- Vermogenswaarden zonder eigen Insights-log worden nu gevuld uit energy_power, het log van Homey voor het vermogen van een apparaat.
- Waarden die eerder zonder log bleven, worden opnieuw bekeken.
- De oude aecc_*-definities zijn weg; alle apparaten van deze app gebruiken sinds 0.2.1 de nieuwe namen.

### 0.2.4 — Geschiedenis uit Homey Insights

_3 december 2026_

**Nieuw**

- De app vult aan wat Homey Insights nog heeft van elke vastgelegde waarde, van voordat de app die zelf vastlegde.
- Dit begint een paar minuten na het starten van de app, en de app leest daarbij alleen.
- Je krijgt waarden per uur voor de laatste 14 dagen, en per 6 uur voor de tijd daarvoor.
- Het gaat terug over dit jaar, en over vorig jaar als de waarden zo ver teruggaan.
- Dit zijn gemiddelden van Homey, dus ze krijgen een eigen tabel (insights) en worden nooit gemengd met de eigen metingen.
- Na een herstart gaat de app verder waar hij was; waarden die je later aanvinkt, worden bij de volgende start aangevuld.
- Het tabblad Data toont de voortgang, en de export biedt ook de nieuwe tabel aan.
- Antwoordt Homey in een vorm die de app niet herkent, dan stopt hij en toont hij het antwoord in plaats van het op te slaan.

### 0.2.3 — Apparaten samenvoegen werkt nu

_3 december 2026_

**Beter**

- De knop Samenvoegen vraagt nu om bevestiging in de pagina zelf en toont de uitslag daar en boven de lijst.

**Hersteld**

- Samenvoegen deed niets: de bevestigingsvraag verscheen wel, maar het samenvoegen werd nooit verstuurd.
- Oude namen van waarden worden nu omgezet nadat de eigen apparaten van de app zijn gestart, hooguit in de eerste 10 minuten.
- Eerder gebeurde dit helemaal aan het begin, toen Homey de waarden van die apparaten nog niet toonde.

### 0.2.2 — Eén doorlopende reeks per waarde

_3 december 2026_

**Nieuw**

- Het tabblad Opnemen toont apparaten die vastgelegde waarden hebben maar niet meer bruikbaar zijn in Homey, zoals de accu van de AECC-app.
- Kies het vervangende apparaat, en alle vastgelegde waarden gaan daar definitief naartoe.
- Zo wordt bijvoorbeeld het accuniveau of de geladen energie één doorlopende reeks.
- Een nette stop van de app komt nu in de database (app_stop), zodat je die kunt onderscheiden van een crash.

**Beter**

- Waarden die onder een oude naam zijn vastgelegd, zoals aecc_min_soc, lopen na het starten automatisch door onder de nieuwe naam.
- Op het tabblad Data kun je de laatste waarden per apparaat in- en uitklappen.
- De grootte van de database toont het write-ahead log (WAL) apart, en bytes per rij telt nu alle tabellen mee.
- De downloadlink van de export opent in een nieuw tabblad, met uitleg.

### 0.2.1 — Nieuwe namen en controle bij toevoegen

_3 december 2026_

**Nieuw**

- Voeg je een accu toe uit de lijst met gevonden apparaten, dan controleert de app eerst of die echt als accu antwoordt.

**Beter**

- De apparaten heten nu Thuisaccu en PV-ingang thuisaccu.
- Vier waarden hebben een nieuwe interne naam: battery_min_soc, battery_max_soc, battery_last_update en battery_wifi_signal.
- Bestaande apparaten worden bij het starten van de app automatisch omgezet, met hun huidige waarden.
- Gebruik je deze waarden in een flow, op het tabblad Opnemen of in een export, gebruik dan voortaan de nieuwe namen.
- De melding als de accu niet bereikbaar is, legt nu uit dat de accu maar één verbinding tegelijk toestaat.

**Hersteld**

- Een ander apparaat in je netwerk, zoals een Sunpura P1-meter, kan niet meer per ongeluk als accu worden toegevoegd.

### 0.2.0 — Eigen database en tabblad Opnemen

_1 december 2026_

**Nieuw**

- De app houdt een eigen database bij op je Homey (SQLite, met gewone bestanden als automatische reserve).
- Op het nieuwe tabblad Opnemen vink je aan welke waarden de app elke minuut vastlegt.
- Voorbeelden zijn de P1-meter, de slimme stekker van de accu, zonnepanelen en temperaturen.
- Waarden worden opgeslagen als ze veranderen en samengevat per kwartier, uur en dag.
- Ruwe minuutwaarden blijven 90 dagen bewaard (instelbaar); de samenvattingen blijven altijd bewaard.
- Nieuwe permissie homey:manager:api: de app leest je andere apparaten via Homey, maar stuurt niets naar welk apparaat dan ook.
- Het tabblad Data toont de database: opslaglaag, grootte, groei, laatste waarden en geheugen.
- Je kunt de gegevens als CSV exporteren via de app zelf, alleen voor wie ingelogd is.

**Beter**

- Wijzigingen in de stuurregisters van de accu komen nu ook in de database.

<a id="series-01"></a>

## 0.1

Het begin.

### 0.1.0 — Eerste versie, met diagnose (alleen lezen)

_29 november 2026_

**Nieuw**

- Eerste versie van Thuisaccu Manager (nl.syscheck.ems), gebaseerd op AECC Battery 1.2.4 van StekkerDeal (MIT-licentie).
- De app heeft dezelfde drivers, capabilities, flowkaarten en apparaatinstellingen als die app.
- Diagnose op het tabblad Data van de instelpagina van de app; die leest alleen en verandert niets.
- De diagnose doet een zelftest bij het starten en toont welke telemetrievelden de accu stuurt.
- De app leest regelmatig de stuurregisters van de accu en legt vast wat er verandert.
