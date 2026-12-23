#!/usr/bin/env node
/**
 * scripts/latex-resume.mjs
 *
 * Checks a tailored LaTeX resume against its base and compiles it to PDF.
 *
 * The base is the formatting source of truth:
 *   1. --base <file>             if given
 *   2. cv.tex                    if the user supplied their own LaTeX resume
 *   3. templates/cv-template.tex otherwise
 *
 * Checks (errors block compilation; warnings do not):
 *   ERROR  preamble (everything before \begin{document}) differs from the base
 *   ERROR  unfilled {{PLACEHOLDER}} left in the file
 *   ERROR  "35%" style unescaped percent: LaTeX silently drops the rest of the line
 *   WARN   commands or environments in the body that the base never uses (format drift)
 *   WARN   unescaped & # _ outside tables, math and URLs
 *   WARN   sections added or removed compared to the base
 *   WARN   PDF longer than --max-pages (default 1)
 *
 * Run:  npm run latex -- --input output/name_company_role_date.tex
 *       npm run latex -- --input output/x.tex --check     (checks only, no compile)
 *       npm run latex                                     (compile cv.tex as-is)
 *
 * Flags:
 *   --input <file>            .tex to check and compile (default: cv.tex)
 *   --base <file>             base resume to compare against
 *   --output <dir>            where the PDF goes (default: same folder as --input)
 *   --engine <name>           force pdflatex | xelatex | lualatex | latexmk | tectonic
 *   --max-pages <n>           page budget to warn on (default 1)
 *   --check                   run checks only, do not compile
 *   --allow-preamble-change   skip the preamble lock (only when the user asked
 *                             to change the resume's formatting)
 */

import fs from "fs";
import os from "os";
import path from "path";
import { spawnSync } from "child_process";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "..");

const RED = "\x1b[31m", YELLOW = "\x1b[33m", GREEN = "\x1b[32m", BOLD = "\x1b[1m", RESET = "\x1b[0m";

// ── Args ──────────────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
const getArg = (flag) => {
  const i = args.indexOf(flag);
  return i !== -1 ? args[i + 1] : null;
};
const hasFlag = (flag) => args.includes(flag);

const userCv = path.join(ROOT, "cv.tex");
const defaultTemplate = path.join(ROOT, "templates", "cv-template.tex");

const inputArg = getArg("--input");
if (!inputArg && !fs.existsSync(userCv)) {
  console.error(`${RED}❌ No --input given and no cv.tex in the project root.${RESET}`);
  console.error(`   Usage: npm run latex -- --input output/<name>_<company>_<role>_<date>.tex`);
  process.exit(1);
}
const inputFile = path.resolve(inputArg || userCv);
const baseFile = path.resolve(
  getArg("--base") || (fs.existsSync(userCv) ? userCv : defaultTemplate)
);
const outputDir = path.resolve(getArg("--output") || path.dirname(inputFile));
const maxPages = Number(getArg("--max-pages") || 1);
const checkOnly = hasFlag("--check");
const allowPreambleChange = hasFlag("--allow-preamble-change");
const forcedEngine = getArg("--engine");

for (const [label, f] of [["Input", inputFile], ["Base", baseFile]]) {
  if (!fs.existsSync(f)) {
    console.error(`${RED}❌ ${label} file not found: ${f}${RESET}`);
    process.exit(1);
  }
}

const read = (f) => fs.readFileSync(f, "utf8").replace(/\r\n?/g, "\n");
const input = read(inputFile);
const base = read(baseFile);
const isBaseItself = path.normalize(inputFile).toLowerCase() === path.normalize(baseFile).toLowerCase();

// ── Parsing helpers ───────────────────────────────────────────────────────────
/** Remove comments; keep escaped \% */
const stripComments = (s) => s.replace(/(^|[^\\])%.*$/gm, "$1");

/** Split into preamble and body around the first uncommented \begin{document} */
function split(tex) {
  const lines = tex.split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (/\\begin\{document\}/.test(stripComments(lines[i]))) {
      return {
        preamble: lines.slice(0, i + 1).join("\n"),
        body: lines.slice(i + 1).join("\n").split(/\\end\{document\}/)[0],
      };
    }
  }
  return null;
}

const normalize = (s) => s.split("\n").map((l) => l.replace(/\s+$/, "")).join("\n").trim();

const commandsIn = (s) => new Set([...stripComments(s).matchAll(/\\([a-zA-Z@]+)\*?/g)].map((m) => m[1]));
const envsIn = (s) => new Set([...stripComments(s).matchAll(/\\begin\{([^}]+)\}/g)].map((m) => m[1]));
const sectionsIn = (s) =>
  [...stripComments(s).matchAll(/\\(?:section|cvsection|resumesection)\*?\{([^}]*)\}/g)].map((m) => m[1].trim());

/** Names defined in a preamble via \newcommand, \renewcommand, \def, \NewDocumentCommand, \newenvironment … */
function definedIn(preamble) {
  const p = stripComments(preamble);
  const cmds = new Set(
    [...p.matchAll(/\\(?:re)?newcommand\*?\s*\{?\\([a-zA-Z@]+)|\\(?:[gex]?def|let)\s*\\([a-zA-Z@]+)|\\(?:New|Renew|Provide|Declare)DocumentCommand\s*\{?\\([a-zA-Z@]+)|\\providecommand\*?\s*\{?\\([a-zA-Z@]+)/g)]
      .map((m) => m[1] || m[2] || m[3] || m[4])
  );
  const envs = new Set(
    [...p.matchAll(/\\(?:re)?newenvironment\*?\s*\{([^}]+)\}|\\(?:New|Renew)DocumentEnvironment\s*\{([^}]+)\}/g)]
      .map((m) => m[1] || m[2])
  );
  return { cmds, envs };
}

// Standard text-level LaTeX that is always fine to use in a resume body.
const SAFE_COMMANDS = new Set([
  "textbf", "textit", "emph", "underline", "texttt", "textsc", "textsuperscript", "textsubscript",
  "href", "url", "item", "hfill", "hspace", "vspace", "newline", "linebreak", "par", "noindent",
  "small", "footnotesize", "scriptsize", "normalsize", "large", "Large", "LARGE", "huge",
  "bfseries", "itshape", "centering", "quad", "qquad", "textbullet", "textbar", "textendash",
  "textemdash", "textasciitilde", "textasciicircum", "textbackslash", "ldots", "dots", "LaTeX", "TeX",
  "section", "subsection", "begin", "end", "and", "today", "smallskip", "medskip", "bigskip",
]);
const SAFE_ENVS = new Set(["itemize", "enumerate", "center", "flushleft", "flushright", "minipage"]);

// ── Checks ────────────────────────────────────────────────────────────────────
const errors = [];
const warnings = [];

const inSplit = split(input);
const baseSplit = split(base);
if (!inSplit) errors.push(`No \\begin{document} found in ${path.basename(inputFile)}.`);
if (!baseSplit) errors.push(`No \\begin{document} found in base ${path.basename(baseFile)}.`);

if (inSplit && baseSplit) {
  // 1. Preamble lock
  if (!isBaseItself && !allowPreambleChange && normalize(inSplit.preamble) !== normalize(baseSplit.preamble)) {
    const a = normalize(baseSplit.preamble).split("\n");
    const b = normalize(inSplit.preamble).split("\n");
    let i = 0;
    while (i < Math.max(a.length, b.length) && a[i] === b[i]) i++;
    errors.push(
      `Preamble differs from base (${path.relative(ROOT, baseFile)}) at line ${i + 1}:\n` +
      `       base:     ${a[i] ?? "<end of preamble>"}\n` +
      `       tailored: ${b[i] ?? "<end of preamble>"}\n` +
      `     Copy the base preamble back unchanged. Tailoring only edits the body.`
    );
  }

  const body = inSplit.body;
  const bodyNoComments = stripComments(body);

  // 2. Placeholders
  const placeholders = [...new Set([...body.matchAll(/\{\{[A-Z_][^}]*\}\}/g)].map((m) => m[0]))];
  if (placeholders.length && !isBaseItself) {
    errors.push(`Unfilled template placeholders: ${placeholders.slice(0, 6).join(", ")}${placeholders.length > 6 ? " …" : ""}`);
  }

  // 3. Special characters
  body.split("\n").forEach((line, n) => {
    const lineNo = inSplit.preamble.split("\n").length + n + 1;
    if (/^\s*%/.test(line)) return; // whole-line comment: intentional
    const pct = line.match(/(?:^|[^\\])(\d+(?:\.\d+)?\s?%)/);
    if (pct) {
      errors.push(`Line ${lineNo}: unescaped "${pct[1]}". LaTeX treats % as a comment and drops the rest of the line. Write \\%.`);
    }
    // Strip URLs, math and tables before looking for stray & # _
    const scrubbed = stripComments(line)
      .replace(/\{\{[^}]*\}\}/g, "") // placeholders are reported separately
      .replace(/\\(?:href|url|includegraphics|input|include|label|ref|cite)(\[[^\]]*\])?\{[^}]*\}/g, "")
      .replace(/\$[^$]*\$/g, "")
      .replace(/\\\(.*?\\\)/g, "");
    for (const [ch, fix] of [["#", "\\#"], ["_", "\\_"]]) {
      if (new RegExp(`(^|[^\\\\])\\${ch}`).test(scrubbed)) {
        warnings.push(`Line ${lineNo}: unescaped "${ch}". Write ${fix}.`);
      }
    }
  });
  const noTables = bodyNoComments.replace(
    /\\begin\{(tabular\*?|tabularx|tabulary|longtable|array|align\*?)\}[\s\S]*?\\end\{\1\}/g, ""
  );
  if (/(^|[^\\])&/.test(noTables)) {
    warnings.push(`Unescaped "&" outside a table. Write \\& (e.g. "Frameworks \\& Tools").`);
  }

  // 4. Formatting drift: commands and environments the base never uses
  if (!isBaseItself) {
    const { cmds: defined, envs: definedEnvs } = definedIn(baseSplit.preamble);
    const known = new Set([...defined, ...commandsIn(baseSplit.body), ...SAFE_COMMANDS]);
    const knownEnvs = new Set([...definedEnvs, ...envsIn(baseSplit.body), ...SAFE_ENVS]);
    const newCmds = [...commandsIn(body)].filter((c) => !known.has(c));
    const newEnvs = [...envsIn(body)].filter((e) => !knownEnvs.has(e));
    if (newCmds.length) {
      warnings.push(`Commands not used anywhere in the base: ${newCmds.map((c) => "\\" + c).join(", ")}. Use the base's own macros to keep the format consistent.`);
    }
    if (newEnvs.length) {
      warnings.push(`Environments not used in the base: ${newEnvs.join(", ")}.`);
    }

    // 5. Section structure
    const baseSecs = sectionsIn(baseSplit.body);
    const inSecs = sectionsIn(body);
    const added = inSecs.filter((s) => !baseSecs.includes(s));
    const removed = baseSecs.filter((s) => !inSecs.includes(s));
    if (added.length) warnings.push(`Sections not in the base: ${added.join(", ")}`);
    if (removed.length) warnings.push(`Sections removed compared to the base: ${removed.join(", ")} (fine if intentional)`);
  }
}

// ── Report checks ─────────────────────────────────────────────────────────────
console.log(`\n${BOLD}📄 LaTeX resume${RESET}`);
console.log(`   Input: ${path.relative(ROOT, inputFile) || inputFile}`);
console.log(`   Base:  ${path.relative(ROOT, baseFile) || baseFile}${isBaseItself ? "  (compiling the base itself)" : ""}\n`);

for (const w of warnings) console.log(`  ${YELLOW}⚠️  ${w}${RESET}`);
for (const e of errors) console.log(`  ${RED}❌ ${e}${RESET}`);
if (!errors.length && !warnings.length) console.log(`  ${GREEN}✅ Checks passed. Format matches the base.${RESET}`);
else if (!errors.length) console.log(`  ${GREEN}✅ No blocking errors.${RESET}`);

if (errors.length) {
  console.log(`\n${RED}${BOLD}Fix the errors above, then run again.${RESET}\n`);
  process.exit(1);
}
if (checkOnly) {
  console.log(`\n--check given: not compiling.\n`);
  process.exit(0);
}

// ── Engine detection ──────────────────────────────────────────────────────────
const isWin = process.platform === "win32";
const has = (cmd) => {
  const r = spawnSync(isWin ? "where" : "which", [cmd], { stdio: "pipe" });
  return r.status === 0;
};

// Which TeX engine does the document itself want?
const magic = input.match(/^%\s*!\s*TeX\s+(?:TS-)?program\s*=\s*(\w+)/im)?.[1]?.toLowerCase();
const needsUnicodeEngine = /\\usepackage(\[[^\]]*\])?\{[^}]*\b(fontspec|unicode-math|polyglossia)\b/.test(stripComments(input));
const texEngine = ["pdflatex", "xelatex", "lualatex"].includes(magic) ? magic : needsUnicodeEngine ? "xelatex" : "pdflatex";

const candidates = forcedEngine ? [forcedEngine] : ["latexmk", "tectonic", texEngine];
const engine = candidates.find(has);

if (!engine) {
  console.log(`\n${RED}❌ No LaTeX engine found (looked for: ${candidates.join(", ")}).${RESET}`);
  console.log(`   Install one of:`);
  console.log(`     • Tectonic (small, downloads packages on demand): https://tectonic-typesetting.github.io`);
  console.log(`     • MiKTeX (Windows): https://miktex.org/download`);
  console.log(`     • TeX Live (Linux/macOS): sudo apt install texlive-latex-extra  |  brew install --cask mactex-no-gui`);
  console.log(`   Or upload the .tex to Overleaf: ${inputFile}\n`);
  process.exit(1);
}

// ── Compile ───────────────────────────────────────────────────────────────────
const buildDir = fs.mkdtempSync(path.join(os.tmpdir(), "career-ops-latex-"));
fs.mkdirSync(outputDir, { recursive: true });
const jobName = path.basename(inputFile, ".tex");

// Let custom .cls/.sty/images that sit next to cv.tex be found from output/.
const searchDirs = [...new Set([path.dirname(inputFile), path.dirname(baseFile), ROOT, path.join(ROOT, "templates")])];
const sep = isWin ? ";" : ":";
const env = { ...process.env, TEXINPUTS: searchDirs.join(sep) + sep + (process.env.TEXINPUTS || "") };

const engineFlag = { pdflatex: "-pdf", xelatex: "-xelatex", lualatex: "-lualatex" }[texEngine];
const texArgs = ["-interaction=nonstopmode", "-halt-on-error", "-file-line-error", `-output-directory=${buildDir}`];

let runs;
if (engine === "latexmk") {
  runs = [["latexmk", [engineFlag, ...texArgs, inputFile]]];
} else if (engine === "tectonic") {
  runs = [["tectonic", ["--keep-logs", "--outdir", buildDir, ...searchDirs.flatMap((d) => ["-Z", `search-path=${d}`]), inputFile]]];
} else {
  // Two passes so references and hyperlinks settle.
  runs = [[engine, [...texArgs, inputFile]], [engine, [...texArgs, inputFile]]];
}

console.log(`\n⚙️  Compiling with ${engine}${engine === "latexmk" ? ` (${texEngine})` : ""}...`);
let failed = null;
for (const [cmd, cmdArgs] of runs) {
  const r = spawnSync(cmd, cmdArgs, { cwd: path.dirname(inputFile), env, encoding: "utf8", stdio: "pipe", timeout: 180000 });
  if (r.status !== 0) { failed = r; break; }
}

const logPath = path.join(buildDir, `${jobName}.log`);
const log = fs.existsSync(logPath) ? fs.readFileSync(logPath, "latin1") : "";
const builtPdf = path.join(buildDir, `${jobName}.pdf`);

if (failed || !fs.existsSync(builtPdf)) {
  console.log(`${RED}❌ Compilation failed.${RESET}`);
  const texErrors = log.split("\n").filter((l) => /^!|^.+:\d+: /.test(l)).slice(0, 8);
  const shown = texErrors.length ? texErrors : (failed?.stderr || failed?.stdout || "").trim().split("\n").slice(-12);
  for (const l of shown) console.log(`   ${l}`);
  if (/File `[^']+\.(cls|sty)' not found/.test(log)) {
    console.log(`\n   A class or package is missing. If your resume uses a custom .cls/.sty, put it next to cv.tex.`);
  }
  console.log(`   Full log: ${logPath}\n`);
  process.exit(1);
}

const outputPdf = path.join(outputDir, `${jobName}.pdf`);
fs.copyFileSync(builtPdf, outputPdf);
fs.rmSync(buildDir, { recursive: true, force: true });

// ── Page count ────────────────────────────────────────────────────────────────
let pages = Number(log.match(/Output written on .*?\((\d+) pages?/s)?.[1]);
if (!pages) {
  const pdf = fs.readFileSync(outputPdf, "latin1");
  pages = Number(pdf.match(/\/Type\s*\/Pages[\s\S]*?\/Count\s+(\d+)/)?.[1]) || NaN;
}

const sizeKb = Math.round(fs.statSync(outputPdf).size / 1024);
console.log(`${GREEN}✅ PDF saved: ${path.basename(outputPdf)}  (${sizeKb} KB${pages ? `, ${pages} page${pages > 1 ? "s" : ""}` : ""})${RESET}`);
if (pages > maxPages) {
  console.log(`${YELLOW}⚠️  ${pages} pages, over the ${maxPages}-page budget. Cut the least JD-relevant bullets and rerun.${RESET}`);
}
console.log(`Upload path: ${outputPdf}\n`);
