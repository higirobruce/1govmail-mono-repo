import { CapabilityNotSupportedError } from './capability.error';
import { MailSession } from './mail-session';
import { MailProviderCapabilities } from './provider-types';

type CapabilityKey = keyof MailProviderCapabilities;

/** False only when the institution's effective capabilities switch `key` off.
 *  A session without a resolved connector (hand-built in a test) never narrows. */
export function capabilityEnabled(session: MailSession, key: CapabilityKey): boolean {
  // Fail closed once a connector is resolved: only a strict `true` enables.
  return session.connector ? session.connector.capabilities[key] === true : true;
}

/** Server-side enforcement: hiding a control in the UI is not a refusal. The
 *  error maps to a 400 via CapabilityNotSupportedFilter. */
export function assertCapability(session: MailSession, key: CapabilityKey, label: string): void {
  if (!capabilityEnabled(session, key)) throw new CapabilityNotSupportedError(label);
}
