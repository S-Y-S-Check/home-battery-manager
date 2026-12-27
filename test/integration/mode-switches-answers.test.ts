import { measuredFirmware, noAnswer, byRegister } from './mode-switches-cases';

// The cases are in mode-switches-cases.ts: they wait for real, so they are
// spread over three files that run at the same time.
measuredFirmware();
noAnswer();
byRegister();
