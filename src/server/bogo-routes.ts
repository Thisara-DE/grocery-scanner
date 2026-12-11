// The routes of the Publix BOGO tab, as a plugin of their own so the page upload's body limit and
// JPEG parser stay inside it and every other route keeps the app's 64 KB JSON rule.
//
//   GET  /api/bogo                                         the saved ad and whether uploads are on
//   POST /api/bogo/readings                                start reading an ad
//   PUT  /api/bogo/readings/:readingId/pages/:page         one page, as a JPEG
//   POST /api/bogo/readings/:readingId/finish              save the pages read as the ad
//   POST /api/bogo/items/:itemId                           mark an item To buy, or bought
//   POST /api/bogo/items/:itemId/remove                    take an item off the ad
//
// Errors are thrown as ApiError, so the app's handler answers in the usual { error: { code, message } }
// shape. A message here is always one of our own sentences: nothing from a reader, the SDK or a page.

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { type ZodTypeProvider } from '@fastify/type-provider-zod';
import { z } from 'zod';
import { BogoRuleError, type BogoAd } from '../domain/bogo';
import { ApiError } from './api-error';
import { ReadingError, type BogoReadings, type ReadingErrorCode } from './bogo-readings';
import { AdReplacedError, type BogoService } from './bogo-service';

/** What the tab needs to draw itself: whether uploads work, and the saved ad (null: none yet). */
export interface BogoState {
  uploads: 'on' | 'off';
  ad: BogoAd | null;
}

export interface BogoRoutesDependencies {
  service: BogoService;
  /** null means uploads are off: the reading routes answer 409 bogo_off. */
  readings: BogoReadings | null;
}

/** A page is at most this many bytes. The picture is scaled in the browser to stay under it. */
const PAGE_LIMIT_BYTES = 2 * 1024 * 1024;

/** Every JPEG file starts with these three bytes. */
const JPEG_MARKER = Buffer.from([0xff, 0xd8, 0xff]);

const READING_STATUS: Record<ReadingErrorCode, number> = {
  reading_gone: 404,
  too_many_pages: 422,
  page_tries_used: 422,
  page_failed: 422,
  no_items: 422,
  invalid_dates: 422,
  claude_unavailable: 503,
};

// Ids are made by the server; the limit only keeps an absurd address out of the code below.
const IdSchema = z.string().min(1).max(100);

const ReadingParams = z.strictObject({ readingId: IdSchema });

// Digits only, so "abc", "1.5", "1e1" and " 5" are refused here. Whether the number is a page of
// an ad (1 to 40) is the reading's rule, and it answers too_many_pages.
const PageParams = z.strictObject({
  readingId: IdSchema,
  page: z
    .string()
    .regex(/^[0-9]{1,6}$/, 'Page must be a whole number')
    .transform(Number),
});

const ItemParams = z.strictObject({ itemId: IdSchema });

// The sale dates are checked by the reading (invalid_dates), which has a message the tab shows.
const FinishBody = z.strictObject({
  validFrom: z.string().max(40),
  validTo: z.string().max(40),
  storeName: z.string().max(500),
});

const MarkBody = z
  .strictObject({
    adId: IdSchema,
    toBuy: z.boolean().optional(),
    bought: z.boolean().optional(),
  })
  .refine((body) => body.toBuy !== undefined || body.bought !== undefined, {
    message: 'Send toBuy, bought, or both',
  });

const RemoveBody = z.strictObject({ adId: IdSchema });

export function registerBogoRoutes(app: FastifyInstance, deps: BogoRoutesDependencies): void {
  const { service, readings } = deps;

  const stateOf = (ad: BogoAd | null): BogoState => ({
    uploads: readings === null ? 'off' : 'on',
    ad,
  });

  /** The reading routes need uploads on; the item routes never do. */
  function requireReadings(): BogoReadings {
    if (readings === null) {
      throw new ApiError(409, 'bogo_off', 'Uploading an ad is not available here');
    }
    return readings;
  }

  /** A ReadingError becomes its status; anything else (a bug) goes on to the app's 500 handler. */
  function asApiError(error: unknown): unknown {
    if (error instanceof ReadingError) {
      // A ReadingError's message is one of its own fixed sentences.
      return new ApiError(READING_STATUS[error.code], error.code, error.message);
    }
    return error;
  }

  /** What a failed change to the saved ad means to the caller. A failed save is logged, never echoed. */
  function asChangeError(error: unknown, request: FastifyRequest): unknown {
    if (error instanceof ApiError) return error;
    if (error instanceof AdReplacedError) {
      return new ApiError(
        409,
        'ad_replaced',
        'The weekly ad was replaced by a newer one. Nothing was changed',
      );
    }
    if (error instanceof BogoRuleError) {
      return new ApiError(404, error.code, 'That item is not on the ad');
    }
    request.log.error(error);
    return new ApiError(
      503,
      'store_unavailable',
      'The weekly ad could not be saved. Nothing was changed; try again in a moment',
    );
  }

  const api = app.withTypeProvider<ZodTypeProvider>();

  api.get('/api/bogo', () => stateOf(service.current()));

  api.post('/api/bogo/readings', () => requireReadings().start());

  // The page route has its own scope: the JPEG parser and the 2 MB limit exist nowhere else.
  void app.register((pageScope, _options, done) => {
    // `parseAs: 'buffer'` has Fastify collect the bytes (and refuse more than the limit) before
    // this runs, so the parser only hands them on. Whether they are a JPEG is checked in the route.
    pageScope.addContentTypeParser('image/jpeg', { parseAs: 'buffer' }, (_request, body, next) => {
      next(null, body);
    });

    pageScope
      .withTypeProvider<ZodTypeProvider>()
      .put(
        '/api/bogo/readings/:readingId/pages/:page',
        { bodyLimit: PAGE_LIMIT_BYTES, schema: { params: PageParams } },
        async (request) => {
          const active = requireReadings();
          const { readingId, page } = request.params;

          // Other content types reach here parsed (JSON) or not at all, so only bytes that start
          // like a JPEG go on to the reader.
          const body: unknown = request.body;
          if (!Buffer.isBuffer(body) || !body.subarray(0, 3).equals(JPEG_MARKER)) {
            throw new ApiError(400, 'invalid_request', 'The page must be a JPEG picture');
          }

          try {
            return await active.readPage(readingId, page, body);
          } catch (error) {
            throw asApiError(error);
          }
        },
      );
    done();
  });

  api.post(
    '/api/bogo/readings/:readingId/finish',
    { schema: { params: ReadingParams, body: FinishBody } },
    async (request) => {
      const active = requireReadings();
      try {
        return stateOf(await active.finish(request.params.readingId, request.body));
      } catch (error) {
        // A reading error is an answer; anything else that gets here came from saving the ad.
        if (error instanceof ReadingError) throw asApiError(error);
        throw asChangeError(error, request);
      }
    },
  );

  api.post(
    '/api/bogo/items/:itemId',
    { schema: { params: ItemParams, body: MarkBody } },
    async (request) => {
      const { adId, ...change } = request.body;
      try {
        return stateOf(await service.mark(adId, request.params.itemId, change));
      } catch (error) {
        throw asChangeError(error, request);
      }
    },
  );

  api.post(
    '/api/bogo/items/:itemId/remove',
    { schema: { params: ItemParams, body: RemoveBody } },
    async (request) => {
      try {
        return stateOf(await service.remove(request.body.adId, request.params.itemId));
      } catch (error) {
        throw asChangeError(error, request);
      }
    },
  );
}
