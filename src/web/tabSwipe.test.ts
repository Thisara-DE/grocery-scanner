import { afterEach, describe, expect, it } from 'vitest';
import { HOLDS_TAB, ignoresSwipe, swipeStep, tabIsHeld } from './tabSwipe';

const WIDTH = 400;

/** A touch that starts mid-screen at time 0 and ends `dx`, `dy` away after `ms`. */
function step(dx: number, dy: number, ms = 200, startX = 200) {
  return swipeStep({ x: startX, y: 300, t: 0 }, { x: startX + dx, y: 300 + dy, t: ms }, WIDTH);
}

describe('swipeStep', () => {
  it('reads a finger moving left as the next tab', () => {
    expect(step(-80, 0)).toBe(1);
  });

  it('reads a finger moving right as the previous tab', () => {
    expect(step(80, 0)).toBe(-1);
  });

  it('ignores a short move', () => {
    expect(step(-59, 0)).toBe(0);
    expect(step(-60, 0)).toBe(1);
  });

  it('ignores a move that is not clearly sideways (a scroll)', () => {
    expect(step(-80, 41)).toBe(0);
    expect(step(-80, 40)).toBe(1);
    expect(step(10, -300)).toBe(0);
  });

  it('ignores a slow drag', () => {
    expect(step(-80, 0, 1001)).toBe(0);
    expect(step(-80, 0, 1000)).toBe(1);
  });

  it("ignores a touch that starts at the screen's edge, where the phone's back gesture lives", () => {
    expect(step(80, 0, 200, 23)).toBe(0);
    expect(step(80, 0, 200, 24)).toBe(-1);
    expect(step(-80, 0, 200, WIDTH - 23)).toBe(0);
    expect(step(-80, 0, 200, WIDTH - 24)).toBe(1);
  });
});

describe('ignoresSwipe', () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  function build(html: string): HTMLElement {
    const boundary = document.createElement('div');
    boundary.innerHTML = html;
    document.body.append(boundary);
    return boundary;
  }

  it('takes a swipe on ordinary content', () => {
    const boundary = build('<section><p id="t">Lentils</p></section>');
    expect(ignoresSwipe(boundary.querySelector('#t')!, boundary)).toBe(false);
  });

  it('leaves a swipe in a text box, a list or a button-less editable to that control', () => {
    const boundary = build(
      '<input id="a"><textarea id="b"></textarea><select id="c"></select><div contenteditable="true"><span id="d">x</span></div>',
    );
    for (const id of ['a', 'b', 'c', 'd']) {
      expect(ignoresSwipe(boundary.querySelector(`#${id}`)!, boundary)).toBe(true);
    }
  });

  function makeSideScroller(element: HTMLElement, scrolls: boolean) {
    element.style.overflowX = 'auto';
    Object.defineProperty(element, 'scrollWidth', { value: scrolls ? 900 : 300 });
    Object.defineProperty(element, 'clientWidth', { value: 300 });
  }

  it('leaves a swipe inside something that scrolls sideways to that scroller', () => {
    const boundary = build('<div id="wrap"><table><tr><td id="t">2</td></tr></table></div>');
    makeSideScroller(boundary.querySelector('#wrap')!, true);
    expect(ignoresSwipe(boundary.querySelector('#t')!, boundary)).toBe(true);
  });

  it('takes a swipe inside a scroller whose content fits (nothing to scroll)', () => {
    const boundary = build('<div id="wrap"><p id="t">2</p></div>');
    makeSideScroller(boundary.querySelector('#wrap')!, false);
    expect(ignoresSwipe(boundary.querySelector('#t')!, boundary)).toBe(false);
  });

  it('looks no further up than the boundary', () => {
    const outer = document.createElement('div');
    makeSideScroller(outer, true);
    document.body.append(outer);
    const boundary = document.createElement('div');
    boundary.innerHTML = '<p id="t">x</p>';
    outer.append(boundary);
    expect(ignoresSwipe(boundary.querySelector('#t')!, boundary)).toBe(false);
  });
});

describe('tabIsHeld', () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it('is false on an ordinary page', () => {
    document.body.innerHTML = '<p>Lentils</p>';
    expect(tabIsHeld(document)).toBe(false);
  });

  it('is true while something on the page carries HOLDS_TAB', () => {
    const panel = document.createElement('div');
    for (const [name, value] of Object.entries(HOLDS_TAB)) panel.setAttribute(name, value);
    document.body.append(panel);
    expect(tabIsHeld(document)).toBe(true);
  });
});
