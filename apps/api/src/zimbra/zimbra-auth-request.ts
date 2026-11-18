/**
 * The Zimbra AuthRequest SOAP-JSON body. ONE builder, used by both
 * ZimbraService.authenticate (real login) and ZimbraConnector's connection
 * test, so the probe can never test a request real logins do not send.
 */
export function buildZimbraAuthRequest(email: string, password: string) {
  return {
    Body: {
      AuthRequest: {
        _jsns: 'urn:zimbraAccount',
        account: { by: 'name', _content: email },
        password: { _content: password },
      },
    },
    Header: {
      context: { _jsns: 'urn:zimbra', userAgent: { name: 'ZimbraClient' } },
    },
  };
}

/** The real login's success criterion: an AuthResponse with a non-empty token. */
export function zimbraAuthSucceeded(data: any): boolean {
  const token = data?.Body?.AuthResponse?.authToken?.[0]?._content;
  return typeof token === 'string' && token.trim() !== '';
}
