import { hashPassword, verifyPassword } from './password';

it('round-trips a password and rejects a wrong one', () => {
  const stored = hashPassword('correct horse battery');
  expect(stored).toMatch(/^scrypt\$16384\$8\$1\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
  expect(verifyPassword('correct horse battery', stored)).toBe(true);
  expect(verifyPassword('wrong', stored)).toBe(false);
});

it('salts, so the same password hashes differently each time', () => {
  expect(hashPassword('same')).not.toEqual(hashPassword('same'));
});

it('returns false rather than throwing on a malformed stored hash', () => {
  for (const bad of ['', 'not-a-hash', 'scrypt$16384$8$1$onlyfourparts']) {
    expect(verifyPassword('x', bad)).toBe(false);
  }
});

it('returns false on hostile but well-shaped stored values', () => {
  for (const bad of [
    'scrypt$abc$8$1$AAAA$AAAA',
    'scrypt$16384$8$1$$',
    'scrypt$0$8$1$AAAA$AAAA',
    'scrypt$16385$8$1$AAAA$AAAA',
    'bcrypt$16384$8$1$AAAA$AAAA',
    'scrypt$16384$8$1$AAAA$AAAA$extra',
    'scrypt$16384$8$1$!!!!$????',
  ]) {
    expect(verifyPassword('x', bad)).toBe(false);
  }
});
