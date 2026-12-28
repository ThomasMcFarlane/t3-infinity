from pathlib import Path
import runpy
import unittest


patch = runpy.run_path(str(Path(__file__).resolve().parents[1] / "src/patch-system-event-rows.py"))[
    "preserve_message_envelopes"
]


class MessageEnvelopeTests(unittest.TestCase):
    def test_preserves_optional_metadata_and_envelope_using_upstream_json_schema(self):
        tool = "type:I(`dynamic_tool`),toolName:U(q),input:P3,output:F(P3)"
        message = "type:I(`user_message`),messageId:A,text:B"
        self.assertEqual(
            patch(tool + "},{" + message),
            tool + "},{type:I(`user_message`),envelope:F(P3),metadata:F(P3),messageId:A,text:B",
        )
        for invalid in [message, tool, tool + message + message]:
            with self.assertRaises(ValueError):
                patch(invalid)
