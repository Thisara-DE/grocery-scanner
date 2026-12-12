// The routes of the household wishlist on the Publix BOGO tab, a plugin of their own like the BOGO
// routes. Every change answers with the whole state, so the tab never has to patch its copy.
//
//   GET  /api/wishlist                          the list, whether it loaded, and whether ads are checked
//   POST /api/wishlist/wishes                   add a wish ({ text })
//   POST /api/wishlist/wishes/:wishId/remove    take a wish off
//   POST /api/wishlist/notice/dismiss           clear the "started again" notice
//
// Errors are thrown as ApiError, so the app's handler answers in the usual { error: { code, message } }
// shape. A message here is always one of our own sentences. Wish text is never put in an error and
// never logged: a failed save logs the error and nothing from the request.

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { type ZodTypeProvider } from '@fastify/type-provider-zod';
import { z } from 'zod';
import { WishRuleError, type Wishlist } from '../domain/wishlist';
import { ApiError } from './api-error';
import { WishlistUnavailableError, type WishlistService } from './wishlist-service';

/** What the tab needs to draw the wishlist. `available` is false when the file could not be loaded. */
export interface WishlistState {
  available: boolean;
  /** 'on' when new ads are checked against the wishlist; 'off' (no reading), the tab says "Not checked". */
  checking: 'on' | 'off';
  wishlist: Wishlist;
}

export interface WishlistRoutesDependencies {
  service: WishlistService;
  checking: 'on' | 'off';
}

// The 2 to 80 rule is the domain's, so the tab gets its own sentence for a wish that is too short or
// too long. This limit only keeps an absurd body out of the code below.
const AddBody = z.strictObject({ text: z.string().max(500) });

const WishParams = z.strictObject({ wishId: z.string().min(1).max(100) });

const RULE_ERRORS: Record<WishRuleError['code'], { status: number; message: string }> = {
  invalid_wish: { status: 422, message: 'A wishlist item needs 2 to 80 characters' },
  duplicate_wish: { status: 409, message: 'That is already on the wishlist' },
  wishlist_full: { status: 422, message: 'The wishlist is full (100 items). Remove one first' },
  unknown_wish: { status: 404, message: 'That item is not on the wishlist' },
};

export function registerWishlistRoutes(
  app: FastifyInstance,
  deps: WishlistRoutesDependencies,
): void {
  const { service, checking } = deps;

  const state = (): WishlistState => {
    const { available, list } = service.snapshot();
    return { available, checking, wishlist: list };
  };

  /** What a failed change means to the caller. A failed save is logged, never echoed. */
  function asChangeError(error: unknown, request: FastifyRequest): ApiError {
    if (error instanceof WishRuleError) {
      const { status, message } = RULE_ERRORS[error.code];
      return new ApiError(status, error.code, message);
    }
    if (error instanceof WishlistUnavailableError) {
      return new ApiError(503, 'wishlist_unavailable', 'The wishlist could not be loaded');
    }
    request.log.error(error);
    return new ApiError(
      503,
      'wishlist_store_unavailable',
      'The wishlist could not be saved. Nothing was changed; try again in a moment',
    );
  }

  const api = app.withTypeProvider<ZodTypeProvider>();

  api.get('/api/wishlist', () => state());

  api.post('/api/wishlist/wishes', { schema: { body: AddBody } }, async (request) => {
    try {
      await service.add(request.body.text);
    } catch (error) {
      throw asChangeError(error, request);
    }
    return state();
  });

  api.post(
    '/api/wishlist/wishes/:wishId/remove',
    { schema: { params: WishParams } },
    async (request) => {
      try {
        await service.remove(request.params.wishId);
      } catch (error) {
        throw asChangeError(error, request);
      }
      return state();
    },
  );

  api.post('/api/wishlist/notice/dismiss', async (request) => {
    try {
      await service.dismissNotice();
    } catch (error) {
      throw asChangeError(error, request);
    }
    return state();
  });
}
