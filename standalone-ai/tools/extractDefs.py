#!/usr/bin/env python3
"""
Extracts static Survev definitions from ../../shared/ into ../defsData.mjs
by stripping TypeScript-only syntax into a temporary ESM directory and
evaluating the exact JS objects using gjs (or node if available).

Preserves exact object key insertion order (critical for 10-bit GameObjectDefs
and 12-bit MapObjectDefs network IDs and bagSizes bitfield order).
"""

import argparse
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT_FILE = ROOT / "defsData.mjs"


def resolve_shared_dir(cli_path=None):
    if cli_path:
        p = Path(cli_path).resolve()
        if p.is_dir():
            return p
        raise FileNotFoundError(f"Shared directory not found: {p}")
    for cand in (ROOT.parent / "shared", ROOT.parent / "survev-master" / "shared"):
        if cand.is_dir():
            return cand
    raise FileNotFoundError("Could not locate survev shared/ directory; pass --shared <path>")


def find_matching(src: str, idx: int, open_ch: str, close_ch: str) -> int:
    """Find matching close bracket/brace starting at idx where src[idx] == open_ch."""
    depth = 0
    i = idx
    n = len(src)
    while i < n:
        ch = src[i]
        if ch in ('"', "'", "`"):
            i = skip_string(src, i)
            continue
        if ch == "/" and i + 1 < n:
            if src[i + 1] == "/":
                nl = src.find("\n", i + 2)
                i = n if nl == -1 else nl + 1
                continue
            if src[i + 1] == "*":
                end = src.find("*/", i + 2)
                i = n if end == -1 else end + 2
                continue
        if ch == open_ch:
            depth += 1
        elif ch == close_ch:
            depth -= 1
            if depth == 0:
                return i
        i += 1
    return n - 1


def skip_string(src: str, idx: int) -> int:
    q = src[idx]
    i = idx + 1
    n = len(src)
    if q == "`":
        while i < n:
            ch = src[i]
            if ch == "\\":
                i += 2
                continue
            if ch == "$" and i + 1 < n and src[i + 1] == "{":
                end = find_matching(src, i + 1, "{", "}")
                i = end + 1
                continue
            if ch == "`":
                return i + 1
            i += 1
        return n
    while i < n:
        ch = src[i]
        if ch == "\\":
            i += 2
            continue
        if ch == q:
            return i + 1
        i += 1
    return n


def strip_comments_and_strings_positions(src: str):
    """Yield (start, end, kind) for code vs string/comment segments."""
    i = 0
    n = len(src)
    code_start = 0
    while i < n:
        ch = src[i]
        if ch in ('"', "'", "`"):
            if i > code_start:
                yield (code_start, i, "code")
            end = skip_string(src, i)
            yield (i, end, "string")
            i = end
            code_start = i
            continue
        if ch == "/" and i + 1 < n:
            if src[i + 1] == "/":
                if i > code_start:
                    yield (code_start, i, "code")
                nl = src.find("\n", i + 2)
                end = n if nl == -1 else nl
                yield (i, end, "comment")
                i = end
                code_start = i
                continue
            if src[i + 1] == "*":
                if i > code_start:
                    yield (code_start, i, "code")
                end = src.find("*/", i + 2)
                end = n if end == -1 else end + 2
                yield (i, end, "comment")
                i = end
                code_start = i
                continue
        i += 1
    if code_start < n:
        yield (code_start, n, "code")


RE_IMP_TYPE = re.compile(r"import\s+type\s+")
RE_IFACE = re.compile(r"(?:export\s+)?interface\s+[A-Za-z0-9_$]+")
RE_TYPE = re.compile(r"(?:export\s+)?type\s+[A-Za-z0-9_$]+(?:\s*<[^>]*>)?\s*=")
RE_ENUM = re.compile(r"(export\s+)?enum\s+([A-Za-z0-9_$]+)\s*\{")
RE_DECL = re.compile(r"declare\s+")
RE_VAR_COLON = re.compile(r"\b(const|let|var)\s+([A-Za-z0-9_$]+)\s*:")
RE_NEXT_VAR_COLON = re.compile(r",\s*([A-Za-z0-9_$]+)\s*:")


def remove_top_level_ts_blocks(src: str) -> str:
    """Remove interface, type alias, and declare statements; convert enums to const objects."""
    out = []
    i = 0
    n = len(src)
    while i < n:
        ch = src[i]
        if ch in ('"', "'", "`"):
            end = skip_string(src, i)
            out.append(src[i:end])
            i = end
            continue
        if ch == "/" and i + 1 < n and src[i + 1] == "/":
            nl = src.find("\n", i + 2)
            end = n if nl == -1 else nl
            out.append(src[i:end])
            i = end
            continue
        if ch == "/" and i + 1 < n and src[i + 1] == "*":
            end = src.find("*/", i + 2)
            end = n if end == -1 else end + 2
            out.append(src[i:end])
            i = end
            continue

        # Check line/statement start for TS declarations
        at_stmt_start = i == 0 or src[i - 1] in "\n;}"
        if at_stmt_start:
            ws_end = i
            while ws_end < n and src[ws_end] in " \t\r\n":
                ws_end += 1

            m_imp_type = RE_IMP_TYPE.match(src, ws_end)
            if m_imp_type:
                semi = src.find(";", ws_end)
                if semi != -1:
                    i = semi + 1
                    continue

            m_iface = RE_IFACE.match(src, ws_end)
            if m_iface:
                brace = src.find("{", m_iface.end())
                if brace != -1:
                    end_brace = find_matching(src, brace, "{", "}")
                    i = end_brace + 1
                    continue

            m_type = RE_TYPE.match(src, ws_end)
            if m_type:
                j = m_type.end()
                depth_paren = depth_brace = depth_brack = 0
                while j < n:
                    c = src[j]
                    if c in ('"', "'", "`"):
                        j = skip_string(src, j)
                        continue
                    if c == "/" and j + 1 < n and src[j + 1] in "/*":
                        if src[j + 1] == "/":
                            nl = src.find("\n", j + 2)
                            j = n if nl == -1 else nl
                        else:
                            endc = src.find("*/", j + 2)
                            j = n if endc == -1 else endc + 2
                        continue
                    if c == "(":
                        depth_paren += 1
                    elif c == ")":
                        depth_paren -= 1
                    elif c == "{":
                        depth_brace += 1
                    elif c == "}":
                        depth_brace -= 1
                    elif c == "[":
                        depth_brack += 1
                    elif c == "]":
                        depth_brack -= 1
                    elif c == ";" and depth_paren == 0 and depth_brace == 0 and depth_brack == 0:
                        j += 1
                        break
                    j += 1
                i = j
                continue

            m_enum = RE_ENUM.match(src, ws_end)
            if m_enum:
                exp = m_enum.group(1) or ""
                ename = m_enum.group(2)
                open_b = m_enum.end() - 1
                close_b = find_matching(src, open_b, "{", "}")
                body = src[open_b + 1 : close_b]
                out.append(src[i:ws_end])
                out.append(convert_enum(exp, ename, body))
                i = close_b + 1
                continue

            m_decl = RE_DECL.match(src, ws_end)
            if m_decl:
                semi = src.find(";", ws_end)
                if semi != -1:
                    i = semi + 1
                    continue

        out.append(ch)
        i += 1
    return "".join(out)


def convert_enum(exp: str, name: str, body: str) -> str:
    # Remove comments from body
    cleaned = []
    for s, e, kind in strip_comments_and_strings_positions(body):
        if kind != "comment":
            cleaned.append(body[s:e])
    body_clean = "".join(cleaned)
    entries = []
    cur_val = 0
    for part in body_clean.split(","):
        part = part.strip()
        if not part:
            continue
        if "=" in part:
            k, v = part.split("=", 1)
            k = k.strip()
            v = v.strip()
            try:
                cur_val = int(v, 0)
                entries.append(f"{k}: {cur_val}")
                cur_val += 1
            except ValueError:
                entries.append(f"{k}: {v}")
        else:
            entries.append(f"{part}: {cur_val}")
            cur_val += 1
    return f"{exp}const {name} = {{ " + ", ".join(entries) + " };"


def clean_imports(src: str) -> str:
    def repl_import(m):
        clause = m.group(1)
        mod = m.group(2)
        # Remove `type Foo` inside { ... }
        if "{" in clause:
            def clean_braces(bm):
                items = [x.strip() for x in bm.group(1).split(",")]
                kept = []
                for it in items:
                    if not it or re.match(r"^type\s+", it):
                        continue
                    kept.append(it)
                return "{ " + ", ".join(kept) + " }"
            clause = re.sub(r"\{([^}]*)\}", clean_braces, clause)
        if re.match(r"^\{\s*\}$", clause.strip()):
            return ""
        mod = re.sub(r"\.(ts|js)(['\"])$", r".mjs\2", mod)
        return f"import {clause} from {mod};"

    src = re.sub(
        r"import\s+([\s\S]*?)\s+from\s+(['\"][^'\"]+['\"])\s*;",
        repl_import,
        src,
    )
    return src


def strip_inline_ts(src: str) -> str:
    """Strip inline TS syntax (`: Type`, `as ...`, `satisfies ...`, `!`, generics) string/comment-aware."""
    src = strip_var_and_param_types(src)
    src = strip_function_signatures(src)
    return strip_as_and_satisfies(src)


def skip_ws_and_comments(src: str, i: int) -> int:
    n = len(src)
    while i < n:
        if src[i] in " \t\r\n":
            i += 1
        elif src[i : i + 2] == "//":
            nl = src.find("\n", i + 2)
            i = n if nl == -1 else nl + 1
        elif src[i : i + 2] == "/*":
            end = src.find("*/", i + 2)
            i = n if end == -1 else end + 2
        else:
            break
    return i


def strip_var_and_param_types(src: str) -> str:
    # Remove `: Type` in variable declarations: `(const|let|var) ident: Type (= | , | ; | \n)`
    out = []
    i = 0
    n = len(src)
    while i < n:
        ch = src[i]
        if ch in ('"', "'", "`"):
            end = skip_string(src, i)
            out.append(src[i:end])
            i = end
            continue
        if ch == "/" and i + 1 < n and src[i + 1] in "/*":
            if src[i + 1] == "/":
                nl = src.find("\n", i + 2)
                end = n if nl == -1 else nl
            else:
                endc = src.find("*/", i + 2)
                end = n if endc == -1 else endc + 2
            out.append(src[i:end])
            i = end
            continue

        m = RE_VAR_COLON.match(src, i)
        if m and (i == 0 or not (src[i - 1].isalnum() or src[i - 1] in "_$.")):
            kw, name = m.group(1), m.group(2)
            out.append(f"{kw} {name}")
            j = m.end()
            while j < n:
                d_angle = d_paren = d_brack = d_brace = 0
                while j < n:
                    c = src[j]
                    if c in ('"', "'", "`"):
                        j = skip_string(src, j)
                        continue
                    if c == "/" and j + 1 < n and src[j + 1] in "/*":
                        if src[j + 1] == "/":
                            nl = src.find("\n", j + 2)
                            j = n if nl == -1 else nl
                        else:
                            endc = src.find("*/", j + 2)
                            j = n if endc == -1 else endc + 2
                        continue
                    if c == "<":
                        d_angle += 1
                    elif c == ">":
                        if d_angle > 0:
                            d_angle -= 1
                    elif c == "(":
                        d_paren += 1
                    elif c == ")":
                        d_paren -= 1
                    elif c == "[":
                        d_brack += 1
                    elif c == "]":
                        d_brack -= 1
                    elif c == "{":
                        d_brace += 1
                    elif c == "}":
                        d_brace -= 1
                    elif d_angle == 0 and d_paren == 0 and d_brack == 0 and d_brace == 0:
                        if c == "=" and (j + 1 >= n or src[j + 1] != ">"):
                            out.append(" ")
                            break
                        if c in ",;\n":
                            break
                    j += 1
                if j < n and src[j] == ",":
                    m_next = RE_NEXT_VAR_COLON.match(src, j)
                    if m_next:
                        out.append(f", {m_next.group(1)}")
                        j = m_next.end()
                        continue
                break
            i = j
            continue
        out.append(ch)
        i += 1
    return "".join(out)


def strip_function_signatures(src: str) -> str:
    # Strip generic params on function declarations/methods outside strings
    parts = []
    for s, e, kind in strip_comments_and_strings_positions(src):
        chunk = src[s:e]
        if kind == "code":
            chunk = re.sub(r"\bfunction\s+([A-Za-z0-9_$]+)\s*<[^>{}()]+>\s*\(", r"function \1(", chunk)
            chunk = re.sub(r"\b([A-Za-z0-9_$]+)\s*<([A-Za-z0-9_$,\s]+(?:extends\s+[A-Za-z0-9_$<>|&\s\[\]]+)?)>\s*\(", r"\1(", chunk)
        parts.append(chunk)
    src = "".join(parts)

    out = []
    i = 0
    n = len(src)
    while i < n:
        ch = src[i]
        if ch in ('"', "'", "`"):
            end = skip_string(src, i)
            out.append(src[i:end])
            i = end
            continue
        if ch == "/" and i + 1 < n and src[i + 1] in "/*":
            if src[i + 1] == "/":
                nl = src.find("\n", i + 2)
                end = n if nl == -1 else nl
            else:
                endc = src.find("*/", i + 2)
                end = n if endc == -1 else endc + 2
            out.append(src[i:end])
            i = end
            continue

        if ch == "(":
            prev = "".join(out[-64:]).rstrip()
            is_control = bool(re.search(r"\b(?:if|for|while|switch|catch)$", prev))
            close_p = find_matching(src, i, "(", ")")
            # Inspect what follows `)`
            j_after = skip_ws_and_comments(src, close_p + 1)
            is_fn_decl = bool(re.search(r"\bfunction(?:\s+[A-Za-z0-9_$]+)?$", prev))
            is_method = bool(re.search(r"(?:^|[\n{,;])\s*(?:async\s+)?[A-Za-z0-9_$]+$", prev)) and not is_control
            # Scan optional `: ReturnType` to see if followed by `=>` or `{`
            has_ret = j_after < n and src[j_after] == ":"
            ret_end = j_after
            is_arrow = False
            follows_brace = False
            if has_ret:
                k = j_after + 1
                dp = db = dk = da = 0
                while k < n:
                    c = src[k]
                    if c in ('"', "'", "`"):
                        k = skip_string(src, k)
                        continue
                    if c == "/" and k + 1 < n and src[k + 1] in "/*":
                        if src[k + 1] == "/":
                            nl = src.find("\n", k + 2)
                            k = n if nl == -1 else nl
                        else:
                            endc = src.find("*/", k + 2)
                            k = n if endc == -1 else endc + 2
                        continue
                    if c == "(":
                        dp += 1
                    elif c == ")":
                        if dp == 0:
                            break
                        dp -= 1
                    elif c == "{":
                        if dp == 0 and db == 0 and dk == 0 and da == 0 and (is_fn_decl or is_method):
                            follows_brace = True
                            ret_end = k
                            break
                        db += 1
                    elif c == "}":
                        if db == 0:
                            break
                        db -= 1
                    elif c == "[":
                        dk += 1
                    elif c == "]":
                        if dk == 0:
                            break
                        dk -= 1
                    elif c == "<":
                        da += 1
                    elif c == ">":
                        if da > 0:
                            da -= 1
                    elif c == "=" and k + 1 < n and src[k + 1] == ">" and dp == 0 and db == 0 and dk == 0 and da == 0:
                        is_arrow = True
                        ret_end = k
                        break
                    elif c in ";\n" and dp == 0 and db == 0 and dk == 0 and da == 0:
                        break
                    k += 1
            else:
                if src[j_after : j_after + 2] == "=>":
                    is_arrow = True
                elif j_after < n and src[j_after] == "{":
                    follows_brace = True

            if not is_control and (is_arrow or is_fn_decl or (is_method and follows_brace)):
                inner = src[i + 1 : close_p]
                cleaned_inner = clean_param_list(inner)
                out.append("(" + cleaned_inner + ")")
                if has_ret and (is_arrow or follows_brace):
                    out.append(" ")
                    i = ret_end
                else:
                    i = close_p + 1
                continue
        out.append(ch)
        i += 1
    return "".join(out)


def clean_param_list(inner: str) -> str:
    if not inner.strip():
        return inner
    params = []
    cur = []
    dp = db = dk = da = 0
    i = 0
    n = len(inner)
    while i < n:
        ch = inner[i]
        if ch in ('"', "'", "`"):
            end = skip_string(inner, i)
            cur.append(inner[i:end])
            i = end
            continue
        if ch == "/" and i + 1 < n and inner[i + 1] in "/*":
            if inner[i + 1] == "/":
                nl = inner.find("\n", i + 2)
                end = n if nl == -1 else nl
            else:
                endc = inner.find("*/", i + 2)
                end = n if endc == -1 else endc + 2
            cur.append(inner[i:end])
            i = end
            continue
        if ch == "(":
            dp += 1
        elif ch == ")":
            dp -= 1
        elif ch == "{":
            db += 1
        elif ch == "}":
            db -= 1
        elif ch == "[":
            dk += 1
        elif ch == "]":
            dk -= 1
        elif ch == "<":
            da += 1
        elif ch == ">":
            if da > 0:
                da -= 1
        elif ch == "," and dp == 0 and db == 0 and dk == 0 and da == 0:
            params.append("".join(cur))
            cur = []
            i += 1
            continue
        cur.append(ch)
        i += 1
    params.append("".join(cur))

    cleaned = []
    for p in params:
        ps = p.strip()
        if not ps:
            continue
        colon = -1
        eq = -1
        dp = db = dk = da = 0
        idx = 0
        pn = len(ps)
        while idx < pn:
            ch = ps[idx]
            if ch in ('"', "'", "`"):
                idx = skip_string(ps, idx)
                continue
            if ch == "(":
                dp += 1
            elif ch == ")":
                dp -= 1
            elif ch == "{":
                db += 1
            elif ch == "}":
                db -= 1
            elif ch == "[":
                dk += 1
            elif ch == "]":
                dk -= 1
            elif ch == "<":
                da += 1
            elif ch == ">":
                if da > 0:
                    da -= 1
            elif dp == 0 and db == 0 and dk == 0 and da == 0:
                if ch == ":" and colon == -1 and eq == -1:
                    colon = idx
                elif ch == "=" and eq == -1 and (idx + 1 >= pn or ps[idx + 1] != ">"):
                    eq = idx
            idx += 1
        if colon != -1:
            lhs = ps[:colon].rstrip()
            if lhs.endswith("?"):
                lhs = lhs[:-1].rstrip()
            if eq != -1:
                rhs = ps[eq:]
                cleaned.append(f"{lhs} {rhs}")
            else:
                cleaned.append(lhs)
        else:
            if ps.endswith("?"):
                ps = ps[:-1]
            cleaned.append(ps)
    return ", ".join(cleaned)


def strip_as_and_satisfies(src: str) -> str:
    """Strip `as Type`, `satisfies Type`, and non-null `!` outside strings/comments."""
    src = strip_keyword_type_expr(src, "satisfies")
    src = strip_keyword_type_expr(src, "as")
    out = []
    for s, e, kind in strip_comments_and_strings_positions(src):
        chunk = src[s:e]
        if kind != "code":
            out.append(chunk)
            continue
        # Strip non-null assertions `ident!`, `)!`, `]!` (being careful not to touch `!=` or `!expr`)
        chunk = re.sub(r"([A-Za-z0-9_$)\]])!(?!=)", r"\1", chunk)
        out.append(chunk)
    return "".join(out)


def strip_keyword_type_expr(src: str, kw: str) -> str:
    out = []
    i = 0
    n = len(src)
    kw_len = len(kw)
    while i < n:
        ch = src[i]
        if ch in ('"', "'", "`"):
            end = skip_string(src, i)
            out.append(src[i:end])
            i = end
            continue
        if ch == "/" and i + 1 < n:
            if src[i + 1] == "/":
                nl = src.find("\n", i + 2)
                end = n if nl == -1 else nl
                out.append(src[i:end])
                i = end
                continue
            if src[i + 1] == "*":
                end = src.find("*/", i + 2)
                end = n if end == -1 else end + 2
                out.append(src[i:end])
                i = end
                continue

        # Check word boundary match for kw
        if (
            src.startswith(kw, i)
            and (i == 0 or not (src[i - 1].isalnum() or src[i - 1] in "_$"))
            and (i + kw_len == n or not (src[i + kw_len].isalnum() or src[i + kw_len] in "_$"))
        ):
            before = src[i - 1] if i > 0 else " "
            after_ws = src[i + kw_len :].lstrip()
            line_start = src.rfind("\n", 0, i) + 1
            prefix_line = src[line_start:i].lstrip()
            if before == "." or after_ws.startswith(":") or prefix_line.startswith("import "):
                out.append(kw)
                i += kw_len
                continue

            j = i + kw_len
            while j < n and src[j] in " \t\r\n":
                j += 1
            dp = db = dk = da = 0
            while j < n:
                c = src[j]
                if c in ('"', "'", "`"):
                    j = skip_string(src, j)
                    continue
                if c == "/" and j + 1 < n and src[j + 1] in "/*":
                    if src[j + 1] == "/":
                        nl = src.find("\n", j + 2)
                        j = n if nl == -1 else nl
                    else:
                        endc = src.find("*/", j + 2)
                        j = n if endc == -1 else endc + 2
                    continue
                if c == "(":
                    dp += 1
                elif c == ")":
                    if dp == 0:
                        break
                    dp -= 1
                elif c == "{":
                    db += 1
                elif c == "}":
                    if db == 0:
                        break
                    db -= 1
                elif c == "[":
                    dk += 1
                elif c == "]":
                    if dk == 0:
                        break
                    dk -= 1
                elif c == "<":
                    da += 1
                elif c == ">":
                    if da > 0:
                        da -= 1
                    else:
                        break
                elif dp == 0 and db == 0 and dk == 0 and da == 0:
                    if c in ",;:\n":
                        rest_after = src[j:].lstrip()
                        if c == "\n" and (rest_after.startswith("|") or rest_after.startswith("&")):
                            j += 1
                            continue
                        break
                    if c == "=" and j + 1 < n and src[j + 1] != ">":
                        break
                j += 1
            i = j
            continue

        out.append(ch)
        i += 1
    return "".join(out)


def transpile_file(src_path: Path, dst_path: Path):
    text = src_path.read_text(encoding="utf-8")
    text = remove_top_level_ts_blocks(text)
    text = clean_imports(text)
    text = strip_inline_ts(text)
    dst_path.parent.mkdir(parents=True, exist_ok=True)
    dst_path.write_text(text, encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(description="Extract static Survev definitions into defsData.mjs")
    parser.add_argument("--shared", help="Path to survev-master/shared directory")
    args = parser.parse_args()
    shared_dir = resolve_shared_dir(args.shared)

    js_runner = shutil.which("node") or shutil.which("gjs")
    if not js_runner:
        raise RuntimeError("Neither node nor gjs found to evaluate shared/defs")
    use_gjs = os.path.basename(js_runner) == "gjs"

    with tempfile.TemporaryDirectory(prefix="survev_defs_") as tmp:
        tmp_path = Path(tmp)
        shared_dst = tmp_path / "shared"

        for dirpath, _, filenames in os.walk(shared_dir):
            rel_dir = Path(dirpath).relative_to(shared_dir)
            # Only transpile dirs needed for defs extraction (defs, utils, gameConfig.ts)
            if rel_dir != Path(".") and rel_dir.parts[0] not in ("defs", "utils"):
                continue
            for fn in filenames:
                if fn.endswith(".ts"):
                    src_p = Path(dirpath) / fn
                    dst_p = shared_dst / rel_dir / (fn[:-3] + ".mjs")
                    transpile_file(src_p, dst_p)
                elif fn.endswith(".js"):
                    src_p = Path(dirpath) / fn
                    dst_p = shared_dst / rel_dir / fn.replace(".js", ".mjs")
                    dst_p.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(src_p, dst_p)

        # Provide clean JS implementation of shared/defs/register.mjs (avoids TS class field modifiers)
        (shared_dst / "defs" / "register.mjs").write_text(
            """
import { RawGameObjectDefs } from "./gameObjectDefs.mjs";
import { RawMapObjectDefs } from "./mapObjectDefs.mjs";
class DefinitionRegister {
    constructor(type, defs) {
        this.type = type;
        this._defs = defs;
    }
    typeToDef(t) {
        const d = this._defs[t];
        if (!d) throw new Error(`${t} is not a valid ${this.type} definition`);
        return d;
    }
    typeToDefSafe(t) { return this._defs[t]; }
    typeExists(t) { return !!this._defs[t]; }
    getAllTypes() { return Object.keys(this._defs); }
}
export const GameObjectDefs = new DefinitionRegister("Game", RawGameObjectDefs);
export const MapObjectDefs = new DefinitionRegister("Map", RawMapObjectDefs);
""",
            encoding="utf-8",
        )

        dump_script = tmp_path / "dump.mjs"
        out_json = tmp_path / "extracted.json"
        dump_script.write_text(
            f"""
import {{ GameConfig }} from "./shared/gameConfig.mjs";
import {{ RawGameObjectDefs }} from "./shared/defs/gameObjectDefs.mjs";
import {{ RawMapObjectDefs }} from "./shared/defs/mapObjectDefs.mjs";
import {{ MapDefs }} from "./shared/defs/mapDefs.mjs";
import {{ UnlockDefs }} from "./shared/defs/gameObjects/unlockDefs.mjs";
import {{ mapHelpers }} from "./shared/utils/mapHelpers.mjs";

const gameTypeIds = ["", ...Object.keys(RawGameObjectDefs)];
const mapTypeIds = ["", ...Object.keys(RawMapObjectDefs)];

const defaultUnlocks = UnlockDefs.unlock_default?.unlocks || [];
const defaultOutfits = [];
const defaultMelees = [];
const defaultEmotes = [];
const lootItemTypes = {{}};
const bulletDefs = {{}};
const gunDefs = {{}};
const meleeDefs = {{}};
const throwableDefs = {{}};
const gearDefs = {{}};

for (const [k, def] of Object.entries(RawGameObjectDefs)) {{
    if (def.type === "bullet") {{
        bulletDefs[k] = {{
            speed: def.speed,
            distance: def.distance,
            damage: def.damage ?? 0,
            obstacleDamage: def.obstacleDamage ?? 1,
            falloff: def.falloff ?? 1,
            variance: def.variance ?? 0,
            addFlare: !!def.addFlare,
        }};
    }} else if (def.type === "gun") {{
        gunDefs[k] = {{
            name: def.name || k,
            ammo: def.ammo || "",
            fireMode: def.fireMode || "auto",
            fireDelay: def.fireDelay ?? 0.1,
            burstCount: def.burstCount ?? 1,
            burstDelay: def.burstDelay ?? 0,
            switchDelay: def.switchDelay ?? 0.25,
            reloadTime: def.reloadTime ?? 2.0,
            maxClip: def.maxClip ?? 0,
            bulletCount: def.bulletCount ?? 1,
            barrelLength: def.barrelLength ?? 2.0,
            bulletType: def.bulletType || "",
            isDual: !!def.isDual,
            dualWieldType: def.dualWieldType || "",
            shotSpread: def.shotSpread ?? 0,
            moveSpread: def.moveSpread ?? 0,
            outsideOnly: !!def.outsideOnly,
            isLauncher: !!def.isLauncher,
        }};
    }} else if (def.type === "melee") {{
        meleeDefs[k] = {{
            name: def.name || k,
            damage: def.damage ?? 24,
            obstacleDamage: def.obstacleDamage ?? 1,
            cooldownTime: def.attack?.cooldownTime ?? 0.25,
            rad: def.attack?.rad ?? 1.0,
            offset: def.attack?.offset || {{ x: 1.35, y: 0 }},
            autoAttack: !!def.autoAttack,
        }};
    }} else if (def.type === "throwable") {{
        throwableDefs[k] = {{
            name: def.name || k,
            fuseTime: def.fuseTime ?? 4,
            cookable: !!def.cookable,
            maxThrowDistance: def.aimDistance || 18,
            explosionType: def.explosionType || "",
        }};
    }} else if (
        def.type === "helmet" ||
        def.type === "chest" ||
        def.type === "backpack" ||
        def.type === "heal" ||
        def.type === "boost" ||
        def.type === "scope"
    ) {{
        gearDefs[k] = {{
            type: def.type,
            level: def.level ?? 0,
            damageReduction: def.damageReduction ?? 0,
            heal: def.heal ?? 0,
            maxHeal: def.maxHeal ?? 100,
            boost: def.boost ?? 0,
            useTime: def.useTime ?? 0,
        }};
    }}

    if (GameConfig.lootRadius[def.type] !== undefined) {{
        lootItemTypes[k] = def.type;
    }}
    if (defaultUnlocks.includes(k)) {{
        if (def.type === "outfit") defaultOutfits.push(k);
        else if (def.type === "melee") defaultMelees.push(k);
        else if (def.type === "emote") defaultEmotes.push(k);
    }}
}}

const obstacleDefs = {{}};
const buildingDefs = {{}};
const structureDefs = {{}};

for (const [k, def] of Object.entries(RawMapObjectDefs)) {{
    if (def.type === "obstacle") {{
        const entry = {{
            collision: def.collision,
            collidable: !!def.collidable,
            destructible: !!def.destructible,
            height: def.height ?? 1,
            health: def.health ?? 0,
            isWall: !!def.isWall,
            isWindow: !!def.isWindow,
            isBush: !!def.isBush,
            reflectBullets: !!def.reflectBullets,
            explosive: !!def.explosion,
            armorPlated: !!def.armorPlated,
            stonePlated: !!def.stonePlated,
        }};
        if (def.door) {{
            entry.door = {{
                openOneWay: def.door.openOneWay ?? 0,
                autoOpen: !!def.door.autoOpen,
                slideOffset: def.door.slideOffset ?? 0,
                interactionRad: def.door.interactionRad ?? 0,
            }};
        }}
        if (def.button) {{
            entry.button = {{
                interactionRad: def.button.interactionRad ?? 0,
                useOnce: !!def.button.useOnce,
            }};
        }}
        obstacleDefs[k] = entry;
    }} else if (def.type === "building") {{
        buildingDefs[k] = {{
            bounds: mapHelpers.getBoundingCollider(k),
            zoomRegions: (def.ceiling?.zoomRegions || []).map((r) => ({{
                zoomIn: r.zoomIn || null,
                zoomOut: r.zoomOut || null,
                zoom: r.zoom ?? null,
                noZoom: !!r.noZoom,
            }})),
            surfaces: (def.floor?.surfaces || []).map((s) => ({{
                type: s.type,
                data: s.data || {{}},
                collision: s.collision || [],
            }})),
        }};
    }} else if (def.type === "structure") {{
        structureDefs[k] = {{
            bounds: mapHelpers.getBoundingCollider(k),
            stairs: (def.stairs || []).map((st) => ({{
                collision: st.collision,
                downDir: st.downDir,
                noCeilingReveal: !!st.noCeilingReveal,
                lootOnly: !!st.lootOnly,
            }})),
        }};
    }}
}}

const factionMaps = Object.entries(MapDefs)
    .filter(([, m]) => !!m.gameMode?.factionMode)
    .map(([k]) => k);

const result = {{
    PROTOCOL_VERSION: GameConfig.protocolVersion,
    GAME_CONFIG: {{
        Action: GameConfig.Action,
        Anim: GameConfig.Anim,
        DamageType: GameConfig.DamageType,
        EmoteSlot: GameConfig.EmoteSlot,
        GasMode: GameConfig.GasMode,
        HasteType: GameConfig.HasteType,
        Input: GameConfig.Input,
        Plane: GameConfig.Plane,
        TeamMode: GameConfig.TeamMode,
        WeaponSlot: GameConfig.WeaponSlot,
        structureLayerCount: GameConfig.structureLayerCount,
        projectileMaxHeight: GameConfig.projectile.maxHeight,
        bulletReflectDistDecay: GameConfig.bullet.reflectDistDecay,
        bagSizeKeys: Object.keys(GameConfig.bagSizes),
        lootRadius: GameConfig.lootRadius,
        defaultEmoteLoadout: GameConfig.defaultEmoteLoadout,
    }},
    GAME_TYPE_IDS: gameTypeIds,
    MAP_TYPE_IDS: mapTypeIds,
    DEFAULT_OUTFITS: defaultOutfits,
    DEFAULT_MELEES: defaultMelees,
    DEFAULT_EMOTES: defaultEmotes,
    LOOT_ITEM_TYPES: lootItemTypes,
    BAG_SIZES: GameConfig.bagSizes,
    SCOPE_ZOOM_RADIUS: GameConfig.scopeZoomRadius.desktop,
    GUN_DEFS: gunDefs,
    MELEE_DEFS: meleeDefs,
    THROWABLE_DEFS: throwableDefs,
    GEAR_DEFS: gearDefs,
    BULLET_DEFS: bulletDefs,
    OBSTACLE_DEFS: obstacleDefs,
    BUILDING_DEFS: buildingDefs,
    STRUCTURE_DEFS: structureDefs,
    FACTION_MAPS: factionMaps,
}};

const jsonText = JSON.stringify(result);
print(jsonText);
""",
            encoding="utf-8",
        )

        # If running under node, replace `print(` with `console.log(`
        if not use_gjs:
            txt = dump_script.read_text(encoding="utf-8").replace("print(jsonText);", "console.log(jsonText);")
            dump_script.write_text(txt, encoding="utf-8")

        cmd = [js_runner, "-m", str(dump_script)] if use_gjs else [js_runner, str(dump_script)]
        proc = subprocess.run(cmd, cwd=tmp_path, capture_output=True, text=True)
        if proc.returncode != 0:
            raise RuntimeError(f"Failed running {cmd}:\nSTDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}")

        # Verify valid JSON output
        import json
        data = json.loads(proc.stdout.strip().splitlines()[-1])
        assert len(data["GAME_TYPE_IDS"]) <= 1024, f"Too many game types: {len(data['GAME_TYPE_IDS'])}"
        assert len(data["MAP_TYPE_IDS"]) <= 4096, f"Too many map types: {len(data['MAP_TYPE_IDS'])}"
        assert data["GAME_TYPE_IDS"][0] == ""
        assert data["MAP_TYPE_IDS"][0] == ""

        lines = [
            "// Auto-generated by standalone-ai/tools/extractDefs.py from shared/defs/*",
            "// Do not edit manually; preserves exact GameObjectDefs & MapObjectDefs wire ID order.",
            "",
        ]
        for key, val in data.items():
            lines.append(f"export const {key} = {json.dumps(val, separators=(',', ':'))};")
        lines.append("")
        OUT_FILE.write_text("\n".join(lines), encoding="utf-8")

        print(
            f"Wrote {OUT_FILE} ({OUT_FILE.stat().st_size} bytes): "
            f"protocol={data['PROTOCOL_VERSION']}, "
            f"gameTypes={len(data['GAME_TYPE_IDS'])}, "
            f"mapTypes={len(data['MAP_TYPE_IDS'])}, "
            f"obstacles={len(data['OBSTACLE_DEFS'])}, "
            f"buildings={len(data['BUILDING_DEFS'])}, "
            f"structures={len(data['STRUCTURE_DEFS'])}, "
            f"bullets={len(data['BULLET_DEFS'])}"
        )


if __name__ == "__main__":
    main()
