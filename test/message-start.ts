/**
 * 0.7.0 (owner, 25-12-2026): how a message of the app begins. With its time,
 * "20:01 – De accu …", or without one right away with its sentence. Never with
 * a space or a small letter, and no longer with "HBM" (0.6.10 and 0.6.11).
 */
export const MESSAGE_START =
  /^(?:\d\d:\d\d – )?(?!\d\d?:\d\d|HBM\b(?! for Sunpura))[\p{Lu}\d‘’“"]/u;
