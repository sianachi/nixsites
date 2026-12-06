import { describe, expect, it } from 'vitest';
import { trustedCoreUrl } from './cli-auth.ts';

describe('trustedCoreUrl', () => {
  it('accepts https and loopback http, including .localhost names', () => {
    expect(trustedCoreUrl('https://nix.example.org')).toBe('https://nix.example.org');
    expect(trustedCoreUrl('http://localhost:5014')).toBe('http://localhost:5014');
    expect(trustedCoreUrl('http://nix.localhost')).toBe('http://nix.localhost');
  });

  it('refuses plain http to any other host', () => {
    expect(() => trustedCoreUrl('http://nix.example.org')).toThrow();
    expect(() => trustedCoreUrl('http://localhost.example.org')).toThrow();
  });
});
