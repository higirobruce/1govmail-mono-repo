/**
 * Derive the NTLM login name. ONE function, used by EwsService.authenticate
 * (real login) and EwsConnector's connection test, so the probe presents the
 * identity a real login would.
 *  - a value already shaped like `DOMAIN\\user` is passed through untouched;
 *  - otherwise, with an `ntlmDomain`, `DOMAIN\\localpart` of the email;
 *  - with neither, the email verbatim (UPN-style NTLM).
 */
export function deriveNtlmUsername(input: string, ntlmDomain?: string): string {
  if (input.includes('\\')) return input;
  if (ntlmDomain) {
    const localpart = input.includes('@') ? input.slice(0, input.indexOf('@')) : input;
    return `${ntlmDomain}\\${localpart}`;
  }
  return input;
}
