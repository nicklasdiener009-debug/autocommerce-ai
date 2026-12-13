#!/usr/bin/env python3
"""WCAG 2.1 contrast of the storefront's text/background colours (B146-03).

Usage (repo root, Python 3.11+ stdlib only):
  python3 scripts/org/contrast_check.py            report; exit 1 on a failing pair
  python3 scripts/org/contrast_check.py --all      also print passing pairs
  python3 scripts/org/contrast_check.py --css DIR  another storefront directory

Checks, from apps/storefront/app/globals.css and every *.css under apps/storefront:
1. TOKEN pairs: a fixed matrix of the :root colour tokens (text on page and
   surface, muted, accent as link text and as button background, status
   colours on their backgrounds, focus ring and control border as non-text
   3:1 against the surfaces they sit on).
2. RULE pairs: every CSS rule that sets a text `color` and/or a background,
   with var(--token) and #hex resolved. A rule with only one of the two is
   checked against the page background and the surface (and the default text
   colour for a background-only rule). Large text (font-size >= 1.5rem, or
   bold and >= 1.2rem) needs 3:1, other text 4.5:1.
Decorative borders are not checked (WCAG 1.4.11 exempts them). Rules with
gradients, images, rgb()/hsl() values or `inherit` are skipped and listed.
"""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
STOREFRONT = ROOT / "apps/storefront"
AA_TEXT, AA_LARGE, AA_NONTEXT = 4.5, 3.0, 3.0

# (foreground token, background token, minimum, what)
TOKEN_PAIRS = [
    ("text", "bg", AA_TEXT, "body text on page"),
    ("text", "surface", AA_TEXT, "body text on cards"),
    ("muted", "bg", AA_TEXT, "muted text on page"),
    ("muted", "surface", AA_TEXT, "muted text on cards"),
    ("accent", "bg", AA_TEXT, "link text on page"),
    ("accent", "surface", AA_TEXT, "link text on cards"),
    ("accent-strong", "bg", AA_TEXT, "hover link text on page"),
    ("accent-strong", "surface", AA_TEXT, "hover link text on cards"),
    ("accent-contrast", "accent", AA_TEXT, "button text"),
    ("accent-contrast", "accent-strong", AA_TEXT, "button text, hover"),
    ("success-text", "success-bg", AA_TEXT, "success message"),
    ("warning-text", "warning-bg", AA_TEXT, "warning message"),
    ("danger-text", "danger-bg", AA_TEXT, "error message"),
    ("focus", "bg", AA_NONTEXT, "focus ring on page (non-text)"),
    ("focus", "surface", AA_NONTEXT, "focus ring on cards (non-text)"),
    ("control-border", "surface", AA_NONTEXT, "input border (non-text)"),
    ("control-border", "bg", AA_NONTEXT, "input border on page (non-text)"),
]


def parse_hex(v):
    v = v.strip().lower()
    m = re.fullmatch(r"#([0-9a-f]{3}|[0-9a-f]{6})", v)
    if not m:
        return None
    h = m.group(1)
    if len(h) == 3:
        h = "".join(c * 2 for c in h)
    return tuple(int(h[i : i + 2], 16) for i in (0, 2, 4))


def luminance(rgb):
    def ch(c):
        c = c / 255
        return c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4

    r, g, b = (ch(c) for c in rgb)
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def contrast(a, b):
    la, lb = luminance(a), luminance(b)
    hi, lo = max(la, lb), min(la, lb)
    return (hi + 0.05) / (lo + 0.05)


def strip_comments(css):
    return re.sub(r"/\*.*?\*/", " ", css, flags=re.S)


def root_tokens(css):
    """Hex values of the custom properties declared in :root."""
    m = re.search(r":root\s*\{(.*?)\}", strip_comments(css), re.S)
    out = {}
    if m:
        for name, val in re.findall(r"--([a-z0-9-]+)\s*:\s*([^;]+);", m.group(1)):
            rgb = parse_hex(val)
            if rgb:
                out[name] = rgb
    return out


def resolve(value, tokens):
    value = value.strip().rstrip("!important").strip() if "!important" in value else value.strip()
    m = re.fullmatch(r"var\(\s*--([a-z0-9-]+)\s*(?:,\s*([^)]+))?\)", value)
    if m:
        if m.group(1) in tokens:
            return tokens[m.group(1)]
        return parse_hex(m.group(2) or "")
    return parse_hex(value)


def rules(css):
    """(selector, declarations dict, raw block) for every simple rule, nested @media flattened."""
    css = strip_comments(css)
    out = []
    for m in re.finditer(r"([^{}@;]+)\{([^{}]*)\}", css):
        sel = " ".join(m.group(1).split())
        if sel.startswith(":root"):
            continue
        decl = {}
        for k, v in re.findall(r"([a-z-]+)\s*:\s*([^;]+)", m.group(2)):
            decl[k.strip()] = v.strip()
        out.append((sel, decl))
    return out


def is_large(decl):
    fs = decl.get("font-size", "")
    m = re.fullmatch(r"([\d.]+)(rem|em|px)", fs)
    if not m:
        return False
    size = float(m.group(1)) * (16 if m.group(2) in ("rem", "em") else 1)
    weight = decl.get("font-weight", "")
    bold = weight == "bold" or (weight.isdigit() and int(weight) >= 700)
    return size >= 24 or (bold and size >= 18.66)


def check(storefront=STOREFRONT):
    """Returns (results, skipped). A result is dict(where, fg, bg, ratio, need, ok)."""
    g = storefront / "app/globals.css"
    tokens = root_tokens(g.read_text()) if g.is_file() else {}
    results, skipped = [], []
    for fg, bg, need, what in TOKEN_PAIRS:
        if fg in tokens and bg in tokens:
            r = contrast(tokens[fg], tokens[bg])
            results.append(dict(where=f"token: {what}", fg=f"--{fg}", bg=f"--{bg}", ratio=r, need=need, ok=r >= need))
        else:
            skipped.append(f"token pair --{fg}/--{bg}: token missing")
    page = [("--bg", tokens.get("bg")), ("--surface", tokens.get("surface"))]
    page = [(n, c) for n, c in page if c]
    default_text = tokens.get("text")
    for css in sorted(storefront.rglob("*.css")):
        if "node_modules" in css.parts or ".next" in css.parts:
            continue
        rel = css.relative_to(storefront).as_posix()
        for sel, d in rules(css.read_text()):
            fg_raw = d.get("color")
            bg_raw = d.get("background-color") or d.get("background")
            if bg_raw and re.search(r"gradient|url\(", bg_raw):
                skipped.append(f"{rel} {sel}: gradient or image background")
                continue
            fg = resolve(fg_raw, tokens) if fg_raw else None
            bg = resolve(bg_raw, tokens) if bg_raw and bg_raw not in ("none", "transparent", "inherit") else None
            if fg_raw and fg is None and fg_raw not in ("inherit", "currentColor", "currentcolor"):
                skipped.append(f"{rel} {sel}: colour {fg_raw!r} not a token or hex")
                continue
            if bg_raw and bg is None and bg_raw not in ("none", "transparent", "inherit"):
                skipped.append(f"{rel} {sel}: background {bg_raw!r} not a token or hex")
                continue
            need = AA_LARGE if is_large(d) else AA_TEXT
            if fg and bg:
                r = contrast(fg, bg)
                results.append(dict(where=f"{rel} {sel}", fg=fg_raw, bg=bg_raw, ratio=r, need=need, ok=r >= need))
            elif fg:
                for n, c in page:
                    r = contrast(fg, c)
                    results.append(dict(where=f"{rel} {sel}", fg=fg_raw, bg=n, ratio=r, need=need, ok=r >= need))
            elif bg and default_text:
                r = contrast(default_text, bg)
                results.append(dict(where=f"{rel} {sel}", fg="--text (inherited)", bg=bg_raw, ratio=r, need=need, ok=r >= need))
    return results, skipped


def main(argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)
    show_all = "--all" in argv
    sf = STOREFRONT
    if "--css" in argv:
        sf = Path(argv[argv.index("--css") + 1])
    results, skipped = check(sf)
    bad = [r for r in results if not r["ok"]]
    for r in results if show_all else bad:
        print(f"{'ok  ' if r['ok'] else 'FAIL'} {r['ratio']:.2f} (need {r['need']}) {r['fg']} on {r['bg']}  {r['where']}")
    for s in skipped:
        print(f"skip {s}")
    print(f"{len(results)} pairs checked, {len(bad)} failing, {len(skipped)} skipped")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
