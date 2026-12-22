# Pantry Pulse product direction

Pantry Pulse should feel like a well-used kitchen notebook made precise: warm
ivory paper, near-black type, spinach green for healthy stock, and restrained
tomato red only for shortages. Thin rules and modest corner radii create
structure without turning every section into a floating card.

## Interaction principles

- Counts update only after server confirmation.
- Low-stock meaning is expressed in words and color; it never relies on color alone.
- The access screen explains where the token lives and does not persist it
  beyond the browser session.
- Every icon-only control has an accessible name and visible focus treatment.
- The pantry check shows one item at a time, with controls sized for one hand at a shelf.
- Motion is subtle, functional, and disabled by reduced-motion preferences.

## Generated exploration

- `desktop-concept.png` — accepted desktop hierarchy and visual tone.
- `mobile-concept.png` — compact inventory and bottom-navigation behavior.
- `link-tag-concept.png` — right-side setup workflow.
- `access-concept.png` — sparse, left-aligned access gate.

These are direction-setting artifacts rather than pixel contracts; the shipped
interface retains their hierarchy while using accessible live controls.
