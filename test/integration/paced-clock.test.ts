import { createServer, type Socket } from 'node:net';
import type { AddressInfo } from 'node:net';
import { expect, it } from 'vitest';
import { PacedClock } from './paced-clock';

it('runs every timer at its own moment, also when the computer hangs', async () => {
  const clock = new PacedClock(200);
  const t0 = clock.now();
  const seen: string[] = [];
  const at = (s: number): void =>
    void clock.scheduler.setTimeout(() => {
      seen.push(`${s} at ${(clock.now() - t0) / 1000}`);
      // The computer does something else for 50 ms: 10 s of the app.
      if (s === 5) for (const end = Date.now() + 50; Date.now() < end;);
    }, s * 1000);
  for (const s of [15, 5, 10, 20]) at(s);
  await clock.wait(20);
  expect(seen).toEqual(['5 at 5', '10 at 10', '15 at 15', '20 at 20']);
  clock.stop();
});

it('stands still while an answer is on its way, not for one that never comes', async () => {
  const server = createServer((s: Socket) => {
    s.on('error', () => undefined);
    s.on('data', d => {
      if (String(d) === 'slow') setTimeout(() => s.write('x'), 30);
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const clock = new PacedClock(200);
  const socket = clock.session.socketFactory(
    '127.0.0.1',
    (server.address() as AddressInfo).port
  );
  await new Promise(resolve => socket.once('connect', resolve));
  const from = clock.now();
  const answered = new Promise(resolve => socket.once('data', resolve));
  socket.write('slow');
  await answered;
  expect(clock.now()).toBe(from);
  socket.write('nothing');
  await clock.wait(30);
  expect(clock.now()).toBeGreaterThanOrEqual(from + 30_000);
  clock.stop();
  socket.destroy();
  await new Promise(resolve => server.close(resolve));
});
