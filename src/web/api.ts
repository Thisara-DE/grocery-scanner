// The browser's only door to the server. Every call goes to `/api` on the same origin, sends and
// receives JSON, and either returns the server's answer or rejects with an ApiError.
//
// Types come from the server files with `import type`, which the build erases, so no server code
// ends up in the browser.

import type { Command } from '../domain/commands';
import type { LookupResult } from '../server/lookup';
import type { ExecuteResult, PantrySnapshot } from '../server/service';

/** What went wrong, as a short machine-readable `code` (see messages.ts) plus the server's text. */
export class ApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** The server's error body, `{ error: { code, message } }`, or null for anything else. */
function readErrorBody(body: unknown): { code: string; message: string } | null {
  if (typeof body !== 'object' || body === null || !('error' in body)) return null;
  const error = body.error;
  if (typeof error !== 'object' || error === null) return null;
  if (!('code' in error) || typeof error.code !== 'string' || error.code === '') return null;
  const message = 'message' in error && typeof error.message === 'string' ? error.message : '';
  return { code: error.code, message };
}

/** Reads the body as JSON. Anything else (an HTML error page, an empty body) is a problem. */
async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    throw new ApiError('unexpected_response', 'The server sent something that is not JSON');
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, { ...init, credentials: 'same-origin' });
  } catch {
    // fetch rejects only when the request never got an answer (offline, server down, blocked).
    throw new ApiError('network_error', 'The request could not be sent');
  }

  if (!response.ok) {
    // A failed response may be our API's error shape or something else entirely (a proxy's page).
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      // Not JSON: handled below like any other unexpected body.
    }
    const error = readErrorBody(body);
    if (error === null) {
      throw new ApiError(
        'unexpected_response',
        `The server answered with status ${response.status}`,
      );
    }
    throw new ApiError(error.code, error.message);
  }

  // The server is trusted to send the documented shape, so the body is typed, not re-checked.
  return (await readJson(response)) as T;
}

function postJson<T>(path: string, body: unknown): Promise<T> {
  return request<T>(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

/** What `GET /api/health` says about the server. */
export interface Health {
  status: string;
  /** True when the pantry is demo data, so the app can say so. */
  demo: boolean;
}

export function getHealth(): Promise<Health> {
  return request<Health>('/api/health');
}

export function getPantry(): Promise<PantrySnapshot> {
  return request<PantrySnapshot>('/api/pantry');
}

export function postOperation(command: Command): Promise<ExecuteResult> {
  return postJson<ExecuteResult>('/api/operations', command);
}

export function lookupBarcode(raw: string): Promise<LookupResult> {
  return postJson<LookupResult>('/api/lookup', { raw });
}
