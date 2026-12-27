import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Service } from '../lib/backup/inside';
import { startingService } from './backup/fakes';

/** The four endpoints of the back-up, and its line in GET /ems/shadow. */

type Handler = (args: object) => Promise<unknown>;
async function api(): Promise<Record<string, Handler>> {
  const file = 'api';
  const mod = (await import(`../${file}.ts`)) as unknown as {
    default?: Record<string, Handler>;
  } & Record<string, Handler>;
  return mod.default ?? mod;
}
const homeyOf = (app: object): object => ({
  app,
  settings: { get: () => null },
  i18n: { getLanguage: () => 'nl' },
  clock: { getTimezone: () => 'Europe/Amsterdam' },
  drivers: { getDriver: () => ({ getDevices: () => [] }) },
});

describe('the back-up in the Web API', () => {
  it('has four addresses, for who is logged in only', () => {
    for (const file of ['.homeycompose/app.json', 'app.json']) {
      const app = JSON.parse(readFileSync(file, 'utf8')) as {
        api: Record<string, object>;
      };
      expect(app.api.getBackup).toEqual({ method: 'GET', path: '/backup' });
      expect(app.api.postBackup).toEqual({ method: 'POST', path: '/backup' });
      expect(app.api.getBackupPart).toEqual({
        method: 'GET',
        path: '/backup/part/:id/:at',
      });
      expect(app.api.postBackupPart).toEqual({
        method: 'POST',
        path: '/backup/part',
      });
    }
  });

  it('hands every question to the service, and its answer back', async () => {
    const h = await api();
    const id = '0123456789abcdef0123456789abcdef';
    const asked: unknown[] = [];
    const view = startingService.view();
    const backup: Service = {
      view: () => ({ ...view, can: 'yes' }),
      ask: body => {
        asked.push(body);
        return Promise.resolve({ ...view, can: 'yes', no: 'busy' });
      },
      part: (part, at) => {
        asked.push([part, at]);
        return Promise.resolve({ id: part, at, size: 9, b64: 'eA==' });
      },
      put: body => {
        asked.push(body);
        return Promise.resolve({ id, got: 5 });
      },
      line: () => ({ k: 'todo', n: 2 }),
      warned: () => {},
    };
    const homey = homeyOf({ backup });
    expect(await h.getBackup!({ homey })).toMatchObject({ can: 'yes' });
    expect(await h.postBackup!({ homey, body: { do: 'make' } })).toMatchObject({
      no: 'busy',
    });
    // Homey gives what is in the address as text.
    const params = { id, at: '524288' };
    expect(await h.getBackupPart!({ homey, params })).toMatchObject({
      id,
      at: 524288,
      b64: 'eA==',
    });
    const body = { id, at: 0, b64: 'eA==' };
    expect(await h.postBackupPart!({ homey, body })).toMatchObject({ got: 5 });
    expect(asked).toEqual([{ do: 'make' }, [id, 524288], body]);
  });

  it('an app that is still starting: ask again in a moment', async () => {
    const h = await api();
    for (const app of [{}, { backup: null }]) {
      const homey = homeyOf(app);
      const view = startingService.view();
      expect(await h.getBackup!({ homey })).toMatchObject(view);
      expect(await h.postBackup!({ homey, body: null })).toMatchObject(view);
      const params = { id: 'x', at: '0' };
      expect(await h.getBackupPart!({ homey, params })).toMatchObject({
        id: 'x',
        gone: true,
      });
      expect(
        await h.postBackupPart!({ homey, body: { id: 'x' } })
      ).toMatchObject({ id: 'x', got: null });
      expect(await h.postBackupPart!({ homey, body: null })).toMatchObject({
        id: '',
        got: null,
      });
    }
  });

  it('Vandaag gets its one line, and what Live still asks for', async () => {
    const h = await api();
    const shadow = async (app: object): Promise<object> =>
      (await h.getEmsShadow!({ homey: homeyOf(app) })) as object;
    expect(await shadow({})).toMatchObject({ backup: null, needs: [] });
    const need = { code: 'trial', go: null, soon: true };
    expect(
      await shadow({
        backup: { line: () => ({ k: 'late' }) },
        liveNeeds: () => [need],
      })
    ).toMatchObject({ backup: { k: 'late' }, needs: [need] });
  });
});
