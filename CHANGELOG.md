# EFX for VS Code 0.4.0 Release Notes

_EFX for VS Code is an extension that gives [VS Code](https://code.visualstudio.com/) support for [EFX](https://docs.ted.europa.eu/eforms/latest/efx), the expression and template language of the eForms SDK._

---

## In this release

The extension now reads EFX-2 as the latest grammar of the SDK does. It colours and completes the following:

- **Date-time.** There is now a type `date-time`, a property `:dateTime` of a date or a time field, and a function `current-date-time()`. Each is coloured as the other types, properties and functions, and offered wherever it can go.
- **Date-time literals.** A date-time can be written as a literal: a date and a time with its time zone, joined by `T`, such as `2026-12-17T10:00:00Z` or `2026-12-17T10:00:00+01:00`. It is coloured as the other literals. The function `date-time(…)` reads a date-time from a text, and is offered with the other functions. The details of `year`, `add-duration`, `text` and the other functions that also take a date-time now show their date-time signatures too.
- **The header section.** A template file can have a `--- HEADER ---` section, whose lines can start with the names of its parts, such as `#HEADING`. Type `#` and the first letter of a name, in capitals, and VS Code offers the names of the parts that can still come. Press Ctrl+Space just after the `#` to see them all. Where an include directive can go, `#include` is offered once you type `#i`.
- **Bulleted lines.** A line can start with a bullet, `*`, coloured as the outline markers.
- **Captions.** On a line without an outline marker, a bulleted line, or a line of the header section other than `#HEADING` and `#SUBHEADING`, the first colon of each template separates its caption from its content: `DISPLAY #{name}: ${BT-1-Lot};`. A second colon there is an error: a colon that is part of the text is written `\:`. A colon in a template is now coloured as punctuation, no longer as text.
- **Masked fields.** The same lines can display their template unless one of the fields named after `MASKED` is masked: `WITH BT-1-Lot UNLESS MASKED BT-1-Lot DISPLAY #{name}: ${BT-1-Lot};`. A line that chooses what it displays, including a heading, can start its choice with `WHEN MASKED`, whose `DISPLAY` takes a caption only, without a colon. `UNLESS` is offered where a line can take it, and `MASKED` after `UNLESS` and after the first `WHEN` of a line. A field with one predicate or one index in brackets, as in `BT-1-Lot[at 1]`, can be followed by `:isMasked`, `:isDisclosed`, `:isWithheld` or `:wasWithheld`, which are offered after its colon.
- **Parameters of a template.** In a template section, such as `--- TEMPLATE greet ---`, the parameters are declared with `LET`. `PARAMETERS` is no longer a keyword, and is no longer offered.

The colours and completions come from the EFX highlighter 0.13.0.

The extension is the `.vsix` file attached to this release. Install it in VS Code 1.101 or later with **Extensions: Install from VSIX…** from the Command Palette.
