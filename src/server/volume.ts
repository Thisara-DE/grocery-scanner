// Checks that Railway's volume is really mounted before the pantry is opened. On the first deploy
// Railway once set RAILWAY_VOLUME_MOUNT_PATH but started the app with nothing mounted there, so
// the pantry was written to the container's own disk and lost at the next deploy (finding F9).
// The variable alone is not proof; the kernel's mount table is.

import { ConfigError } from './config';

/**
 * True when `mountPath` is a mount point in `mountsTable`, the text of /proc/self/mounts. Each
 * line is "device mountpoint type options dump pass"; spaces in a path are written as \040.
 */
export function isMountPoint(mountPath: string, mountsTable: string): boolean {
  const wanted = mountPath.length > 1 ? mountPath.replace(/\/+$/, '') : mountPath;
  return mountsTable
    .split('\n')
    .map((line) => line.trim().split(/\s+/)[1])
    .filter((field): field is string => field !== undefined)
    .map((field) =>
      field.replace(/\\([0-7]{3})/g, (_, octal: string) => String.fromCharCode(parseInt(octal, 8))),
    )
    .includes(wanted);
}

/**
 * Refuses to start unless something is mounted at `mountPath`. `readMounts` returns the text of
 * /proc/self/mounts; a table that cannot be read counts as "not mounted", so the check fails closed.
 * @throws ConfigError, which main.ts prints as "Cannot start: ..." before exiting.
 */
export function checkVolumeIsMounted(mountPath: string, readMounts: () => string): void {
  let mounted: boolean;
  try {
    mounted = isMountPoint(mountPath, readMounts());
  } catch {
    mounted = false;
  }
  if (!mounted) {
    throw new ConfigError(
      `Nothing is mounted at "${mountPath}": Railway named a volume, but it is not attached to this ` +
        'deployment, so the pantry would be lost at the next deploy. Redeploy the service; if this ' +
        'repeats, check the volume in the Railway dashboard',
    );
  }
}
