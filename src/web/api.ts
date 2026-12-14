// The browser's only door to the server. Every call goes to `/api` on the same origin, sends and
// receives JSON, and either returns the server's answer or rejects with an ApiError.
//
// Types come from the server files with `import type`, which the build erases, so no server code
// ends up in the browser.

import type { Command } from '../domain/commands';
import type { BogoState } from '../server/bogo-routes';
import type { ReadingSummary } from '../server/bogo-readings';
import type { LookupResult } from '../server/lookup';
import type { ExecuteResult, PantrySnapshot } from '../server/service';
import type { WishlistState } from '../server/wishlist-routes';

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

/** The two failures that mean this browser has lost its right to use the pantry. */
export type AccessLostCode = 'not_signed_in' | 'not_in_household';

const isAccessLostCode = (code: string): code is AccessLostCode =>
  code === 'not_signed_in' || code === 'not_in_household';

// Set once by main.tsx. It is a module variable, not React state, because it must exist before
// the first page load and no component owns it.
let accessLostHandler: ((code: AccessLostCode) => void) | null = null;

/** Called by every API call that fails with one of those codes, before it rejects. */
export function setAccessLostHandler(handler: ((code: AccessLostCode) => void) | null): void {
  accessLostHandler = handler;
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
    // Tell the app first (it sends the person to the sign-in page), then reject as usual so the
    // page that asked still stops what it was doing.
    if (isAccessLostCode(error.code)) accessLostHandler?.(error.code);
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
  /** True when people sign in with Google, so the sign-in page has something to offer. */
  googleSignIn: boolean;
  /** The commit the server was built from, or null when unknown. */
  release: string | null;
}

/** What `GET /api/session` says about the person using the app. */
export interface Session {
  email: string;
  /** True only with Google sign-in; the development login has nothing to sign out of. */
  canSignOut: boolean;
}

export function getHealth(): Promise<Health> {
  return request<Health>('/api/health');
}

export function getSession(): Promise<Session> {
  return request<Session>('/api/session');
}

/**
 * Ends the Google session. True when the server said it did (any 2xx answer), false when it could
 * not be reached or answered with an error, so the caller can tell the person the cookie may still
 * be valid. Never rejects, and never calls the access-lost handler: it runs while that handler is
 * already sending the person away, and a failed sign-out must not stop that. It uses fetch
 * directly so it skips request()'s handler call.
 */
export async function signOut(): Promise<boolean> {
  try {
    const response = await fetch('/auth/signout', { method: 'POST', credentials: 'same-origin' });
    return response.ok;
  } catch {
    // Offline or blocked: the cookie is still there, so this is not a sign-out.
    return false;
  }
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

// --- The Publix BOGO tab ------------------------------------------------------------------------

export function getBogo(): Promise<BogoState> {
  return request<BogoState>('/api/bogo');
}

/**
 * Starts reading an ad. It sends no body and no Content-Type on purpose: the server refuses a
 * JSON content type with an empty body, so this must not go through postJson.
 */
export function startBogoReading(): Promise<ReadingSummary> {
  return request<ReadingSummary>('/api/bogo/readings', { method: 'POST' });
}

/**
 * One page of the ad as a JPEG. The picture itself is the body, not JSON. Aborting `signal` ends the
 * call as a network_error, like any other request that gets no answer.
 */
export function sendBogoPage(
  readingId: string,
  page: number,
  jpeg: Blob,
  signal?: AbortSignal,
): Promise<ReadingSummary> {
  return request<ReadingSummary>(
    `/api/bogo/readings/${encodeURIComponent(readingId)}/pages/${page}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'image/jpeg' },
      body: jpeg,
      signal: signal ?? null,
    },
  );
}

/** Saves the pages read as the ad. The answer is the tab's new state. */
export function finishBogoReading(
  readingId: string,
  details: { validFrom: string; validTo: string; storeName: string },
): Promise<BogoState> {
  return postJson<BogoState>(`/api/bogo/readings/${encodeURIComponent(readingId)}/finish`, details);
}

/** Marks an item To buy or bought. `adId` is the ad the person was looking at (see ad_replaced). */
export function changeBogoItem(
  itemId: string,
  body: { adId: string; toBuy?: boolean; bought?: boolean },
): Promise<BogoState> {
  return postJson<BogoState>(`/api/bogo/items/${encodeURIComponent(itemId)}`, body);
}

export function removeBogoItem(itemId: string, adId: string): Promise<BogoState> {
  return postJson<BogoState>(`/api/bogo/items/${encodeURIComponent(itemId)}/remove`, { adId });
}

// --- The wishlist on the BOGO tab ---------------------------------------------------------------

export function getWishlist(): Promise<WishlistState> {
  return request<WishlistState>('/api/wishlist');
}

/** Adds a wish. The server tidies the text and checks it; a refusal rejects with its code. */
export function addWish(text: string): Promise<WishlistState> {
  return postJson<WishlistState>('/api/wishlist/wishes', { text });
}

export function removeWish(wishId: string): Promise<WishlistState> {
  return postJson<WishlistState>(`/api/wishlist/wishes/${encodeURIComponent(wishId)}/remove`, {});
}

/** Clears the "started again" notice. */
export function dismissWishlistNotice(): Promise<WishlistState> {
  return postJson<WishlistState>('/api/wishlist/notice/dismiss', {});
}
