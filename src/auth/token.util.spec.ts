import {
  createOneTimeToken,
  hashToken,
  isExpired,
  issuedBeforePasswordChange,
  tokenMatches,
} from './token.util';

describe('token.util', () => {
  it('creates a random token and stores only its hash', () => {
    const a = createOneTimeToken(1000, 0);
    const b = createOneTimeToken(1000, 0);
    expect(a.token).toMatch(/^[a-f0-9]{64}$/);
    expect(a.token).not.toBe(b.token);
    expect(a.hash).toBe(hashToken(a.token));
    expect(a.hash).not.toContain(a.token);
    expect(a.expiresAt.getTime()).toBe(1000);
  });
 
  it('matches a token against its hash only', () => {
    const { token, hash } = createOneTimeToken(1000);
    expect(tokenMatches(token, hash)).toBe(true);
    expect(tokenMatches(token + 'x', hash)).toBe(false);
    expect(tokenMatches('', hash)).toBe(false);
    expect(tokenMatches(token, null)).toBe(false);
    expect(tokenMatches(token, 'abc')).toBe(false);
  });

  it('detects expiry', () => {
    expect(isExpired(new Date(2000), 1000)).toBe(false);
    expect(isExpired(new Date(1000), 1000)).toBe(true);
    expect(isExpired(undefined)).toBe(true);
  });

  it('rejects sessions issued before a password reset', () => {
    const changedAt = new Date(10_000_000);
    expect(issuedBeforePasswordChange(9_000, changedAt)).toBe(true); // 9,000s < 10,000s
    expect(issuedBeforePasswordChange(10_000, changedAt)).toBe(false); // same second
    expect(issuedBeforePasswordChange(11_000, changedAt)).toBe(false);
    expect(issuedBeforePasswordChange(9_000, undefined)).toBe(false);
  });
});
