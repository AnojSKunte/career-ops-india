# latex.md — LaTeX Resume Generation
> Trigger: "latex", "overleaf", user sends a `.tex` resume, /latex, or /pdf when `cv.tex` exists.
> Load first: `_shared.md`, `cv.md`, `config/profile.yml`, `modes/pdf.md` (content rules, Steps 1–3)

Content rules = `modes/pdf.md`. This file adds one thing: **the base file's layout comes out unchanged.**

## Step 0 — Base file
- `cv.tex` exists → base is `cv.tex`. Never edit it while tailoring.
- User sends a LaTeX resume → ask before overwriting an existing `cv.tex`, save theirs **exactly as given**
  (no reformatting), have any `.cls`/`.sty`/images put next to it, run `npm run latex` to confirm it
  builds. If `cv.md` is a placeholder or out of date, offer to update it from `cv.tex`.
- Neither → base is `templates/cv-template.tex`; fill every `{{PLACEHOLDER}}` from `cv.md` and delete
  optional sections that have nothing true in them.

Facts can come from `cv.md` or the base `.tex`. If they disagree (dates, metrics, titles), ask.

## Step 1 — Copy, then edit (never retype the file)
1. Copy the base with a shell command, not by writing it out:
   `cp cv.tex output/{name}_{company}_{role}_{date}.tex` (lowercase, hyphens)
2. Make **targeted edits** to that copy (Edit tool / string replace), one per changed line:
   - rewrite a bullet → replace only the text inside its existing `\resumeItem{...}` / `\item`
   - add a bullet → duplicate a neighbouring bullet line in the same list, change its text
   - remove a bullet or section → delete those lines
   - reorder → move whole lines
3. Never edit above `\begin{document}`. Never write the whole file. Never open new commands,
   environments, colours, font sizes or `\vspace` tweaks the base doesn't already use in that spot.
4. Escape what you write: `%`→`\%` (an unescaped one deletes the rest of the line), `&`→`\&`,
   `#`→`\#`, `_`→`\_`, `$`→`\$`. URLs inside `\href{}`/`\url{}` need no escaping.
5. No fabrication. No commented-out old bullets left behind.

## Step 2 — Check and compile
`npm run latex -- --input output/{file}.tex` (add `--max-pages 2` for 3+ years of experience)

It blocks on a changed preamble, leftover placeholders or an unescaped `35%`. It warns on commands
the base never uses, stray `& # _`, section changes and page overflow. Fix and rerun until it is clean.
Over the page limit → cut the least JD-relevant bullets. Never touch the preamble to make it fit.

No TeX engine installed → rerun with `--check`, then point the user to Tectonic, MiKTeX or Overleaf.
`--allow-preamble-change` only when the user explicitly asks for a new look, and then edit `cv.tex` itself.

## Step 3 — Report
```
📄 output/{file}.tex → .pdf (1 page) · base: cv.tex, format unchanged
✅ Injected: [...]   ⚠️ Not injected (you don't have it): [...]   ✂️ Cut: [...]
```
