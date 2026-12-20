#!/usr/bin/env python3
"""Take the backslash off \\| in table cells of the pages Jekyll has built, and give code in
table cells places to wrap.

Run by .github/workflows/wiki-to-pages.yml over _site, after Jekyll and before the search
index, so the index reads the same text the page shows.

A pipe inside a markdown table has to be written \\| or it ends the cell, and the wiki
writes placeholders like `[[room\\|slug]]` that way. GitHub's renderer drops the backslash
even inside backticks. Jekyll's kramdown keeps it inside a code span, so the published site
showed `[[room\\|slug]]` where the wiki shows `[[room|slug]]` (#401).

Only table cells are touched. Outside a table there is no reason to write \\|, so one in a
code block is meant literally (a regular expression, say) and is left alone.

The same pass puts <wbr> into inline code in table cells (#619). docs.css lets inline code
break anywhere, so a long key cannot push a table out of its column (#507), but inside a
table that let the browser squeeze a column of short words like `boolean` until they broke
mid-word. In a cell, code now breaks only where a <wbr> says it may: after . _ : , / and
between ] and a following . or [. A <wbr> adds no text, so copying the code and the search
index (which skips it) both read the original. Not after |: the workflow checks the built
page for the literal [[name|step]].
"""

import os
import re
import sys

CELL = re.compile(r"(<t[dh]\b[^>]*>)(.*?)(</t[dh]>)", re.S)
PRE = re.compile(r"(<pre\b.*?</pre>)", re.S)
CODE = re.compile(r"(<code\b[^>]*>)(.*?)(</code>)", re.S)
TAG_OR_ENTITY = re.compile(r"(<[^>]*>|&#?\w+;)")
# A break after a run of these, so __merge__ breaks once, not between its underscores, and
# only with something either side: never at the start or end of the code.
PUNCT_BREAK = re.compile(r"(?<=[^\W_]|[\])])([._:,/]+)(?=[^._:,/\s])")
BRACKET_BREAK = re.compile(r"\](?=[.\[])")


def breaks(text):
    """Text of a code span with <wbr> at its break points; tags and entities kept whole."""
    parts = TAG_OR_ENTITY.split(text)
    for i in range(0, len(parts), 2):  # even parts are text, odd ones a tag or entity
        parts[i] = BRACKET_BREAK.sub("]<wbr>", PUNCT_BREAK.sub(r"\1<wbr>", parts[i]))
    return "".join(parts)


def cell(content):
    content = content.replace("\\|", "|")
    parts = PRE.split(content)
    for i in range(0, len(parts), 2):  # odd parts are code blocks, left as they are
        parts[i] = CODE.sub(lambda m: m.group(1) + breaks(m.group(2)) + m.group(3), parts[i])
    return "".join(parts)


def fix(html):
    return CELL.sub(lambda m: m.group(1) + cell(m.group(2)) + m.group(3), html)


def main(site):
    changed = 0
    for dirpath, _, files in os.walk(site):
        for name in files:
            if not name.endswith(".html"):
                continue
            path = os.path.join(dirpath, name)
            with open(path, encoding="utf-8") as f:
                html = f.read()
            out = fix(html)
            if out != html:
                with open(path, "w", encoding="utf-8") as f:
                    f.write(out)
                changed += 1
    print(f"unescaped table pipes and broke table code in {changed} pages")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "_site")
