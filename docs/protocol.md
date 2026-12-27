# AECC local TCP protocol

> **Home Battery Manager (`nl.syscheck.ems`):** this file began as the protocol description of AECC Battery, the app this
> project was forked from. What this app does, and what it measured on a Sunpura S2400, was added later. Home Battery Manager uses the same battery connection (`lib/protocol`,
> `lib/transport`, `lib/session.ts`).

This is a developer-facing description of the protocol the AECC platform speaks
over the LAN, so a contributor to this app does not have to reverse engineer it
again. It documents the same wire protocol used by
[`aecc-battery-local`](https://github.com/StekkerDeal/aecc-battery-local), the
sibling Home Assistant integration; that project's `custom_components/aecc_battery/`
source is the canonical reference if anything here goes stale.

## Transport

- Plain TCP, port 8080. No TLS, no authentication, no session token.
- **One TCP session at a time.** The battery's datalogger accepts a single open
  connection. A second client connecting does not get an error, it starves:
  both clients see slow or missing responses because the device is only
  answering one of them. Never open more than one connection to the same
  battery from this app, and be aware that the Home Assistant integration,
  another Homey and any other client speaking this protocol are also
  single-session clients competing for the same slot.
- **The manufacturer's app is not a competitor for this slot.** It reaches
  the battery over its own cloud or over Bluetooth, never over this TCP
  connection. Its "local mode" is the Bluetooth path, not this one, so
  telling a user to close it in order to free the TCP session is wrong. It
  does still write the same control registers by those routes, so it
  remains a second controller whose schedules overwrite anything written
  here.
- Reuse one persistent connection per battery. Reconnect with backoff after a
  drop rather than opening a new socket per request.

## Message envelope

Every request is a single JSON object, written to the socket (a trailing
newline is sent but is not meaningful framing, see below):

```json
{
  "Get": "EnergyParameter",
  "SerialNumber": 1,
  "CommandSource": "Homey"
}
```

`Get` (read) or `Set` (write) names the command. `SerialNumber` is a
per-connection counter the client increments on every request; the device
does not require it to be unique across connections, just present.
`CommandSource` is a free-text client tag, not validated.

**Responses are not newline-framed.** The device does not send a trailing
delimiter, and a single response can arrive split across multiple TCP reads
(or, rarely, more than one JSON value can arrive back to back). A correct
parser accumulates bytes into a buffer and attempts `JSON.parse` after every
chunk, treating a parse failure as "not done yet" rather than an error, and
resets the buffer only once a full value has been decoded. Framing on
`json.loads` succeeding, not on any character, is the only reliable
strategy.

## Commands

| Command                   | Direction | Purpose                                                                                                                               |
| ------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `EnergyParameter`         | Get       | Live telemetry: SOC, AC/PV/backup power, per-unit `Storage_list`, system-wide `SSumInfoList`                                          |
| `Energycontrolparameters` | Get       | Read specific control registers. Request carries `RegControlAddr: [<int>, ...]`                                                       |
| `Energycontrolparameters` | Set       | Write control registers. Request carries `SetControlInfo: {"<register>": "<value>", ...}`                                             |
| `DeviceManagement`        | Get       | Read device identity/diagnostic registers. Request carries `RegDeviceManagementAddr: [<int>, ...]`. **Security-sensitive, see below** |

`EnergyParameter` responses are flat: `Storage_list` (array, one entry per
physical unit) and `SSumInfoList` (system-wide summary) sit directly on the
top-level response object, no container key.

## Response container key cascade

Both `Energycontrolparameters` and `DeviceManagement` responses wrap the
requested register values in a container object, and which key that
container is nested under is firmware- and brand-dependent. Code that reads
these responses must fall through a list of candidate keys and use the first
one present:

- `Energycontrolparameters` (Get and the Set acknowledgement): try
  `ControlInfo`, then `GetParameters`, then `Parameters`.
- `DeviceManagement`: try `DeviceManagementInfo` (seen on Sunpura), then
  `ControlInfo` (JET reuses the same key `Energycontrolparameters` uses),
  then `Parameters`, then `GetParameters`.

```
container = resp.get("ControlInfo") ?? resp.get("GetParameters") ?? resp.get("Parameters") ?? {}
```

Register keys inside the container can also arrive as either a string or an
int key (`"3003"` vs `3003`) depending on firmware; check both.

## Register map

| Register | Name                | Values                    | Notes                                                                                                                                                                                                                                                                                  |
| -------- | ------------------- | ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 3000     | EMS enable          | `0`/`1`                   | Master enable. `0` is not used as a "stop". A Sunpura S2400 comes back with `0` after a power cut and then does nothing at all (see below)                                                                                                                                             |
| 3003     | Control time slot 1 | 11-field CSV, see below   | Primary manual power/schedule slot. Additional slots `3004`-`3018` share the same shape                                                                                                                                                                                                |
| 3020     | Schedule mode       | `3` = smart, `6` = custom | The manufacturer's own platform writes `3` in every mode and lets 3030 mark a custom schedule (25-12-2026). The device does not reset this on its own: after a `6`, switching back to self-consumption requires explicitly writing `3` again, or the old custom schedule keeps running |
| 3021     | AI smart charge     | `0`/`1`                   | Set alongside `3022` to select self-consumption mode                                                                                                                                                                                                                                   |
| 3022     | AI smart discharge  | `0`/`1`                   |                                                                                                                                                                                                                                                                                        |
| 3023     | Min discharge SOC   | percent, app range 5-50   | Meant as the SOC at which the battery stops discharging. Not always: in self-consumption without AI an S2400 with a limit of 28 % went from 28 to 27 % and still gave 587 W (measured 9-12-2026, stopped there). So the plan guards its own reserve                                    |
| 3024     | Max charge SOC      | percent, app range 50-100 | Battery stops charging at this SOC regardless of the commanded setpoint                                                                                                                                                                                                                |
| 3030     | Custom mode flag    | `0`/`1`                   | `1` = a custom schedule: the time slots count, with 3020 at `6` (measured here) or `3` (the manufacturer)                                                                                                                                                                              |
| 3039     | Max charging power  | watts                     | Sunpura: charging only, 4200 by default. Other brands: see below                                                                                                                                                                                                                       |

### Register 3039, and the 800W cap

**Sunpura.** 3039 is the maximum CHARGING power of the device, in watts, 4200 by
default, and it does not limit discharging (confirmed by the manufacturer on
25-12-2026; the integration document of 22-12-2026 already called it that). What a
battery really takes depends on the device and on the moment. Since 0.6.7 this app
derives it from the configured charge limit alone. We only ever saw the 2400 that
the app writes itself. Not known: the lowest and the highest value it takes, and
whether it also holds back a surplus of the sun in self-consumption.

**Every other brand** keeps the larger of the charge and the discharge limit, as
this app did for all of them until 0.6.6, because of what was seen on those brands
(none of it on a Sunpura, or by us): the firmware clamps whatever power is written
to register 3003 against 3039, whichever way it goes, and 3039 behaves as 800W until
something else is written. That is the origin of the "cannot get above 800W locally"
reports, and writing a higher value before or alongside the 3003 write unlocks the
higher range over local TCP.

This app writes 3039 with every order when the limit it is derived from exceeds
800W, so that a stock 800W device never gets a needless write. A limit of 800W or
less is therefore not in 3039; the orders themselves stay under it. A contributor
adding a new control path must write it too, or setpoints above 800W may be silently
clamped by the device.

**What this app asks at most is per brand, not universal.** 2400W is what every
brand gets unless it has been measured higher; it is no limit of register 3039.
The TSUN PowerTrunk MAU5000 is unlocked to 2500W: on 2026-09-14 it reported
2621W of discharge while an independently wired HomeWizard meter read 2490W at
the wall. `getBrandMaxPowerW()` in `lib/protocol/brands.ts` is the single
source for this, and a new brand belongs in that map only once it has been
measured above 2400W. Note that Homey declares a settings field's range and a
flow card's argument range in the manifest with no way to vary either per
device, so both are declared at the widest brand's value and narrowed in code;
`settingsFrom()` is where that narrowing happens.

This is a **different cap** from the vendor app's "On Grid Output" setting
(factory default 800W, under Operating Mode Settings), which limits what the
inverter physically delivers and is not reachable over local TCP at all. See
the Troubleshooting section of the root `README.md` for the user-facing
explanation.

### The 11-field slot string (register 3003 and 3004-3018)

```
timeSwitch,startHH:MM,endHH:MM,powerW,temp,mode,field7,field8,field9,chargingSOC,dischargingSOC
```

| #   | Field            | Notes                                                                                                                                                                                                                                                                                                   |
| --- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0   | `timeSwitch`     | `1` = slot active, `0` = disabled                                                                                                                                                                                                                                                                       |
| 1   | `startHH:MM`     | Slot start time. A manual setpoint uses `00:00`                                                                                                                                                                                                                                                         |
| 2   | `endHH:MM`       | Slot end time. A manual setpoint uses `23:59`                                                                                                                                                                                                                                                           |
| 3   | `powerW`         | **Signed. Negative = charge, positive = discharge.** This is the raw register convention; it is the opposite sign of this app's own `target_power` capability, which follows the Homey/Energy convention of positive = charge. The app flips the sign at the boundary, once, when it builds this string |
| 4   | `temp`           | Always `0` in every capture so far                                                                                                                                                                                                                                                                      |
| 5   | `mode`           | `6` = custom schedule                                                                                                                                                                                                                                                                                   |
| 6   | `field7`         | Brand-dependent: AEG wants `0` here; other brands use `4` or `5`. Get this wrong on AEG and the write is accepted but ignored                                                                                                                                                                           |
| 7   | `field8`         | Always `0`                                                                                                                                                                                                                                                                                              |
| 8   | `field9`         | Always `0`                                                                                                                                                                                                                                                                                              |
| 9   | `chargingSOC`    | Mirrors register 3024                                                                                                                                                                                                                                                                                   |
| 10  | `dischargingSOC` | Mirrors register 3023                                                                                                                                                                                                                                                                                   |

A disabled slot is `0,00:00,00:00,0,0,0,0,0,0,100,10`, all-zero and
layout-neutral regardless of brand.

### Reading a command back by name

A Sunpura S2400 (firmware 1.4.9.9.9.3.8) never answers a read of the control
registers by number (`Get: "Energycontrolparameters"`), but answers
`Get: "EnergycontrolparametersList"` with names in `RegControlField` within a
second, under `ControlInfoField` (measured 22-12-2026):

| Register | Name                                                                                                         |
| -------- | ------------------------------------------------------------------------------------------------------------ |
| 3000     | `EnergyManagement`                                                                                           |
| 3003     | `PowerControlPeriod1` (3004 and on: `PowerControlPeriod2` to `16`), 8 fields: the slot without fields 6 to 8 |
| 3021     | `AIEnabled`                                                                                                  |
| 3022     | `MeterEnabled`                                                                                               |
| 3030     | `ScheduledModeEnabled`                                                                                       |

3020, 3023, 3024 and 3039 have no known name. The slot written as
`1,00:00,23:59,-2000,0,6,5,0,0,100,10` reads back as
`1,0:0,23:59,-2000,0,6,100,10`, so the app compares what it means (on, power,
hours and the two charge limits), never its text
(`lib/protocol/named-check.ts`).

The app learns per session which of the two questions a battery answers
(`lib/protocol/check-route.ts`). A battery that goes by name still gets one
question by number now and then (after 5 minutes, then less and less often, up
to once an hour), so one that does answer by number keeps its correction.

An answer by name is shown and told, but makes the app write in two cases only
(see "The mode changes the switches" and "Confirmed but not done" below): how
soon it follows a command is not known exactly. It was right 41 and 57 s after a
command (measured on an S2400, 22-12-2026); nothing earlier is known. So a
difference is looked up again 15 s after the command for the card at Help, System,
and a message only follows when a look at least 4 minutes after the command still
differs.

**Confirmed but not done (0.7.1).** A confirmation says too little of what the
battery ended up with, and the manufacturer advises to read back after every
change of mode (25-12-2026). An order that was not in the battery at the look right
after it, and since which nothing moved, goes out once more after 1 minute and once
more after 4 (`lib/protocol/order-repeat.ts`): at most twice per order and 10 times
a day, and not again for later orders when it did not help. Once an order was found
in the battery, a difference is somebody's choice and is never overwritten. How
soon a battery shows an order by name is known of our S2400 only (within 41 s). One
that did not show an earlier order within a minute, or that was seen doing an order
it did not show, gets it once more at most, after 4 minutes. With `3` in 3020 the
second time goes with `6`, and so does that only time when the battery never took an
order with `3` and left out the one before too: it may leave those out (see below). On
our own S2400 every order was done (53 of 53, judged by the power within 2 minutes).

**On self-consumption (0.7.1).** No order follows there for hours or days, so
the app asks every 10 minutes whether a Sunpura still stands that way: 3000 = 1, AI
off, meter on, 3030 = 0 and slot 1 empty. After a start of the app it goes by the
battery's tile. A difference at two looks in a row is told once and shown at Help,
System; nothing is written because of it, and the steering does not go by it. Not
on the manufacturer's AI, whose cloud writes slots of its own.

**3 or 6 in register 3020 (0.7.1).** With an order of its own to a Sunpura the app writes
`3` by default, as the manufacturer does in every mode (25-12-2026), or `6`, which
is what it wrote until 0.7.0; a setting of the battery. 3020 cannot be read back, so
the power tells whether the battery follows (`lib/protocol/order-base.ts`). Our
S2400 kept within 25 W of the app's order in 737 of 740 minutes between 10 and 90 %,
with `6`. With `3` it followed charging, holding and discharging as well, within 10
seconds (trial of 26-12-2026). When the battery holds the order (asked by
name, or by number where it only answers that way) but has not followed it 4.5
minutes after it, the same order goes out once with the other value, once in 24
hours at most. That one is then used for 24 hours, and from a
second day on until the firmware changes. Not followed with the other value either:
nothing is kept. But that one message can have been missed, and nobody can see that, so
until 24 hours after the try the kinds of order (charge, wait, deliver) that `3` was
never seen to do on this firmware go with `6`. No verdict when it is asked to charge from
90 %, to deliver under 35 %, when it only does less than asked, or while it charges
itself up to 25 %. Told to wait or to charge, what comes out of its cells counts at
every charge, not its own sun that goes through to the house; from 60 W on when that
lasts 5 minutes (at rest our S2400 never gave more than 32 W). An order that was followed and
then stops gets 5 minutes first: slot 1 ends at 23:59 and begins at 00:00. The same
order given again while the battery holds it does not start the time anew, and for a
battery that does nothing of what is asked (under 100 W) nor does another power of the
same kind: the plan can ask another power at every run.

**No answer to an order (0.7.1).** The app first asks once, 2 s at most, whether
the battery holds it, and sends it again only when that is not so. Such an answer
counts only when the battery was seen to show the order before this one: with two
orders soon after each other it can still be the stand of before both, and then the
app would stop too soon.

The three rules in which an order goes out again, or not (confirmed but not done, the
other value of 3020, no answer), do not apply when the battery setting "Give a command
again when needed" is off: then every order goes out as often as it did until 0.7.0.

### What this app writes and reads on a Sunpura S2400

From our own measurements (firmware 1.4.9.9.9.3.8, December 2026) and the
manufacturer's public page of 21-12-2026. "By name" is
`EnergycontrolparametersList`.

| Register   | Name                                        | This app                                                                                       | Known                                                                                                                                    |
| ---------- | ------------------------------------------- | ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 3000       | `EnergyManagement`                          | writes `1` in every order, reads it after the order                                            | `0` after a power cut                                                                                                                    |
| 3003       | `PowerControlPeriod1`                       | writes the order, reads it back                                                                | A charge from 00:00 to 23:59 goes on over midnight: it repeats every day and never ends by itself                                        |
| 3004-3018  | `PowerControlPeriod2` to `16`               | reads                                                                                          | Never cleared by this app; empty on the battery that was measured                                                                        |
| 3020       | none                                        | writes `3` or `6` with a power (a setting of the battery, see below), `3` for self-consumption | The manufacturer uses `3` in every mode; `6` was measured. Cannot be read back                                                           |
| 3021       | `AIEnabled`                                 | writes, reads                                                                                  | The manufacturer's AI                                                                                                                    |
| 3022       | `MeterEnabled`                              | writes `0` with a power, `1` for self-consumption                                              | Follow the meter                                                                                                                         |
| 3023, 3024 | none                                        | writes a new limit                                                                             | Not on the manufacturer's page, cannot be read back. The app keeps what the battery confirmed                                            |
| 3029       | `ZeroFeedEnabled`                           | reads                                                                                          | The user's own choice                                                                                                                    |
| 3030       | `ScheduledModeEnabled`                      | writes `1` with a power, `0` for self-consumption                                              |                                                                                                                                          |
| 3039       | probably `DeviceGridInputPowerLimit`        | writes the charge limit when it is above 800 W                                                 | Reads the same value (2400); not proved                                                                                                  |
| none       | `InstantControlPeriod`, `VppDispatchPeriod` | reads                                                                                          | Windows with a date and an end that go before the slot; third value 0 waiting, 1 active, 2 over for today. This firmware leaves them out |
| none       | `BaseDischargePower`                        | reads                                                                                          | What it gives in the manual mode when no slot runs: 0                                                                                    |
| none       | `SystemTime`                                | reads, with the diagnostics button                                                             | The battery's clock                                                                                                                      |

One order is one message with all its registers. A charge limit that is changed
does not reach a slot that runs: the slot keeps the limit it was written with
(measured by an owner), so the app sends the order again.

**The mode changes the switches.** The manufacturer's page of 21-12-2026
(firmware 1.4.9.10.1, 1.9.3.10.5 and 1.4.9.9.9.4.0) says that 3030 changes 3021
and 3022 with it: `0` puts both on, `1` both off, so set the mode first and then
the switches. One message holds its registers in rising order, 3030 last. On
1.4.9.9.9.3.8 the AI stays off all the same (measured 22 and 23-12-2026): there
the app writes and asks nothing extra.

On any other firmware of a Sunpura battery: when self-consumption without AI
was confirmed and the battery then says 3030 = `0` but 3021 = `1`, the app
sends 3021 = `0` and 3022 = `1` once more, alone. Without a confirmation it
does so again at the next look, but never later than 45 s after the order. Once
the battery confirmed the switches or the AI was read as off, and after those
45 s, an AI that is on counts as somebody's choice (in the manufacturer's app)
and is left alone until the next order. Not covered: an AI put on by hand
before the first look (within a second or two of the order), or within those
45 s when an answer or a confirmation got lost, a battery that cannot be read
back, and an AI that is already on when the app starts. Tried on
the simulator only, not on a battery with newer firmware.

**`SSumInfoList.ControlEnableStatus`** is in every poll answer and follows
register 3000: `0` with 0, `1` with 1 (seen once each, 23-12-2026). After a
power cut the battery was back with `0`: the house took 552 W and the battery
gave 4 W, until the next order. So when the first three good polls of a new
connection all say `0` while the app steers, the app sends the last order again
(`lib/protocol/control-off.ts`). A `0` on a connection that said `1` before is
left alone: somebody may have chosen it.

### Scaling irregularities

Field values in `EnergyParameter` responses are not consistently scaled, and
the inconsistency does not follow a simple per-field or per-device rule:

- Most fields inside a `Storage_list` entry (one object per physical unit,
  e.g. `AcChargingPower`, `BatteryChargingPower`, `BatteryDischargingPower`,
  `PvChargingPower`, `AcInActivePower`) are in **deciwatts** (divide by 10 to
  get watts).
- `Pv1Power` and `Pv2Power` inside the same `Storage_list` entry are already
  in **watts**, not deciwatts, despite living next to fields that are
  (confirmed on a Sunpura S2400, where the two sum exactly to `TotalPVPower`;
  see the PV section below).
- The system-wide `SSumInfoList` summary fields (`TotalACChargePower`,
  `TotalBatteryOutputPower`, `TotalPVPower`, `TotalGridOutputPower`,
  `TotalChargePower`, `MeterTotalActivePower`) are
  generally already in watts, **except** `TotalBackUpPower`, which is in
  **10W units** (confirmed against a live load: summary `183.2` against a
  storage-side `1832` under the same ~1830W load). The matching per-unit
  field `OffGridLoadPower` is in plain watts, so even the two fields
  representing the same physical quantity use different scales.
- `AverageBatteryAverageSOC` (summary) and `BatterySoc` (per-unit) are both
  already a plain percentage, no scaling.

Do not assume a field's scale from its neighbours or from another field with
a similar name; verify against a live device before trusting a new field.

## PV fields: only the summary total is trustworthy

**Use `SSumInfoList.TotalPVPower` for generation, and nothing else.** The
per-unit `PvChargingPower` is PV going _into the battery_, not PV coming off
the panels. An AFERIY PS240 capture recorded `TotalPVPower: 758` while both
units reported `PvChargingPower: 0`, so anything falling back to the
charging-side field reports a generating array as producing nothing whenever
the panels feed the house instead of the battery.

**`TotalPVPower` is in watts, confirmed against live generation.** An Oscal
Power Storage 2000 owner with two 500W bifacial panels reported `458` under
overcast skies, consistent with the array and the conditions, and an earlier
screenshot from the same device showed `352` alongside `TotalPVChargePower:
265` ([aecc-battery-local#20](https://github.com/StekkerDeal/aecc-battery-local/issues/20)).
This is the one PV field with a real reading behind it.

**`Pv1Power` and `Pv2Power` are filled on some models and not on others.**
A Sunpura S2400 with panels on both inputs filled them: three weeks of Home
Assistant statistics (April 2026) show string 1 peaking at 694W and string 2
at 609W against a `TotalPVPower` peak of 944W, and in every one of 122
generating hours the hourly mean of the two strings equals the hourly mean of
`TotalPVPower`. Read at scale 1.0, that settles them as plain watts. A JET
GreenARK Pro with panels connected generated up to 1204W over the same kind
of period with both string fields at 0 throughout, and the Oscal 458W capture
above and a device advertising `PvStringCount: 4` read 0 as well; that Oscal
owner also confirmed the vendor app shows no per-string values. So a 0 here
means either no sun or a model that does not report strings, and nothing
over the protocol tells the two apart. `Pv3Power` and `Pv4Power` are not
mapped by either integration. `Pv4Power` is no solar power on an S2400: it read
489 without any sun (December 2026). What it is, is not known.

**`PvStringCount` is not a reliable presence signal.** It contradicts itself
across captures: an AEG Solarcube stack reports `4` on the master and `0` on
the slave (same model, same firmware), a JET with panels connected reports `0` and
declares four string fields anyway, and the AFERIY reports `0` on both units
while its summary reports 758W. It cannot currently be used to decide
whether a battery has PV hardware, nor how many strings it has.

The practical consequence: a battery with no panels and a battery at night
are indistinguishable over this protocol. The Homey app therefore asks the
owner to confirm that panels exist rather than detecting it. It integrates
the summary total only, and carries `Pv1Power` and `Pv2Power` through as
display-only readings when the model reports them, so a firmware that fills
them is not thrown away. They are kept out of the energy total on purpose:
where they are filled they sum to `TotalPVPower`, so adding them would count
the same energy twice.

## Battery power: PV minus what leaves the sockets

**Battery power is `TotalPVPower - TotalGridOutputPower - backup power`.**
`TotalGridOutputPower` is the flow at the battery's AC socket: positive
towards the house, negative when charging from the grid. Subtracting it from
PV leaves what the battery takes in, so an energy dashboard that counts the
PV as solar adds up. Without panels it is the socket flow with the sign
flipped.

The other fields do not do this. Per-unit `BatteryChargingPower` reads 0 in
every capture, even while charging. `TotalPVChargePower` reads 0 while panels
alone charge the cells (Sunpura S2400, AFERIY). `TotalChargePower` is the
cell side after conversion losses, 84 to 95% of the input, and 0 while
discharging.

A load on the EPS/backup socket is fed through from the grid and is not
charging, so backup power is subtracted too: `TotalBackUpPower` x10 (the x10
is confirmed on a JET only), else the per-unit `OffGridLoadPower` sum.

## Security: DeviceManagement exposes credentials

**The `DeviceManagement` accessor is not safe to read broadly.** An
exhaustive sweep of that register space returned the device's **WiFi SSID
and password in cleartext** at registers 56 and 57, plus MAC addresses,
serial numbers and cloud endpoints.

This app reads only a fixed, deliberately narrow safe list from
`DeviceManagement`:

```
[2, 8, 9, 20, 21, 76]
```

covering device identity (serial, firmware, model) and WiFi signal strength.
**Contributors must never widen this list**, and must never log a raw,
unfiltered `DeviceManagement` response: doing either risks putting a user's
WiFi password into a log file, a diagnostics export, or a GitHub issue. If a
new field is genuinely needed from this accessor, add its specific register
number to the safe list deliberately, after checking the surrounding
registers in a fresh capture do not also change, and never add a whole
range.
