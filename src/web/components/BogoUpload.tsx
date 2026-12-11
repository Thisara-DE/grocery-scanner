// The upload of a weekly ad, from the button to the Save: pick files, (maybe) confirm replacing the
// current ad, watch the reading, then check the store and dates and Save. The steps and what moves
// between them live in bogo/bogoUpload.ts and bogo/useBogoUpload.ts; this file only draws them.

import { useRef, type ReactNode } from 'react';
import type { BogoState } from '../../server/bogo-routes';
import { draftIsValid } from '../bogo/bogoUpload';
import { useBogoUpload, type BogoUploadControls } from '../bogo/useBogoUpload';
import { messageFor } from '../messages';
import { TextField } from './TextField';

const items = (count: number) => `${count} BOGO ${count === 1 ? 'item' : 'items'}`;

export function BogoUpload(props: { notBought: number; onSaved: (state: BogoState) => void }) {
  return <BogoUploadView upload={useBogoUpload(props)} />;
}

/** Draws the upload for the controls it is given (a test gives it any state it wants to see). */
export function BogoUploadView({ upload }: { upload: BogoUploadControls }) {
  const { state } = upload;
  const fileInput = useRef<HTMLInputElement>(null);

  const cancel = (label = 'Cancel') => (
    <button type="button" className="secondary" onClick={upload.cancel}>
      {label}
    </button>
  );

  if (state.step === 'idle') {
    return (
      <div className="bogo-upload">
        <button type="button" onClick={() => fileInput.current?.click()}>
          Upload weekly ad
        </button>
        {/* Hidden: the button above opens it. A PDF, or photos of the pages in order. */}
        <input
          ref={fileInput}
          type="file"
          hidden
          multiple
          accept="application/pdf,image/*"
          aria-label="Weekly ad files"
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []);
            // Cleared so picking the same file again still counts as a change.
            event.target.value = '';
            upload.choose(files);
          }}
        />
      </div>
    );
  }

  return (
    <div className="bogo-upload bogo-upload-open">
      <div className="bogo-panel">
        <Step upload={upload} cancel={cancel} />
      </div>
    </div>
  );
}

function Step({
  upload,
  cancel,
}: {
  upload: BogoUploadControls;
  cancel: (label?: string) => ReactNode;
}) {
  const { state } = upload;

  switch (state.step) {
    case 'confirm_replace':
      return (
        <>
          <p>
            This replaces the current ad and its To buy list.{' '}
            {state.notBought === 1 ? '1 item is' : `${state.notBought} items are`} not bought yet.
          </p>
          <div className="bogo-buttons">
            <button type="button" onClick={upload.confirmReplace}>
              Replace
            </button>
            {cancel('Keep the current ad')}
          </div>
        </>
      );

    case 'preparing':
      return (
        <>
          <p role="status">Getting the pages ready…</p>
          <div className="bogo-buttons">{cancel()}</div>
        </>
      );

    case 'reading': {
      // "Page 7" is the next page to come back: those read or given up on, and one more.
      const page = Math.min(state.done + state.failed.length + 1, state.total);
      return (
        <>
          <p role="status">
            {`Reading page ${page} of ${state.total} · ${items(state.itemCount)} so far`}
          </p>
          <progress max={state.total} value={state.done + state.failed.length} aria-hidden />
          <div className="bogo-buttons">{cancel()}</div>
        </>
      );
    }

    case 'stopped':
      return (
        <>
          <p role="alert">{messageFor(state.reason)}</p>
          <div className="bogo-buttons">
            {state.reason === 'reading_gone' ? (
              cancel('Close')
            ) : (
              <>
                <button type="button" onClick={upload.resume}>
                  Try again
                </button>
                {cancel()}
              </>
            )}
          </div>
        </>
      );

    case 'summary': {
      const { summary, draft, failed, noRetry = [] } = state;
      const none = summary.itemCount === 0;
      return (
        <>
          {failed.length > 0 && (
            <ul className="bogo-list">
              {failed.map((page) => (
                <li key={page} className="bogo-failed">
                  <p id={`bogo-page-${page}`}>{`Page ${page} could not be read.`}</p>
                  <div className="bogo-buttons">
                    {/* The last try is used up: only leaving the page out is left. */}
                    {!noRetry.includes(page) && (
                      <button
                        type="button"
                        className="secondary"
                        aria-describedby={`bogo-page-${page}`}
                        onClick={() => upload.retryPage(page)}
                      >
                        Try again
                      </button>
                    )}
                    <button
                      type="button"
                      className="secondary"
                      aria-describedby={`bogo-page-${page}`}
                      onClick={() => upload.saveWithout(page)}
                    >
                      Save without it
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}

          {none ? (
            <p>{messageFor('no_items')}</p>
          ) : (
            <>
              <h2>{`Found ${items(summary.itemCount)}`}</h2>
              <TextField
                label="Store"
                value={draft.storeName}
                maxLength={80}
                onChange={(event) => upload.setDraft({ ...draft, storeName: event.target.value })}
              />
              <div className="bogo-dates">
                <TextField
                  label="Sale starts"
                  type="date"
                  value={draft.validFrom}
                  onChange={(event) => upload.setDraft({ ...draft, validFrom: event.target.value })}
                />
                <TextField
                  label="Sale ends"
                  type="date"
                  value={draft.validTo}
                  onChange={(event) => upload.setDraft({ ...draft, validTo: event.target.value })}
                />
              </div>
              {state.problem !== undefined && <p role="alert">{messageFor(state.problem)}</p>}
            </>
          )}

          <div className="bogo-buttons">
            {!none && (
              <button type="button" disabled={!draftIsValid(draft)} onClick={upload.save}>
                Save
              </button>
            )}
            {cancel()}
          </div>
        </>
      );
    }

    case 'saving':
      return <p role="status">Saving the ad…</p>;

    case 'refused':
      return (
        <>
          <p role="alert">{messageFor(state.code)}</p>
          <div className="bogo-buttons">{cancel('Close')}</div>
        </>
      );

    case 'idle':
      return null;
  }
}
