# HBM for Sunpura

**English** | [Nederlands](README.nl.md)

HBM is short for Home Battery Manager: a Homey app (`nl.syscheck.ems`) that works out, for every quarter of an hour, what a Sunpura home battery should do: charge
while electricity is cheap or the sun is out, hold, or supply the house when the price is high. It reads your dynamic prices
from Homey Energy, learns how much power the household uses, makes its own solar forecast, and explains in plain words why it
chose what it chose. It talks to the battery over your own network, without the cloud.

**What you need:** a Homey with local apps (not Homey Cloud), a contract with dynamic electricity prices, and a meter for
the grid in Homey, such as a P1 meter; see [Requirements and limits](#requirements-and-limits). The app starts in Shadow:
it only makes a plan. It steers your battery only once you switch Live on; see [Status](#status) and
[Disclaimer](#disclaimer).

<p align="center">
  <img src="assets/images/xlarge.png" alt="A Sunpura home battery with three modules against a wooden wall, in the evening" width="640">
</p>

> **Fork notice.** This app started as a fork of [AECC Battery](https://github.com/StekkerDeal/aecc-battery-homey) by
> [StekkerDeal](https://stekkerdeal.nl/). Version 0.1.0 was AECC Battery 1.2.4 with a new app id (`nl.syscheck.ems`), name and
> author. The battery connection, the battery and PV input drivers, pairing and the battery's flow cards come from that app
> and stay under its MIT licence as they were in AECC Battery 1.2.4; later changes by SYSCheck in those files fall under PolyForm Noncommercial. The planning, steering, settings page, widgets and the Smart Socket and P1 meter drivers were
> written for this app and fall under the PolyForm Noncommercial licence; see [Licence](#licence). Do not run this app and
> AECC Battery against the same battery at the same time: the battery accepts one local connection.

## Status

- **Experimental, in development.** What changed per version is in the [changelog](CHANGELOG.md). How to install it is at
  [Install](#install).
- **Tested on one device.** A single Sunpura S2400 (the first version) in one household. Shadow has run for weeks; steering in Live is recent.
  Expect rough edges. For every other battery the app says that it is not tested or not supported, and Live then asks for a
  tick first; see [Tested, not tested, not supported](#tested-not-tested-not-supported).
- **It steers real hardware.** In Live the app commands charging and discharging on a grid-connected battery. Use it at your
  own risk; see [Disclaimer](#disclaimer).
- **It starts in Shadow.** After installation the app only plans and compares. It steers only after you switch Live on.
- **Independent.** This app is not made by Sunpura.
- **Aimed at the Netherlands.** The price calculator, the energy tax and the rules for feeding in are
  Dutch. The app may work in other countries where Homey Energy gives dynamic prices, but that has not been tested.
- Languages: English and Dutch.

## For whom, and how to begin

If a home battery is new to you, take your time. Let the functions sink in, and read the explanations on the pages and on
the Help tab before you change settings or switch Live on. Nothing is lost by leaving the app in Shadow for a while.

- **The aim is understanding.** The app is meant to show what your house does and how electricity behaves over a day. A home
  battery is not so much a way to earn money back as an investment in insight: knowing what a day, a week, a month and a
  year cost, and keeping those costs as low as possible.
- **To measure is to know.** The more Homey knows about your use, the better the insight and the more efficiently the
  battery can work. A meter on the grid connection is the base; every extra meter and smart plug that Homey knows adds
  detail, such as the runs of big consumers and the standby use.
- **The app learns first.** The plan rests on what the app's own database has received. What it needs for that, it records
  every minute by itself: your meters, and the power and the charge of the battery. Under Set up, Recording you choose which
  other values it records. For the time before its own recording began, the app takes over the history Homey
  Insights has for those values: averages per hour for the last 14 days, and per 6 hours for this and the previous calendar
  year. Expect the plan to improve over the first days and weeks.
- **The database grows.** Minute values are kept for 90 days unless you choose otherwise (1 to 3,650 days, Set up, Recording); the
  summaries per quarter-hour, hour and day are always kept. Depending on how much you choose to keep, that is years of useful
  data. Set up, Recording shows an estimate of the storage it takes. Under Help, System you export it as CSV, per table and period (summaries over long periods, raw minute values at most 2 days at a time). Switch Extended on for both.
- **The data stays local.** The database is on your own Homey. Nothing of it is sent anywhere; see [Privacy](#privacy).

## Support and direction

The author intends to support this app for as long as possible and to fix bugs that are reported. The choice is deliberately
for stability in the long run rather than for many functions. For that reason the focus is, for now, on the Sunpura line
only. Other brands that share the protocol may work (see [Supported devices](#supported-devices)), but they are not what the
app is tuned and tested for.

## What it does

- Makes a plan per quarter of an hour, for today and tomorrow, and recomputes it every 5 minutes.
- Uses the dynamic electricity prices of Homey Energy, including your own cost formula. No flows and no other app are needed.
- Is made for Dutch energy contracts: a price calculator for 16 Dutch dynamic suppliers, the Dutch energy tax, and the
  feed-in price of each supplier.
- Learns the use of the house over the day, the standby use and the runs of big consumers from the meters and smart plugs
  Homey already knows.
- Makes its own solar forecast per roof plane, with weather from Open-Meteo, and corrects it with what was measured.
- Offers seven strategies and a manual weekly schedule.
- Explains every block of the plan in words, and shows afterwards what a day cost: measured, according to the app, with
  self-consumption only (the battery follows your house, zero on the meter) and without a battery.
- Guards the circuit the battery is on, and falls back to self-consumption when something is wrong.
- Shows it all on a settings page with five tabs and in 9 dashboard widgets, and sends messages to the Homey timeline or to a
  flow card.

## How it works

### 1. The plan

Every 5 minutes the app takes the prices, the expected use of the house, the expected sun and the state of the battery, and
computes what the battery should do in each quarter-hour until tomorrow midnight: self-consumption, charge from the grid, hold,
keep a backup reserve, or discharge. The plan is shown as a sentence, as a drawing and as a list of blocks, each with the
reason. The drawing says why too: the price at which it charges, the price when your house uses that power, and what that
earns per kWh.

<p>
  <img src="docs/images/plan-chart.png" alt="The Today tab, the day of your battery: at the top a band with what it does, below it how full it is with the power price behind it, and the sun with the expected use; measured until now and planned after it (pale here: in Shadow the app does not carry out the plan)" width="380">
  <img src="docs/images/plan-blocks.png" alt="The Today tab, the blocks of the plan for today and tomorrow: times, what the battery does and how full it is then" width="380">
</p>

### 2. Off, Shadow or Live

| Mode       | What the app does                                                                               |
| ---------- | ----------------------------------------------------------------------------------------------- |
| **Off**    | Does not plan, does not steer                                                                   |
| **Shadow** | Plans and compares; another app, the battery or the AI steers                                   |
| **Live**   | Plans and steers the battery; when it sees a problem, the battery goes back to self-consumption |

In Off and in Shadow the planner writes nothing to the battery. There are exceptions, all under your control: the circuit
guard, if you allowed it to step in while the app does not steer (off by default); a lower or upper charge limit that you
change under Set up, Battery; the one-time switch to self-consumption when you leave Live; and anything you do yourself with the
battery device or its flow cards. Shadow is meant for watching for some days how the plan compares with what really happened.

In Live the app follows the plan every 5 minutes and checks for overload every minute. When the plan chooses
self-consumption, and on a fall-back, you choose what the battery does: **Self-consumption (without AI)**, where the battery
only follows the meter (recommended with Live), or **Sunpura AI**, where the battery follows its own schedule.

<p>
  <img src="docs/images/steering-mode.png" alt="Steering card with the modes Off, Shadow and Live, here with the circuit guard allowed to step in" width="380">
  <img src="docs/images/overview-now.png" alt="The five tabs with the Today tab open: what the battery does now, why, how full it is and who steers" width="380">
</p>

### 3. Safeguards

- **Interlock.** Live is refused when another control system is switched on or its switch cannot be read, when no such switch is chosen and you have not
  answered “Does anything else steer this battery?” with No, when the battery is not connected, or when there is more than one battery
  or a Master with Slaves.
- **Before Live.** Live can be switched on only when the app knows whether the battery has a circuit of its own in the fuse
  box and which main connection the house has, when it has seen the grid meter move, and when Homey gives the prices in
  euro. What is missing it asks or explains at that moment. On a Homey Pro of 2016 to 2019 Live is not possible: it probably
  has too little memory for this app. If Live was on before an update, it stays on.
- **Guard and fall-back.** The app hands the battery back to self-consumption when the battery data is older than 2 minutes,
  when steering has not run for 15 minutes, or when the measured power differs by more than 150 W from the command for 8 minutes or more. The app then goes back to Shadow by itself and puts a
  message on the timeline. There are two exceptions. A battery at 10 % or less may charge slowly for an hour at most. From
  90 % on a battery that is charging may pause: the app charges on until it is really full.
- **No plan.** When the app cannot make a plan, for example because there are no prices, it sets the battery to
  self-consumption. Live stays on, and the app goes on by itself as soon as there is a plan again. When only the prices
  of tomorrow are not there yet, from 15:00 the plan works with an estimate from the past weeks, and says so. When an
  hour is missing in the prices, the app estimates it from the hours beside it. It never sells on an estimate.
- **Battery out of reach.** The battery keeps its last command and Live waits. Once it is back Live goes on. If it had to
  charge or hold, only when it was away for a day at most. If it lost its command, for example because its power was off, the
  guard sees that within about 10 minutes and falls back.
- **No grid reading any more.** When the meter for the grid drops out while Live steers, the app goes on with the plan. You
  get a message, usually within a quarter of an hour, and one more when there is a reading again. Until then the app cannot
  see whether too much power comes from the grid, unless the battery reads a meter itself.
- **Circuit guard.** For a battery that shares a circuit with other devices, the app checks once a minute and lowers or
  pauses charging so the circuit stays under its breaker (10, 13, 16, 20 or 25 A). It acts in Live, and in Off or Shadow only if
  you allow it.
- **Grid connection.** A check every minute stops the charging when the whole house would take more than your main
  connection can carry (with 1 x 25 A about 5.2 kW). You choose that connection under Set up, Fuse box; Live asks for it the
  first time. “I do not know” counts as 1 x 25 A, the smallest usual one in the Netherlands. With three phases the app does
  not look at each phase: it assumes that all your house uses runs over the phase of the battery, even when your solar
  panels feed another one (as long as Homey measures them). That is safe, but it may charge less than possible. Until
  you choose, the app assumes 1 x 35 A.
- **Battery protection.** The app recognises the battery's own protective charge at a very low state of charge.

## Strategies and weekly schedule

| Strategy                                      | In short                                                                                         |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| **Lowest bill (recommended)**                 | Works out per quarter-hour what costs least: charge from the grid, hold or deliver to the house  |
| **Zero on the meter**                         | The battery only follows the smart meter; it ignores the price and does not charge from the grid |
| **Charge cheap, otherwise zero on the meter** | Charges from the grid in the cheap hours; outside those the battery follows the smart meter      |
| **Trade with the grid**                       | Like Lowest bill, but may also sell to the grid when each kWh earns at least a minimum profit    |
| **Hold**                                      | Under “More choices”: the battery delivers nothing and does not charge from the grid             |
| **No charging from the grid**                 | Under “More choices”: delivers to the house or holds; only the sun charges the battery           |
| **No discharging**                            | Under “More choices”: holds or charges from the grid; delivers nothing to the house              |

**Store the sun while holding** (Steering tab, off by default): while the plan holds the battery, it does not
follow the meter and the solar power you have left over goes to the grid. With this option the app then switches the battery
to self-consumption without AI after 2 minutes with 100 W or more to the grid, and back when the house is short of power. Close to
the backup reserve, or when the last few times cost more charge than they brought, it takes 400 W. Below the reserve it
does not begin. When the
charge drops 1 %, it holds again. It can discharge for a few minutes when the sun goes, switches at most 6 times an hour, and does not work with more than one
battery. If the battery's plug then stays stuck at an old value, you get a message, and the app goes by the charge of the
battery. **Not measured yet:** whether the battery really stores solar power from the roof in that mode. Help, System lists the last 20
times, with what went into the battery and out of it. If the app cannot reach the battery while it stores the sun, the battery
stays in that mode and also helps the house until the connection is back. With a slow battery whose settings cannot be read back,
watch it for a day first. It only pays off when power you feed in earns less than power you buy costs; for most people in the
Netherlands that is so.

**Charge an empty battery a little within a day** (Steering tab, on by default, only in Live): at 10 % there is little
left in the battery, and it uses some power itself; after a day or two it can be completely empty. When the battery has been
empty for 12 hours and the plan, the weekly schedule, Charge tonight or the sun does not charge it within 24 hours after it
was empty, the app charges it by about 0.5 kWh: at most 1,200 W, usually for half an hour, at the cheapest time before those
24 hours are over. When the plan itself charges the battery from the grid within 6 hours after that time, the app waits for
it and tells you when that is; 30 hours after the battery ran empty, the app charges it anyway. That comes from the
grid, even with a strategy that otherwise does not charge from the grid. There are at least 20 hours between two times, or
fewer when the cold or a busy circuit left little room. The app stays under what the circuit in the fuse box, the cold
and Peak shaving allow. When the battery takes nothing, the app stops charging, tells you, and tries again a day later.
Worked out with the prices and the use of one house: about 20 times in 106 winter days, less than € 1 in all. With a fixed
power price or Zero on the meter it can be almost every day in winter.

**Peak shaving** (Steering tab, off by default): you set a limit for what the house may take from the grid
(1,500 to 17,000 W, 3,000 W to begin with). When charging the battery from the grid would take the house over it, the app
lets the battery charge less: house and charging together stay 200 W under the limit. It looks every minute, lowers at once,
raises at most every 10 minutes and stops charging when less than 300 W is left. The plan takes the limit into account beforehand
and chooses more quarter-hours to charge in when needed, so with a low limit charging takes longer. A charge power you fix
yourself in the week schedule is left alone, and the circuit in the fuse box always comes first. The app only acts in Live; in
Shadow it works it out on paper. **Also help while holding** is only counted on paper in this version: Help, System shows what
it would have brought, but the battery gets no command for it. The figure without this function is
an estimate. Peaks of a few minutes are over before a battery follows. It does not work yet with more than one battery in
use, or with a Master and Slaves. In
the Netherlands Peak shaving does not lower your bill now; in Flanders you pay for your highest quarter of an hour, so there
it can help. **It does not protect a fuse** and is no reason for a smaller grid connection.

With the **Weekly schedule (manual)** you fix blocks per weekday or for one date, per quarter-hour: charge at a power, discharge
at a power, or a strategy. The plan works around the blocks. It works in Shadow (on paper only) and in Live.

<p>
  <img src="docs/images/steering-strategy.png" alt="Strategy choice: Lowest bill, with explanation" width="380">
  <img src="docs/images/steering-week.png" alt="Weekly schedule with one block on weekdays from 17:00 to 20:00" width="380">
</p>

## The settings page, tab by tab

At the top are five tabs, and below them the mode of the app (Off, Shadow or Live) and the switch **Extended**. With that
switch off (Simple), as in a new installation, you see what your battery does, why, what it brings and what you can set, with all the
explanation: what matters most is open, the rest is one line that says how it stands, and a tap opens it. Extended adds the
lists and numbers for those who want to know more, and most parts are open; **Open all** opens a whole sheet, **Close all** folds it
up, and the app remembers that.

| Tab                  | What you find there                                                                                                                                                                                                                                 |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Today**            | What the battery does now and why; what it cost or saved in the past days; the first steps; the day of your battery, with the price, the sun and the use; sun, price and weather; today so far; at the end the buttons to arrange something at once |
| **Steering**         | Off, Shadow or Live, the strategy, the backup reserve, the weekly schedule and Not at home                                                                                                                                                          |
| **Insight, Costs**   | Price per quarter-hour, whether charging pays today, what your power cost and where the difference with no battery comes from, what each strategy would have cost, the year overview                                                                |
| **Insight, Battery** | The state now, the measured efficiency from full to full, what went in and out per day, week, month and year                                                                                                                                        |
| **Insight, Sun**     | Expected and measured sun, the weather, how well the forecast fits, solar advice                                                                                                                                                                    |
| **Insight, Devices** | Big consumers with the cheapest moment to start, standby use, use per device, peaks that no plug sees                                                                                                                                               |
| **Insight, Report**  | A day, week, month or year in plain sentences, charts and tables, to read, print or keep, and the ticks for an alert when it is ready                                                                                                               |
| **Set up**           | A list with how each part stands; a tap opens it                                                                                                                                                                                                    |
| **Help**             | Search in all the explanation, whether the app works, what to do when something goes wrong, the explanation of the cards, the terms and the widgets, and why this app exists                                                                        |
| **Help, System**     | With Extended: diagnostics of the batteries and the app, read only, and the CSV export. Writes nothing to a battery                                                                                                                                 |

| Set up                | What you find there                                                                                              |
| --------------------- | ---------------------------------------------------------------------------------------------------------------- |
| **Battery**           | The numbers the plan works with, such as the limits and powers of the battery                                    |
| **Meters and sun**    | Which Homey device measures what, the roof planes for the solar forecast, the location for the weather           |
| **Power contract**    | Your supplier, the calculator for the price formula, the feed-in                                                 |
| **Fuse box**          | The circuit of the battery (its own or shared, and with which plugs) and your main connection                    |
| **Devices and lamps** | What each plug is, lamps without a meter, replacing a plug or meter                                              |
| **Messages**          | Per kind of message: Homey timeline, a flow card, or both (plan in words, day and week report, problems, advice) |
| **Recording**         | Which values the app records every minute in its own database (with Extended)                                    |
| **Display**           | Simple or Extended, light or dark, and on which day a week begins                                                |
| **Backup**            | Save everything of the app in one file, check such a file, and restore it                                        |

**A question from the app.** When the app has a question for you, for example whether a new plug belongs to a device it knows,
you see that question on the Today tab, with a button to the place where you answer it. Choose **Later** and it does not come
back there.

A week starts on Monday, as the official (ISO) week does. At **Set up, Display** you can choose Sunday; the battery totals,
the costs per week, the reports, the weekly schedule and the day of the week report all follow it.

**In a wide window.** On a computer, in a browser, the button at the top opens the same page in a wide tab of the browser,
with more room for charts and forms. That tab has no access of its own: it uses the login of the page in Homey, so the
Homey tab has to stay open. There is no extra login, key or address, and the app has no route for it. The tab lets go of
the Homey window as soon as it opens, so another website you visit in it later cannot reach Homey that way.

The button is there at my.homey.app and in Homey's own web app on your home network (`http://192.168.1.20:4859/web`, with
the IP address of your Homey). From the home network the tab opens at the secure address of that same Homey
(`https://192-168-1-20.homey.homeylocal.com:4860`), so the browser keeps it apart from the login of the web app. Some
routers block that address; then there is no button, but a line that says why, with a button to my.homey.app.

<p>
  <img src="docs/images/overview-chart.png" alt="The Today tab, the same drawing from now through tomorrow, with one scale for the price" width="380">
  <img src="docs/images/prices-ruler.png" alt="Price ruler showing whether charging pays today and tomorrow" width="380">
</p>
<p>
  <img src="docs/images/costs-chart.png" alt="Insight, Costs: the costs per day, measured, with the app, with self-consumption only and without a battery" width="380">
  <img src="docs/images/battery-now.png" alt="Insight, Battery: the state now and the measured efficiency from full to full" width="380">
</p>
<p>
  <img src="docs/images/sun-forecast.png" alt="Chart of forecast against measured solar energy per day" width="380">
  <img src="docs/images/devices-standby.png" alt="Standby use of the house per night, split per smart plug" width="380">
</p>

The screenshots on this page show example data from a test set, not live figures. More pictures are in
[`docs/images`](docs/images).

### Honest figures

The app does not promise a saving. It measures. Insight, Costs compares each day with the same day without a battery,
counts the battery's own use and the losses of charging and discharging separately, and says so when a day was dearer with
the battery than without. Every night the app plans yesterday again to see which setting would have done better.

### Other things worth knowing

- **Big consumers.** The app learns the runs of appliances on recorded smart plugs and looks for the cheapest start. It is
  read only: the app never switches a plug by itself.
- **Replacing a plug or meter.** “Replace with…” under Set up, Devices and lamps moves the readings, the settings and the tasks of a smart
  plug or meter to the one that took its place. The app first checks whether the new one fits, shows what goes along and
  asks. The readings are put together; that cannot be undone.
- **Peaks without a plug.** Short, large use that the smart meter sees and no plug does. You can give such a peak a name.
  When a new plug seems to measure that device, the app asks whether it is the same one.
- **Not at home.** The app then works with the use of an empty house, charges less from the grid, and does not learn from
  those days.
- **Price calculator.** Helps to set the cost formula in Homey Energy for 16 Dutch dynamic suppliers: ANWB Energie,
  Budget Energie, easyEnergy, Eneco, EnergyZero, Frank Energie, Greenchoice, Hegg Energy, NextEnergy, Oxxio, Pure Energie,
  Quatt Energy, Tibber, Vandebron, Vattenfall and Zonneplan. Another supplier can be filled in by hand.
- **Feed-in per supplier.** The plan and the comparisons use what your supplier pays for feeding in, per quarter-hour.

### Backup

At **Set up, Backup** you save all your readings and settings in one file (`.hbm`), and you put such a file back.

- **Making one** is done on a computer. _Save the file_ opens a tab that saves it, because a page inside Homey cannot save a file. On a slower Homey it can
  take a quarter of an hour; the app keeps working meanwhile.
- **Checking it** is choosing the file once more on the normal page. The app then checks whether it arrived whole. Nothing
  changes, and after that you know whether the backup is good.
- **Restoring** puts your old days and your current days together: nothing counts twice, no day is lost. It works on the
  same Homey only, even after the app was removed and installed again. You restart the app once; then it is in Shadow, and
  the first time you switch Live on again yourself. If something goes wrong, the app goes back to how it was. Where you
  have given another answer about the fuse box since, the more careful one of the two stays.
- **What is not in it:** what Homey itself keeps. After removing the app you add its devices again (the app says which of
  their settings you had changed), choose the battery again in flows with a card of it, and the lines in Homey Insights
  start anew. Switch the app to Shadow before you remove it: otherwise your battery goes on with its last command, charging
  included.

The file shows when somebody is at home, and sometimes where you live, so keep it to yourself. There are no passwords in it.

## Widgets

Nine dashboard widgets, each in a light and a dark theme.

<table>
  <tr>
    <td align="center"><img src="docs/images/widget-energy.png" alt="Energy widget with power flows between sun, grid, house and battery" width="250"><br><b>Energy now</b></td>
    <td align="center"><img src="docs/images/widget-flows.png" alt="Energy flows widget: where the power goes right now" width="250"><br><b>Energy flows</b></td>
    <td align="center"><img src="docs/images/widget-battery.png" alt="Battery widget with charge, the plan and live figures" width="250"><br><b>Home battery now</b></td>
  </tr>
  <tr>
    <td align="center"><img src="docs/images/widget-plan.png" alt="Energy plan widget for the next 24 hours" width="250"><br><b>Energy plan</b></td>
    <td align="center"><img src="docs/images/widget-prices.png" alt="Prices widget with the price now and the cheapest two hours" width="250"><br><b>Electricity price</b></td>
    <td align="center"><img src="docs/images/widget-cost.png" alt="Cost widget: price per kWh per day, with and without a battery" width="250"><br><b>What a kWh cost</b></td>
  </tr>
  <tr>
    <td align="center"><img src="docs/images/widget-sun.png" alt="Sun widget with today's yield, the forecast and the weather" width="250"><br><b>Sun</b></td>
    <td align="center"><img src="docs/images/widget-appliances.png" alt="Big consumers widget with the best start time per device" width="250"><br><b>Big consumers</b></td>
    <td align="center"><img src="docs/images/widget-base.png" alt="Standby use widget with the always-on power per night and per plug" width="250"><br><b>Standby use</b></td>
  </tr>
</table>

## Supported devices

### What the app adds to Homey

The app has four kinds of device. AECC Battery, the app this one started from, has the first two; the Smart Socket and the
P1 meter were written for this app, so more of the Sunpura line can be read in Homey without another app.

| Device                       | Driver    | Class        | In AECC Battery | How it connects                                                 | What it is                                                                                        |
| ---------------------------- | --------- | ------------ | --------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| **Sunpura home battery**     | `battery` | `battery`    | Yes             | Local network, TCP port 8080; found by search or by IP address  | The main device: state of charge, power, energy totals and all control                            |
| **Sunpura battery PV input** | `pv`      | `solarpanel` | Yes             | Through its battery; you pick the battery                       | The solar panels connected to a battery you already added, counted as production in Homey Energy  |
| **Sunpura Smart Socket**     | `plug`    | `socket`     | No              | Through its battery; you pick the battery and the socket        | The Sunpura Smart Socket coupled to the battery in the manufacturer's app: power and on or off    |
| **Sunpura P1 meter**         | `p1meter` | `sensor`     | No              | Local network, its own web page (port 80); search or IP address | The Sunpura P1 meter, or another P1 meter with the same kind of web page: grid power and counters |

- The PV input and the Smart Socket do not open a connection of their own: they use the session of their battery, and they
  are unavailable while that battery is. Add the PV input only if panels are connected to that battery.
- The Smart Socket is read through the battery by default, and is then read only. Couple it to the battery in the
  manufacturer's app first, with its communication set to “tcp”. It can also be read directly; see
  [Smart Socket: through the battery or directly](#smart-socket-through-the-battery-or-directly).
- The P1 meter is read only: one request to the meter's own web page per reading, every second or every 10 seconds
  depending on the smart meter (or an interval you choose). It is excluded from Homey Energy by default, because it usually
  measures the same grid connection as another meter; on Homey before 13.6.0 exclude it by hand in the device's Energy
  settings.
- What each device shows is listed under [Capabilities](#capabilities).

### Smart Socket: through the battery or directly

The setting “Connection” of the device decides how the app reads the plug. In the manufacturer's app the plug has the
matching setting for its communication; the app cannot change that one.

|                                       | Through the home battery (default, recommended)                                                 | Directly                                                                   |
| ------------------------------------- | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Communication of the plug             | “tcp”                                                                                           | “http”                                                                     |
| Needs a battery in Homey              | Yes                                                                                             | No: a plug without a battery can be added this way                         |
| Shows                                 | Power, on or off                                                                                | Power, on or off, voltage, current, energy                                 |
| Switching from Homey                  | No                                                                                              | Only when you turn on “Switching from Homey” in the settings of the device |
| Who can read and switch the plug      | The battery, and whoever uses the manufacturer's app                                            | Any device on your home network: the plug asks for no password             |
| When the plug is on the other setting | The battery repeats old values; the app says so within minutes when it finds the plug on “http” | The connection is refused; the app says so                                 |

- **Status of “Directly”.** Built from the manufacturer's integration document of 22 December 2026 and from what a real
  plug (SPlug-EC01) answered that day: its readings, and a command to switch on. Switching off has not been tried on a real
  plug yet, and the document names no minimum firmware. When you choose it, the app first reads the plug once and refuses
  with the reason when that fails; nothing changes then.
- **Address.** Leave the IP address empty and the app looks for the plug by its serial number, also after it gets another
  address. Or enter the address your router shows. Only addresses of a home network are accepted. At every reading the app
  compares the serial number, so another device at that address is never shown and never switched. When a plug with an
  address you entered does not answer for a minute, the app also looks where the network shows that serial number.
- **Every 10 seconds** the app reads the plug, one request at a time. Without an answer for a minute the device is
  unavailable, with the reason. The same when everything it measures, the voltage too, stays exactly the same for 10
  minutes: the voltage of a working plug always moves a little, so those values are stuck. A plug that is off and measures
  less than 1 W is left alone: whether its voltage still moves then has not been measured.
- **Set to “http” while the app reads through the battery?** A plug on “http” announces itself on the network. The app then
  asks it once a minute (reading only) and, when it answers and the battery's values stand still, the device and tab
  Today say what to choose. Nothing changes by itself.
- **Going back to “tcp”**: first change the plug in the manufacturer's app and couple it to the battery again if needed,
  then choose “Through the home battery”. The app refuses that as long as no battery reports this plug. Voltage, current
  and energy then disappear from the device; its power history stays.
- **Switching** is off by default, because switching off cuts the power to everything behind the plug: even when you tap
  the tile by accident, and in a flow that turns everything off. When you turn it on, the device gets Homey's own on/off
  button with Homey's own flow cards for it. Only you and your flows use it; the plan, the circuit guard and the rest of the
  app never switch the plug. After a command the app reads the plug, for about 5 seconds until it is as asked, and shows what the plug itself says.
  When it does not answer, the device shows “unknown” and the command is not repeated.
- Homey has a setting “Always on” for sockets with an on/off button: Homey then refuses to switch the socket off. Useful
  for a freezer.

### Tested, not tested, not supported

The app was built and measured with one battery. The manufacturer advises the same: keep the S2400 as the reference, and test
other models, other firmware and batteries that work together separately before calling them supported.

| Status            | Which battery                                                                                                                                                                                                                                                                                                                                                                | What it means                                                                                                                                                                                                               |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Tested**        | One Sunpura S2400 on its own, of the first version, with firmware 1.4.9.9.9.3.8                                                                                                                                                                                                                                                                                              | Planning and steering were built and measured on it. The app asks you nothing extra                                                                                                                                         |
| **Not tested**    | The Sunpura models S2400 AC, S4800, U6000, U6000 AC Pro and U8000 AC; a Sunpura of which the app does not know the model; batteries that work together (Master and Slave); an S2400 with other firmware, or of which the app does not know the firmware; the improved S2400 that Sunpura sells since 19 November 2026 (software version 6.31-1.20 in the manufacturer's app) | May work well, but nobody has measured it with this app: not whether the data is read correctly, not whether a command is followed correctly, and not whether the limits for charging and discharging are right             |
| **Not supported** | Batteries of other brands (the choice “Another brand”)                                                                                                                                                                                                                                                                                                                       | You can add them, but the plans, limits and charge tables were made for Sunpura. For these batteries [AECC Battery](https://github.com/StekkerDeal/aecc-battery-homey), the app this one started from, is the better choice |

**The tick.** When your battery is not tested or not supported, adding it shows what we know and what we do not, and you tick
a box to go on. The same tick is at the model under Set up, Battery, and in the question when you switch Live on.

- Without the tick Live cannot be switched on. Off and Shadow always work.
- You set it once per battery. The app keeps the date, the model and its own version. If you later choose another model that
  was not tested, it asks again. When you switch Live on again later, the question mentions it briefly.
- If Live was already on when you updated the app, Live stays on. The question is then on the Today tab, under “Do I have to do
  anything?”.
- The tick only means that you have read this and take the risk. It changes nothing in what the app does, and nothing in the
  [Disclaimer](#disclaimer) or the [Licence](#licence).
- With one S2400 on its own that has the tested firmware you see none of this. If the app does not know your model yet,
  choose it under Set up, Battery.
- The app reads the firmware, but not whether your S2400 is of the first or of the improved version. The manufacturer's app
  shows that: software version 6.31-1.20 is the improved one. Nothing was measured with it yet.
- If you chose Another brand when you added the battery and the model S2400 later, it stays “not supported”. If it is a
  Sunpura, set the brand to Sunpura in Homey, in the settings of the battery.

**How to report a test.** If you have a battery that was not tested, a measuring moment helps us:

1. Leave the app in Shadow. Let the battery first charge, then discharge, and then wait, with the controls of the battery
   device in Homey or with the manufacturer's app.
2. At each of those three, tap **Write diagnostics to log** on the battery device. Every tap keeps one snapshot.
3. Switch on **Extended** at the top, open Help, System, heading Batteries, and tap **Show snapshots**. Copy the text. It holds no serial numbers and no
   addresses.
4. Open an issue ([Issues](../../issues)) with the brand, the model, the firmware, the text of the snapshots, and what
   went well and what did not.

A model becomes “tested” only after it was measured this way, in Live as well.

### What is in use

| Device type  | Brand   | Model        | Status                                                                                  |
| ------------ | ------- | ------------ | --------------------------------------------------------------------------------------- |
| Home battery | Sunpura | S2400        | The development device of this app. All planning and steering is built and tested on it |
| PV input     | Sunpura | S2400        | In use on the same battery                                                              |
| Smart Socket | Sunpura | Smart Socket | In use in the same household, read through the S2400; “Directly”: see its status above  |
| P1 meter     | Sunpura | P1 meter     | In use in the same household                                                            |

That is one battery in one household. Steering in Live is recent; see [Status](#status).

### Sunpura models the app knows

You pick one of these models when you set up the app, and the app then fills in the capacity and the charge and discharge
power from the manufacturer's product pages and manual. The choice is a description only: it is not proof that the model
works.

| Model        | Status     | Capacity per unit | Largest system    | Charge power | Discharge power (as delivered / maximum) |
| ------------ | ---------- | ----------------- | ----------------- | ------------ | ---------------------------------------- |
| S2400        | Tested     | 2.4 kWh           | 4 units, 9.6 kWh  | 2,400 W      | 800 W / 2,400 W                          |
| S2400 AC     | Not tested | 2.4 kWh           | 4 units, 9.6 kWh  | 2,400 W      | not stated                               |
| S4800        | Not tested | 4.8 kWh           | 3 units, 14.4 kWh | 2,400 W      | 800 W / 2,400 W                          |
| U6000        | Not tested | 6 kWh             | 24 kWh            | 3,500 W      | 800 W / 2,500 W                          |
| U6000 AC Pro | Not tested | 6 kWh             | 24 kWh            | 3,000 W      | 800 W / 3,500 W                          |
| U8000 AC     | Not tested | 8 kWh             | not stated        | 3,680 W      | 800 W / 3,680 W                          |

### Other brands

The battery connection comes from [AECC Battery](https://github.com/StekkerDeal/aecc-battery-homey), an app for plug-in
batteries of several brands that share the same local protocol. So you can add a battery of another brand here too, with the
choice **Another brand (not tested)**. Reading and controlling it may well work, but nobody measured that with this app, and
the planning and steering were not made for it. AECC Battery is the better choice for such a battery; it also says which
brands and models are confirmed.

Fill in the brand when you add the battery, if you know it. A few brands want their commands in a slightly different form;
when the app knows the brand, it takes that into account. That is a precaution, not a confirmation. Other brands on the same
platform will only be considered once this app is tuned as well as possible for Sunpura.

### Aim

The aim is to support the whole Sunpura line. Reports from owners of other models are welcome: what works, what does not,
and the snapshots of Help, System; see “How to report a test” under
[Tested, not tested, not supported](#tested-not-tested-not-supported).

## More than one battery, and Master-Slave stacks

**What this app does.** Every battery with its own IP address is added as its own Sunpura home battery device. Under Set up, Battery,
under Fine tuning (with Extended), the line “More than one battery, or a Master with Slaves?” lists the paired batteries. There you choose
which batteries the app uses, and whether a battery is a Master with 1 or 2 Slaves (a Sunpura parallel system, set up as
one system in the manufacturer's app).

| Situation                    | Plan                                                                     | Live                                                               |
| ---------------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------ |
| One separate battery         | As described on this page                                                | Possible                                                           |
| A Master with 1 or 2 Slaves  | Counts 2 or 3 times the capacity and the power                           | Refused: how the Slaves follow a command has not been measured yet |
| More than one battery in use | Plans with the batteries together and shows what it would do per battery | Refused: the app does not yet steer more than one battery          |

- The app asks before it saves such a choice. If it is on Live at that moment, it stops steering and hands the battery
  back to self-consumption.
- The day comparison, the strategy comparison and the efficiency still count one battery; with more than one battery
  those cards are not right yet.
- When a battery device reports several units, the page says so and points to this setting.
- Live is also refused when the app cannot tell the paired batteries apart. The page then asks you to open the device
  settings of each battery and save them again.

When a battery announces its role on the network, the list you add it from says Master or Slave behind the name, with the
Master first.

**Not tested here.** The app was built with one Sunpura S2400 without Slaves. Everything above for a Master with Slaves or
for a second battery follows from the code and its tests, not from a real stack. That is the reason Live is refused.

**Background from AECC Battery.** The upstream project describes how such stacks behave over the local connection, in its
[README](https://github.com/StekkerDeal/aecc-battery-homey#multi-unit--master-slave-stacks) and in
[issue 24](https://github.com/StekkerDeal/aecc-battery-homey/issues/24), where a stack of three Sunpura units was tried.
In short, according to upstream:

- A stack is added as one device, at the address of the Master, and the Master reports the totals of the whole stack.
- A Slave does not answer on the local connection while it is paired to a Master. Added as a device of its own it shows
  as unavailable.
- A power written over the local connection reaches the Master only. The other units keep following what the
  manufacturer's app last gave them through the cloud. In the issue the Master followed a charge command of 1,000 or 1,500 W alone, at the highest value all three units charged at about 2 kW each, and a command of 0 W did not stop the stack.
- To command every unit, upstream advises to register each unit on its own account with the manufacturer, so that each
  gets its own IP address and can be added as a separate device.
- Two separately registered units that both regulate themselves on the same meter work against each other.

None of this was measured with this app. It does match what the app does: it plans for the whole set and leaves the
steering of more than one unit alone. The battery device's own flow cards and slider remain available; according to upstream they
reach the Master only, so with a stack their use is at your own risk.

## Capabilities

What each device shows in Homey. “Read” means the app only shows the value; “read and write” means you, a flow or the app
can also set it. Capabilities marked “when reported” are added only when the device gives that value.

### Sunpura home battery (12, and up to 3 more when reported)

| Capability               | Name in Homey                        | Unit | Access         | What it shows                                                                                                 |
| ------------------------ | ------------------------------------ | ---- | -------------- | ------------------------------------------------------------------------------------------------------------- |
| `measure_power`          | Battery power                        | W    | Read           | Positive while charging, negative while discharging                                                           |
| `measure_battery`        | Homey's standard name                | %    | Read           | State of charge                                                                                               |
| `battery_charging_state` | Homey's standard name                | -    | Read           | Charging, discharging or idle; idle within 25 W either way                                                    |
| `meter_power.charged`    | Charged energy                       | kWh  | Read           | Total charged, counted by the app from the power                                                              |
| `meter_power.discharged` | Discharged energy                    | kWh  | Read           | Total discharged, counted by the app from the power                                                           |
| `target_power`           | Target power (+ charge, − discharge) | W    | Read and write | The target power, -2,500 to 2,500 in steps of 10: positive charges, negative discharges, 0 holds              |
| `target_power_mode`      | Homey's standard name                | -    | Read and write | Who decides: Sunpura AI, Self-consumption, or Homey control (the command counts)                              |
| `battery_min_soc`        | Discharge limit (%)                  | %    | Read and write | The battery stops discharging at this charge, 5 to 50                                                         |
| `battery_max_soc`        | Charge limit (%)                     | %    | Read and write | The battery stops charging at this charge, 50 to 100                                                          |
| `battery_last_update`    | Last update                          | -    | Read           | Time of the last good reading                                                                                 |
| `button.reset_meters`    | Reset meters                         | -    | Button         | Maintenance action: sets both energy totals to zero, which breaks the history in Homey Energy                 |
| `button.diagnostics`     | Write diagnostics to log             | -    | Button         | Maintenance action: writes what the battery reports now to the app log, without serial numbers and IP address |
| `measure_power.grid`     | Grid power                           | W    | Read           | When reported                                                                                                 |
| `measure_power.backup`   | Backup power                         | W    | Read           | When reported                                                                                                 |
| `battery_wifi_signal`    | WiFi signal                          | dBm  | Read           | When reported                                                                                                 |

While the app is in Live it sets the mode and the target power itself. Do not change them by hand or with a flow at the same
time.

### Sunpura battery PV input (4, and up to 2 more when reported)

| Capability            | Name in Homey    | Unit | Access | What it shows                                                                            |
| --------------------- | ---------------- | ---- | ------ | ---------------------------------------------------------------------------------------- |
| `measure_power`       | PV power         | W    | Read   | What the panels on the battery give now                                                  |
| `meter_power`         | Generated energy | kWh  | Read   | Total generated, counted by the app from the power                                       |
| `battery_last_update` | Last update      | -    | Read   | Time of the last good reading                                                            |
| `button.reset_meters` | Reset meter      | -    | Button | Maintenance action: sets the generated total to zero, which breaks the history in Energy |
| `measure_power.pv1`   | PV string 1      | W    | Read   | When reported                                                                            |
| `measure_power.pv2`   | PV string 2      | W    | Read   | When reported                                                                            |

### Sunpura Smart Socket (2, and up to 4 more when read directly)

| Capability        | Name in Homey         | Unit | Access          | What it shows                                          |
| ----------------- | --------------------- | ---- | --------------- | ------------------------------------------------------ |
| `measure_power`   | Homey's standard name | W    | Read            | What the device on the socket uses now                 |
| `plug_on`         | Plug switched on      | -    | Read            | Whether the socket is on or off                        |
| `measure_voltage` | Homey's standard name | V    | Read            | Only directly                                          |
| `measure_current` | Homey's standard name | A    | Read            | Only directly                                          |
| `meter_power`     | Energy, total         | kWh  | Read            | Only directly; the counter of the plug itself          |
| `onoff`           | Homey's standard name | -    | Read and switch | Only directly, and only with “Switching from Homey” on |

### Sunpura P1 meter (7, and up to 15 more when reported)

| Capability                           | Name in Homey                             | Unit | Access | What it shows                                                       |
| ------------------------------------ | ----------------------------------------- | ---- | ------ | ------------------------------------------------------------------- |
| `measure_power`                      | Grid power                                | W    | Read   | Power on the grid connection; negative while feeding in             |
| `meter_power.consumed`               | From the grid, total                      | kWh  | Read   | Counter of the smart meter                                          |
| `meter_power.returned`               | To the grid, total                        | kWh  | Read   | Counter of the smart meter                                          |
| `meter_power.consumed.t1` / `.t2`    | From the grid, tariff 1 / tariff 2        | kWh  | Read   | Counters per tariff (1 = off-peak, 2 = normal)                      |
| `meter_power.produced.t1` / `.t2`    | To the grid, tariff 1 / tariff 2          | kWh  | Read   | Counters per tariff                                                 |
| `measure_power.l1` / `.l2` / `.l3`   | Power phase 1, 2, 3                       | W    | Read   | When reported, per phase in use                                     |
| `measure_current.l1` / `.l2` / `.l3` | Current phase 1, 2, 3                     | A    | Read   | When reported, per phase in use                                     |
| `measure_voltage.l1` / `.l2` / `.l3` | Voltage phase 1, 2, 3                     | V    | Read   | When reported                                                       |
| `p1_phase_load.l1` / `.l2` / `.l3`   | Load phase 1, 2, 3 (%)                    | %    | Read   | The current of the phase against the phase capacity in the settings |
| `p1_tariff`                          | Tariff now (1 = off-peak, 2 = normal)     | -    | Read   | Which tariff counter is rising                                      |
| `p1_energy_today.import` / `.export` | From the grid, today / To the grid, today | kWh  | Read   | Since midnight, from the counters of the meter                      |

## Requirements and limits

- **Homey** with firmware 12.13.0 or newer, with local apps. The app does not run on Homey Cloud.
- **Dynamic electricity prices in Homey Energy**, with your own cost formula. The app is aimed at the Netherlands; see
  [Status](#status).
- **A meter for the grid in Homey**, for example a P1 meter on your smart meter, chosen under Set up, Meters and sun. From it the app
  learns your consumption; without it there is no plan.
- The battery on the **same network** as Homey, with a fixed or DHCP-reserved IP address, and **TCP port 8080** reachable.
- **One local client per battery.** The battery serves one local connection at a time. This app, the AECC Battery app, a
  Home Assistant integration and another Homey all compete for it. Use one of them per battery.
- **Let one thing steer.** The manufacturer's app does not use that local connection, so it can stay installed. But the
  battery follows the last plan it received, and neither the manufacturer's app nor Homey has priority. Turn Sunpura AI off in
  the manufacturer's app if this app should steer, and do not let flows of your own steer the battery next to it.
  There, on the home screen, tap the work mode under the house, choose standby mode and confirm.
- **No dead-man switch in the battery.** In our test on the S2400 the battery kept carrying out its last command after the
  app had stopped. If Homey or the app stops while the battery is charging from the grid, the battery goes on until it is
  full or until something else gives it another command. The app's guards only work while the app runs. After three stops in
  24 hours that nobody asked for (an update, a restart of Homey or one by you does not count) the app switches Live off and
  tells you; Help, System shows how it stopped.
- **Removing the app? Switch Live off first.** Homey stops an app that you remove at once, and the battery then keeps its last
  command. When you remove only the battery from Homey, the app first sets it back to self-consumption.
- **One battery for steering.** With more than one battery, or a Master with Slaves, the app refuses Live.
- **Shared circuit.** If the battery shares a circuit with other devices, tell the app (Set up, Fuse box) and tick the smart plugs on that circuit. The app can only count devices it can measure.
- **Discharge power.** As delivered the battery feeds in at most 800 W. A higher figure has to be set in the manufacturer's app as
  well, and is only sensible on a circuit of its own.

### Which devices the app may see

From Homey 13.7.1 you choose, when you install an app, whether it may see all your devices, or only the ones you point out.
You change that later in Homey, in the settings of the app, under Permissions. Homey then restarts the app.

- **All devices** is the easiest: the app then finds your meters and plugs by itself. It only reads them.
- **Selected devices only** works too. Then share at least the battery that you add with this app, the meter for the grid and
  the meter of your solar panels. Note: Homey does not automatically select what you add later, not even the battery.
- Also share the battery's plug, and the plugs of the devices on the same circuit. What the app does not see, it does
  not count, not even when it guards that circuit.
- A device that you do not share is called “not shared” in the app. Its measurements are kept, and go on as soon as you share
  it again.

### What the app never does

- It never switches a smart plug or any other device by itself. Everything except the battery is read only. The one
  exception is yours to turn on: a button on a Smart Socket that is [read
  directly](#smart-socket-through-the-battery-or-directly), used only by you and your own flows.
- In Off and in Shadow the planner does not write to the battery. The exceptions, all under your control, are named under
  [Off, Shadow or Live](#2-off-shadow-or-live).
- It does not use the manufacturer's cloud and never reads the battery's WiFi settings.

## Flow cards

The app defines 44 flow cards: 17 triggers, 8 conditions and 19 actions.

| Where                                        | Triggers | Conditions | Actions | Total |
| -------------------------------------------- | -------- | ---------- | ------- | ----- |
| Cards of the app                             | 14       | 7          | 13      | 34    |
| Cards of the **Sunpura home battery** device | 3        | 1          | 6       | 10    |
| Total                                        | 17       | 8          | 19      | 44    |

The cards of the app are found under the app in the flow editor. The cards of the battery device come from AECC Battery
and are found under the battery device. The PV input, the Smart Socket and the P1 meter have no cards of their own from
this app; like the battery they get the cards Homey itself makes for their capabilities (for example “the power changed”).
A Smart Socket with “Switching from Homey” on also gets Homey's cards for turning a socket on and off.

The app never needs a flow to work. The cards are there for messages and for your own automations.

### Cards of the app: triggers (14)

| Card                                                         | ID                     | Arguments                                                                                                                                                                                                                                                          | Tokens                                                                                                                                                                                                                                                                                                 | Fires when                                                                                                                                                                                                                |
| ------------------------------------------------------------ | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A message from the app: `kind`                               | `ems_message`          | `kind`: any kind, the plan in words, day report, week report, steering (Live), problem, start, big consumer advice, a run is done, circuit of the battery (fuse box), grid meter switched, not at home, plug gives no reading any more, new plug in Homey, weather | `text` (Message), `kind` (Kind)                                                                                                                                                                                                                                                                        | The app gives a message of this kind, if you switched “Flow card” on for that kind under Set up, Messages. For example to send it to your phone with Homey's push notification card                                       |
| The app fell back to self-consumption                        | `ems_fell_back`        | none                                                                                                                                                                                                                                                               | `reason` (Reason)                                                                                                                                                                                                                                                                                      | In Live the guard set the battery to self-consumption and the app to Shadow, or Live was refused                                                                                                                          |
| The battery’s circuit is overloaded                          | `group_overload`       | none                                                                                                                                                                                                                                                               | `amps` (Current of the circuit, A), `watts` (Power of the circuit, W), `battery_watts` (Battery charging, W), `devices` (Biggest devices), `text` (Message)                                                                                                                                            | Charging takes the battery's circuit in the fuse box over its limit. While the app steers, or when you allowed it, the app lowers the charging itself; otherwise the card fires after 2 minutes, at most every 30 minutes |
| A good moment for `device` begins                            | `appliance_good`       | `device`: a device that can wait (dishwasher, washing machine, dryer)                                                                                                                                                                                              | `device` (Device), `text` (Message), `cost` (Cost of a run, €), `saving` (Saving on the dearest moment, €)                                                                                                                                                                                             | The cheapest start of the coming hours begins for that device, at most once a day                                                                                                                                         |
| A run of `device` is done                                    | `appliance_done`       | `device`: a device that can wait                                                                                                                                                                                                                                   | `device` (Device), `text` (Message), `kwh` (Energy of the run, kWh), `minutes` (Duration, min)                                                                                                                                                                                                         | The device's smart plug stays below 10 W for 15 minutes after a run of at least 10 minutes                                                                                                                                |
| Not at home was switched on                                  | `away_started`         | none                                                                                                                                                                                                                                                               | `until` (Until), `text` (Message)                                                                                                                                                                                                                                                                      | Not at home goes on: by the page, a flow card or at the start of a planned period (within five minutes)                                                                                                                   |
| Not at home was switched off                                 | `away_ended`           | none                                                                                                                                                                                                                                                               | `hours` (Hours away), `text` (Message)                                                                                                                                                                                                                                                                 | Not at home goes off: by the page, a flow card or at the agreed time (within five minutes)                                                                                                                                |
| A report is ready: `kind`                                    | `report_ready`         | `kind`: any report, week, month, year                                                                                                                                                                                                                              | `text` (Summary), `period` (Period), `kind` (Kind), `house_kwh` (Use of the house, kWh), `sun_kwh` (Solar power, kWh), `grid_in_kwh` (From the grid, kWh), `grid_out_kwh` (To the grid, kWh), `costs` (Electricity costs), `battery` (Battery benefit, calculated)                                     | The week, month or year is over and its figures are complete, if you switched on the tick for it under Insight, Report. From the hour of the day report on, once per period                                               |
| The house goes over the limit of Peak shaving                | `shave_house_over`     | none                                                                                                                                                                                                                                                               | `watts` (Power of the house, W), `limit` (Your limit, W)                                                                                                                                                                                                                                               | The house uses more than your limit, not counting what the battery charges or delivers; only while Peak shaving is on, at most once every 10 minutes                                                                      |
| The battery begins a new step: `step`                        | `plan_step`            | `step`: every step, charge from the grid, help the house, keep its charge, supply at a fixed power. Only in Live                                                                                                                                                   | `step` (Step), `code` (Step as a code), `watts` (Power, W), `until` (Until), `minutes` (Time left, min), `soc_end` (Charge at the end, %), `price` (Mean electricity price, € per kWh), `text` (Message)                                                                                               | The battery goes on to something else in Live. Not for another power alone, and not when you switch Live off yourself                                                                                                     |
| `device` begins, and later is at least `cents` cents cheaper | `appliance_dear_start` | `device`: a device that can wait; `cents` (1 to 500)                                                                                                                                                                                                               | `device` (Device), `text` (Message), `saving` (Waiting saves, €), `cost_now` (Cost now, €), `cost_best` (Cost later, €), `best_time` (Best moment)                                                                                                                                                     | The device has run for a few minutes and waiting saves at least that much. Once per run; not in Off, and not without a learned run                                                                                        |
| The app no longer steers the battery                         | `steering_stopped`     | none                                                                                                                                                                                                                                                               | `reason` (Reason), `since` (Since)                                                                                                                                                                                                                                                                     | The app cannot steer the battery in Live for a quarter of an hour, or at once when the app falls back. Not when you choose Shadow or Off                                                                                  |
| The app steers the battery again                             | `steering_back`        | none                                                                                                                                                                                                                                                               | `minutes` (Took, min)                                                                                                                                                                                                                                                                                  | Live steers the battery again after that                                                                                                                                                                                  |
| The figures of yesterday are ready                           | `day_result`           | none                                                                                                                                                                                                                                                               | `date` (Date), `cost` (Electricity cost, battery counted in, €), `saved` (Saved by the battery, €), `cost_kwh` (Cost per kWh, €), `price` (Mean electricity price, € per kWh), `house_kwh` (Used by the house, kWh), `battery_kwh` (From the battery, kWh), `measured` (Measured), `text` (Day report) | The figures are in, once a day from the hour of the day report. Not in Off, and not after a day that was not measured whole                                                                                               |

#### A push notification when a report is ready

1. At the bottom of **Insight, Report**, switch on the tick for week, month or year.
2. Make a new flow in Homey. Under **When**, choose the app HBM for Sunpura, the card “A report is ready” and in it
   “any report”.
3. Under **Then**, in **Mobile**, choose the normal card “Send a push notification” (on a PC: Send, your message, to,
   user). Choose yourself as the user.
4. Put the tag **Summary** in the message and save the flow.

E-mail is only possible with a separate Homey app that needs the password of your mail account; Homey and this app cannot
send e-mail themselves.

### Cards of the app: conditions (7)

| Card                                                        | ID                   | Arguments                                                                                                                             | Checks                                                                                                                                                          |
| ----------------------------------------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The app's steering is / is not `mode`                       | `ems_mode_is`        | `mode`: Off, Shadow or Live                                                                                                           | Which of the three positions the app is in                                                                                                                      |
| Now is / is not a good moment for `device`                  | `appliance_good_now` | `device`: a device that can wait                                                                                                      | Whether starting now costs at most € 0.02 or 5 % more than the cheapest start of the coming hours, on the price per quarter-hour and the expected solar surplus |
| Not at home is on / is off                                  | `away_is_on`         | none                                                                                                                                  | Whether a Not at home period of the app runs now                                                                                                                |
| Peak shaving is on / is off                                 | `shave_is_on`        | none                                                                                                                                  | Whether you switched Peak shaving on                                                                                                                            |
| The battery will / will not `step` `when`                   | `plan_within`        | `when`: now, or within 1, 2, 3, 6 or 12 hours; `step`: charge from the grid, help the house, keep its charge, supply at a fixed power | Now: what the battery does; within so many hours: what the plan says. When the app does not know, the card gives an error, so neither yes nor no                |
| The battery can still supply at least / less than `kwh` kWh | `battery_has`        | `kwh` (0.5 to 100)                                                                                                                    | What can still come out for the house, down to the lower limit or the reserve, with the loss of discharging taken off                                           |
| The app steers / does not steer the battery now             | `steers_now`         | none                                                                                                                                  | Whether the app is set to Live and really steers the battery                                                                                                    |

### Cards of the app: actions (13)

| Card                                       | ID                 | Arguments                                                                                                                                                                | What it does                                                                                                                                                                                                                                       |
| ------------------------------------------ | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Set the app's steering to `mode`           | `ems_set_mode`     | `mode`: Off, Shadow or Live                                                                                                                                              | Off: no plan. Shadow: plans and compares, writes nothing. Live: steers the battery, only when the interlock allows it                                                                                                                              |
| Set the strategy to `strategy`             | `ems_set_strategy` | `strategy`: Lowest bill (recommended), Zero on the meter, Charge cheap otherwise zero on the meter, Trade with the grid, Hold, No charging from the grid, No discharging | Changes how the battery works outside the blocks of the weekly schedule. The blocks stay                                                                                                                                                           |
| Switch Not at home on                      | `away_on`          | none                                                                                                                                                                     | The app works with the use of an empty house until you switch it off. For a holiday or a weekend away, not for every working day                                                                                                                   |
| Switch Not at home on for `amount` `unit`  | `away_on_for`      | `amount` (1 to 365), `unit` (hours or days)                                                                                                                              | As above, and Not at home goes off by itself after this time                                                                                                                                                                                       |
| Switch Not at home off                     | `away_off`         | none                                                                                                                                                                     | The app works with your usual use again. Periods planned for later stay                                                                                                                                                                            |
| Switch on Store the sun while holding      | `sun_hold_on`      | none                                                                                                                                                                     | While the plan holds the battery, it stores what the solar panels have left over                                                                                                                                                                   |
| Switch off Store the sun while holding     | `sun_hold_off`     | none                                                                                                                                                                     | The battery just waits again when the plan says so                                                                                                                                                                                                 |
| Switch Peak shaving on                     | `shave_on`         | none                                                                                                                                                                     | The battery charges less from the grid when the house comes near your limit                                                                                                                                                                        |
| Switch Peak shaving off                    | `shave_off`        | none                                                                                                                                                                     | The battery charges as the plan wants again                                                                                                                                                                                                        |
| Set the limit of Peak shaving to `watts` W | `shave_limit`      | `watts` (1,500 to 17,000, in steps of 100)                                                                                                                               | Changes your limit; does not switch Peak shaving on                                                                                                                                                                                                |
| Set the backup reserve to `pct` %          | `reserve_set`      | `pct` (0 to 100, in steps of 5)                                                                                                                                          | The same as the button on Today. Only counts in Live, and not in a block of your weekly schedule that keeps the meter at zero or discharges. Lowering works at most four times in ten minutes, so two flows cannot keep working against each other |
| Put the backup reserve back                | `reserve_back`     | none                                                                                                                                                                     | Back to what the reserve was before a flow or the button changed it                                                                                                                                                                                |
| Charge the battery full tonight            | `charge_tonight`   | none                                                                                                                                                                     | The same as the button Charge tonight: full once, in the cheapest hours between 22:00 and 07:00. Only in Live                                                                                                                                      |

The app never switches a smart plug by itself: the cards for devices only tell you when a moment is good or a run is done.

### Smart flows: examples

These examples are in the app as well, under Help. Make a new flow in Homey and look for the cards by name. The cards of this app never switch another device by themselves: your flow does that.

**Know when something is wrong**

- **When** The app no longer steers the battery
- **Then** Send a push notification, with the tag Reason

Make this one first.

**Wait a moment with the dryer**

- **When** [Dryer] begins, and later is at least 10 cents cheaper
- **Then** Send a push notification, with the tag Message

It comes a few minutes after you switch the dryer on.

**Boiler on when power is cheap**

- **When** A good moment for [Boiler] begins
- **Then** switch the plug of the boiler on

Second flow:

- **When** A run of [Boiler] is done
- **Then** switch the plug of the boiler off

First choose “Big consumer” for the boiler under Set up, Devices and lamps. Leave its plug on until the app has seen a few runs. Make sure it gets hot once every day, for instance with a third flow at a fixed time.

**Electric car: do not empty the battery into the car**

- **When** your charger starts
- **Then** Set the strategy to No discharging

Second flow:

- **When** your charger stops
- **Then** Set the strategy to what you have now, usually Lowest bill

Do not forget the second one, or the battery supplies nothing after that either.

**Car and battery not at full power together**

- **When** The battery begins a new step: charge from the grid
- **Then** turn your charger down

Second flow:

- **When** The battery begins a new step: every step
- **And** The battery will not charge from the grid now
- **Then** turn your charger up again

This is a help, not a protection of your main fuse. When the app stops steering, or you set it to Shadow or Off, turn your charger up yourself.

**The dishwasher on power from the battery**

- **When** you press a button
- **And** The battery can still supply at least 2 kWh
- **Then** start the dishwasher

**A storm is coming**

- **When** your weather app warns of a storm
- **Then** Set the backup reserve to 80 %

Second flow:

- **When** the warning is over
- **Then** Put the backup reserve back

The battery does not fill at once: that can take a day. It only works while the app is set to Live.

**A busy day tomorrow**

- **When** you press a button
- **Then** Charge the battery full tonight

Not for every evening: the plan charges by itself when that pays.

**Only hear something after an expensive day**

- **When** The figures of yesterday are ready
- **And** the tag Electricity cost, battery counted in, is more than 4 (card of Logic)
- **Then** Send a push notification, with the tag Day report

Better not: a flow that switches Live on again after the app fell back. The app did that for a reason. And do not use the cards “Charge at” and “Discharge at” of the battery device while the app is set to Live: then two things steer at once.

### Cards of the Sunpura home battery device: triggers (3)

| Card                     | ID                        | Tokens                                             | Fires when                                                                                      |
| ------------------------ | ------------------------- | -------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Battery command failed   | `control_write_failed`    | `operation` (Command), `attempts` (Attempts)       | All retries are used up without an acknowledgement from the battery                             |
| Battery command restored | `control_drift_corrected` | `expected` (Expected power), `found` (Found power) | The command in the battery no longer matched what was last written, and the app restored it     |
| Readings became stale    | `readings_became_stale`   | `seconds` (Seconds since last reading)             | Reading stops giving fresh data. Once, not again and again while the battery stays out of reach |

### Cards of the Sunpura home battery device: conditions (1)

| Card                                             | ID                   | Arguments                             | Checks                                                  |
| ------------------------------------------------ | -------------------- | ------------------------------------- | ------------------------------------------------------- |
| Data is / is not less than `seconds` seconds old | `readings_are_fresh` | `seconds` (5 to 3,600, in steps of 5) | Whether a good reading came in within that many seconds |

### Cards of the Sunpura home battery device: actions (6)

| Card                                                           | ID                    | Arguments                                                              | What it does                                                                                                                                                 |
| -------------------------------------------------------------- | --------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Charge at `power`                                              | `set_charge_power`    | `power` (0 to 2,500 W, in steps of 10)                                 | Sets the mode to Homey control and charges at this power. More than the device's Max charge power is not possible                                            |
| Discharge at `power`                                           | `set_discharge_power` | `power` (0 to 2,500 W, in steps of 10)                                 | Sets the mode to Homey control and discharges at this power. More than the device's Max discharge power is not possible                                      |
| Stop                                                           | `stop_battery`        | none                                                                   | The battery neither charges nor discharges (0 W) and stays under Homey control. That is not the same as self-consumption, which hands control to the battery |
| Set discharge limit to `min_soc` and charge limit to `max_soc` | `set_soc_limits`      | `min_soc` (5 to 50 %, steps of 5), `max_soc` (50 to 100 %, steps of 5) | Sets both limits of the charge in one card                                                                                                                   |
| Give the command again                                         | `reapply_setpoint`    | none                                                                   | Sends the battery once more what its tile shows: self-consumption, or the target power. Useful after a failed command or a power cut                         |
| Read how the battery is set                                    | `measure_settings`    | none                                                                   | Reads the battery's own settings (such as AI on or off) and its power, and gives them as one text token. Changes nothing. Help, System keeps the last 30     |

Except for the last one, the action cards of the battery device steer the battery directly. Do not use them while the app is in Live: the app
and your flow would then both write to the battery.

## Install

**From the Homey App Store.** When the app is there as a test version, open the test link and choose **Install**. Homey calls
such a version experimental, and that is what it is.

**With the Homey CLI,** for developers. You need Node.js 24 or newer.

```
npm i -g homey
```

Then, in a clone of this repository:

```
npm install
homey login
homey select
homey app install
```

`homey select` picks the Homey to install on. `npm run dev` is disabled on purpose in this repository; use
`homey app install` only.

After installation:

1. Add a device, choose **HBM for Sunpura** and then **Sunpura home battery**, and let the app find your battery. Enter the IP
   address only when it finds nothing. Pick the brand and, for a Sunpura, the model. If that battery was not tested, you
   first read what that means and tick a box.
2. Open the settings of the app: in the Homey app at **More, Apps, HBM for Sunpura**. The card “Start here” on the Today
   tab takes you through six steps. That takes about a quarter of an hour. At step 3 the app asks whether anything is
   plugged into the backup outlet of your battery. If not, it keeps nothing for a power cut; if so, it proposes a reserve,
   with how long that lasts.
3. The first plan comes after the first full day with measurements. Leave the app in Shadow for some days and compare the
   plan with what happened. Switch to Live on the Steering tab when you are satisfied.

<p>
  <img src="docs/images/start-card.png" alt="Start card listing the six setup steps, five of them ticked" width="380">
</p>

More for developers: [`docs/development.md`](docs/development.md) and [`docs/protocol.md`](docs/protocol.md). Parts of those
two files are still the text of AECC Battery.

For AI assistants: see [AGENTS.md](AGENTS.md), a short guide to this repository for AI assistants and for people who
help with it.

## Troubleshooting

### Connection and devices

| What you see                                                            | Likely cause                                                                                                                                                                                                 | What to do                                                                                                                                                                                                                                                                                                |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The battery is unavailable, or adding it fails                          | The battery has no power, no wifi or another network address. If that is all right, something else holds the battery's one local connection                                                                  | Check that the battery is on and that your router shows it, at the address set in Homey. Then switch off every other local client for that battery: the AECC Battery app, a Home Assistant integration, another Homey. The manufacturer's app does not use this connection, so closing it changes nothing |
| The battery is out of reach and charges meanwhile                       | The battery decides this itself, or it still follows an earlier command. The Today tab says so when the battery's plug measures the charging                                                                 | The app cannot lower the charging now. Be careful with heavy appliances on the same circuit                                                                                                                                                                                                               |
| A message that the battery is below 8 % and has not charged for an hour | Below 8 % the battery should charge itself (according to the manufacturer). If it does not, it may have a fault that the app does not see                                                                    | Look in the manufacturer's app for a fault. This message comes at most once per 12 hours, in Shadow and in Live                                                                                                                                                                                           |
| A message that the battery has been empty for more than a day           | In the coming 12 hours the plan sees no moment when charging pays. A battery also uses some power itself. In Live the app charges it a little within a day, when that is on and possible                     | Add a charge block to the weekly schedule, or choose a higher backup reserve: the plan then charges up to it. This message comes at most once per 24 hours                                                                                                                                                |
| The battery charges for half an hour, although power is not cheap       | The battery was empty or almost empty for more than 12 hours. The app then charges it a little, so that it does not run completely empty                                                                     | Nothing. If you do not want this, switch off “Charge an empty battery a little within a day” on the Steering tab                                                                                                                                                                                          |
| Help says “Yes, the app itself works”, but the battery does not         | That line is about the app. The battery does not always report a fault to the app                                                                                                                            | Look in the manufacturer's app                                                                                                                                                                                                                                                                            |
| The search does not find the battery                                    | Searching can fail across network segments or a mesh                                                                                                                                                         | Choose “Not found? Enter the IP address”. Give the battery a fixed or reserved IP address and check that TCP port 8080 can be reached from Homey                                                                                                                                                          |
| The battery stays out of reach after the other client is off            | According to [AECC Battery](https://github.com/StekkerDeal/aecc-battery-homey#troubleshooting) the battery only lets a new local client in shortly after its datalogger restarts. Not measured with this app | Make sure only one client will try, then restart the datalogger from the manufacturer's app                                                                                                                                                                                                               |
| The Smart Socket is not offered, or is unavailable                      | It is read through the battery                                                                                                                                                                               | Add the battery first. Couple the socket to the battery in the manufacturer's app with its communication set to “tcp”. While the battery is unavailable, so is the socket                                                                                                                                 |
| The Smart Socket cannot be read directly                                | The message says which of these it is: the connection is refused (the plug is set to “tcp”), no answer, code 404 (its firmware does not know the address), or another plug answers                           | Set the communication to “http” in the manufacturer's app and wait a few minutes, check the IP address, or go back to “Through the home battery”                                                                                                                                                          |
| The PV input shows 0 W all day                                          | No panels on that battery, or the battery reports no solar power                                                                                                                                             | Add the PV input only for a battery with panels connected                                                                                                                                                                                                                                                 |
| Homey Energy counts the grid twice                                      | The P1 meter and another meter measure the same connection                                                                                                                                                   | On Homey 13.6.0 or newer the P1 meter is left out by default. On older firmware exclude it in the device's Energy settings                                                                                                                                                                                |

### Planning and steering

| What you see                                                           | Likely cause                                                                                                                                                                                                                                                                                                                                                                                 | What to do                                                                                                                                                                                                            |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| “Live is not possible now”                                             | The interlock. The card names the reason: the switch of another control system is on or cannot be read; no such switch is chosen and the answer to “Does anything else steer this battery?” is not No; the battery is not connected; more than one battery is in use, or a Master with Slaves                                                                                                | Solve the reason named. The switch is chosen under Set up, Meters and sun, the question is on the Steering tab. For more than one battery see [More than one battery](#more-than-one-battery-and-master-slave-stacks) |
| “Live is not possible yet” or “Live is not on yet”                     | The app does not know yet what is on the circuit of the battery or which main connection your house has, or it has not seen the grid meter move. “Live is not possible here” is what it says with prices in a currency other than the euro and on a Homey Pro of 2016 to 2019                                                                                                                | Tap Live on the Steering tab in the app: there it says what is missing, with a button that goes there. See “Before Live” at [Safeguards](#3-safeguards)                                                               |
| No prices                                                              | Insight, Costs says “No prices read from Homey Energy yet”: Homey Energy has no dynamic price                                                                                                                                                                                                                                                                                                | In the Homey app: Energy, electricity price, Dynamic price, with your own formula. The calculator under Set up, Power contract gives the formula. Tomorrow's prices usually come after 13:00                          |
| Nothing happens right after a change                                   | The plan is recomputed every 5 minutes, and a heavier step (from self-consumption to hold, or to charging) only starts at the beginning of a quarter. A lighter step is taken at once                                                                                                                                                                                                        | Wait for the next quarter-hour. The Today tab shows what the battery does now and who steers                                                                                                                          |
| The app went back to Shadow by itself                                  | The guard saw a problem: the battery’s data was older than 2 minutes, steering had not run for 15 minutes, or the battery did not follow the command for 8 minutes. A missing plan is no reason: then Live stays on. Or the app stopped three times in 24 hours without anybody asking for it                                                                                                | Read the message on the timeline (or the Reason of the card “The app fell back to self-consumption”). The battery is on self-consumption. Solve the cause, then switch Live on again                                  |
| A message that a command is not in the battery the way the app gave it | The battery confirmed the command but did not take it, or something else changed it afterwards. On a Sunpura the app reads back after every command what the battery holds. A command that was never right in it goes out once more after 1 minute and once more after 4; what somebody changes later the app leaves alone. You can switch this repeating off in the settings of the battery | Check whether another app also controls the battery. Help, System, card Batteries shows what differs and how often the app gave the command again                                                                     |
| A message that the battery is not in the mode its tile shows           | On self-consumption the app asks a Sunpura every 10 minutes whether it is still in that mode: AI off, meter on, no period of its own. Something or somebody else changed that. The app does not put it back; its next command puts everything right again                                                                                                                                    | Look in the app of the manufacturer. If Sunpura AI is on, switch it off: otherwise two things steer at once                                                                                                           |
| A message about register 3020 (3 or 6)                                 | With a command of its own the app sets register 3020 of a Sunpura to 3, as the manufacturer does. If the battery does not follow the command then, the app gives it once more with 6. If that works the app uses 6, for a day at first and after a second time until the battery has other firmware                                                                                          | Nothing. You can also choose yourself: the battery in Homey, the gear, Advanced, “Base control for commands from the app”                                                                                             |
| The battery charges at less power than the plan said                   | The circuit guard lowered or paused charging to keep the battery's circuit under its breaker; or the check on the house connection did; or Peak shaving keeps house and charging under your limit; or the battery itself charges slower, when its cells are cold or when it is nearly empty (it starts slowly then)                                                                          | Nothing, if it is the guard: it raises the power again when the other devices leave room. The message kind “circuit of the battery” tells you when it happens                                                         |
| The battery charges from the grid although nothing asked for it        | Below 8 % the battery charges from the grid by itself, to protect its cells (according to the manufacturer). The app recognises this and does not treat it as a fault                                                                                                                                                                                                                        | Keep the lower limit at 10 % or more (Set up, Battery)                                                                                                                                                                |
| The battery does not discharge at a low state of charge                | The discharge limit is reached, or the plan keeps a backup reserve                                                                                                                                                                                                                                                                                                                           | Check the lower limit under Set up, Battery, the backup reserve on the Steering tab and the reason of the current block on the Today tab                                                                              |
| Discharging never goes above 800 W                                     | As delivered the battery feeds in at most 800 W                                                                                                                                                                                                                                                                                                                                              | A higher figure has to be set in the manufacturer's app as well, and is only sensible on a circuit of its own; see [Disclaimer](#disclaimer)                                                                          |

### The page, widgets and data

| What you see                                   | Likely cause                                                                                                                                                                                                           | What to do                                                                                                                                                                                                                                                               |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A widget shows “No data yet”                   | The widget asks the app for its figures. While the app restarts, for example after an update, there are none                                                                                                           | Wait: a widget asks again by itself. If it stays, open the settings of the app: the Today tab says what is still needed. Dashboards are in the Homey app on a phone or tablet, not in Homey's web app                                                                    |
| The plan or the comparisons look thin at first | The app has little data of its own yet                                                                                                                                                                                 | Give it days to weeks; see [For whom, and how to begin](#for-whom-and-how-to-begin). Tick the meters and plugs that matter under Set up, Recording                                                                                                                       |
| The app restarts, or Homey stops it            | Memory. Homey warns when an app goes above about 150 MB and stops it if that lasts longer than about 50 seconds (at once above about 300 MB). Athom has not published this limit; these are observations by developers | Help, System shows the JavaScript memory now, the highest peak since the start, a line of the last 48 hours and the peak per task. Export raw minute values in small periods (the page allows 2 days at a time). Report it with those memory lines if it keeps happening |
| The database gets large                        | Many values recorded per minute                                                                                                                                                                                        | Set up, Recording shows the estimate. Record fewer values, or keep the raw minute values for fewer days. The summaries per quarter-hour, hour and day stay                                                                                                               |

### Where to find things

| What                            | Where                                                                                                          |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| **Write diagnostics to log**    | On the battery device in Homey: the gear, among the maintenance buttons                                        |
| The diagnostics export          | Settings page, Help, System, card Batteries, **Export** next to “Last diagnostics”                             |
| The CSV export of the database  | Settings page, Help, System, under Export: pick a table and a period                                           |
| A backup of everything          | Settings page, Set up, Backup                                                                                  |
| What the battery itself has set | Settings page, Help, System (read only)                                                                        |
| The last command, read back     | Settings page, Help, System, card Batteries: whether the battery holds it, and how often the app gave it again |
| Explanations of cards and terms | Settings page, Help tab, with a search field                                                                   |

## Privacy

- The app talks to the battery over the local network: plain TCP on port 8080, no cloud. That link has no encryption and no
  login, so keep the battery on a network you trust.
- A Smart Socket that is read directly is asked over plain HTTP on your home network. That has no login either, so
  any device on that network can read and switch the plug while it is on “http”. The app cannot change that; through the
  battery is the default. The app itself opens no new way in, and writes no serial number or address of the plug in its
  log, exports or messages.
- Prices, meters and smart plugs are read from Homey itself, read only.
- The app keeps its own database on your Homey with your meters, the power and the charge of the battery, and the values you
  chose under Set up, Recording, per minute, plus the plans and the daily results. You can export it as CSV under Help, System, and save all of it under Set up, Backup. Nothing of it is sent anywhere.
- One outside service is used: Open-Meteo, for the weather. The app sends your location rounded to about 1 km.
- **What the app may do in Homey.** It asks for four read permissions: devices, zones, Insights and Homey Energy, and for
  the location of your Homey, for the weather. It cannot switch or change anything in Homey except its own devices. From
  Homey 13.7.1 you see this when you install the app, and you choose which devices it may see; see
  [Which devices the app may see](#which-devices-the-app-may-see). An older Homey does not know these separate permissions
  and calls it “full access”. There too, the app only asks for data.
- A diagnostics export has serial numbers and the IP address removed.

## Reporting a problem

Questions and experiences are welcome in the [topic on the Homey forum](https://community.homey.app/t/164395). For a bug, open an issue in this
repository ([Issues](../../issues)), or mail to info@syscheck.nl, with:

- the Homey firmware version and the version of this app;
- the brand and model of the battery, and what the app says about it: tested, not tested or not supported (Help, System, heading
  Batteries);
- what you did, what you expected and what happened;
- the code of a diagnostics report: in Homey at **More, Apps, HBM for Sunpura**, the gear, **Create Diagnostics Report**.
  Do that as soon as you can after it went wrong. Homey shows that button only for an app from the Homey App Store (a test version as well);
- a diagnostics export: switch on **Extended**, open Help, System, heading Batteries, and tap **Export** next to “Last diagnostics”. Tap **Write diagnostics to
  log** on the battery device first, while the problem is happening. In the export serial numbers, ids and the IP address
  are replaced by `**REDACTED**`, so it can be attached as it is;
- for a question about the plan or the costs: a CSV export of the days concerned (Help, System, under Export). Look through
  it before you attach it: it holds your consumption figures.

First look under [Troubleshooting](#troubleshooting).

## Credits

- The battery connection, the battery driver and the PV input driver come from
  [AECC Battery](https://github.com/StekkerDeal/aecc-battery-homey) by StekkerDeal.
- The local protocol was worked out for the Home Assistant integration
  [`aecc-battery-local`](https://github.com/StekkerDeal/aecc-battery-local).
- Weather data by [Open-Meteo](https://open-meteo.com/).
- HBM for Sunpura is made and maintained by SYSCheck.
- How it is made: the preparation, the design choices, gathering the information, working it out on paper, the visual
  and the technical design, the test environment and the ownership lie with the author (SYSCheck). Most of the code was
  written with Claude as a programming assistant, with measurements taken and tests run consistently, so that it can at
  least largely be guaranteed that the app works in a comparable setup.

## Disclaimer

This is an independent project. It is not affiliated with, endorsed by or supported by Sunpura, AECC or any of the battery
brands named above; those names only describe compatibility.

**Use it at your own risk.** The app commands charging and discharging on grid-connected hardware through a local protocol
that a firmware update can change without warning. Raising power limits can move more power than your wiring, breaker or
socket is rated for. Making sure your installation can carry the power you set is your responsibility; if you are not
certain, ask a qualified electrician.

Provided as is, without warranty of any kind, as set out in the [LICENSE](LICENSE).

## Licence

This project is source-available, not open source. It has two licences; the full texts are in [LICENSE](LICENSE).

| Part                                                                                                                                          | Licence                                                                                  |
| --------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Everything written for HBM for Sunpura by SYSCheck: planning, steering, settings page, widgets, the Smart Socket and P1 meter drivers         | [PolyForm Noncommercial 1.0.0](https://polyformproject.org/licenses/noncommercial/1.0.0) |
| The parts from AECC Battery 1.2.4 by StekkerDeal: the battery connection, the battery and PV input drivers, pairing, the battery's flow cards | MIT                                                                                      |

The MIT licence covers those parts as they were in AECC Battery 1.2.4. Later changes by SYSCheck in those files fall under
PolyForm Noncommercial.

For the part by SYSCheck:

- You may read, install, change and share it for non-commercial purposes.
- Commercial use needs the author's permission. Ask through an [issue](https://github.com/S-Y-S-Check/home-battery-manager/issues).
- When you share it, pass on the licence text and the line that starts with `Required Notice:` in [LICENSE](LICENSE).
