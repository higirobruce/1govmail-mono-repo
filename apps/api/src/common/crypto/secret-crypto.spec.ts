import { SecretCrypto } from './secret-crypto';
import { EwsCrypto } from '../../ews/ews-crypto';

const KEY = 'a'.repeat(64);

it('round-trips and refuses to construct without a key', () => {
  const c = new SecretCrypto(KEY);
  expect(c.decrypt(c.encrypt('{"username":"u"}'))).toBe('{"username":"u"}');
  expect(() => new SecretCrypto(undefined)).toThrow(/MAIL_CRED_KEY/);
});

it('EwsCrypto still decrypts what SecretCrypto encrypted', () => {
  expect(new EwsCrypto(KEY).decrypt(new SecretCrypto(KEY).encrypt('x'))).toBe('x');
});
