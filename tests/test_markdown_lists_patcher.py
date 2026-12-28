import re
import runpy
import subprocess
import unittest
from pathlib import Path

SRC = Path(__file__).resolve().parents[1] / "src"
patch = runpy.run_path(str(SRC / "patch-markdown-lists.py"))["reconcile_list_items"]

# Mirror the two paths in ChatMarkdown. Static nodes use a single HTML payload,
# while ancestors of interactive elements already have keyed React children.
RENDER = """
function render(e,t,n,r){
  if(e.type==="text")return e.value;
  let i=n.staticElement(e),a={...props(i,n.components),key:t};return r.ancestors.has(e)?(0,X.createElement)(i.tagName,a,...i.children.map((e,t)=>render(e,t,n,r))):
    X.createElement(i.tagName,{...a,dangerouslySetInnerHTML:{__html:i.html}})
}
"""


class MarkdownListPatcherTest(unittest.TestCase):
    def test_append_keeps_keys_and_static_payloads_on_individual_items(self):
        subprocess.run(["node", "-e", patch(RENDER) + """
          const assert = require("node:assert/strict");
          const X = {createElement: (tag,props,...children)=>({tag,props,children})};
          const props = e => e.properties;
          const options = {staticElement: e=>e};
          const state = {ancestors:new Set()};
          const item = html => ({tagName:"li",children:[],html});
          const space = {type:"text",value:"\\n"};
          const first = item("first <code>value</code>");
          for (const tagName of ["ol","ul"]) {
            const list = {tagName,properties:{className:"tasks"},children:[first]};
            const before = render(list,0,options,state);
            const next = render({...list,children:[first,space,item("next")]},0,options,state);
            assert.equal(next.props.dangerouslySetInnerHTML,undefined);
            assert.equal(next.props.className,"tasks");
            assert.deepEqual(next.children[0],before.children[0]);
            assert.equal(next.children[0].props.key,0);
            assert.equal(next.children[0].props.dangerouslySetInnerHTML.__html, first.html);
            assert.equal(next.children[1],"\\n");
            assert.equal(next.children[2].props.key,2);
            assert.equal(next.children[2].props.dangerouslySetInnerHTML.__html,"next");
            const edited = render({...list,children:[first,space,item("edited")]},0,options,state);
            assert.deepEqual(edited.children[0],next.children[0]);
            assert.equal(edited.children[2].props.dangerouslySetInnerHTML.__html,"edited");
            state.ancestors.add(first);
            const interactive = render(list,0,options,state);
            assert.equal(interactive.children[0].props.dangerouslySetInnerHTML,undefined);
            state.ancestors.delete(first);
          }
          const block = {tagName:"p",html:"hello",children:[first]};
          assert.equal(render(block,0,options,state).props.dangerouslySetInnerHTML.__html,"hello");
          state.ancestors.add(block);
          assert.equal(render(block,0,options,state).children[0].tag,"li");
        """], check=True)

    def test_rejects_missing_or_ambiguous_renderer(self):
        for source in ("", RENDER * 2, patch(RENDER)):
            with self.assertRaisesRegex(ValueError, "ChatMarkdown"):
                patch(source)

    def test_only_the_trailing_streaming_list_requests_a_transform_layer(self):
        css = (SRC / "reply-chips.css").read_text(encoding="utf-8")
        rules = re.findall(r"([^{}]+)\{([^{}]+)\}", re.sub(r"/\*.*?\*/", "", css, flags=re.S))
        selectors = [
            selector.strip() for selector, body in rules
            if re.search(r"will-change\s*:\s*transform\b", body) and "chat-markdown" in selector
        ]
        self.assertEqual(selectors, [
            ".messages-timeline-scroll .chat-markdown[data-streaming] > :is(ul, ol):last-child"
        ])
