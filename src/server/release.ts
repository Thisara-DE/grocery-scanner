// Which commit this server was built from. The deploy job writes the commit hash into a file named
// RELEASE before it uploads the code, and /api/health reports it, so the job can wait until the
// site really runs the new version (finding F11). Local runs have no such file, and report null.

/** The commit hash from the RELEASE file's text, or null when there is none or it is malformed. */
export function parseRelease(text: string | null): string | null {
  const value = text?.trim() ?? '';
  return /^[0-9a-f]{40}$/.test(value) ? value : null;
}
