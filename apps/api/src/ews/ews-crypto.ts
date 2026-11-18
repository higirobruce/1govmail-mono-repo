import { SecretCrypto } from '../common/crypto/secret-crypto';

/**
 * EWS mailbox credential crypto. The implementation lives in the shared
 * SecretCrypto; this subclass keeps the original import path and its
 * `EwsCrypto:`-prefixed error messages for existing callers and tests.
 */
export class EwsCrypto extends SecretCrypto {}
