import { describe, expect, it } from 'vitest';
import {
  changedText,
  lateText,
  liveByHandText,
  notDoneText,
  undoneText,
} from './say';

/** 0.7.2: the messages about putting a back-up back, word for word. */

describe('put back', () => {
  it.each([
    [
      0,
      'Je back-up staat terug. De app staat in Schaduw en stuurt je accu niet.',
      'Your backup has been restored. The app is in Shadow and does not steer your battery.',
    ],
    [
      1,
      'Je back-up staat terug. Nog 1 ding te doen: open de app, Instellen, Back-up. De app staat in Schaduw en stuurt je accu niet.',
      'Your backup has been restored. 1 thing left to do: open the app, Set up, Backup. The app is in Shadow and does not steer your battery.',
    ],
    [
      4,
      'Je back-up staat terug. Nog 4 dingen te doen: open de app, Instellen, Back-up. De app staat in Schaduw en stuurt je accu niet.',
      'Your backup has been restored. 4 things left to do: open the app, Set up, Backup. The app is in Shadow and does not steer your battery.',
    ],
  ])('%i things left', (n, nl, en) => {
    expect(changedText(n, 'nl')).toBe(nl);
    expect(changedText(n, 'en')).toBe(en);
  });

  it('the more careful answer about the fuse box was kept', () => {
    expect(changedText(0, 'nl', true)).toBe(
      'Je back-up staat terug. Bij Instellen, Meterkast staat nu het voorzichtigste van toen en nu: kijk of dat klopt. De app staat in Schaduw en stuurt je accu niet.'
    );
    expect(changedText(1, 'en', true)).toBe(
      'Your backup has been restored. Under Set up, Fuse box, the app kept the more careful answer of then and now: check whether it is right. 1 thing left to do: open the app, Set up, Backup. The app is in Shadow and does not steer your battery.'
    );
  });

  it('the same after going to the other set', () => {
    expect(undoneText('maandag 28-12', 'nl', true)).toBe(
      'De vorige gegevens staan terug, zoals op maandag 28-12. Bij Instellen, Meterkast staat nu het voorzichtigste van toen en nu: kijk of dat klopt. De app staat in Schaduw en stuurt je accu niet.'
    );
  });

  it('no plan, and the way back', () => {
    expect(lateText('nl')).toBe(
      'De app krijgt met je teruggezette back-up geen plan gemaakt. Ga liever terug naar hoe het was: open de app, Instellen, Back-up.'
    );
    expect(lateText('en')).toContain('open the app, Set up, Backup.');
    expect(undoneText('maandag 28-12', 'nl')).toBe(
      'De vorige gegevens staan terug, zoals op maandag 28-12. De app staat in Schaduw en stuurt je accu niet.'
    );
    expect(undoneText('Monday 28-12', 'en')).toBe(
      'The previous data has been put back, as on Monday 28-12. The app is in Shadow and does not steer your battery.'
    );
  });
});

describe('not put back', () => {
  it('went back by itself', () => {
    expect(notDoneText({ k: 'failed' }, 'nl')).toBe(
      'Terugzetten is niet gelukt. Alles staat weer zoals het was, in Schaduw. Je bestand is nog goed: probeer het nog een keer.'
    );
    expect(notDoneText({ k: 'failed' }, 'en')).toContain('did not work');
  });

  it.each([
    [
      'expired',
      'take',
      'Je back-up is niet teruggezet: de app is niet op tijd opnieuw gestart.',
      'Your backup was not restored: the app was not restarted in time.',
    ],
    [
      'refused',
      'take',
      'Je back-up is niet teruggezet: de app stuurde je accu.',
      'Your backup was not restored: the app was steering your battery.',
    ],
    [
      'no_room',
      'take',
      'Je back-up is niet teruggezet: de schijf van je Homey is vol.',
      'Your backup was not restored: the disk of your Homey is full.',
    ],
    [
      'expired',
      'undo',
      'De vorige gegevens zijn niet teruggezet: de app is niet op tijd opnieuw gestart.',
      'The previous data was not put back: the app was not restarted in time.',
    ],
  ] as const)('%s, %s', (k, of, nl, en) => {
    expect(notDoneText({ k, of }, 'nl')).toBe(nl);
    expect(notDoneText({ k, of }, 'en')).toBe(en);
  });
});

it('the flow card says where Live goes on', () => {
  expect(liveByHandText('nl')).toBe(
    'Na het terugzetten van een back-up zet je Live de eerste keer zelf aan, in de app bij Sturing.'
  );
  expect(liveByHandText('en')).toContain('in the app, on the Steering tab.');
});
