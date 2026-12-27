/*
 * HbmFind (0.7.0): the search field on Hulp. It looks in the chapters and in
 * every explanation on the sheets, says where one stands ("Vandaag, bij
 * Vandaag tot nu") and goes there: the right tab and sheet, the fold open, a
 * light on it for a moment. Back on the phone, or the bar under the tabs,
 * leads to the results again.
 *
 *   HbmFind.PLACES            where each explanation stands, per sheet
 *   HbmFind.index({...})      what can be found, from the texts of the page
 *   HbmFind.search(idx, q)    what a query finds, the best first: pure
 *   HbmFind.spot(texts, x)    where it is in the page now, or null
 *   HbmFind.create({...})     draws the field and the bar; the page calls
 *                             shown(sheet) for every sheet it opens. waits():
 *                             the open sheet stands out of sight, as it is
 *                             not read yet
 *
 * A sheet is drawn when it is opened, and some explanations are only there
 * with data. So this file searches the texts, not the page: what is not there
 * now is found as well, and the result says that it is not always in sight.
 *
 * This file is the original; settings/index.html carries an exact copy
 * inside its script. After a change: Prettier, then
 * "node scripts/copy-report.cjs". Plain ES5, as the rest of the page.
 */
(function (root) {
  'use strict';

  // Per sheet: [name, the part it stands in, what to know, its texts].
  // Names and texts are keys under "settings". Names with | between them: it
  // is called the first that there is a text for, and found by all of them. What to know: '?' not always in sight,
  // '+' only with Uitgebreid. A text with * at the end stands for all that
  // begin so (of two places on a sheet the longest one gets it), - for texts
  // that are elsewhere; a tap on the name also opens the text with !.
  // test/settings/find-page.test.ts: every long text of the page is here.
  var PLACES = {
    overview: [
      [
        'firststeps.title_todo',
        '',
        '?',
        'notice.* firststeps.no_* firststeps.att_* firststeps.stay_next firststeps.ready_next saved.lock* overview.mode_why_* overview.steer_* overview.live_away overview.away_charges firstuse.prices_* firstuse.no_* firstuse.battery_hidden* today_more.do_* backup.day_* calm.ask_model calm.do_* calm.away_charges',
      ],
      ['asks.one', 'firststeps.title_todo', '?', 'asks.*'],
      [
        'firststeps.all_steps|firststeps.title_begin',
        'firststeps.title_todo',
        '?',
        'firststeps.* begin.* firstuse.wait* firstuse.backfill firstuse.not_yet* firstuse.meters_since insight.meters_all insight.meters_open backup.hint_start calm.begin_long calm.need calm.stay* calm.step_* calm.wait*',
      ],
      ['day.why_title', '', '?', 'day.why* because.*'],
      [
        'overview.why_title',
        '',
        '?',
        'overview.why_shadow overview.why_live* overview.why_line overview.sign_* tell.cmd_* calm.why_*',
      ],
      ['overview.free_title', '', '?', 'overview.free_*'],
      [
        'day.title',
        '',
        '?',
        'day.* overview.chart_* overview.lg_* tell.would* tell.soc_* tell.few_prices tell.bad_price tell.prices_of calm.sent_* calm.then_* calm.next_* calm.top_* calm.after_* calm.not_now',
      ],
      ['day.how_title', 'day.title', '?', '!day.how_1 day.how_*'],
      [
        'planview.blocks_title_live|planview.blocks_title_would|overview.plan_title',
        'day.title',
        '?',
        'planview.* shadow.* overview.plan_* overview.net_* overview.none* guess.* pricedays.plan_* -shadow.forecast calm.plan_*',
      ],
      [
        'planview.fold_calc',
        'day.title',
        '?',
        '!shadow.intro shadow.net_note shadow.set* shadow.holiday shadow.no_charge* shadow.ref',
      ],
      ['overview.yesterday', 'day.title', '?', 'planview.y_*'],
      [
        'planview.more_title',
        'day.sun_title|planview.today_title',
        '?',
        'planview.more_* prices.rank_* prices.ruler_ov_* pricedays.more_*',
      ],
      ['today.title', '', '?', 'today.missing today.self_sub'],
      ['today.more', 'today.title', '?', 'today.* stands.*'],
      [
        'quick.title',
        '',
        '?',
        'quick.* -quick.row* -quick.moved -quick.card_* calm.qk_*',
      ],
      [
        'quick.ch_btn',
        'quick.title',
        '?',
        'quick.ch_* tell.dear_* tell.plan_not',
      ],
      ['quick.rs_btn', 'quick.title', '?', 'quick.rs_* today_more.rs_*'],
      [
        'quick.st_btn',
        'quick.title',
        '?',
        'quick.st_* notice.stopped_* notice.live_on tell.live_*',
      ],
      [
        'day.earn_title|cost.title',
        '',
        '?',
        'cost.recent_* cost.ov_* cost.day_* insight.standby_* sums.no_purchase calm.earn_*',
      ],
      [
        'cost.ov_built',
        'day.earn_title|cost.title',
        '?',
        '!cost.card_note cost.store_line cost.miss_* cost.counted* cost.open_note insight.measured_* -cost.counted_out_*',
      ],
      [
        'cost.split_title',
        'day.earn_title|cost.title',
        '?',
        '!cost.split_note !money.note cost.split_* cost.bridge_* money.*',
      ],
      [
        'day.all_title|overview.now_title',
        '',
        '?+',
        'overview.* overview.plan_shadow overview.plan_live_wait sunhold.note*',
      ],
      [
        'planview.fold_paper|paper_live.name',
        '',
        '?+',
        'paper.* paper_live.* -paper_live.compare_*',
      ],
      [
        'planview.fold_compare',
        '',
        '?+',
        'shadow.compare* cost.moved paper_live.compare_*',
      ],
    ],
    schedule: [
      [
        'steer.title',
        '',
        '',
        'steer.* notice.off_* notice.again needs.* calm.direct calm.live_* calm.mode_*',
      ],
      [
        'words.self_name|steer.self',
        'today_more.steer_more',
        '',
        'steer.self* words.self_*',
      ],
      [
        'steer.no_other',
        'today_more.steer_more',
        '',
        'steer.no_other* other_q.name',
      ],
      [
        'sunhold.label',
        'today_more.steer_more',
        '',
        '!sunhold.rules sunhold.* calm.my_sunhold -sunhold.log_intro -sunhold.counted -sunhold.end_* -sunhold.col_* -sunhold.days_title -sunhold.verdict -sunhold.note*',
      ],
      [
        'lowcharge.label',
        'today_more.steer_more',
        '',
        'lowcharge.* calm.my_lowcharge',
      ],
      [
        'shave.label',
        'today_more.steer_more',
        '',
        '!shave.rules shave.* calm.my_shave calm.shave_* -shave.log_intro -shave.counted -shave.end_* -shave.col_* -shave.months_* -shave.days_title -shave.verdict',
      ],
      [
        'schedule.base_title',
        '',
        '',
        'schedule.base* schedule.sd_* schedule.st_* calm.base calm.sd_*',
      ],
      ['trade.title', 'schedule.base_title', '?', 'trade.*'],
      [
        'plan_settings.reservePct',
        '',
        '',
        '!plan_settings.reservePct_help quick.card_* saved.* outage.hours* outage.none calm.my_reserve',
      ],
      [
        'schedule.title',
        '',
        '',
        '!schedule.help schedule.* quick.row* quick.ch_when* calm.my_week',
      ],
      [
        'away.title',
        '',
        '',
        'away.* -away.help_* calm.my_away calm.away_note',
      ],
      [
        'away.stays_title',
        'away.title',
        '?',
        'away.stays_* away.learn_note away.first_day',
      ],
      ['away.flow_title', 'away.title', '?', 'away.flow_*'],
      ['away.hint_title', 'away.title', '?', 'away.hint_*'],
    ],
    prices: [
      [
        'prices.title',
        '',
        '',
        'prices.* charts.price* guess.line* guess.cell -prices.setup_* -prices.part_*',
      ],
      [
        'prices.ruler_title',
        '',
        '?',
        'prices.ruler_* prices.note* prices.export_* pricedays.note pricedays.none_yet -prices.ruler_ov_*',
      ],
      [
        'prices.ruler_past',
        'prices.ruler_title',
        '?',
        'prices.ruler_past_*',
      ],
      [
        'cost.tab_eur|cost.tab_title',
        '',
        '',
        'cost.* -cost.card_note -cost.moved -cost.ov_* -cost.day_* -cost.recent_head -cost.recent_note -cost.store_line sums.* -sums.no_purchase calm.cost_*',
      ],
      ['eval.title', '', '', 'eval.* pricedays.cost_note sheet.in_days*'],
      ['eval.all_figures', 'eval.title', '?+', 'eval.note'],
      [
        'cost.diff_title',
        '',
        '?',
        'cost.diff_* cost.miss_* cost.counted_* cost.early* calm.diff* calm.pale',
      ],
      [
        'cost.split_title',
        '',
        '?',
        '!cost.split_note !money.note cost.split_* cost.bridge_* money.*',
      ],
      [
        'steering.title',
        'prices.part_compare',
        '+',
        'steering.* prices.part_compare_sub calm.steer_*',
      ],
      ['perfect.title', 'prices.part_compare', '+', 'perfect.*'],
      ['strategies.title', 'prices.part_compare', '+', 'strategies.*'],
      [
        'cost.store_title',
        'prices.part_compare',
        '',
        'cost.store_* cost.counted_out_* cost.none_yet calm.store',
      ],
      [
        'saldering.title',
        'prices.part_compare',
        '',
        'saldering.* calm.saldering',
      ],
      ['year.title', '', '?', 'year.*'],
    ],
    battery: [
      ['tower.how', '', '?', 'tower.*'],
      ['eff.title', '', '', 'eff.* solarfix.eff_*'],
      [
        'eff.trips_title',
        'eff.title',
        '?',
        '!eff.intro eff.lost eff.skipped eff.note_* eff.trips_*',
      ],
      [
        'balance.title',
        '',
        '',
        'balance.* firstuse.batt_* firstuse.bal_* insight.standby_* calm.in_out',
      ],
      [
        'balance.flow_rest_q',
        'balance.title',
        '?',
        'balance.flow_rest_* balance.flow_heat balance.flow_both balance.flow_left',
      ],
      ['balance.flow_all', 'balance.title', '?+', 'balance.card_*'],
      [
        'balance.how_title',
        'balance.periods',
        '?',
        '!balance.flow_how solarfix.balance_* balance.periods',
      ],
    ],
    sun: [
      [
        'weather.title',
        '',
        '',
        'weather.* solar.credit solarfix.* -solarfix.balance_* -solarfix.eta_* -solarfix.eff_* -solarfix.sun_*',
      ],
      ['weather.hours', 'weather.title', '', ''],
      [
        'solar.title',
        '',
        '',
        'solar.* firstuse.planes_* shadow.forecast charts.sun_*',
      ],
      [
        'solar_advice.title',
        '',
        '?',
        'solar_advice.* -solar_advice.short_*',
      ],
      [
        'solar_advice.share_title',
        '',
        '?',
        'solar_advice.share* calm.sun_few calm.sun_learn',
      ],
      [
        'solar_advice.steps_title',
        '',
        '?',
        'solar_advice.step* solar_advice.position* solar_advice.now* solar_advice.masked* solar_advice.roof*',
      ],
      [
        'solar_advice.table_title',
        'solar_advice.title',
        '?+',
        'solar_advice.table_*',
      ],
      [
        'solar.check_title',
        '',
        '?',
        'solar.check_* calm.sun_came solar.back* solar.by_model solar.mae solar.equal solar.weights* solar.factor*',
      ],
    ],
    appliances: [
      [
        'appl.title',
        '',
        '',
        'appl.* devshow.adv_* calm.appl_* calm.unrec* -devshow.adv_hint -appl.devices_* -appl.setup_* -appl.runs_* -appl.behind_* -appl.stale_line -appl.group_ask -appl.replace_hint',
      ],
      [
        'usage.base_title',
        '',
        '',
        '!usage.base_note usage.* -usage.opt_*',
      ],
      [
        'usage.use_title',
        '',
        '',
        'usage.use_* usage.behind_* devshow.unrec_hide devshow.more',
      ],
      [
        'usage.prof_title',
        '',
        '',
        '!usage.prof_note usage.prof_* calm.use_day calm.soon',
      ],
      ['usage.tune_title', 'usage.prof_title', '?', 'usage.tune_*'],
      ['peaks.title', '', '', 'peaks.* calm.peak_lost calm.peaks_lost'],
    ],
    report: [
      [
        'report.choose_title',
        '',
        '',
        'report.choose_* report.cover* report.none_* report.err_* report.todo* report.open* report.print* report.few report.partial report.copy_* calm.rep_about',
      ],
      ['report.sig_title', '', '', 'report.sig_*'],
      [
        'report.sig_push_title',
        '',
        '',
        'report.sig_push_* report.sig_mail',
      ],
      [
        'report.h_short',
        'report.make',
        '?',
        'report.short_* report.tile_* report.kwh',
      ],
      [
        'report.h_source',
        'report.make',
        '?',
        'report.src_* report.one_from',
      ],
      ['report.h_sun', 'report.make', '?', 'report.sun_* report.one_to'],
      [
        'report.h_cost',
        'report.make',
        '?',
        'report.cost_* report.price*',
      ],
      [
        'report.h_battery',
        'report.make',
        '?',
        'report.bat_* report.fact_*',
      ],
      [
        'report.h_devices',
        'report.make',
        '?',
        'report.dev_* report.one_use report.base',
      ],
      ['report.h_when', 'report.make', '?', 'report.hours_*'],
      ['report.h_special', 'report.make', '?', 'report.rec_*'],
      ['report.h_all', 'report.make', '?', 'report.all_* report.star_*'],
      ['report.h_how', 'report.make', '?', 'report.* -report.help_*'],
    ],
    settings: [
      [
        'plan_settings.group_once',
        '',
        '',
        'plan_settings.once_intro plan_settings.intro* calm.ps_intro calm.ps_once',
      ],
      [
        'plan_settings.model_q',
        'plan_settings.group_once',
        '?',
        'plan_settings.model_* plan_settings.risk_* insight.ask_* calm.ps_tested',
      ],
      [
        'plan_settings.capKwh',
        'plan_settings.group_once',
        '',
        '!plan_settings.capKwh_help plan_settings.cap* calm.ps_cap*',
      ],
      [
        'plan_settings.chargeW',
        'plan_settings.group_once',
        '',
        '!plan_settings.chargeW_help plan_settings.sunpura_chargeW plan_settings.device_less insight.over_chargeW insight.over_kept calm.ps_chargeW* calm.ps_less',
      ],
      [
        'plan_settings.dischargeW',
        'plan_settings.group_once',
        '',
        '!plan_settings.dischargeW_help plan_settings.sunpura_dischargeW insight.over_dischargeW calm.ps_dischargeW* calm.ps_wire',
      ],
      [
        'words.jump_reserve',
        'plan_settings.group_once',
        '?',
        'outage.* calm.outlet',
      ],
      [
        'plan_settings.group_fine',
        '',
        '',
        'plan_settings.fine_intro calm.ps_fine plan_settings.* quick.moved tariff.moved -plan_settings.salderingEnd_* -plan_settings.exportEur_*',
      ],
      [
        'tune.sum_title',
        'plan_settings.group_fine',
        '',
        '!tune.how tune.*',
      ],
      [
        'tune.extra_title',
        'tune.sum_title',
        '?',
        'tune.extra_* tune.end_* tune.min_*',
      ],
      [
        'plan_settings.minSocPct',
        'plan_settings.group_limits',
        '',
        '!plan_settings.minSocPct_help plan_settings.sunpura_minSocPct plan_settings.minSoc_protect plan_settings.device_*',
      ],
      [
        'plan_settings.maxSocPct',
        'plan_settings.group_limits',
        '',
        '!plan_settings.maxSocPct_help plan_settings.to_battery',
      ],
      [
        'plan_settings.etaCPct',
        'plan_settings.group_eff',
        '+',
        '!plan_settings.etaCPct_help plan_settings.eta_* solarfix.eta_*',
      ],
      [
        'plan_settings.etaDPct',
        'plan_settings.group_eff',
        '+',
        '!plan_settings.etaDPct_help',
      ],
      [
        'plan_settings.ownW',
        'plan_settings.group_eff',
        '+',
        '!plan_settings.ownW_help plan_settings.own*',
      ],
      [
        'plan_settings.minProfitEur',
        'plan_settings.group_plan',
        '+',
        '!plan_settings.minProfitEur_help',
      ],
      [
        'plan_settings.switchEur',
        'plan_settings.group_plan',
        '+',
        '!plan_settings.switchEur_help',
      ],
      [
        'plan_settings.storeSunEur',
        'plan_settings.group_plan',
        '+',
        '!plan_settings.storeSunEur_help',
      ],
      [
        'usage.opt_smart',
        'plan_settings.group_fine',
        '',
        '!proftune.sw_more usage.opt_* proftune.* -proftune.where',
      ],
      [
        'plan_settings.solarPct',
        'plan_settings.group_solar',
        '+',
        '!plan_settings.solarPct_help solar_advice.short_*',
      ],
      [
        'plan_settings.tradeW',
        'plan_settings.group_trade',
        '+',
        '!plan_settings.tradeW_help plan_settings.sunpura_tradeW',
      ],
      [
        'plan_settings.tradeMinEur',
        'plan_settings.group_trade',
        '+',
        '!plan_settings.tradeMinEur_help',
      ],
      [
        'plan_settings.cold_title',
        'plan_settings.group_cold',
        '+',
        '!plan_settings.cold_intro plan_settings.cold_*',
      ],
      [
        'plan_settings.cold_own_title',
        'plan_settings.group_cold',
        '+',
        'plan_settings.cold_own_note plan_settings.cold_check* plan_settings.cold_notes plan_settings.cold_step',
      ],
      [
        'plan_settings.coldC',
        'plan_settings.group_cold',
        '+',
        '!plan_settings.coldC_help',
      ],
      [
        'plan_settings.coldW',
        'plan_settings.group_cold',
        '+',
        '!plan_settings.coldW_help',
      ],
      [
        'tune.table_title',
        'plan_settings.group_plan',
        '?+',
        'tune.table_* tune.adv_* tune.ex_*',
      ],
      ['batteries.fold', 'plan_settings.group_fine', '+', 'batteries.*'],
      ['plan_settings.reset', '', '', 'plan_settings.reset_*'],
    ],
    sources: [
      [
        'sources.can_title',
        '',
        '',
        '!sources.intro_more sources.can_* sources.intro sources.proposal sources.replaced sources.not_there sources.open sources.all_done sources.suggest_q insight.meters_intro words.src_* calm.src_*',
      ],
      [
        'sources.grid',
        '',
        '',
        '!sources.grid_hint sources.grid_* grid_failover.* insight.slot_*',
      ],
      [
        'sources.battery_meter',
        '',
        '',
        '!sources.battery_meter_hint sources.battery_meter_* grid_failover.battery_*',
      ],
      [
        'sources.pv_ac',
        '',
        '',
        '!sources.pv_ac_hint sources.pv_ac_* sources.pv_meter_*',
      ],
      ['sources.pv_dc', '', '', '!sources.pv_dc_hint sources.pv_dc_*'],
      // 0.7.2: only for who chose a price device before.
      ['sources.price', '', '?', '!sources.price_hint sources.price_*'],
      [
        'sources.solar_forecast',
        '',
        '',
        '!sources.solar_forecast_hint sources.solar_forecast_*',
      ],
      [
        'sources.temp_battery',
        '',
        '',
        '!sources.temp_battery_hint sources.temp_battery_*',
      ],
      [
        'sources.temp_ambient',
        '',
        '',
        '!sources.temp_ambient_hint sources.temp_ambient_*',
      ],
      [
        'sources.temp_outdoor',
        '',
        '',
        '!sources.temp_outdoor_hint sources.temp_outdoor_*',
      ],
      [
        'sources.ems_switch',
        '',
        '',
        '!sources.ems_switch_hint sources.ems_switch_*',
      ],
      ['planes.title', '', '', '!planes.intro_more planes.*'],
      ['location.title', '', '', 'location.* calm.place'],
    ],
    contract: [
      ['pricehelp.title', '', '', 'pricehelp.* sup_next.* calm.ph_*'],
      [
        'pricehelp.homey_title',
        'pricehelp.title',
        '',
        'pricehelp.homey_* pricehelp.example pricehelp.now_*',
      ],
      [
        'feedin.choose_title',
        '',
        '',
        'feedin.* pricehelp.export_* words.import_price calm.fi_choose',
      ],
      ['feedin.g_title', '', '', 'feedin.g_*'],
      [
        'tariff.title',
        '',
        '',
        '!plan_settings.exportEur_help tariff.* plan_settings.salderingEnd_* -tariff.moved calm.tar_how',
      ],
    ],
    fuse: [
      ['group.title', '', '', 'group.* calm.grp_*'],
      ['group.more', 'group.title', '', '!group.help'],
      ['mains.title', '', '', 'mains.* calm.mains*'],
      [
        'group.plugs_title',
        '',
        '?',
        'group.plugs_* group.own_* devshow.grp_hidden',
      ],
      ['group.find', 'group.title', '?', 'group.find_*'],
    ],
    plugs: [
      [
        'appl.devices_title',
        '',
        '',
        'appl.devices_* appl.why_plugs appl.saved appl.behind_* appl.stale_line appl.group_ask appl.replace_hint appl.setup_* appl.runs_* appl.unrec_* design.rooms_note devshow.adv_hint calm.plugs_about',
      ],
      ['replace.button', '', '?', 'replace.*'],
      [
        'replace.meters_title',
        '',
        '',
        'replace.meters_note replace.b_* replace.w_* replace.now_*',
      ],
      ['lamps.title', '', '', 'lamps.* design.lamps_*'],
      ['lamps.sys_title', 'lamps.title', '?', 'lamps.sys_*'],
      [
        'devshow.hidden_fold',
        '',
        '?',
        'devshow.hidden_* devshow.said* devshow.left*',
      ],
    ],
    notify: [
      ['notify.title', '', '', 'notify.* nt_test.* calm.kinds'],
      ['notify.tone_title', '', '', 'notify.tone_*'],
      [
        'notify.when_title',
        'notify.title',
        '',
        '!notify.plan_hours_note notify.plan_hours notify.report_* calm.when_sub',
      ],
      ['notify.push_title', 'notify.title', '', '!notify.push_tip'],
      ['notify.recent_title', '', '', 'notify.recent_*'],
    ],
    record: [
      ['record.enabled', '', '', 'record.* calm.rec_*'],
      [
        'record.tips_title',
        '',
        '',
        '!record.tip_socket record.privacy record.adv_*',
      ],
      ['record.est_title', '', '', 'record.est_*'],
      ['record.merge_title', '', '?', 'record.merge_* share.*'],
    ],
    view: [
      [
        'shell.view_title',
        '',
        '',
        'shell.view_* shell.level_* calm.view_*',
      ],
      [
        'week_start.title',
        '',
        '',
        'week_start.* -week_start.runs calm.week_where',
      ],
    ],
    backup: [
      [
        'backup.a_title',
        '',
        '',
        '!backup.a_what backup.a_* backup.phone backup.make_* backup.long backup.slow backup.made* backup.saved_* backup.gone_made backup.fault_make_failed backup.old_homey backup.no_data backup.starting backup.no_answer backup.busy*',
      ],
      [
        'backup.b_title',
        '',
        '',
        '!backup.b_what backup.b_* backup.take_* backup.good* backup.need_* backup.ask_* backup.said* backup.steers_* backup.wait_* backup.ready backup.restarting backup.gone_file backup.fault_*',
      ],
      [
        'backup.c_title',
        '',
        '?',
        'backup.c_* backup.undo_* backup.undone_* backup.forget_*',
      ],
      [
        'backup.todo_title',
        '',
        '?',
        'backup.todo_* backup.back* backup.trial* backup.row_trial backup.failed backup.expired* backup.refused backup.no_room',
      ],
      ['backup.d_title', '', '', '!backup.d_home backup.d_*'],
    ],
    help: [
      [
        'data.ok_title',
        '',
        '',
        'data.ok_* tech.store* calm.ok_* calm.sys_intro',
      ],
      ['help.first_title', '', '', 'help.first_*'],
    ],
    system: [
      [
        'db.export',
        '',
        '+',
        'db.export_* db.exp_* db.download* db.truncated design.export_usual backup.hint_export calm.sys_export',
      ],
      [
        'data.batteries',
        '',
        '+',
        'data.* command.* moments.* diagexport.* -data.ok_* -data.intro',
      ],
      ['data.support_title', '', '+', 'data.support_* calm.sys_report'],
      ['ctlread.title', '', '?+', 'ctlread.* periods.*'],
      ['schedules.title', '', '?+', 'schedules.*'],
      ['switches.title', '', '?+', 'switches.*'],
      ['echo.title', '', '?+', 'echo.*'],
      ['owndata.title', '', '?+', 'owndata.*'],
      ['db.events_title', '', '+', 'db.events*'],
      ['restarts.title', '', '?+', 'restarts.*'],
      ['data.selftest', '', '+', 'data.test_*'],
      [
        'sunhold.label',
        '',
        '?+',
        'sunhold.log_intro sunhold.counted sunhold.end_* sunhold.col_* sunhold.days_title sunhold.verdict',
      ],
      [
        'shave.label',
        '',
        '?+',
        'shave.log_intro shave.counted shave.end_* shave.col_* shave.months_* shave.days_title shave.verdict',
      ],
      ['db.title', '', '+', 'db.*'],
      ['db.mem_steps', 'db.title', '+', 'db.mem_*'],
      ['db.bf_nolog_which', 'db.title', '?+', '!db.bf_nolog_why'],
    ],
  };
  // The words people use for what the page calls something else: lists in the
  // locales (settings.find.same.<name>), "word, word = what it is called".
  var SAME = [
    'outage',
    'full',
    'modules',
    'coins',
    'price',
    'feedin',
    'contract',
    'yield',
    'meters',
    'fuse',
    'peaks',
    'away',
    'machines',
    'push',
    'pictures',
    'chart',
    'solar',
    'cold',
    'weather',
    'loss',
    'manual',
    'stop',
    'swap',
    'number',
    'defaults',
    'offline',
    'battery',
    'charge',
    'standby',
    'self',
    'tested',
    'widgets',
    'files',
    'week',
    'start',
    'backup',
    'maker',
  ];
  var LONG = 5; // words: a shorter text is a label, not an explanation
  var FEW = 8; // results in sight; the others after a tap

  function has(o, k) {
    return Object.prototype.hasOwnProperty.call(o, k);
  }

  // ---- words --------------------------------------------------------
  // The words of a text: small letters without accents, so "Één" is "een".
  function words(s) {
    s = String(s).toLowerCase();
    if (s.normalize)
      s = s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    // 0.7.0: "2400" finds "2.400 W" (and "2,400 W"), and the other way.
    s = s.replace(/(\d)[.,](?=\d{3}(?!\d))/g, '$1');
    return s.replace(/\{\w+\}/g, ' ').match(/[a-z0-9]+/g) || [];
  }
  function flat(s) {
    return ' ' + words(s).join(' ') + ' ';
  }
  // A name without the numbers the page fills in: "De stappen van het begin
  // ({n} van de {m} klaar)" is "De stappen van het begin".
  function bare(s) {
    return String(s)
      .replace(/\s*\([^()]*\{\w+\}[^()]*\)/g, '')
      .replace(/[\s:,·]*\{\w+\}.*$/, '')
      .replace(/:$/, '');
  }
  // How well a word of a text fits a word of the query, 0 to 4.
  function fits(q, w) {
    if (q === w) return 4;
    if (w.indexOf(q) === 0) return q.length > 2 ? 3 : 0;
    // "meterstanden" finds "meterstand", "vervangt" finds "vervangen".
    var n = 0;
    while (n < q.length && q.charAt(n) === w.charAt(n)) n++;
    if (n === w.length && n > 3 && q.length - n < 4) return 3;
    if (n > 4 && q.length - n < 4 && w.length - n < 4) return 2.5;
    // Inside a longer word: "reserve" in "noodstroomreserve".
    return q.length > 3 && w.indexOf(q) > 0 ? 2 : 0;
  }
  // How many letters differ, for a slip of the finger; more than most is
  // not counted on.
  function apart(a, b, most) {
    if (Math.abs(a.length - b.length) > most) return most + 1;
    var row = [];
    var i;
    var j;
    for (j = 0; j <= b.length; j++) row[j] = j;
    for (i = 1; i <= a.length; i++) {
      var left = row.slice();
      row[0] = i;
      var low = i;
      for (j = 1; j <= b.length; j++) {
        row[j] = Math.min(
          left[j] + 1,
          row[j - 1] + 1,
          left[j - 1] + (a.charAt(i - 1) === b.charAt(j - 1) ? 0 : 1)
        );
        low = Math.min(low, row[j]);
      }
      if (low > most) return most + 1;
    }
    return row[b.length];
  }

  // ---- what can be found --------------------------------------------
  // The texts of the page (settings, as Homey has them) by their first part:
  // { overview: ['overview.now_title', ...] }.
  function keysOf(texts) {
    var out = {};
    var walk = function (o, at, group) {
      Object.keys(o || {}).forEach(function (k) {
        var key = at ? at + '.' + k : k;
        if (typeof o[k] === 'string') (out[group || k] || []).push(key);
        else {
          if (!group) out[k] = [];
          walk(o[k], key, group || k);
        }
      });
    };
    walk(texts, '', '');
    return out;
  }
  // Which place of a sheet has which texts: [[key, ...], ...] in the order
  // of PLACES[sheet]. The longest pattern that fits gets the text; with - before
  // it: that text is not on this sheet.
  function share(places, keys) {
    var out = places.map(function () {
      return [];
    });
    var by = {};
    places.forEach(function (x, i) {
      x[3].split(' ').forEach(function (p) {
        var not = p.charAt(0) === '-';
        p = p.replace(/^[!-]/, '');
        if (!p) return;
        var g = p.split('.')[0];
        var star = p.slice(-1) === '*';
        (by[g] = by[g] || []).push([
          star ? p.slice(0, -1) : p,
          star,
          not ? -1 : i,
        ]);
      });
    });
    Object.keys(by).forEach(function (g) {
      (keys[g] || []).forEach(function (key) {
        var best = -1;
        var who = [];
        by[g].forEach(function (p) {
          if (p[1] ? key.indexOf(p[0]) !== 0 : key !== p[0]) return;
          // The very text itself goes before every beginning of it.
          var n = p[1] ? p[0].length : 999;
          if (n > best) who = [];
          if (n >= best) who.push(p[2]);
          best = Math.max(best, n);
        });
        who.forEach(function (i) {
          if (i >= 0 && out[i].indexOf(key) < 0) out[i].push(key);
        });
      });
    });
    return out;
  }
  // o.texts   the texts of the page (settings)
  // o.sheets  the sheets themselves: [{sheet, name, about: [keys], tab}]
  // o.where   the name of a sheet with its tab, as in "Inzicht, Zon"
  // o.chapters the chapters of Hulp: [{id, title, keys, all}]; all: the
  //           short texts as well
  function index(o) {
    var get = function (key) {
      var v = o.texts;
      String(key)
        .split('.')
        .forEach(function (k) {
          v =
            v !== null && typeof v === 'object' && has(v, k)
              ? v[k]
              : undefined;
        });
      return typeof v === 'string' ? v : '';
    };
    var items = [];
    var vocab = {};
    var add = function (x, name, keys) {
      x.name = bare(name);
      x.title = flat(x.name);
      x.names = words(x.name);
      x.texts = [];
      keys.forEach(function (k) {
        var s = get(k);
        var w = words(s);
        if (w.length < LONG && !x.all) return;
        x.texts.push({ key: k, raw: s, flat: flat(s), words: w });
        w.forEach(function (y) {
          vocab[y] = 1;
        });
      });
      x.names.forEach(function (y) {
        vocab[y] = 1;
      });
      if (x.name) items.push(x);
    };
    (o.sheets || []).forEach(function (s) {
      add(
        {
          kind: 'sheet',
          id: s.sheet,
          sheet: s.sheet,
          tab: s.tab,
          all: true,
        },
        s.name,
        s.about
      );
    });
    var keys = keysOf(o.texts);
    Object.keys(PLACES).forEach(function (sheet) {
      var shared = share(PLACES[sheet], keys);
      PLACES[sheet].forEach(function (x, i) {
        var there = function (k) {
          return k.split('|').map(get).filter(Boolean);
        };
        var names = there(x[0]);
        add(
          {
            kind: 'place',
            id: sheet + ' ' + x[0],
            sheet: sheet,
            tab: o.where(sheet),
            // "Vergelijken", without "(voor wie meer wil weten)".
            part: bare(there(x[1])[0] || '').replace(
              /\s*\([^()]*\)$/,
              ''
            ),
            maybe: x[2].indexOf('?') >= 0,
            full: x[2].indexOf('+') >= 0,
            calls: names.map(bare),
            main: (/!(\S+)/.exec(x[3]) || [])[1] || '',
          },
          names[0] || '',
          shared[i]
        );
      });
    });
    (o.chapters || []).forEach(function (c) {
      add(
        { kind: 'chapter', id: c.id, sheet: 'help', all: c.all },
        get(c.title),
        c.keys
      );
    });
    // A name that more places of a sheet have ("Hoe lees ik dit?").
    var often = {};
    items.forEach(function (x) {
      var k = x.sheet + x.title;
      often[k] = (often[k] || 0) + 1;
    });
    items.forEach(function (x) {
      x.shared = x.kind === 'place' && often[x.sheet + x.title] > 1;
    });
    var same = SAME.map(function (k) {
      var side = get('find.same.' + k).split('=');
      var list = function (s) {
        return String(s || '')
          .split(',')
          .map(words)
          .filter(function (w) {
            return w.length;
          });
      };
      return { from: list(side[0]), to: list(side[1]) };
    });
    same.forEach(function (s) {
      s.from.forEach(function (f) {
        if (f.length === 1) vocab[f[0]] = 1;
      });
    });
    var stop = {};
    words(get('find.stop')).forEach(function (w) {
      stop[w] = 1;
    });
    return {
      items: items,
      vocab: Object.keys(vocab),
      known: vocab,
      same: same,
      stop: stop,
    };
  }

  // ---- searching ----------------------------------------------------
  // The query in every way it can be read: as typed, and with a word of it
  // changed for what the page calls it. A changed word is a list: those words
  // next to each other.
  function ways(idx, toks) {
    var out = [toks];
    var known = {};
    for (var i = 0; i < out.length && out.length < 16; i++) {
      var way = out[i];
      idx.same.forEach(function (s) {
        s.from.forEach(function (f) {
          // 0.7.2: "wie" asks for the maker only when it is all that is
          // asked, not in "wie stuurt de accu".
          if (
            f.length < way.length &&
            f.length === 1 &&
            has(idx.stop, f[0])
          )
            return;
          for (var at = 0; at + f.length <= way.length; at++) {
            var ok = f.every(function (w, j) {
              var q = way[at + j];
              if (typeof q !== 'string') return false;
              if (q === w) return true;
              if (q.length < 4 || w.length < 4) return false;
              // While typing: "vakan". A word by itself ("meter") is not
              // the beginning of another one ("meterstand").
              if (w.indexOf(q) === 0) return !has(idx.known, q);
              return fits(q, w) >= 2.5; // "muntjes" for "muntje"
            });
            if (!ok) continue;
            s.to.forEach(function (to) {
              var next = way.slice();
              next.splice(at, f.length, to);
              var id = JSON.stringify(next);
              if (has(known, id)) return;
              known[id] = 1;
              out.push(next);
            });
          }
        });
      });
    }
    return out;
  }
  // A word that is nowhere: the word that is one or two letters away.
  function meant(idx, q) {
    if (q.length < 5) return null;
    var most = q.length > 7 ? 2 : 1;
    var best = null;
    var low = most + 1;
    idx.vocab.forEach(function (w) {
      if (w.length < 4 || w.charAt(0) !== q.charAt(0)) return;
      var n = apart(q, w, most);
      if (n < low) {
        low = n;
        best = w;
      }
    });
    return best;
  }
  function search(idx, query) {
    var all = words(query);
    var none = { hits: [], meant: null };
    if (!all.length || all.join('').length < 2) return none;
    // Without the words that say nothing by themselves, unless there are no
    // others.
    var less = function (way) {
      var some = way.filter(function (w) {
        return typeof w !== 'string' || !has(idx.stop, w);
      });
      return some.length ? some : way;
    };
    // Per word of the query: which words of the texts fit it, and how well.
    var fit = {};
    var fitOf = function (q) {
      if (has(fit, q)) return fit[q];
      var m = {};
      var n = 0;
      idx.vocab.forEach(function (w) {
        var x = fits(q, w);
        if (x) {
          m[w] = x;
          n++;
        }
      });
      return (fit[q] = { words: m, n: n });
    };
    var instead = null; // what it looked for in place of a slip
    var toks = all.map(function (q) {
      if (has(idx.stop, q) || fitOf(q).n) return q;
      var other = meant(idx, q);
      if (other) instead = other;
      return other || q;
    });
    var best = [];
    var whole = ' ' + all.join(' ') + ' ';
    ways(idx, toks).forEach(function (way, no) {
      way = less(way);
      var score = way.map(function (q) {
        var phrase = typeof q !== 'string';
        var m = phrase ? null : fitOf(q).words;
        var one = phrase && q.length === 1 ? fitOf(q[0]).words : m;
        // How well a text fits this word; one word is looked up, more of
        // them have to stand next to each other.
        var of = function (f, ws) {
          if (!one) return f.indexOf(' ' + q.join(' ')) >= 0 ? 4 : 0;
          var top = 0;
          for (var i = 0; i < ws.length; i++)
            if (has(one, ws[i])) top = Math.max(top, one[ws[i]]);
          return top;
        };
        var n = 0;
        var per = idx.items.map(function (x) {
          var name = of(x.title, x.names);
          var texts = x.texts.map(function (y) {
            return of(y.flat, y.words);
          });
          var most = texts.length ? Math.max.apply(null, texts) : 0;
          if (name || most) n++;
          return { name: name, texts: texts, most: most };
        });
        return {
          per: per,
          rare: Math.log(1 + idx.items.length / (1 + n)),
        };
      });
      idx.items.forEach(function (x, i) {
        var got = 0;
        var sum = 0;
        var texts = x.texts.map(function () {
          return 0;
        });
        var name = 0;
        score.forEach(function (s) {
          var y = s.per[i];
          if (!y.name && !y.most) return;
          got++;
          if (y.name) name++;
          sum += Math.max(y.name * 6, y.most) * s.rare;
          y.texts.forEach(function (v, j) {
            // A word that is in the name says less about which text.
            texts[j] += y.name ? v / 10 : v * s.rare;
          });
        });
        if (!got) return;
        // As typed goes before what it may mean; the words of the query
        // next to each other go before the same words far apart.
        var line = way
          .map(function (q) {
            return typeof q === 'string' ? q : q.join(' ');
          })
          .join(' ');
        if (x.title.indexOf(' ' + line) === 0) sum += 14;
        else if (x.title.indexOf(' ' + line) > 0) sum += 8;
        // "Wat is een kWh": a name that has it as it was typed, also the words
        // that say little.
        if (all.length > way.length) {
          if (x.title.indexOf(whole) === 0) sum += 30;
          else if (x.title.indexOf(whole) > 0) sum += 24;
        }
        // The old name of a tab, in the list of old and new places.
        if (
          x.title.indexOf(' ' + line) < 0 &&
          x.texts.some(function (y) {
            return y.flat === whole;
          })
        )
          sum += 40;
        var at = 0;
        var said = 0; // the query word for word in one of the texts
        texts.forEach(function (v, j) {
          var f = x.texts[j].flat;
          if (way.length > 1 && f.indexOf(' ' + line) >= 0) {
            v += 3;
            sum += 1;
          }
          // "nul op de meter", also with the words that say little.
          if (all.length > 1 && v && f.indexOf(whole) >= 0) {
            v += 6;
            said = 8;
          }
          texts[j] = v;
          if (v > texts[at]) at = j;
        });
        sum += said;
        if (no) sum *= 0.9;
        sum *= got / way.length;
        var hit = {
          item: x,
          part: got / way.length,
          sum: sum,
          no: i,
          // Every word is in the name: then that is what was found.
          text:
            name === way.length || !texts.length || !texts[at]
              ? null
              : x.texts[at],
          way: way,
        };
        var had = best[i];
        if (!had || hit.sum > had.sum) best[i] = hit;
      });
    });
    // With all words of the query, or as many as there are together; one with
    // less of them only when it fits well (a word that is in its name).
    var part = 0;
    var high = 0;
    best = best.filter(function (h) {
      if (!h) return false;
      part = Math.max(part, h.part);
      high = Math.max(high, h.sum);
      return true;
    });
    return {
      hits: best
        .filter(function (h) {
          return h.part === part || h.sum > high * 0.4;
        })
        .sort(function (a, b) {
          return b.sum - a.sum || a.no - b.no;
        }),
      meant: instead,
    };
  }

  // Is a word of a text one of those that were looked for (hit.way)?
  function sought(way) {
    return function (word) {
      return words(word).some(function (w) {
        return way.some(function (q) {
          return typeof q === 'string'
            ? fits(q, w) > 0
            : q.some(function (y) {
                return y.length > 2 && fits(y, w) >= 2;
              });
        });
      });
    };
  }
  // A piece of the text that was found, around the first word that fits:
  // [[text, is it such a word], ...].
  function snippet(hit) {
    var raw = hit.text.raw.replace(/\{\w+\}/g, '…');
    var ok = sought(hit.way);
    var bits = raw.split(' ');
    var at = 0;
    while (at < bits.length && !ok(bits[at])) at++;
    if (at === bits.length) at = 0;
    // From the beginning of the sentence, when that is near.
    var from = at;
    while (from > 0 && at - from < 14 && !/[.:!?;]$/.test(bits[from - 1]))
      from--;
    if (from > 0 && at - from >= 14) from = at - 4;
    var out = [];
    var put = function (text, on) {
      var end = out[out.length - 1];
      if (end && end[1] === on) end[0] += text;
      else out.push([text, on]);
    };
    // Only the word itself is marked, not the comma behind it.
    var mark = function (bit) {
      if (!ok(bit)) return put(bit, false);
      var m =
        /^([^A-Za-z0-9\u00c0-\u024f]*)(.*?)([^A-Za-z0-9\u00c0-\u024f]*)$/.exec(
          bit
        );
      if (m[1]) put(m[1], false);
      put(m[2], true);
      if (m[3]) put(m[3], false);
    };
    if (from > 0) put('… ', false);
    var n = 0;
    for (var i = from; i < bits.length && n < 130; i++) {
      if (i > from) put(' ', false);
      mark(bits[i]);
      n += bits[i].length + 1;
    }
    if (i < bits.length) put(' …', false);
    return out;
  }

  // ---- where it is in the page --------------------------------------
  function eachText(node, f) {
    var kids = node.childNodes || [];
    for (var i = 0; i < kids.length; i++) {
      var c = kids[i];
      if (typeof c === 'string') f(c, node);
      else if (c.nodeType === 3) f(c.data, node);
      else if (
        !c.hidden &&
        c.id !== 'helpFind' && // the results are not the place itself
        !unseen(c) &&
        !/^(script|style|select|svg|textarea)$/i.test(c.tagName || '')
      )
        eachText(c, f);
    }
  }
  function up(node, test, end) {
    for (var x = node; x && x !== end; x = x.parentNode)
      if (test(x)) return x;
    return null;
  }
  var isFold = function (x) {
    return x.tagName === 'DETAILS';
  };
  var isSummary = function (x) {
    return x.tagName === 'SUMMARY';
  };
  var isHead = function (x) {
    return /^H[1-6]$/.test(x.tagName);
  };
  var isPress = function (x) {
    return /^(BUTTON|LABEL)$/.test(x.tagName);
  };
  // Is it in a fold of that name ("Plan · minimale winst € 0,02")?
  function under(node, part) {
    return !!up(node, function (x) {
      var s = isFold(x) ? x.querySelector('summary') : null;
      return !!s && flat(s.textContent).indexOf(part) === 0;
    });
  }
  // The fold right under a heading ("Niet thuis" with its state in a line).
  function next(x) {
    var n = isHead(x) ? x.nextSibling : null;
    while (n && !n.tagName) n = n.nextSibling;
    return n && isFold(n) && !n.hidden ? n : null;
  }
  // The longest piece of a text without a number the page fills in.
  function longest(raw) {
    var top = '';
    String(raw)
      .split(/\{\w+\}/)
      .forEach(function (s) {
        var f = flat(s);
        if (f.length > top.length) top = f;
      });
    return top.slice(1, -1);
  }
  // Its sentences, each without those numbers: the page may show the first
  // one and fold up the others ("Hoe werkt dit?").
  function pieces(raw) {
    return String(raw)
      .split(/\{\w+\}|[.:;!?](?=\s|$)/)
      .map(function (s) {
        return flat(s).slice(1, -1);
      })
      .filter(function (s) {
        return s.length > 11;
      });
  }
  // 0.7.2: said shorter in Eenvoudig (HbmSheet.calm): it shows only in the
  // line of a fold that is open.
  function unseen(x) {
    var is = x.classList;
    return (
      !!is &&
      is.contains('sh-long') &&
      (is.contains('sh-stay') || !up(x, isSummary))
    );
  }
  // The texts that are in the page now, under the sheets given: [words, the
  // element around them, the heading it is in or null].
  function textsIn(roots) {
    var bits = [];
    roots.forEach(function (r) {
      eachText(r, function (s, node) {
        var f = flat(s);
        if (f.length > 2) bits.push([f, node, up(node, isHead)]);
      });
    });
    return bits;
  }
  // Where a place is in those texts: { to: what to bring into
  // view, light: [what lights up], exact: is it the text itself }, or null.
  // text: a text of it ({raw}) that was found, else null: the name; ok(word):
  // was that word looked for. main: the text that opens along with the name.
  function spot(bits, x, text, main, ok) {
    var head = '';
    var part = x.part ? flat(x.part) : '';
    var calls = (x.calls || [x.name]).map(flat);
    var texts = (x.texts || []).slice(0, 40).map(function (y) {
      return longest(y.raw);
    });
    var words_ = function (want) {
      // A short one ("Bronnen") only when it stands there by itself.
      for (var i = 0; want && i < bits.length; i++)
        if (
          want.length < 8
            ? bits[i][0] === ' ' + want + ' '
            : bits[i][0].indexOf(want) >= 0
        )
          return bits[i][1];
      return null;
    };
    var first = function (list) {
      for (var i = 0, y = null; !y && i < list.length; i++)
        y = words_(list[i]);
      return y;
    };
    var name = null;
    var high = 0;
    bits.forEach(function (b) {
      var h = b[2];
      var call = calls.filter(function (c) {
        return b[0].indexOf(c) === 0;
      })[0];
      var sum = call ? up(b[1], isSummary) : null;
      // With its unit or its number behind it: "Laadvermogen (W)".
      if (
        call &&
        (h || sum || b[0].split(' ').length - call.split(' ').length < 4)
      ) {
        var fold = sum && up(sum, isFold);
        var points = 1 + (sum ? 3 : h ? 2 : 0);
        // In its own part, and with its own texts in it: of more folds with
        // this name ("Hoe lees ik dit?") only such a one is this place.
        var here =
          part && (head.indexOf(part) === 0 || under(b[1], part)) ? 3 : 0;
        if (fold) {
          if (calls.indexOf(b[0]) >= 0) points += 1;
          var body = flat(fold.textContent);
          var n = texts.filter(function (t) {
            return t.length > 12 && body.indexOf(t) >= 0;
          }).length;
          // One text may stand in two places; two of them do not.
          here += n > 1 ? 4 : n;
        }
        points = x.shared && here < 3 ? 0 : points + here;
        if (points > high) {
          high = points;
          name = fold || h || up(b[1], isPress) || b[1];
        }
      }
      if (h) head = b[0];
    });
    var it = null;
    if (text) {
      // As a whole, or the sentence with the words of the query.
      var list = pieces(text.raw);
      var count = function (s) {
        return ok ? s.split(' ').filter(ok).length : 0;
      };
      var good = function (s) {
        return count(s) > 0;
      };
      it = first(
        [longest(text.raw)].concat(
          // 0.7.2: the one with the most of them first: a long text may stand
          // there in pieces, with a title above each (HbmSheet.calm).
          list.filter(good).sort(function (a, b) {
            return count(b) - count(a);
          }),
          // A short one without such a word may stand in any text.
          list.filter(function (s) {
            return s.length > 29 && !good(s);
          })
        )
      );
    }
    if (it) {
      it = up(it, isPress) || it;
      return { to: it, light: [it], exact: true };
    }
    if (!name) return null;
    var light = [name];
    var fold = text ? null : next(name);
    // The last sentences are the ones that are folded up.
    var more = main
      ? first([longest(main)].concat(pieces(main).reverse()))
      : null;
    if (fold) light.push(fold);
    // In the part itself it is lit with it, unless one more fold is around it.
    var seen = function (box) {
      return (
        !!box &&
        inside(box, more) &&
        !(isFold(box) && up(more, isFold) !== box)
      );
    };
    if (more && !seen(name) && !seen(fold)) light.push(more);
    return { to: name, light: light, exact: !text };
  }
  function inside(box, x) {
    return !!up(x, function (y) {
      return y === box;
    });
  }

  // ---- the field, the results and the way back ----------------------
  // p: doc, win, el(tag, text, class), t(key, map) for settings.find,
  //    texts() the texts of the page, sheets, where, chapters (see index),
  //    simple() is Eenvoudig on, sheet() the sheet that is open,
  //    go(sheet) opens one, sections(sheet) its elements,
  //    reveal(node) opens what is around a node
  function create(p) {
    var doc = p.doc;
    var win = p.win;
    var t = p.t;
    var idx = null;
    var field = null;
    var say = null;
    var list = null;
    var every = false; // all results in sight
    var last = '';
    var jump = null; // what was opened from a result, till one is back
    var turn = 0; // the landing that is under way
    var ours = false; // the page of now in the browser's history is ours
    var quiet = false; // our own step back in it: nothing to do

    // The bar under the tabs: back to the results.
    var bar = doc.getElementById('fiBar');
    var back = p.el('button', '', 'fi-back');
    back.type = 'button';
    back.id = 'fiBack';
    bar.appendChild(back);
    var gone = p.el('p', '', 'fi-gone');
    gone.id = 'fiGone';
    gone.setAttribute('role', 'status');
    gone.hidden = true;
    bar.appendChild(gone);
    back.addEventListener('click', home);
    function barShow(on) {
      bar.hidden = !on;
      if (on) {
        // Under the line about the link, in the wide window.
        var wide = doc.getElementById('wideBar');
        bar.style.top = wide ? wide.offsetHeight + 'px' : '';
        return;
      }
      tell('');
      doc.documentElement.style.scrollPaddingTop = '';
    }
    function tell(text) {
      if (gone.textContent !== text) gone.textContent = text;
      gone.hidden = !text;
    }

    function ready() {
      if (!idx)
        idx = index({
          texts: p.texts(),
          sheets: p.sheets,
          where: p.where,
          chapters: p.chapters,
        });
      return idx;
    }

    // The field above everything on Hulp.
    function draw(box) {
      if (field) return;
      field = p.el('input', null, 'fi-in');
      field.type = 'search';
      field.id = 'fiText';
      [
        ['placeholder', t('hint')],
        ['aria-label', t('label')],
        ['aria-controls', 'fiHits'],
        ['autocomplete', 'off'],
        ['autocapitalize', 'off'],
        ['spellcheck', 'false'],
        ['enterkeyhint', 'search'],
      ].forEach(function (a) {
        field.setAttribute(a[0], a[1]);
      });
      box.setAttribute('role', 'search');
      box.appendChild(field);
      say = p.el('p', t('about'), 'muted fi-say');
      say.id = 'fiSay';
      say.setAttribute('role', 'status');
      box.appendChild(say);
      list = p.el('div', null, 'sh-list fi-hits');
      list.id = 'fiHits';
      list.hidden = true;
      box.appendChild(list);
      field.addEventListener('focus', ready);
      field.addEventListener('input', function () {
        if (field.value === last) return;
        every = false;
        show();
      });
      field.addEventListener('keydown', function (ev) {
        if (ev.key !== 'Enter') return;
        // The keyboard of the phone goes away, the first result is next.
        var first = list.querySelector('button');
        if (first) first.focus();
      });
    }
    function show() {
      last = field.value;
      seen = {};
      list.textContent = '';
      var some = words(last).join('').length > 1;
      var r = some ? search(ready(), last) : { hits: [] };
      var n = r.hits.length;
      list.hidden = !n;
      say.textContent = !some
        ? t('about')
        : (r.meant && n ? t('meant', { word: r.meant }) + ' ' : '') +
          (n ? t(n === 1 ? 'one' : 'many', { n: n }) : t('none'));
      r.hits.slice(0, every ? n : FEW).forEach(function (h) {
        list.appendChild(line(h));
      });
      if (every || n <= FEW) return;
      var more = p.el('button', t('all', { n: n }), 'fi-more');
      more.type = 'button';
      more.addEventListener('click', function () {
        every = true;
        show();
        var next = list.querySelectorAll('button')[FEW];
        if (next) next.focus();
      });
      list.appendChild(more);
    }
    // Where it stands, in words; never a promise that it is there now.
    function where(x) {
      if (x.kind === 'chapter') return t('chapter');
      if (x.kind === 'sheet') return x.tab || t('tab');
      var s = x.part ? t('at', { tab: x.tab, part: x.part }) : x.tab;
      if (x.full && p.simple()) s = t('full', { where: s });
      return x.maybe && !here(x) ? t('maybe', { where: s }) : s;
    }
    // Is it in the page at this moment? Vandaag is, from the start; what is
    // not drawn yet is not there.
    var seen = {};
    function here(x) {
      if (!has(seen, x.sheet))
        seen[x.sheet] = textsIn(p.sections(x.sheet));
      return !!spot(seen[x.sheet], x, null, null);
    }
    function line(h) {
      var b = p.el('button', null, 'sh-line fi-hit');
      b.type = 'button';
      b.setAttribute('data-find', h.item.kind + ' ' + h.item.id);
      var box = p.el('span', null, 'sh-line-t');
      box.appendChild(p.el('b', h.item.name));
      box.appendChild(p.el('span', where(h.item), 'fi-where'));
      if (h.text) {
        var s = p.el('span', null, 'fi-text');
        snippet(h).forEach(function (x) {
          s.appendChild(p.el(x[1] ? 'mark' : 'span', x[0]));
        });
        box.appendChild(s);
      }
      b.appendChild(box);
      b.addEventListener('click', function () {
        go(
          {
            sheet: h.item.sheet,
            item: h.item,
            text: h.text,
            way: h.way,
            words: 'back',
          },
          b
        );
      });
      return b;
    }

    // ---- there ----
    // j: { sheet, item, text, way, words: what the bar says }; from: the
    // button that was pressed.
    function go(j, from) {
      jump = j;
      j.from = from;
      if (!ours && win.history && win.history.pushState) {
        try {
          // What another part of the page keeps there (settings/wide.js, its
          // number for F5) goes along.
          var s = { hbmFind: 1 };
          var was = win.history.state || {};
          Object.keys(was).forEach(function (k) {
            s[k] = was[k];
          });
          win.history.pushState(s, '');
          ours = true;
        } catch (e) {
          void e; // then the bar is the way back
        }
      }
      back.textContent = t(j.words);
      tell('');
      shine([]);
      if (p.sheet() !== j.sheet) p.go(j.sheet);
      barShow(true);
      if (j.item && j.item.kind !== 'sheet') land(j);
      else turn++;
    }
    // The sheet fills while the app answers: looked for till it is there, and
    // kept in view for a moment when cards above it still come in. A touch of
    // the user ends that.
    var EVENTS = ['wheel', 'touchstart', 'mousedown', 'keydown'];
    function land(j) {
      var mine = ++turn;
      var started = Date.now();
      var since = 0;
      var had = null;
      var stop = function () {
        if (mine === turn) turn++;
        listen(false);
      };
      var listen = function (on) {
        EVENTS.forEach(function (e) {
          var f = on ? win.addEventListener : win.removeEventListener;
          if (f) f.call(win, e, stop, { passive: true });
        });
      };
      var look = function () {
        if (mine !== turn) return listen(false);
        var now = Date.now();
        // Out of sight a light is seen by nobody, and nothing can be scrolled
        // to: the looking begins when the sheet stands there.
        if (p.waits && p.waits()) {
          started = now;
          win.setTimeout(look, 100);
          return;
        }
        var at = p.sheet() === j.sheet ? find(j) : null;
        if (at) {
          if (!since) since = now;
          // The text itself may come in a little later than its card.
          if (at.exact) tell('');
          else if (now - since > 1200)
            tell(t(at.to.tagName === 'BUTTON' ? 'press' : 'near'));
          at.light.forEach(p.reveal);
          p.reveal(at.to);
          if (at.to !== had) {
            had = at.to;
            shine(at.light);
            keys(at.to);
          }
          view(at);
        } else if (!since && now - started > 5000) {
          tell(t('gone'));
        }
        // Found: a card drawn anew right after gets its light again. Not
        // found: a slow Homey gets 25 s.
        if (since ? now - since > 2400 : now - started > 25000)
          return stop();
        win.setTimeout(look, 200);
      };
      // Not at once: the touch that got us here is still going on.
      win.setTimeout(function () {
        if (mine !== turn) return;
        listen(true);
        look();
      }, 60);
    }
    function find(j) {
      var x = j.item;
      if (x.kind === 'chapter') {
        var c = doc.getElementById('help-' + x.id);
        if (!c) return null;
        var in_ = j.text
          ? spot(textsIn([c]), { name: '' }, j.text, null, sought(j.way))
          : null;
        return in_ || { to: c, light: [c], exact: true };
      }
      var main = x.main
        ? x.texts.filter(function (y) {
            return y.key === x.main;
          })[0]
        : null;
      return spot(
        textsIn(p.sections(j.sheet)),
        x,
        j.text,
        main && main.raw,
        j.text && sought(j.way)
      );
    }
    function view(at) {
      if (!at.to.scrollIntoView) return;
      // Under the bar, however high it is with what it says.
      doc.documentElement.style.scrollPaddingTop =
        Math.round(bar.getBoundingClientRect().bottom) + 12 + 'px';
      // A fold or a name at the top; a text in the middle of a long card
      // with what stands around it.
      var text = !isFold(at.to) && !isHead(at.to);
      at.to.scrollIntoView({ block: text ? 'center' : 'start' });
    }
    var lit = [];
    function shine(nodes) {
      lit.forEach(function (x) {
        x.classList.toggle('fi-lit', false);
      });
      lit = nodes;
      nodes.forEach(function (x) {
        x.classList.toggle('fi-lit', true);
      });
      if (!nodes.length) return;
      win.setTimeout(function () {
        if (lit === nodes) shine([]);
      }, 2600);
    }
    // The keyboard goes on from there.
    function keys(x) {
      var to = isFold(x) ? x.querySelector('summary') : x;
      if (!to || !to.focus) return;
      if (!/^(SUMMARY|BUTTON)$/.test(to.tagName))
        to.setAttribute('tabindex', '-1');
      to.focus({ preventScroll: true });
    }

    // ---- and back ----
    // Through the history of the browser, so that the way back is the same
    // for the button of the phone and for ours.
    function home() {
      if (!jump) return;
      if (!ours) return arrive();
      var late = win.setTimeout(arrive, 400);
      jump.late = function () {
        win.clearTimeout(late);
      };
      win.history.back();
    }
    function arrive() {
      var j = jump;
      if (!j) return;
      if (j.late) j.late();
      turn++;
      ours = false;
      j.home = true;
      barShow(false);
      shine([]);
      if (p.sheet() === 'help') return seat();
      // The page may first ask whether to save; then shown() follows later.
      p.go('help');
    }
    // On Hulp again, at the result that was tapped.
    function seat() {
      var from = jump && jump.from;
      jump = null;
      if (!from) return;
      var sit = function () {
        if (p.sheet() !== 'help') return;
        if (p.waits && p.waits()) {
          win.setTimeout(sit, 100);
          return;
        }
        if (from.scrollIntoView) from.scrollIntoView({ block: 'center' });
        if (from.focus) from.focus({ preventScroll: true });
      };
      win.setTimeout(sit, 30);
    }
    if (win.addEventListener)
      win.addEventListener('popstate', function (ev) {
        if (quiet) {
          quiet = false;
          return;
        }
        if (!jump || !ours || (ev.state && ev.state.hbmFind)) return;
        arrive();
      });

    return {
      draw: draw,
      // A sheet opens. Elsewhere than where a result led to: the user goes
      // his own way, without the bar; Back still leads to the results.
      shown: function (sheet) {
        if (!jump) return;
        if (jump.home) {
          if (sheet === 'help') seat();
          else jump = null;
          return;
        }
        if (sheet === jump.sheet) return;
        barShow(false);
        turn++;
        if (sheet !== 'help') return;
        // On Hulp by himself: nothing to go back to any more.
        jump = null;
        if (ours) {
          ours = false;
          quiet = true;
          win.setTimeout(function () {
            quiet = false; // a browser that did not say so
          }, 1000);
          win.history.back();
        }
      },
      // Another button on Hulp that leads to a sheet, with the same way back.
      visit: function (sheet, from) {
        go({ sheet: sheet, words: 'back_help' }, from);
      },
    };
  }

  root.HbmFind = {
    PLACES: PLACES,
    SAME: SAME,
    FEW: FEW,
    LONG: LONG,
    words: words,
    bare: bare,
    keysOf: keysOf,
    share: share,
    index: index,
    search: search,
    snippet: snippet,
    textsIn: textsIn,
    spot: spot,
    create: create,
  };
})(globalThis);
