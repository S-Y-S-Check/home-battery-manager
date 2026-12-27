import { describe, expect, it } from 'vitest';
import { setupFacts } from './setup-facts';

const NEW = {
  capStored: null,
  roles: null,
  group: null,
  mains: null,
  feedIn: null,
  end: '2027-01-01',
  out: false,
};

describe('what is still to do on Instellen, for tab Vandaag', () => {
  it('nothing chosen yet', () => {
    expect(setupFacts(NEW)).toEqual({
      capStored: null,
      grid: false,
      supplier: null,
      end: '2027-01-01',
      group: {
        chosen: false,
        shared: false,
        plugs: 0,
        out: false,
        mains: false,
      },
    });
    // A role without a source, or something that is no supplier.
    expect(
      setupFacts({ ...NEW, roles: { grid: [] }, feedIn: { supplier: 'x' } })
    ).toMatchObject({ grid: false, supplier: null });
  });

  it('all of it chosen, and a group that is out', () => {
    expect(
      setupFacts({
        capStored: true,
        roles: { grid: [{ deviceId: 'p1' }] },
        group: { shared: true, amps: 16, plugs: ['a', 'b'] },
        mains: '3x25',
        feedIn: { supplier: 'zonneplan', overrides: {} },
        end: '2027-01-01',
        out: true,
      })
    ).toEqual({
      capStored: true,
      grid: true,
      supplier: 'zonneplan',
      end: '2027-01-01',
      group: { chosen: true, shared: true, plugs: 2, out: true, mains: true },
    });
    // "Eigen groep" is a choice too.
    expect(setupFacts({ ...NEW, group: { shared: false } }).group.chosen).toBe(
      true
    );
    // And so is "I do not know" for the main connection.
    expect(setupFacts({ ...NEW, mains: 'unknown' }).group.mains).toBe(true);
    expect(setupFacts({ ...NEW, mains: 'x' }).group.mains).toBe(false);
  });

  it('0.7.2: a plan that asks more than the battery may do in Homey', () => {
    const asks = { chargeW: 2400, dischargeW: 800 };
    const at = (most: object | null, capStored: boolean | null = true) =>
      setupFacts({
        ...NEW,
        capStored,
        asks,
        most: most as typeof asks | null,
      }).power;
    // Another brand: 800 W filled in when it was added, 2.400 W in the plan.
    expect(at({ chargeW: 800, dischargeW: 800 })).toEqual({
      kind: 'charge',
      asks: 2400,
      most: 800,
    });
    expect(at({ chargeW: 2400, dischargeW: 500 })).toMatchObject({
      kind: 'discharge',
      most: 500,
    });
    // Room to spare, two batteries (not known), or nothing chosen yet.
    expect(at({ chargeW: 2400, dischargeW: 2400 })).toBeUndefined();
    expect(at(null)).toBeUndefined();
    expect(at({ chargeW: 800, dischargeW: 800 }, null)).toBeUndefined();
  });
});
