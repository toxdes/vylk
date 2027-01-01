# Interface geometry

Use the shared tokens in `settings/_tokens.scss` for UI padding, margins, gaps,
and radii. All values are relative to the selected interface font size (16px by default).

- Type roles: `--text-2xs` badges and keys (0.75×), `--text-xs` captions and hints (0.8125×),
  `--text-sm` UI text: buttons, fields, rows, navigation (0.9375×), `--text-base` body (1×),
  `--text-md` titles (1.0625×),
  `--text-lg` page headings (1.25×), `--text-xl` display (1.75×).
- Default controls: `--control-height` (2.25× base); compact controls: 1.875× base.
- Touch controls that need a larger target use `--control-touch-size`.
- Buttons and fields: `--control-padding-inline`; related controls: `--control-gap`.
- Fields: `--field-gap`; groups: `--group-gap`; panels: `--panel-padding`.
- Icons: compact (`--icon-size-sm`, 1×), regular (`--icon-size-md`, 1.125×),
  and status (`--icon-size-lg`, 1.25×). Dimensions and outline weight belong in
  `components/_icons.scss`; keep hit areas independent of glyph size.
- Icon-only buttons lay out as their glyph; a pseudo-element extends the hit area to
  `--icon-button-size` (2×). Space adjacent icon buttons so their hit areas do not overlap.
- Radii: `--radius-sm`, `--radius-control`, `--radius-card`, `--radius-overlay`, and `--radius-pill`. Keep nested corners proportional to their container.
- Control heights and radii round to the root-font pixel increment to reduce fractional edge blur.
- Strokes: `--hairline` borders and separators, `--stroke-indicator` selection marks, `--ring-width` focus rings.
- Opacity: `--opacity-disabled`, `--opacity-dimmed` (busy or secondary), `--opacity-drag` (drag ghosts).
- Stacking: `--layer-*`, from `--layer-sticky` up to `--layer-drag`. Values below 10 only order siblings
  inside one component. Modals and alerts stack in opening order from `--layer-modal`, each dimming
  what lies below it.
- Note text follows its own tokens; see [Documents](#documents).

Every scale value comes from `settings/_tokens.scss`; `bun run lint` rejects raw sizes, weights,
durations, layers, and opacities elsewhere (`vylk/design-tokens`, plus inline styles in HTML and JS).
Use the nearest token. If the scale lacks a value that recurs or names a real role, add a token. A true
one-off needs `/* stylelint-disable-next-line vylk/design-tokens -- reason */`.

Interface chrome also keeps these rules, outside note and preview text:

- No left-edge border on its own (`vylk/no-edge-border`); quote bars belong to document text.
- Icon-only buttons stay bare glyphs in every state, with no fill, frame or padding; only their
  colour changes (`vylk/bare-icon-buttons`). The exception is a control that lies on a picture or video:
  `--surface-on-media` backs it, so it reads on any image.
- Single-line controls take a `--control-*` height token, so neighbours line up (`vylk/control-height`).
- Font size, weight, line height, tracking and focus offsets come from the type scale
  (`vylk/type-tokens`), and colours from colour tokens (`vylk/color-tokens`).
- Icons own their size and stroke in `_icons.scss`, buttons their type in `_controls.scss`,
  and tag chips their width in `_tags.scss` so labels stay visible (`vylk/one-owner`).
- Every modal stacks by `--modal-depth` and dims what it covers (`vylk/modal-stack`).
- Dialog actions sit in `.modal-actions`, on the right with the primary one last; an action set apart,
  such as a removal, takes `.modal-action-start`.
- An action with variants is a `.split-button`: the usual one, and an arrow that opens a menu of the rest.

Opposite padding edges match unless content on one side needs room, such as a leading icon,
an inset search icon, or tighter spacing below a section. Reserve scrollbar
space on both inline edges of actual scroll containers so effective insets remain equal.
Headers and content share a scrolling owner; do not mirror scrollbar gutters on non-scrolling headers.

Align component bounds through normal flow and shared insets. Center canonical SVG artwork
inside controls; do not crop view boxes or align individual glyphs to a container edge.
The editor has one toolbar above both panes, so their content starts on the same row. On a phone it
is at the bottom: what acts on the note and its current block is on the left, how the note is shown
on the right. A block's own buttons follow the block menu, so no button changes place. Do not add
negative margins or positioning offsets to compensate for inconsistent component spacing.
Positioned overlays, caret geometry, floating labels, safe-area insets, and document
rhythm retain their own functional constraints. Markdown typography uses em units
independently of interface density.

## Documents

A note reads like a published page, not a form. Note text has its own tokens in
`settings/_document.scss`, scoped to the plain editor, both previews (dashboard and editor) and
Rich, so interface chrome cannot use them. They are in em, so they follow the note font size,
not interface density.

- Rhythm: `--doc-gap-block` between blocks, `--doc-gap-heading` before a heading, `--doc-gap-item`
  between list items and before a nested list. Items sit closer than paragraphs so a list reads as one block.
- Lists: every item holds its marker (dot, number or to-do box) in one `--doc-list-gutter`, a box
  and its gap wide, so bullet and to-do text align, mixed or nested. A numbered to-do has a gutter
  for each. A done to-do is muted and struck through.
- Quotes take a neutral `--doc-quote-tone` bar; links underline in `--doc-link-underline`, full
  colour on hover. Code and formulas span the text column.
- Editing chrome stays out of the text: Rich shows the caret, and controls appear only where the
  pointer asks for them, such as the block handle in the gutter.
- How each element looks (headings, code, links, quotes, rules, to-dos, tables, callouts) is one
  rule in `components/_document-elements.scss`, listing the Preview and Rich selectors together.
  Each view keeps only its own layout and rhythm. The dashboard and editor previews share the
  `.preview` rules; the editor's interactive cards add controls without changing the rhythm.

## Panels about a target

- Use `VylkTooltip.create({trigger, id, place})` (`ui/tooltip.js`) for a short explanation.
  Give the button an accessible name and pass text or non-interactive nodes to `setContent`.
  The tooltip opens on hover, focus, or tap. Escape dismisses it without moving focus.
  Pass the shared `placeNearSelection` helper through `place` and call `destroy()` on teardown.
- `VylkHoverCard` (`ui/hover-card.js`) is the panel for something the pointer rests on: it waits, stays
  while the pointer crosses into it, and closes on a press, a key or a scroll. It may hold links and
  buttons, so it is not for plain labels; those use `title`.
- Touch has no hover. What a card offers must also open by a tap, such as a sheet
  (`VylkZenMenu` with `sheet`), which rises from the bottom over the dimmed page.

## Feedback

- An error that one field causes shows under that field (`errors.field`). Editing the field clears it.
- Other results show as toasts (`showToast(text, kind)`): `success`, `warning`, `error`, or the default
  `info`. Each kind sets `--toast-tone`, which colours the icon, tint, border, and the outline action.
  Errors stay longer and are announced as alerts.
- A failure that needs a decision opens the alert dialog (`errors.alert`).
- Something about the whole page that stays until it is dealt with shows as a notice (`.notice`) under
  the header. It lines up with the header and the cards at every width. `data-tone` (`danger` or
  `warning`) tints it. With a title, the message takes the full width and the action has its own row.
- Progress, loading, empty states, and metadata stay inline. They describe the current state, not a result.
  Loading uses the shared `.spinner`.
