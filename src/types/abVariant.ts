/**
 * Identifier for an A/B experiment variant.
 *
 * Declared as a string alias rather than a union: variants are supplied by
 * callers as free-form identifiers (`'magic'` is the current default in
 * FirstSongReadyScreen) and are round-tripped through localStorage, so an
 * enumerated union would reject valid values and give false confidence about
 * which experiments exist. The type was imported by three modules and declared
 * nowhere.
 */
export type ABVariant = string;
