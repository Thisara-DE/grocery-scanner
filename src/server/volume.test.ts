import { describe, expect, it } from 'vitest';
import { ConfigError } from './config';
import { checkVolumeIsMounted, isMountPoint } from './volume';

// Lines in the format of /proc/self/mounts: device, mount point, type, options, dump, pass.
const WITH_DATA = [
  'overlay / overlay rw,relatime 0 0',
  'proc /proc proc rw,nosuid,nodev,noexec 0 0',
  '/dev/vdb /data ext4 rw,relatime 0 0',
].join('\n');

const WITHOUT_DATA = [
  'overlay / overlay rw,relatime 0 0',
  'proc /proc proc rw,nosuid,nodev,noexec 0 0',
  '/dev/vdc /dataset ext4 rw,relatime 0 0',
].join('\n');

const NOT_MOUNTED =
  'Nothing is mounted at "/data": Railway named a volume, but it is not attached to this ' +
  'deployment, so the pantry would be lost at the next deploy. Redeploy the service; if this ' +
  'repeats, check the volume in the Railway dashboard';

describe('isMountPoint', () => {
  it('finds a mount point listed in the table', () => {
    expect(isMountPoint('/data', WITH_DATA)).toBe(true);
  });

  it('does not count a different path that only starts the same way', () => {
    expect(isMountPoint('/data', WITHOUT_DATA)).toBe(false);
  });

  it('does not count the root of the container', () => {
    expect(isMountPoint('/', 'proc /proc proc rw 0 0')).toBe(false);
  });

  it('ignores a trailing slash on the path asked about', () => {
    expect(isMountPoint('/data/', WITH_DATA)).toBe(true);
  });

  it('reads a space in a mount point, which the table writes as \\040', () => {
    expect(isMountPoint('/my data', '/dev/vdb /my\\040data ext4 rw 0 0')).toBe(true);
  });

  it('copes with an empty table and blank lines', () => {
    expect(isMountPoint('/data', '')).toBe(false);
    expect(isMountPoint('/data', '\n\n')).toBe(false);
  });
});

describe('checkVolumeIsMounted', () => {
  it('passes when the volume is mounted', () => {
    expect(() => checkVolumeIsMounted('/data', () => WITH_DATA)).not.toThrow();
  });

  it('refuses to start when nothing is mounted at the path', () => {
    expect(() => checkVolumeIsMounted('/data', () => WITHOUT_DATA)).toThrow(ConfigError);
    expect(() => checkVolumeIsMounted('/data', () => WITHOUT_DATA)).toThrow(NOT_MOUNTED);
  });

  it('refuses to start when the mount table cannot be read', () => {
    const unreadable = () => {
      throw new Error('ENOENT: no such file or directory');
    };

    expect(() => checkVolumeIsMounted('/data', unreadable)).toThrow(NOT_MOUNTED);
  });
});
