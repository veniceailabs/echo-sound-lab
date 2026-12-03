/**
 * Screen Capture constraints missing from TypeScript's DOM library.
 *
 * `cursor` is part of the Screen Capture specification and is honoured by
 * Chromium when passed to `getDisplayMedia`, but `lib.dom.d.ts` does not declare
 * it on `MediaTrackConstraints`. Declaring it here keeps the call typed and
 * checked; casting the constraint object to `any` would have hidden genuine
 * mistakes in the same literal.
 *
 * Augmentation only — this adds no runtime behaviour and asserts nothing about
 * support in a given browser.
 */

interface MediaTrackConstraintSet {
  /** Whether the pointer is captured. Chromium honours this on getDisplayMedia. */
  cursor?: ConstrainDOMString;
  /** Surface type the user selected: 'monitor' | 'window' | 'browser'. */
  displaySurface?: ConstrainDOMString;
  /** Whether the captured surface is the logical display rather than a region. */
  logicalSurface?: ConstrainBoolean;
}

interface MediaTrackConstraints extends MediaTrackConstraintSet {}

interface MediaTrackSettings {
  cursor?: string;
  displaySurface?: string;
  logicalSurface?: boolean;
}

interface MediaTrackSupportedConstraints {
  cursor?: boolean;
  displaySurface?: boolean;
  logicalSurface?: boolean;
}
