# Changelog

What changed in Home Battery Manager, from the first version on. The newest version is at the top. Nederlands: [CHANGELOG.nl.md](CHANGELOG.nl.md).

The app started from [AECC Battery](https://github.com/StekkerDeal/aecc-battery-homey) 1.2.4 by StekkerDeal (MIT); what changed before that is described there.
Until 0.5.6 the app was called "Thuisaccu Manager". A number that is missing (such as 0.2.8 and 0.6.1) was never released by itself.

[0.7](#series-07) · [0.6](#series-06) · [0.5](#series-05) · [0.4](#series-04) · [0.3](#series-03) · [0.2](#series-02) · [0.1](#series-01)

<a id="series-07"></a>

## 0.7

Five tabs instead of fourteen: simple for who begins, extended for who wants to see everything.

### 0.7.8 — A new name, and the smart plug of the battery

_2 January 2027_

**New**

- The app is now called HBM for Sunpura, because it is made for that brand. HBM still stands for Home Battery Manager. It is the same app: your data, settings and flows stay.
- The brand is also in front of the devices of the app, in the list where you add one: Sunpura home battery, Sunpura battery PV input, Sunpura Smart Socket and Sunpura P1 meter. Devices you already have keep their own name.
- A topic on the Homey forum for questions and experiences. The page of the app in the Homey App Store leads to it, and so do Help and the README.

**Improved**

- The app itself takes about a quarter less space on your Homey: files that only helped while building no longer come along. Your own readings are stored as before.
- Replacing a plug or meter: on top of Set up, Devices and lamps there is now one button, “Choose what you replaced”. It also shows the room and the task of the old device.
- For a new plug the app asks whether it replaces another one, also in the message. Then there is no need to tap Record.
- A plug you have just recorded is under Devices and lamps at once. Move a device to another room in Homey and the list follows when you open it.

**Fixed**

- When Homey could no longer reach the smart plug of the battery, the app went on with its last reading. Live could then stop for no reason, or the app did not see that the battery did nothing. It now goes by what the battery itself says, also when it guards the circuit in the fuse box.
- A plug that was pulled out could sometimes not be replaced: the app said it was still measuring. The cause was that the app of that plug kept writing error messages (seen with HomeWizard).
- When you replace a plug that was already removed from Homey, the meter readings are kept too that it still gave after you had unticked its power, or while its power stayed the same for days.

### 0.7.7 — A report of one day, and light or dark as you like

_2 January 2027_

**New**

- A report of one day, next to week, month and year (Insight, Report). Per hour where your power came from and what it cost, per quarter of an hour the price with what the battery did, and when the biggest devices ran. At the bottom of Today is a button: Report of yesterday.
- Light, dark or automatic: you choose it under Set up, Display. Automatic follows your phone or computer, as it always did.
- Eleven more flow cards. For instance: the battery begins a new step, a device begins at an expensive moment, the app no longer steers the battery, and setting the backup reserve to a percentage. Help, at flows, has nine drawn examples to copy.
- Help explains how to report a fault with a diagnostics report of Homey.
- "Save as a file" next to Export (Help, System). One click, and your browser saves the file. From Homey a wide window opens that does it by itself. Not in the app on a phone: there you copy the text, as before.

**Improved**

- The message about yesterday mixed two averages. It now says what your power cost on average, with the battery counted in, and apart from that what the electricity price itself averaged that day. The week report does too.
- In the tone Short a message about the steering says until when, for instance “The battery is charging until 05:00: 2,400 W from the grid.”
- The app asks you to switch Sunpura AI off, and now says where: in the manufacturer’s app, in its work mode.
- At today's sun you see what came next to what was expected, for instance "0.39 of 1.48 kWh".
- Help, and the page on how the app stopped, now say what to do when the app or Homey is down for long: set the battery to self-consumption in the app of its maker.
- The calculator at Power contract no longer names the amounts of 2026.
- The pictures of the app and the devices are photos now, no drawings.
- Where you set the discharge power, the app now says: above 800 W only on a circuit of its own, with wiring that can take it. Some fifteen other texts are clearer, such as the first steps: the app watches for five days before you choose Live.

**Fixed**

- A correct price formula in Homey Energy was called different when the market price came first, as in ([[price]] + 0.1045) * 1.21. The app now compares what it works out to. Your plan and costs were right all along.
- Flow card "A good moment for a device begins": the tag about saving was always 0. It now says what you save on the dearest moment. A flow that waits for more than 0 will now run.
- In the Dutch app some times and dates followed the language of the browser, such as "9:51 PM".
- Help, Formulas: the rule for when charging from the grid pays was written down wrong. The plan always used the right one.

### 0.7.6 — Shorter messages, and advice for big consumers ahead of time

_1 January 2027_

**New**

- Advice for big consumers now comes ahead of time: in the evening for the night, in the morning for the day. For each device you read when starting is cheapest and what it saves. The message at the good moment itself is gone; the flow card stays.
- A third tone for the messages: Short. For example: "The battery is charging: 2,400 W from the grid." You choose it at "Tone of the messages". It is used for steering, the plan and the advice for big consumers.

**Improved**

- When the plan has more than 8 blocks, the plan message sums it up. In Short it always does. All times are under Today, Your battery’s day.
- Messages about steering no longer say that something goes as planned. A real reason is still given.
- The card and the explanation about the end of net metering are gone. Days from before 2027 stay calculated as they were.
- When your feed-in formula in Homey Energy still uses the import price, Power contract explains what to fill in if your contract still has net metering.
- When you have no solar panels set up, the plan message no longer gives a sun forecast.
- When power is expensive and the battery still holds its charge, Today now says why: power gets more expensive later, or charging again would cost more. The explanation below it gives the amounts.

### 0.7.5 — How to reach the maker

_27 December 2026_

**New**

- An e-mail address and a website with the app in the Homey App Store: info@syscheck.nl and syscheck.nl. Bugs and wishes can still go to GitHub.

### 0.7.4 — Clearer after restoring a backup

_27 December 2026_

**Improved**

- After a restore, Today says that only Live is left and from when it can go on, instead of "1 thing left to do".
- At "Back to how it was" it says that the readings in that copy are also in your current data. You only need it to go back.

**Fixed**

- When something in the house went off and a bit of power went to the grid for some seconds, the app showed “different” and said it did not know why.

### 0.7.3 — Adding a battery by its address, and saving a backup in one tap

_27 December 2026_

**Improved**

- You make a backup in the normal window. "Save the file" opens a tab that saves it by itself; after that you can close it.
- When a backup was made and not checked yet, the app says so, with the date, instead of "No backup yet".
- When you choose the file you just saved, the app checks it at once, without asking whether it is another file.
- The chapter in Help about where things stood before version 0.7.0 is gone.

**Fixed**

- After typing the IP address of a battery, the last screen closed and no battery was added. The brand and the powers you chose now always go along with it.

### 0.7.2 — A backup, a calmer Today, and ready for more houses

_27 December 2026_

**New**

- Backup (Set up, Backup): all measurements, prices, reports, names and settings in one file. The app checks the file for you. You make and save it in a wide window on a computer, not on a phone.
- Putting a backup back also works in an app that you just installed again. The days from the backup and the days of now come together: nothing counts twice and no day is lost. For ten minutes after that the app watches whether all goes well; Live is not possible yet in that time. The data from before stays until you throw it away, so you can go back. A backup can only be put back on the Homey where it was made.
- Before Live the app asks which circuit the battery is on and how large your main connection is, and it calculates with both. The grid meter must really have moved in the last three hours. When the app stops unexpectedly three times in 24 hours, it switches Live off, puts the battery on self-consumption and tells you.
- A new user chooses whether the battery keeps something for a power cut. The app proposes the lowest percentage with which the house runs for four hours. If you already had the app, your reserve stays as it is.
- When a plug is gone or measures nothing any more, the app asks whether a peak without a name is that appliance. After your yes, Use per device goes on under the same name.
- Your own battery on Today, with its number of modules, how full it is and the line of your reserve. Also in the widget and at Insight.
- The day of your battery in one drawing: the plan as a band at the top, how full the battery is, the price, the sun and the usage expected, with the full legend below it.
- "1 question for you" on Today: as long as the app wants to know something from you, it says so there.
- In Help, a chapter about why this app exists.

**Improved**

- Simple has about half as many words, and all charts are open there too. Every explanation is still there, behind "More explanation".
- An empty battery waits for the plan when that charges within six hours. Otherwise it gets a little charge within a day, as before, and at the latest 30 hours after it was empty.
- When the grid meter gives nothing any more, not even a new number, you get a message after 7 to 12 minutes. The battery goes on with the plan.
- The amount on Today says over how many days it was counted, and also when it was more expensive than without a battery.
- Adding a battery is in plain words: Sunpura or "Another brand (not tested)", and what to do when it is not found. With a fixed contract the app says beforehand that there will be no plan.
- After Stop the app checks whether the battery really stops. If it goes on charging, you get a message.
- The advice to stay in Shadow looks at the last 14 days.
- The app asks Homey for permission to read devices, rooms, Insights and energy, and no longer for access to Power by the Hour.
- New pictures of the battery in Homey and in the store.

**Fixed**

- When you added a second battery without choosing one, the app could go on with the new one and leave the first on its last order. Now it stays with the battery it had, until you choose.
- With a battery that had just been added, Live did nothing.
- Without a smart plug at the battery, what the battery itself uses counted twice in "without battery". It seemed about € 0.30 a day too expensive.
- When the grid meter fell silent while the battery helped the house, the battery stopped each time. Now it goes on helping.
- A battery at its upper limit that passed on the sun of its own panels counted as "does not follow", and Live went off.
- The heading "Does anything else steer this battery?" only followed your answer after opening the page again.

### 0.7.1 — The app checks that the battery really does it

_26 December 2026_

**New**

- After every order the app looks at what a Sunpura battery made of it. If the battery confirmed the order but did not take it, the app gives the same order again, after one or four minutes and at most twice. What you or another app change later on is left alone. In all, the app gives something again at most 10 times a day.
- With an order of the app, register 3020 of a Sunpura is now 3, as the manufacturer does it, and no longer 6. If the battery does not follow that, the app tries once with 6, remembers what works and tells you. You can choose the value yourself and switch off giving an order again: at the battery in Homey, the gear wheel, Advanced.
- On self-consumption the app asks a Sunpura every 10 minutes whether it still stands that way. If something else changed it, for instance the app of the manufacturer, you get one message. The app itself changes nothing then.
- An empty battery gets a little charge within a day, not only after 2 days: about 0.5 kWh from the grid, at the cheapest time between 12 and 24 hours after it was empty. At 10 % there is only little left in it, and a battery uses some power itself. You can switch it off on tab Steering.
- The export at Help, System now also shows what the battery was on: charging, holding, delivering or self-consumption (table context, key battery_state).

**Improved**

- When a smart plug or a meter is gone from Homey, or the app may no longer see it, the app goes on guarding every minute: with the next grid meter, or with what the battery itself reports. You get one message with what is missing and where you choose another.
- The app now always records the power and the charge of the battery itself. So without a smart plug at the battery you also get a plan after the first full day, and a verdict after five days.
- When a Sunpura gives no answer to an order, the app first asks whether the battery has it already, instead of sending it again at once.
- It says everywhere that only the Sunpura S2400 was really tested: when you add a battery, at Set up, in Help and in the question of Live. An S2400 with other firmware than the app was tested with now also needs a tick first. Live that is on already stays on.
- When a meter you chose is gone from Homey, it stands at Set up, Meters and sun by its name with a warning, and you can take it away there.
- The title of every topic is blue again with a line under it, now also on Today.
- The day of your battery, on tab Today, now also shows the sun: measured up to now, expected after it, with the total of the day. For today and tomorrow, and in Simple too.
- The power price has the same colours there now as on Insight: green is cheap, orange and red are expensive, and an estimated price is striped.
- Help now explains what Zero on the Meter (NOM) is.

**Fixed**

- When the plug of the battery or the grid meter in use had been removed from Homey, the check of every minute stopped, and nothing told you.
- A battery that had been empty and did not deliver yet could give the message that it does not follow the smart meter.
- A few explanations were no longer right: below 8 % a battery does not always charge itself, and not every 5 minutes something goes to the battery, only when something changes.
- When a plug came back in Homey, the app told you that there was a new plug.
- The time of the first plan was not always right: a day too early when the battery was added later in the day, and a day too late just after midnight.

### 0.7.0 — Five tabs, and one tap is enough

_26 December 2026_

**New**

- Five tabs instead of fourteen: Today, Steering, Insight, Set up and Help. Everything is still there; Help has a list of where each old tab went.
- Today: the day of your battery as one shape. The height is how full it is, the colour what it does, the price stands below it. Tap a moment for that quarter in plain words, or a block for the reason.
- Simple or Extended: a switch at the top. In Simple the most important things are open and the rest is one line that says how it stands; a tap opens it. An explanation, a fault or a value you set yourself is never left out. In Extended most parts are open, with two buttons per page that open or fold up everything. New users begin with Simple; if you used the app already you begin with Extended.
- Set up is one list with the state of each part: your battery, meters and sun, power contract, fuse box, devices, messages, recording and view. What still needs you there also stands on Today, with a button.
- Help: a search field that finds the chapters and every explanation in the app, also with everyday words, and takes you there.
- Help has a chapter for when something goes wrong: no contact with the battery, no plan, no prices, or a battery that does something else, and how to restart the app in Homey.

**Improved**

- A choice counts as soon as you tap it, a number when you leave the field. At the bottom you read what changed, with Undo. Only what is really changed is saved, so a page that is open on another device no longer overwrites a newer choice.
- Live, the limits of the battery and removing something still ask first.
- "Why does it do this?" begins with the reason in one sentence, and "Why different?" says what the app asked and what stands in the battery.
- What the battery costs or saves has a coin and the word more expensive or cheaper next to the colour; a warning sign is only for a fault. The amount of the past days stands at the top of Today, and you can check it by hand: behind each part stand the kWh and the price.
- When your Homey is slow, a page waits until it has everything, so no button moves under your finger. When the app gives no answer, every page says so in the same words and tries again by itself.
- Times and dates are those of your Homey everywhere, also when your phone or laptop is in another time zone.
- Messages no longer begin with the name of the app, and large numbers are easier to read: 2,286 W.

**Fixed**

- When an hour was missing in the prices, the charts showed the later prices too early, and during that hour the plan forgot the prices it did know. Now it keeps those, and estimates the missing hour from the hours beside it.
- A number typed as 2,400 was read as 2.4 in a few fields (the capacity of the battery, a roof plane, a lamp). Now it is 2,400, or the page says why that is not possible.
- Without contact with the battery, the time of its last data could move along with every failed attempt.
- Right after Off, Today could stay empty for a while.

<a id="series-06"></a>

## 0.6

Ready to steer for real: clearer texts, the period report, the wide window and less memory.

### 0.6.11 — Messages that do not repeat themselves

_24 December 2026_

**Improved**

- Every message about steering now has several wordings, in both tones, with the same facts in each: the power, the time and the reason. The app uses the one it used longest ago and remembers that after a restart, so the same sentence does not come back on the same day until every wording has had its turn.
- The same goes for the circuit in the fuse box, a good moment to start, a finished run and the plan message. In the playful tone the steps of the plan vary too; in the plain tone they stay a list with fixed words.
- Standby use and use per device no longer name a plug behind another one that used nothing ("of which lamp 0.00 kWh").

**Fixed**

- The reason "the charging power follows the plan" sometimes came with a message when the battery was not charging at all.

### 0.6.10 — Messages your way: plain or playful

_24 December 2026_

**New**

- Tab Messages: choose the tone of everything the app writes, plain or playful. It counts for the timeline, push messages and the explanation of the plan. A playful message has one or two emojis.
- Weather messages: tomorrow grey or sunny, more or less sun than expected, a cold battery, frost, snow, fog, heat, a thunderstorm while you keep a reserve, and the weather forecast that stays away. The most important one joins the plan message; the others come as a message of their own, at most two a day, with their own tick on tab Messages.
- A new plug: after you add it, the app asks at once whether it sits behind another plug, and says whether you have to tick it at the circuit of the battery.
- Standby use and use per device show what sits behind another plug, for example "of which boiler 6 W".

**Improved**

- All messages, reports and reasons of the plan are rewritten in plain words, and begin with "HBM" and the time.
- Self-consumption is called by its name: the battery helps the house and keeps the meter near zero.
- A plug you just added is on the list of the circuit of the battery at once, not only after the next plan.
- Newer firmware of a Sunpura battery can switch the AI on by itself when the app chooses self-consumption without AI. The app reads that back and switches it off again, at most three times; an AI that you switch on yourself stays on.
- Holding has one name everywhere in Dutch: Bewaren.

**Fixed**

- Plugs behind another plug were missing in the lists of use without a word.
- A tick at the circuit of the battery could get lost when the page was open on another device as well.

### 0.6.9 — Honest and easy: three buttons on Overview

_24 December 2026_

**New**

- Charge tonight: the app picks one stretch between 22:00 and 07:00 in which the battery gets full at the lowest price, and shows the time, the power and the rough cost before you say yes. It goes before the plan and before your week schedule, only for that night. One tap undoes it. It goes on until the battery is really full, at the latest until 07:00. It only works in Live; in Shadow or Off the button says so and sets nothing.
- Keep power for an outage: choose 30, 50, 80 or 100 %. The panel says what the reserve does and does not do: the app also charges up to it from the grid, and with some strategies it does not count. One tap brings the earlier value back.
- Stop the app: the battery goes back to self-consumption and the app keeps watching (Shadow). You see when the battery has been given back, also when it is out of reach at that moment.
- Tab Overview warns when recording has stopped, when the storage is broken and when the plan keeps failing after an earlier good one.
- Late prices: when tomorrow's prices are not there by 15:00, the app plans on an expected pattern: half of today, half of the same kind of day in the past four weeks. The page shows them lighter and calls them estimated; they are never kept, never used for your costs, and nothing is sold on them. Without enough history the battery goes to self-consumption and Live stays on.
- An empty battery that gets no charge for two days is charged a little (about 0.5 kWh) in the cheapest hours. When it takes nothing, the app stops, tells you, and Live stays on. The switch is on tab Steering and schedule.
- On 1 January the app tells you once that the energy tax in your purchase formula has changed, with the new formula ready to copy.

**Improved**

- Saving something that only works in Live now says so in Shadow and Off, right under what you tapped.
- The backup reserve has its own card on tab Steering and schedule, instead of being hidden under Settings.
- Tabs Settings, System and Steering say the same about whether your battery was tested and whether Live can be switched on.
- Tab Prices and costs says "dearer" or "cheaper" everywhere, names the period in the sentence, and gives a verdict only after 5 days (the app against the steering of then) or 3 days (the other sums).
- The plan says how much cheaper it is than self-consumption alone.
- The widget with the cost of a kWh counts the same days as the page.
- From 90 % on the battery may pause while it charges: Live stays on and the order stays, until it is really full.
- A battery that is full is called full, not charging, in the charts, the plan and the messages, and the price of a charge counts only what really goes in.
- Costs per day: what is left in the battery counts at the price of the day it is used, a gap in the measurement no longer distorts the day, and from 2027 what you take and what you give back within a quarter are counted apart.
- The price of now is really the price of now, also when the app is off and right after midnight.
- Houses with more than 3 kWp on the roof or a fast car charger now get a plan too.
- The app starts and answers faster with a database of a year.
- Battery: after a power cut it can come back with its control switched off and do nothing; in Live the app now notices and gives its order again.
- Battery: the tile in Homey follows every order the battery confirmed, also from a flow card; your charge and discharge limits are kept over a restart, and a new limit reaches an order that is already running.
- Smart Socket: switching waits for a slow plug instead of reporting a failure, a plug that is off is no longer called stuck, and a wrong kWh total no longer reaches Homey.
- P1 meter: a page that keeps the same values is noticed within minutes, a new network address is found again, and the second meter takes over in the same minute for the overload check.

**Fixed**

- Right after a restart of the app the page and the widgets said Shadow while Live was on, and a tap on Shadow did nothing. Now they show the real mode at once.
- A block of the week schedule across the night of the clock change ended too early or also ran a day too soon.
- Stop or Shadow chosen while the app was working out a plan could still be followed by one charge command.
- A number typed with a comma was lost in Firefox in English while the page said Saved, and Edge in English read 4,8 as 48.
- The line that shows what you tap in a chart went through the text above it and ended above the bars; on the price ruler it could not be seen.
- One odd answer of the battery could stop the reading for good; a full or damaged database could stop the app; a question to Homey without an answer could hold up everything.
- With a poll interval of a minute or more the kWh counters of the battery stood still.
- The balance of the battery missed what went in while the battery itself could not be reached.

### 0.6.8 — Peak shaving: charge less while the house takes a lot

_23 December 2026_

**New**

- Peak shaving (off by default): you set a limit for the power from the grid, for example 3000 W. When the house and the charging together come above it, the battery charges less at once, and more again at most every 10 minutes. The plan reckons with it beforehand and chooses more quarters to charge in when needed.
- In the Netherlands this does not lower your bill now. In Flanders you pay for your highest quarter of an hour, so there it can help. It does not protect your fuse; the group in the fuse box always goes first.
- Helping the house at a peak while the battery waits is only counted on paper, so that you can see what it would have done.
- Tab System shows the last 20 times, the figures per day and the highest quarter per month. The figure without this feature is an estimate.
- Five flow cards: switch it on and off, set the limit, a condition, and a trigger when the house comes above the limit.
- Two new warnings: the battery is below 8 % and has not charged for an hour, or it has been empty for more than a day and the plan does not charge within 12 hours.
- Tab System now asks "Does the app work?" and gives the battery a line of its own. Tab Overview warns too when the battery cannot be reached, gives old data, or is below 8 % and does not charge.

**Fixed**

- A nearly empty battery that starts to charge slowly now gets an hour for that; only then Live stops.
- When the battery was out of reach while Live let it charge or wait, Live goes on once it is back, instead of falling back to Shadow.
- Under 8 % the app no longer says that the battery charges from the grid while it stores the sun.
- After the app itself stopped the charging for an overload just before a new quarter, it no longer blames someone else, and it charges again in the new quarter.

### 0.6.7 — Smart Socket read directly, commands read back, and storing solar while holding (test)

_23 December 2026_

**New**

- Store solar while holding (off by default, for testing): when the plan lets the battery wait and solar power goes to the grid, the app lets the battery store it and then has it wait again. It has not been measured yet whether the battery really does this; tab System shows the result per time. With two flow cards to switch it on and off.
- The Smart Socket can be read directly over your home network (device setting 'Connection'), with voltage, current and a kWh meter. The plug must then be set to 'http' in the manufacturer's app. Reading through the battery stays the default.
- Switching the plug from Homey is possible on that direct connection and is off until you tick it. The plan never switches it.
- The app now reads back by name what a command left in the battery, and shows on tab System what was asked and what is there. If it still differs after four minutes, you get one message.
- When you add a battery, choose its model or switch on Live, the app says whether that model was tested. For an untested or unsupported battery you first tick that you accept the risk.
- The wide window also opens from Homey's local web app.
- A message when the battery has new firmware, and Master or Slave behind a battery when you add it.

**Improved**

- Data that the battery itself calls old no longer counts as fresh, also right after it was unreachable.
- In Live the app waits half a second instead of 4 to 7 seconds after each command for a battery that does not answer by register number.
- A new battery is read every 10 seconds, as the manufacturer advises. Existing devices keep their setting.
- With Homey in English the plan, its reasons and all messages are now fully in English.
- The stored charge limit of a Sunpura battery (register 3039) follows the charging power only; other brands stay as they were.
- Solar that the battery only passes on is shown as such, instead of as delivering.
- Forms are read again each time you open their tab, so Save never puts back what you changed on another screen.

**Fixed**

- A Smart Socket on 'http' that is read through the battery showed its last value as live. The device now says what to choose.
- After an outage in which the battery only gave old answers, Live could not stop a running charge.
- The time 'empty at' could be up to an hour early after charging above 80 %. The app now says 'not empty before'.
- The card 'Older messages' says how many there are.

### 0.6.6 — Wide window: always the newest settings

_22 December 2026_

**New**

- Tab System shows the battery's own switches after 'Write diagnostics to log': Sunpura AI, following the meter, no feed-in, and the firmware.
- Each press, and each run of the new flow card, keeps a measuring moment (the last 30): what the battery had set, its power and the last command of the app, as text without serial numbers or addresses that you can send to the manufacturer.
- Flow card 'Read what the battery has set': gives the same text as a token. It only reads.

**Fixed**

- The wide window could show old settings after a change. Saving there could put earlier changes back or clear other settings. It now always reads the newest settings from the app.
- When a setting could not be read, the page showed an empty form, and Save stored that. The week schedule, the roof planes, the ticks and retention of tab Record, the periods and the tariff now stay as they were, with a button to try again.
- The week schedule is read again each time you open its tab, so Save no longer undoes a strategy that a flow or your phone set meanwhile.

### 0.6.5 — Maintenance and a clear changelog

_22 December 2026_

**New**

- This changelog, from the first version on, in English and Dutch.

**Improved**

- The tools used to build the app are up to date again; none of them is part of the app on your Homey.
- Every version is now also tested on the Node version that Homey uses, and as on a computer set to English.

**Fixed**

- A test failed on computers set to English, which stopped the installation from the source code.

### 0.6.4 — Replace a device, keep its readings

_22 December 2026_

**New**

- Tab Devices: "Replace with…" for a smart plug or a meter; its readings, settings and tasks go along to the new one.
- The app first checks whether the new device fits; if not, it says in plain words why.
- If a new plug seems to measure a device you named under Peaks without a plug, the app asks whether it is the same.
- On a computer you can open the settings from my.homey.app in a wide window, with more room for charts and forms.
- That window uses the login of the page in Homey and has no access of its own, so keep the Homey tab open.

### 0.6.3 — Choose when your week starts

_released together with 0.6.4_

**New**

- Choose whether a week starts on Monday or Sunday; it counts the same way in the whole app.

**Improved**

- The app uses less memory, and tab System shows the memory as Homey itself measures it.
- The estimate "empty around" is more careful.
- Tab Report starts with the last period that has enough readings.
- Tab Report explains how to get a push notification when a report is ready.
- In the Homey app on a phone you read the report in the app; saving it works on a computer.

**Fixed**

- Buttons no longer turn into grey blocks.
- Stand-by use of an empty battery no longer shows as charging.

### 0.6.2 — New tab Report: week, month or year

_22 December 2026_

**New**

- New tab Report: a week, month or year in figures, charts and plain sentences.
- Open the report full size in a browser tab to print it or save it as a PDF.
- New flow card "A report is ready"; you switch it on at tab Report.
- New in charts: the expected use on the Overview, a week grid of the schedule, and a line of the app's memory use.
- You get a message when a plug no longer reports, and when a new plug appears.

**Improved**

- The app says when the battery is empty (minimum reached) and estimates better when that will be.
- New users see what is still missing, why, and when the first plan comes.
- The app reads the battery's schedule less often when that is not needed.
- Sections fold up again when you change tabs.

### 0.6.0 — Clearer texts and a new licence

_20 December 2026_

**Improved**

- Durations are in hours and minutes, and the price rank says how many quarter-hours of today are cheaper.
- The page now speaks of the manufacturer and the manufacturer's app.
- Questions, such as switching Live on, are now asked on the page itself.
- The card Now says when the battery only passes on its solar power.
- The app icon now fills its tile.
- Licence: PolyForm Noncommercial 1.0.0 for the work of SYSCheck; the parts from AECC Battery stay MIT.

**Fixed**

- Start advice, the reasons of the plan, and the messages of Live and the group guard are now also in English.
- The English page uses the English number format.

<a id="series-05"></a>

## 0.5

More devices and strategies: a P1 meter and smart plugs of its own, trading with the grid, several batteries, and the name Home Battery Manager.

### 0.5.9 — Message when the battery is unreachable

_20 December 2026_

**New**

- If the app steers (Live) and cannot reach the battery, the page and the widgets say so, and since when.
- You get one message after 15 minutes, and one when the battery is back.

**Improved**

- The app has a new icon (a house with HBM) and a daytime app image.

### 0.5.8 — Start advice per device, clearer saving

_20 December 2026_

**New**

- You can switch off start advice right at an appliance on tab Devices.
- Tap the price ruler or the usage profile to read a value.

**Improved**

- Tab System shows the battery's control settings as the app reads them by itself every hour.
- Save is now a filled button, and the save bar stays at the bottom of the screen.

**Fixed**

- The flow card "A good moment for a device begins" no longer fires for hidden devices or devices without advice.
- Reports and notices are in English when Homey is not set to Dutch.

### 0.5.7 — New name: Home Battery Manager

_19 December 2026_

**New**

- You can hide devices that you do not use.
- You choose per appliance whether you get start advice.
- You can pick your battery model on tab Settings.
- Tap a chart to read the value at that point.

**Improved**

- The app is now called Home Battery Manager (HBM) in every language, with a new icon and matching colours.
- Recalculating past days uses less memory.

### 0.5.6 — Clearer for new and experienced users

_19 December 2026_

**New**

- There is a new card Start here for new users.
- The app asks a question before it changes settings that reach the battery.
- New option Not at home, for when you are away.
- The app checks settings by recalculating past days.
- The app can plan for more than one battery; steering stays with one.
- The app has its own icon and pictures.

**Improved**

- The Overview first says what the battery really does.
- Tabs are shorter, with the details behind fold-outs.
- The consumption profile is calmer, and the app uses less memory.

### 0.5.5 — Cold, cell protection and schedule warnings

_19 December 2026_

**New**

- The app warns when the lower limit of the battery is set below 10 %.
- While Live is on, the app warns when Sunpura also sends a schedule; the battery follows the last plan it received.
- In Shadow, tab Steering shows which schedule the battery follows.
- Tab Battery shows the maker's efficiency next to the measured one, and when the battery was last full.

**Improved**

- In the cold, the plan uses Sunpura's data about the battery cells instead of the app's own measurements; tab Settings explains this.
- The rest in the battery's balance per day is now called losses and measuring difference.
- The price ruler uses a tighter scale, and the measured efficiency and stand-by where known.

**Fixed**

- Below 8 % the battery charges from the grid to protect its cells; the app no longer calls this a fault or another app steering.
- Overview: an empty battery now shows as standing still, and the bars of Today so far add up to the tiles.

### 0.5.4 — Charts that show costs and reasons

_18 December 2026_

**New**

- Tab Prices and costs: a cost bridge shows step by step where the difference between with and without a battery comes from.
- A price ruler shows whether the price difference of today and tomorrow is big enough for charging to pay off.
- Tab Plan: notes in the chart show when the app charges and for which expensive hours, and a card covers yesterday.
- Overview: bars show where the power of the house comes from, now and today.
- Tab Battery shows per day where the power went; tab Devices shows the battery's stand-by per year in Always on.

**Improved**

- Tab Prices and costs: a short verdict and a row of dots per day; the old wide table is now in a fold-out.
- Price bars are coloured by how cheap or expensive each quarter-hour is within its day.
- Overview: the card Now shows what the battery does next to what the app would do, and why.
- The widgets show these changes too, where it fits.

### 0.5.3 — Clearer texts, commands confirmed more carefully

_18 December 2026_

**Improved**

- On the Dutch page, the battery schedule modes now have the names of the Dutch Sunpura app: Piek, Dal and Slimme koppeling.
- Per mode you see only the limit that matters, with one short line on what the mode does.
- While the app is not steering (Shadow, Off, or Live that is waiting), the card Now says that it shows the app's plan.
- The status line and the battery widget now say this too.

**Fixed**

- An answer from the battery to another question no longer counts as the confirmation of a command.
- The app then sends the command again; when answers come on time, nothing changes.

### 0.5.2 — Euro coin price symbol and battery schedule

_18 December 2026_

**New**

- The app reads the battery's own schedule every hour (read only) and keeps every change.
- Tab System shows these changes in plain words, with how long each schedule is valid.

**Improved**

- The price symbol is now a euro coin, from dark green (very cheap) through grey (average) to red (very expensive).
- If pairing finds no Smart Socket, the message says what to do: couple it to the battery again in the Sunpura app, set to tcp.

### 0.5.1 — P1 meter and Smart Socket improved

_18 December 2026_

**New**

- The P1 meter also shows current and load per phase, the tariff now, and today's import and export.
- Tab Prices and costs shows a price symbol per day, with every day compared with the same last 4 weeks.

**Improved**

- The two new devices are now called P1 meter and Smart Socket, with a picture of the device.
- The P1 meter reads every 10 s, or every second with a DSMR 5 meter; you can set the interval.
- The Smart Socket is in the device lists and tells you when the battery keeps passing on the same old value.
- The timeline gives the reason when the app stops a sale; in rare cases a sale can end slightly below the reserve.
- The efficiency per day now counts the change in charge.

**Fixed**

- After a restart or a busy Open-Meteo, the app keeps the last sun and weather forecast and tries again sooner.
- A stopped sale to the grid stays stopped, even when the charge reading jumps up and down.

### 0.5.0 — New look and trading with the grid

_17 December 2026_

**New**

- New devices: a P1 meter that shows its readings on its own web page, and a smart plug coupled to your battery (read only).
- Tab Sources: the grid meter can have a backup, which takes over when the first meter fails; the app tells you every time.
- New strategy Trading with the grid: the app may sell power from the battery in expensive quarter-hours.
- You set the selling power (default 800 W, with a warning above that on a shared fuse group); selling stops just above the reserve.
- Tab System shows the battery's own control settings and exports the last diagnostics as a file, with serial numbers hidden.

**Improved**

- Tabs Plan and Overview have a new look: one sentence, one chart to the end of the known prices, reasons behind a tap.
- The same symbols for weather, sun, price and battery appear on five tabs and in five widgets; tab Help explains them.
- Plugs and lamps are grouped per room, and a new help card explains lamps, plugs and Homey Energy.
- The chart Plan per quarter shows the sun, and a new battery is no longer named after its serial number.

<a id="series-04"></a>

## 0.4

The app can steer the battery (Live), shows what it costs and saves, guards the group in the fuse box, and got widgets.

### 0.4.29 — Public holidays, year overview and lamps

_16 December 2026_

**New**

- On 1 January you get a year overview, as a message and as a card.
- Tab Devices shows the use per device for today too.
- Lamps without a meter can count too, with the watts you fill in (or take over from Homey) and the brightness.
- Tab Devices shows peaks that no plug sees, such as a kettle, and you can give them a name.

**Improved**

- Dutch public holidays count as a weekend day in the expected use of the house.
- Today's grid import and feed-in come straight from the counters of the smart meter.
- The calculator knows the energy tax of 2027.
- The heavy calculations at night work in smaller pieces, and tab System explains the highest memory use.
- Under "Who steered the battery?" a period without days says why; smaller texts and the widgets are clearer.

### 0.4.28 — The plan in plain words

_15 December 2026_

**New**

- The plan says in plain words what the house asks and what the battery delivers of it, also while a washing machine or dishwasher runs.
- It also says for which expensive hours the charge is kept, and why charging does not pay when that is so.
- Costs, strategies and use say which days do not count, and why.
- Tab Devices shows the busiest quarter-hour, has bars in proportion, and says honestly when waiting saves next to nothing.

**Improved**

- Feed-in now comes from the counter of the smart meter.
- If a plug in front measures nothing, or less than what is behind it, everything counts and the app asks whether the setting is right.
- Many texts are clearer, colours match in the dark theme too, and the events on tab System no longer have memory lines.

**Fixed**

- In the battery's group, a plug behind another plug no longer counts twice, so the app does not lower the charging without need.
- The message now only says that the plan has changed when it really is different.

### 0.4.27 — Calmer plan, suppliers and new strategy

_15 December 2026_

**New**

- The price calculator knows the feed-in from 2027 of 16 dynamic suppliers, such as Zonneplan, Tibber and ANWB; the app uses your choice.
- There is a new strategy, "Cheap charging, else zero on the meter"; the strategies have new names and a card compares their costs.
- Tab Overview shows costs over yesterday, 7 or 14 days, and where the difference compared with no battery comes from.
- Also new: battery efficiency measured from full to full, a chart of the use over the day, and widgets in English.

**Improved**

- The plan starts from what the battery is doing, so it switches about three times a day instead of nine (threshold € 0.01).
- The plan knows when a cold battery has warmed up, and corrects the sun forecast per position of the sun when that is better.
- The plan includes a run that is set ready, the advice looks at the fuse box group, and the app can find its plugs.

**Fixed**

- A command the battery did not confirm is sent again; after a restart the battery returns to what it did before the group guard stepped in.
- Counting 0 % of the solar forecast now really counts none, and the formula warning no longer appears for next year's numbers.

### 0.4.26 — Zonneplan feed-in and tax for 2027

_13 December 2026_

**Improved**

- Help and the calculator give Zonneplan's feed-in from 2027 as Zonneplan states it: market price plus the sun bonus.
- The sun bonus is the purchase fee of € 0.0165 without VAT, plus 10 % over market price and fee together.
- The bonus counts in the daytime only, up to 7 500 kWh a year.
- The formula for this is {{ ([[price]] + 0.0165) * 1.1 }}.
- The energy tax for 2027 is the one confirmed by Zonneplan.
- The texts use Homey Energy's own names: Tariff and tax, Based on, Difference, Formula.

### 0.4.25 — Plan looks ahead for the battery's group

_13 December 2026_

**New**

- The plan looks ahead for the battery's group in the fuse box while a washing machine or dishwasher runs on it.
- In those quarter-hours it charges at most what is left under the breaker: the limit minus the run minus 200 W.
- The rest of the charging moves to other quarter-hours, and tab Plan says so.

**Improved**

- The choice buttons (Off, Shadow, Live, self-consumption) have their own colour and normal letters, readable in the dark theme.

### 0.4.24 — Tariff moved, plan includes running machines

_13 December 2026_

**New**

- The plan takes into account a running washing machine or dishwasher: what the learned run will still use, per quarter-hour.
- You see this on tab Plan.

**Improved**

- The tariff (end of net metering and the fixed feed-in price after it) moved from tab Settings to tab Prices and costs.
- It is a card with its own Save, next to the prices and the card "End of net metering"; tab Settings points there.
- Text next to check boxes and fields now has the normal text colour and normal letters.
- Before, it was in small grey capitals, hard to read in the dark theme.

### 0.4.23 — Widget pictures and clear check boxes

_13 December 2026_

**Improved**

- The widget examples in Help are now small pictures (light or dark), two side by side.
- Tap a picture to see a bigger version and what the widget shows.
- Check boxes are clear in both themes: empty with a light frame, ticked in green with a bold tick.

**Fixed**

- The live widget examples of 0.4.22 stayed empty in the Homey app on the phone; the pictures replace them.
- In the dark theme a ticked box no longer looks like an empty one.

### 0.4.22 — Ready for the end of net metering

_13 December 2026_

**New**

- Help shows the nine dashboard widgets as live examples with example numbers, in the card "Widgets on the dashboard".
- The app now also keeps the market price per quarter-hour.
- On the end date of net metering, the app reminds you once if Homey Energy still uses net metering.

**Improved**

- From 1 January 2027 the app values past days with Homey Energy's feed-in formula on the stored market price.
- While the formula still uses the import price, the app uses the fixed feed-in price.
- The app calculates a day again when the formula changes.
- The card "End of net metering" calculates with the formula and says so.

### 0.4.21 — Value of feed-in after net metering

_13 December 2026_

**Improved**

- After net metering ends (1 January 2027), the plan values feed-in per quarter-hour with Homey Energy's feed-in formula.
- That formula works on the market price; for Zonneplan, for instance, it is market price + € 0.02 and 10 %.
- While that formula still uses the import price (net metering), the plan uses the fixed feed-in price of tab Settings.
- Tab Prices and costs says which of the two the plan uses.
- The message after an update is one short line.
- Texts about the group now speak of the fuse switching off.

### 0.4.20 — Costs per week, month and year

_13 December 2026_

**New**

- What a kWh cost is now also shown per week, month and year: real totals of the calculated days, not an estimate.

**Improved**

- The cost of the stored power is shown in red when it cost more than it was worth.
- The card "Group of the battery" updates every 30 seconds while the tab is open.
- That card says plainly when the battery feeds power into the group, and that there is nothing to do.
- The cards in Help follow the order of the contents, under group headings.
- With a backup reserve of 0 %, the comparison uses the battery's own lower limit as its floor.

### 0.4.19 — Comparison works with any steering

_13 December 2026_

**New**

- Tab Prices and costs has "Who steered the battery?", where you name periods, for instance Sunpura AI since 13-12 14:05.
- For each period you see the app against that real steering.
- You also see the criteria: enough days, the app not more expensive, no day much more expensive, and the model matching the meter.

**Improved**

- The comparison now works whoever steered the battery: its own AI, another app, flows or you by hand.
- What the battery really did per quarter-hour now comes from the meters: charging from the grid, self-consumption, hold or discharge.
- All days are calculated again.
- The texts about the EMS scripts are gone, and so is the second calculation on paper, which only measured the switching.

### 0.4.18 — Start advice in words, price calculator

_13 December 2026_

**New**

- Tab Prices and costs has a calculator for the electricity price, with energy tax, supplier markup and VAT.
- It gives the formula for Homey Energy and the numbers for Power by the Hour, and checks the formula the app reads now.
- Help has a card on setting the prices each year, and a table of contents.

**Improved**

- The start advice for big consumers is in words, such as "tonight 03:30" or "tomorrow afternoon 13:15".
- With "now is a good moment" it says until when that holds, or that tomorrow's prices are still to come.
- If a device is already running, the advice says so.
- The buttons Remove (tab Sources) and Send (tab Messages) and the drop-down lists match the style of the other buttons.

### 0.4.17 — Guarding the battery's fuse box group

_13 December 2026_

**New**

- If the battery shares a fuse box group with other devices, the app adds up that group every minute (tab Steering and schedule).
- Charging never pushes the group over its breaker (16 A ≈ 3 680 W): the battery takes what is left, the devices keep running.
- In Live this always works; in Shadow or under Sunpura AI only as an option, otherwise you get a message.
- The app also tells you when that group seems to have lost power.
- There is a new message kind, "Group of the battery", and a new flow card, "The group of the battery is overloaded".
- Help explains groups in the fuse box and how to let a device start by itself.
- The advice on tab Devices gives the delay to set for the machine's own delayed start.

**Improved**

- The widget "Energy flows" shows the plugs for today too; in "Energy now" the lines run faster with more power.
- Shadow is described more clearly: it plans and compares, while another app, the battery or the AI steers.

### 0.4.16 — Message when a machine is done

_12 December 2026_

**New**

- The app tells you when the washing machine, dishwasher or dryer (a device that can wait) is done.
- This is a new message kind, "Run done", which goes to the timeline by default.
- A new flow card starts your flow: "A run of [device] is done", with the energy and the duration.
- The app looks at the plug once a minute; a short pause does not count as done.
- Help now shows in pictures how to read the plan.
- Help also has a card on energy flows, self-sufficiency and own sun used.

### 0.4.15 — Today so far, and after net metering

_12 December 2026_

**New**

- Tab Overview shows today so far: sun, grid, house and battery in kWh.
- It also shows "self-sufficiency" (the share of the house from own sun and the battery) and "own sun used".
- Tab Prices and costs shows, from your own meters, what the end of net metering means: extra cost per month, and what the battery is worth then.
- The widget "Energy flows" can show today in kWh, and "Energy now" shows today's two percentages.
- Tap a night under standby use to see what was on then.
- Help has a card on standby use and use per device.

**Fixed**

- For developers: a slow test no longer turns the GitHub check red now and then.

### 0.4.14 — Standby use and use per device

_12 December 2026_

**New**

- Tab Devices shows standby use: what the house always uses, from the 4 quietest quarter-hours between 00:00 and 06:00.
- You see it per year in kWh and euros, with a bar per night and what is on then per plug.
- Use per device covers yesterday or the last 7 days, in kWh and in euros at the price of each quarter-hour.
- You also see each device's share of the house, the rest of the house and the power now.
- There is a new widget: "Standby use".

**Fixed**

- In the dark theme, Measured and App no longer have the same green.

### 0.4.13 — New look and a dark theme

_12 December 2026_

**New**

- The settings page has a dark theme when your phone is set to dark, with its own colours and charts.

**Improved**

- The modes Off, Shadow and Live are coloured buttons that say what each mode does.
- The self-consumption choice and the days of a schedule block are buttons too.
- Buttons are rounded, and Save is filled with colour.
- Every tab has headings, like tab Help.

### 0.4.12 — Less memory for the settings page

_12 December 2026_

**Improved**

- The app checks the time zone once and reuses its time zone formatters, also for the battery's Last update every 5 seconds.

**Fixed**

- Opening the settings page cost about 20 MB of memory that stayed in use; this is solved.
- For developers: every date conversion built a new time zone formatter, thousands for a page with 7 days of plan runs.
- Memory per task no longer counts a rise twice.

### 0.4.11 — Memory use measured per task

_12 December 2026_

**New**

- The app measures which task raises its memory peak, such as a plan run, a widget or the settings page.
- You see this on tab System ("Memory per task") and in the events.

**Improved**

- The widget "Energy flows" grows taller with 8 plugs, instead of drawing very thin lines.

**Fixed**

- The widget "Home battery now" shows the battery's plug (its own use, about 36 W) instead of 0 W.

### 0.4.10 — Widgets show flows and plugs correctly

_12 December 2026_

**New**

- The widget "Energy flows" has a setting to show 3, 5 or 8 plugs.

**Improved**

- In Help, the weekly schedule now comes right after the modes.

**Fixed**

- The widget "Energy now" works again with the new flows (own use and plugs).
- The widget "Energy flows" shows the plugs in the house; their last value was wrongly seen as too old.
- The texts in two pictures in Help now fit.

### 0.4.9 — Clearer energy flows, stuck solar readings recognised

_12 December 2026_

**New**

- Energy flows shows the battery's own use (stand-by) apart from charging, and splits the house into its biggest plugs.
- A tab with unsaved changes asks first before you leave it.
- Help has pictures for the modes, the costs and a stuck reading, and a card with formulas.
- The round trip picture in Help is better and shows meter readings.

**Improved**

- A solar reading above 0 W that has not changed for 30 minutes counts as stuck, for any inverter.
- For big consumers the app also learns from the Insights history it caught up on, not only from its own quarter hours.
- Prices of a run say "per run", and days with too little out of the battery say so.
- Saving is called "Save" everywhere ("Opslaan" in Dutch).
- The app fully cleans up its memory every 2 minutes.

### 0.4.8 — Two energy widgets and less memory use

_12 December 2026_

**New**

- New widget Energy now: sun, grid, battery and house as circles, with moving lines where power flows.
- New widget Energy flows: where the power comes from and goes to right now.
- Overview shows the sun, and Help has example pictures.

**Improved**

- Widgets grow to fit what they show and show their labels at once; their sun is the roof plus the sun on the battery.
- The app uses less memory: the settings page asks only for what the open tab shows.
- The efficiencies no longer claim to be measured; you see the round trip and the stand-by per day as you change them.
- The default discharge power is 800 W; an app that was already running keeps its value.
- Tab Devices has clearer roles (Big consumer) and also shows plugs that are not recorded yet.
- The solar look back runs each night, and an empty day or hour export explains why.

### 0.4.7 — Dashboard widgets and advice on big consumers

_12 December 2026_

**New**

- Dashboard widgets, light and dark: Home battery now, Energy plan, Electricity price, What a kWh cost, Sun and Big consumers.
- On the new tab Devices the app learns from your smart plugs what a run of the dishwasher, washing machine or dryer is.
- It then works out the cheapest start in the coming hours.
- Other plugs help explain your electricity use, and a plug behind another one is not counted twice.
- New flow cards: "A good moment for … begins" and "Now is a good moment for …", plus a kind of message for this advice.
- Every plan block says why it charges, holds or uses self-consumption.
- Tab Messages can send a test message per kind.

**Improved**

- Help explains why the plan does this, big consumers, widgets, and how to measure the round trip efficiency yourself.

**Fixed**

- The cost of stored power no longer leaves out a day because of a few missing quarter hours.

### 0.4.6 — Choose which messages you get

_11 December 2026_

**New**

- On the new tab Messages you choose per kind of message: on the Homey timeline, through a flow card, or both.
- With the new flow card "A message of the app" you send a push notification to your phone with one flow of your own.
- A day report every morning says what a kWh cost yesterday: measured, with the app, self-consumption only and without a battery.
- The day report also says what the power from the battery cost.
- A week report comes on Monday.
- You can get the plan in words at hours you choose.
- The tab lists the latest messages.

**Improved**

- "Measured" no longer says that the scripts steered.

### 0.4.5 — Charts for prices, sun, costs and battery

_11 December 2026_

**New**

- A chart shows the price per quarter hour for today and tomorrow, with the cheapest and most expensive one marked.
- A chart shows the sun per day: what was expected a day ahead against what was measured.
- Charts show what a kWh cost, the euros per day, and the cost of the power from the battery against its value.
- Tab Battery has a chart and cards per day: AC in, AC out, solar on the battery and what the battery reports.

**Improved**

- Older days on tab Battery are folded.
- The data each battery sends has moved to tab System.

### 0.4.4 — What did a kWh cost?

_11 December 2026_

**New**

- Overview shows yesterday's cost per kWh as bars: average price, without a battery, self-consumption only, with the app, and measured.
- Tab Prices and costs shows this per day, with the euros per day, which moved from tab Plan.
- That tab also shows the cost of the power from the battery against its value when used.

**Improved**

- For a fair comparison, "without steering" and "self-consumption only" keep the same backup reserve as the plan.
- Self-consumption in Live and after a fallback is now without AI by default.
- What the app can do is now at the top of tab Sources.
- Tab Plan is shorter, with words instead of codes; dates and numbers are written the Dutch way.

**Fixed**

- A solar reading that is stuck, for example at 39 W all night, no longer counts after sunset.
- In daylight a reading does not count when the power stays the same for an hour while the kWh meter stands still.

### 0.4.3 — Whole-day chart and new mode names

_10 December 2026_

**New**

- The chart on Overview shows a whole day: measured before now, the plan after it, for Today and Tomorrow.
- The chart has labels for the reserve and the charge now.
- The measured stand-by use is shown next to the setting for the battery's own use.
- Tab Help shows the colours, an example chart and how the efficiency is computed.

**Improved**

- The modes are now called Sunpura AI, Self-consumption and Homey control.
- On Overview the steering has its own line, and "Now" is updated every 10 seconds.
- Hold now says so when the sun on the battery still charges it.

**Fixed**

- Tables no longer break words.
- The export goes in parts, so the app no longer restarts because of it.

### 0.4.2 — New look with a plan chart

_10 December 2026_

**New**

- Tab Overview shows the situation now, the plan per quarter hour in a chart, key figures and the coming blocks.
- The share of the solar forecast that counts and both efficiencies also have a slider.

**Improved**

- The tabs are in three groups: Today, Set up and More.
- The main switch Off/Shadow/Live has its own tab, Steering and schedule.
- Each action has one colour: self-consumption green, charging from the grid blue, hold grey, reserve hatched, discharge purple.
- The end of net metering is shown as information, and headings are clearer.

**Fixed**

- The steering now knows how old the battery data is, so that Live can charge.

### 0.4.1 — Weekly schedule, help and flow cards

_9 December 2026_

**New**

- On the new tab Schedule you make your own weekly schedule, as in the Sunpura Plus app.
- Per day and time, a block charges or discharges at a set power, or follows a strategy.
- The strategies are: the EMS makes the plan, only self-consumption, hold, no charging from the grid, and no discharging.
- Outside the blocks a default strategy applies.
- The plan works around the blocks, in Shadow and in Live.
- The new tab Help explains the app, Off/Shadow/Live, the plan, the settings, the schedule, and using flows or doing everything in the app.
- New flow actions set the app's steering (Off/Shadow/Live) and the default strategy.
- A new flow condition checks "the app's steering is …".
- The new flow trigger "the app fell back to self-consumption" gives the reason, for a push message.

### 0.4.0 — The app can steer the battery itself

_released together with 0.4.1_

**New**

- Tab Plan has a main switch: Off, Shadow or Live.
- The default is Shadow: nothing changes until you choose Live.
- In Live the app steers with the same rules as the EMS scripts, through the battery device's own commands.
- Every minute the app checks for overload, and a guard watches for problems.
- If there is a problem, the battery goes to self-consumption and the app back to Shadow, with a message on the timeline.
- Live is locked while another EMS may steer: choose its switch on tab Sources and switch it off first.
- You can choose self-consumption with or without AI.
- When you leave Live, the battery goes back to self-consumption.

<a id="series-03"></a>

## 0.3

Its own solar forecast, settings for the plan, a week schedule and clearer pages.

### 0.3.9 — Steering tried out on paper

_released together with 0.4.1_

**New**

- Every 5 minutes the app decides what it would write to the battery if it steered itself; it writes nothing.
- It follows the steering rules of the EMS scripts; a test on 1,440 plan runs gave the same results.
- The rules include charging only from the start of a quarter hour, the main fuse, and a safe state when data is old.
- A guard checks the plan and the battery data after each decision.
- Tab Plan shows what the app would write now and, per day, how often that matched the scripts.
- A second trial on paper starts from what the battery is doing now, to switch less often; tab Plan shows its switches per day.
- Tab Settings has a slider beside the number for the discharge limit, the charge limit and the backup reserve.

**Improved**

- The usable capacity setting explains the 2.4 kWh per module.
- The charge limit no longer has a "hard limit" line.

### 0.3.8 — Battery limits back on tab Settings

_8 December 2026_

**Improved**

- You can set the discharge and charge limit on tab Settings again, in steps of 1%.
- These are the battery's own limits in Homey, separate from the Sunpura Plus app.
- Saving on tab Settings sends them to the battery, just as the device's slider does.

**Fixed**

- The open tab has its colour again.
- Row labels no longer break inside a word.

### 0.3.7 — Battery efficiency per week, month and year

_8 December 2026_

**New**

- Tab Battery also shows the battery's balance and efficiency per week (Sunday to Saturday), month and year.

**Improved**

- The plan's lower and upper limit follow the discharge and charge limit of the battery device in Homey.
- The Sunpura Plus app keeps the hard limits.
- The start message on the timeline is in plain words, and no longer says "attention" when all is well.
- Self-consumption is now green and charging from the grid orange.
- The tabs are rounded with the open one filled, and the content of every tab has a light frame.

**Fixed**

- The sliders for the discharge and charge limit show the right percentage; they showed "1.000 %" and "10.000 %".

### 0.3.6 — A clearer plan in colour and words

_8 December 2026_

**Improved**

- Plan blocks have a colour and words: charge from the grid green, self-consumption orange, hold grey, backup reserve blue.
- The plan shows the date as day-month and the charge at the end of each block.
- The abbreviation "kw" is written out as quarter hours, and the consumption profile is in words.
- The lower and upper limit are fixed at the outer values of the Sunpura Plus app; this app cannot read the battery's own limits.
- A note says that the Sunpura Plus app always decides on the limits, the charging power and the output power.
- The plan itself does not change.

### 0.3.5 — Memory crashes and comparison fixed

_7 December 2026_

**Improved**

- While the app starts, the page shows a clear line that says so.

**Fixed**

- The crashes caused by the memory limit are fixed: the app no longer reads large parts of the database.
- The battery's time stamp, which changed at every reading, was part of the cause and is no longer kept.
- The comparison per quarter hour with the EMS scripts, which never showed, now works.
- The scripts column per day is now right, and past days are worked out again.

### 0.3.4 — Scripts and app compared, in euros

_6 December 2026_

**New**

- The app works out the cost of each day in the last two weeks on which it planned in shadow.
- It compares the EMS scripts, the app's own plan, only self-consumption, and no home battery.
- All four use the same battery model with the real consumption, sun and prices; what was left in the battery counts.
- Next to it you see what the meter really said.
- Tab Plan shows the days and the total; Overview shows yesterday.
- For this the app only reads what it had already recorded.

### 0.3.3 — New tab Settings for the plan

_6 December 2026_

**New**

- The new tab Settings holds the numbers the plan works with, each with an explanation and a default value.
- For the battery you set the capacity, limits, powers, efficiencies, own use, backup reserve and the charge ceiling when it is cold.
- For the plan you set how much of the solar forecast counts, the minimum profit per kWh and the threshold to switch.
- You also set the preference to store sun, the end of net metering and the feed-in payment after it.
- The defaults are those of the EMS scripts, the scripts that steered the battery at that time.
- For now the settings only change the plan in shadow; tab Plan names the settings that differ from the scripts.
- Each morning the app keeps Power by the Hour's price forecast for tomorrow, to compare it later with Homey Energy's real prices.

**Improved**

- The comparison with what the EMS scripts did now covers 7 days.

### 0.3.2 — Settings page with tabs, weather and prices

_6 December 2026_

**New**

- The settings page has tabs: Overview, Plan, Sun/Weather, Prices, Battery, Sources, Record and System.
- There is a weather forecast from Open-Meteo: temperature, clouds, kind of weather and rain.
- You see the prices of today and tomorrow, with the cheapest and most expensive quarter hour and the rank of the current one.
- Tab Sources shows the location used for sun and weather, rounded to about 1 km.
- You can also enter your own coordinates or a Google Maps link there.

**Improved**

- The Power by the Hour flow cards are gone, because Homey refuses them to apps; the app now only reads.
- Also removed because they did not work: Power by the Hour's solar forecast as a fallback, the source test and Homey's weather.
- The register watch is gone too, because the battery never answered it.
- Without its own solar forecast the plan counts no sun, and says so.
- The fallback to Power by the Hour prices uses market prices only.

### 0.3.1 — Its own solar forecast, per roof plane

_6 December 2026_

**New**

- The app makes its own solar forecast, without other apps or flows.
- On tab Sources you set each roof plane: power, tilt, direction, AC or DC, and the meter that measures it.
- Every half hour the app asks Open-Meteo for the sun on each plane, from five weather models.
- It learns from your own meter how much each model is off and weighs the models by how well they did.
- Once a day it looks back 5 weeks and compares the day-ahead forecasts with what your panels gave.
- New permission: Homey's location, rounded to about 1 km before it is sent to Open-Meteo, never shown or logged.
- Tab Data shows the forecast per plane for today and tomorrow, the weights and the look back per day.

**Improved**

- The shadow plan uses this forecast instead of the one from Power by the Hour, without the fixed factor 0.9.
- Amounts are shown with two decimals.

### 0.3.0 — Prices directly from Homey Energy

_6 December 2026_

**New**

- The app reads the dynamic electricity prices from Homey Energy (read only), with the cost formula you set there, such as tariff and tax.
- It reads the prices for today and, once they are published in the afternoon, for tomorrow.
- Tab Data shows the plan's net cost next to that of self-consumption only; the value of what is left in the battery counts.

**Improved**

- You no longer need a price device or another app; a Power by the Hour price device is only a fallback.
- The plan no longer uses forecast prices before tomorrow's prices are published.
- The source test checks the formula against Homey's own average and compares Homey Energy with Power by the Hour per quarter hour.
- The app still steers nothing; it only plans in shadow.

<a id="series-02"></a>

## 0.2

The base: an own database, recording the values you choose, and a first plan in Shadow (it calculates but does not steer).

### 0.2.13 — Shadow planner works without flows

_6 December 2026_

**New**

- New permission homey:app:com.gruijter.powerhour: the app now gets prices directly from the Power by the Hour app (read only).
- The Data tab shows how prices and solar forecast were read.
- A source probe on the Data tab shows which ways of getting prices and forecasts answer.
- It tests Power by the Hour, the flow card, the dynamic prices of Homey Energy and Homey's weather forecast.

**Improved**

- For the solar forecast the app first tries the flow card, in two ways (through the token and through the SDK).
- If that fails, it uses the forecast values of the solar device for the coming 3 hours.

**Fixed**

- The shadow planner no longer needs flow cards for prices; Homey does not let an app run them ("Missing Scopes").

### 0.2.12 — Clearer reason when Homey refuses

_5 December 2026_

**Improved**

- When Homey refuses a request, the app now shows Homey's own reason next to the HTTP status.
- You see this for instance on the Data tab under "EMS in shadow".
- This is needed to find out why Homey answers HTTP 403 when the shadow planner asks Power by the Hour for upcoming prices.

### 0.2.11 — A shorter list on the Record tab

_5 December 2026_

**Improved**

- The Record tab now shows by default only devices and values the app can use.
- These are energy, home battery, solar, price and solar forecasts, temperature and weather, heating and gas.
- Phones, lamps without a meter, media and smoke alarms are now behind "Show everything".
- Cost overviews, connection quality and device settings are there too.
- Values you already ticked always stay visible.
- The energy proposal (marked with a star) no longer ticks the meters of cost overviews, because they copy another meter.

### 0.2.10 — More days for the consumption profile

_5 December 2026_

**New**

- The Data tab shows how many days of the profile came from Homey Insights.

**Improved**

- The consumption profile of EMS in shadow now also uses hourly values from Homey Insights, from before the app recorded.
- The profile therefore has more days to learn from, for both working days and weekends.

### 0.2.9 — Three battery modes and shadow planning

_5 December 2026_

**New**

- The battery has three modes: Self-consumption (with AI), Self-consumption (without AI) and Homey control.
- "With AI" is the manufacturer's AI schedule, as before.
- "Without AI" is the battery's own control based on the meter, with the AI off (register set from Sunpura).
- EMS in shadow: every 5 minutes the app makes its own plan per quarter hour, but it steers nothing.
- The plan uses a consumption profile learned from the app's own database.
- The Data tab shows the plan, whether each quarter hour matches what the battery was told, and solar forecast against real output.
- For prices and solar forecast the app runs two Power by the Hour flow cards (prices_json, solar_json), the one exception to read-only.

**Improved**

- A control command now answers as soon as the battery confirms it, and the app logs how long each one took.
- The start message now appears on the timeline only after an install or update, or when something failed at start.

### 0.2.7 — Battery results per day

_3 December 2026_

**New**

- The Data tab shows for the last 7 days what went in and out of the battery on the AC side.
- It puts this next to what the battery itself reports.
- For this you need to have chosen an extra AC meter for that battery.
- You also see solar on the DC side, stand-by draw while the battery is idle, and state of charge at start and end.
- A raw efficiency is shown as well: AC out ÷ (AC in + PV-DC).

### 0.2.6 — Choose your sources per role

_released together with 0.2.7_

**New**

- On the new Sources tab you choose per role which device the app uses.
- Energy roles: grid meter (with a reserve), an optional extra AC meter per battery, and solar panels (AC side, or DC on the battery).
- Other roles: electricity price, one or more solar forecasts, and temperature at the battery, ambient and outdoors.
- The app suggests a choice from your devices and remembers since when each source has been used.
- Devices from Power by the Hour copy another meter, so they are offered for price and forecast, never as a source of energy.
- Whatever fills a role is recorded automatically.
- Under "What can the app do now?" you see what each role makes possible, or what you miss without it.

**Improved**

- The store texts no longer mention the AECC platform.
- The discovery and the diagnostics marker have new names (BATTERY_DIAGNOSTICS).

### 0.2.5 — History of replaced devices, storage estimate

_released together with 0.2.7_

**New**

- If you merged an old device into its successor, its Homey Insights history now comes along too.
- The Record tab estimates the storage needed to keep raw minute values for 30, 90, 180 or 360 days.
- You see this for your current choice and for only the energy values marked with a star.
- It also shows what the summaries add per year and how much space is free, with a warning when space gets tight.

**Improved**

- Power values without their own Insights log are now filled from energy_power, Homey's log for a device's power.
- Values that had no log earlier are checked again.
- The old aecc_* definitions are removed; all devices of this app have used the new names since 0.2.1.

### 0.2.4 — History from Homey Insights

_3 December 2026_

**New**

- The app fills in what Homey Insights still has of each recorded value, from before the app recorded it itself.
- This starts a few minutes after the app starts, and the app only reads.
- You get values per hour for the last 14 days, and per 6 hours before that.
- It goes back through this year, and last year when the values reach that far.
- These are Homey's averages, so they get their own table (insights) and are never mixed with the app's own measurements.
- After a restart the app continues where it was; values you tick later are filled in on the next start.
- The Data tab shows the progress, and the export also offers the new table.
- If Homey answers in a form the app does not recognise, it stops and shows the answer instead of storing it.

### 0.2.3 — Merging devices now works

_3 December 2026_

**Improved**

- The Merge button now asks for confirmation in the page itself and shows the result there and above the list.

**Fixed**

- Merging did nothing: the confirmation dialog appeared, but the merge was never sent.
- Old value names are now converted after the app's own devices have started, during the first 10 minutes at most.
- Before, this ran at the very start, when Homey did not yet show the values of those devices.

### 0.2.2 — One continuous series per value

_3 December 2026_

**New**

- The Record tab lists devices that have recorded values but are no longer usable in Homey, such as the AECC app's battery.
- Pick the device that replaced it, and all its recorded values move there for good.
- This way state of charge or charged energy, for example, becomes one continuous series.
- A clean stop of the app is now written to the database (app_stop), so you can tell it from a crash.

**Improved**

- Values recorded under an old name, such as aecc_min_soc, automatically continue under the new name when the app starts.
- On the Data tab you can fold the last values per device open and closed.
- The database size shows the write-ahead log (WAL) separately, and bytes per row now counts every table.
- The download link of the export opens in a new tab, with a hint.

### 0.2.1 — New names and a check when adding

_3 December 2026_

**New**

- When you add a battery from the discovery list, the app first checks that it really answers as a battery.

**Improved**

- The devices are now called Home battery and Home battery PV input.
- Four values have new internal names: battery_min_soc, battery_max_soc, battery_last_update and battery_wifi_signal.
- Existing devices are moved over automatically when the app starts, with their current values.
- If you use these values in a flow, the Record tab or an export, use the new names from now on.
- The message when the battery cannot be reached now explains that the battery allows only one connection at a time.

**Fixed**

- Another device on your network, such as a Sunpura P1 meter, can no longer be added as a battery by mistake.

### 0.2.0 — Own database and a Record tab

_1 December 2026_

**New**

- The app keeps its own database on your Homey (SQLite, with plain files as automatic fallback).
- On the new Record tab you tick which values the app records once a minute.
- Examples are the P1 meter, the battery's smart plug, solar and temperatures.
- Values are stored when they change and summarised per quarter hour, hour and day.
- Raw minute values are kept for 90 days (adjustable); the summaries are always kept.
- New permission homey:manager:api: the app reads your other devices through Homey, but sends nothing to any device.
- The Data tab shows the database: storage layer, size, growth, last values and memory.
- You can export the data as CSV through the app itself, for signed-in users only.

**Improved**

- Changes in the battery's control registers are now stored in the database too.

<a id="series-01"></a>

## 0.1

The start.

### 0.1.0 — First version, with read-only diagnostics

_29 November 2026_

**New**

- First version of Home Battery Manager (nl.syscheck.ems), based on AECC Battery 1.2.4 by StekkerDeal (MIT licence).
- It has the same drivers, capabilities, flow cards and device settings as that app.
- Diagnostics on the Data tab of the app's settings page; they only read and change nothing.
- The diagnostics run a self test at start and show which telemetry fields the battery sends.
- The app regularly reads the battery's control registers and records what changes.
