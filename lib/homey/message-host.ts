import type { MessageKind } from '../ems/messages';

/**
 * 0.6.7: what a device needs of the app to put a message on the timeline
 * along the ways chosen on tab Meldingen. Structural, like SessionHost: lib/
 * stays free of the Homey SDK.
 */
export interface MessageHost {
  deviceMessage(kind: MessageKind, text: string): Promise<void>;
}

/** The app as a MessageHost, or null when it has none (unit tests). */
export function messageHost(app: unknown): MessageHost | null {
  if (typeof app !== 'object' || app === null) return null;
  return typeof (app as Partial<MessageHost>).deviceMessage === 'function'
    ? (app as MessageHost)
    : null;
}
