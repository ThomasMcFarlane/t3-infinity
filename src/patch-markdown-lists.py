"""Keep existing list items mounted when a Markdown list grows (mo-uiy4ok)."""

import re


# ChatMarkdown normally serialises static subtrees into a single innerHTML
# string. Its existing keyed child path preserves interactive descendants. Use
# that path for list containers too, retaining the static fast path per item.
# Both supported nightlies use the same local bindings but rename the renderer.
LIST_CHILDREN = re.compile(
    r"(?P<prefix>let i=n\.staticElement\(e\),a=\{\.\.\.[\w$]+\(i,n\.components\),key:t\};return )"
    r"r\.ancestors\.has\(e\)"
    r"(?=\?\(0,[\w$]+\.createElement\)\(i\.tagName,a,\.\.\.i\.children\.map\()"
)


def reconcile_list_items(code: str) -> str:
    updated, count = LIST_CHILDREN.subn(
        r"\g<prefix>r.ancestors.has(e)||i.tagName===`ul`||i.tagName===`ol`", code
    )
    if count != 1:
        raise ValueError(f"Expected one ChatMarkdown child renderer, found {count}")
    return updated


def patch_markdown_lists(patch_bundle, _add_module):
    patch_bundle("ChatMarkdown", [reconcile_list_items])
