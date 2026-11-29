# EFX for VS Code 0.3.0 Release Notes

_EFX for VS Code is an extension that gives [VS Code](https://code.visualstudio.com/) support for [EFX](https://docs.ted.europa.eu/eforms/latest/efx), the expression and template language of the eForms SDK._

---

## In this release

VS Code now completes EFX-2, as the EFX highlighter of the SDK does.

- **Completions.** While you type an expression, VS Code offers the keywords, functions, field properties and variables that can go there. A function comes as a call, with its parameters to fill in. Press Ctrl+Space to see what can go at the cursor. In the text of a template, the extension offers nothing, even with Ctrl+Space inside a word; VS Code may still suggest words used elsewhere in the file. EFX-1 has no completions.
- **Whole words.** A double click selects a field id, a node id, a function name or a variable whole, such as `BT-01-notice` or `$title`. A field id with a part, such as `BT-26(m)-Lot`, is still cut at its brackets.

The completions come from the EFX highlighter 0.9.0.

The extension is the `.vsix` file attached to this release. Install it in VS Code 1.101 or later with **Extensions: Install from VSIX…** from the Command Palette.
