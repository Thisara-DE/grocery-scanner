import { describe, expect, it } from 'vitest';
import { devAllowedHostnames, hostnameOf, isLoopbackHost } from './auth';

describe('hostnameOf', () => {
  it.each([
    ['localhost:3000', 'localhost'],
    ['LocalHost', 'localhost'],
    ['127.0.0.1:8080', '127.0.0.1'],
    ['[::1]:3000', '::1'],
    ['[::1]', '::1'],
    ['evil.example:3000', 'evil.example'],
  ])('reads %s as %s', (header, hostname) => {
    expect(hostnameOf(header)).toBe(hostname);
  });

  it.each([undefined, '', '::1', 'a b', 'host:port', 'evil.example:3000@localhost'])(
    'returns null for %j, which is not a usable Host header',
    (header) => {
      expect(hostnameOf(header)).toBeNull();
    },
  );
});

describe('isLoopbackHost', () => {
  it.each(['127.0.0.1', '::1', '[::1]', 'localhost', ' LOCALHOST '])('is true for %s', (host) => {
    expect(isLoopbackHost(host)).toBe(true);
  });

  it.each(['0.0.0.0', '::', '192.168.1.20', '127.0.0.2', 'localhost.evil.example'])(
    'is false for %s',
    (host) => {
      expect(isLoopbackHost(host)).toBe(false);
    },
  );
});

describe('devAllowedHostnames', () => {
  it('is the loopback names plus the configured HOST, lower-case and without brackets', () => {
    expect(devAllowedHostnames(' 192.168.1.20 ')).toEqual([
      'localhost',
      '127.0.0.1',
      '::1',
      '192.168.1.20',
    ]);
    expect(devAllowedHostnames('Pantry.Local')).toContain('pantry.local');
    expect(devAllowedHostnames('[::1]')).toEqual(['localhost', '127.0.0.1', '::1']);
  });
});
