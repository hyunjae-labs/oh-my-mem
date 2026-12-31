"""Print what happened in a Claude Code conversation, one JSON line each: python3 extract.py <transcript.jsonl>"""
import json
import sys

for line in open(sys.argv[1], encoding="utf-8"):
    entry = json.loads(line)
    at = entry.get("timestamp", "")[11:23]
    given = entry.get("attachment") or {}
    if given.get("type") == "hook_additional_context":  # other kinds hold account details
        print(json.dumps({"at": at, "kind": "given", "text": "\n".join(given["content"])}, ensure_ascii=False))
    if not at or given:
        continue
    content = (entry.get("message") or {}).get("content")
    for block in [{"type": "text", "text": content}] if isinstance(content, str) else content or []:
        kind = block.get("type")
        if kind == "text":
            print(json.dumps({"at": at, "kind": entry["type"], "text": block["text"]}, ensure_ascii=False))
        elif kind == "tool_use":
            print(json.dumps({"at": at, "kind": "call", "text": block["name"], "input": block["input"]}, ensure_ascii=False))
        elif kind == "tool_result":
            text = block.get("content")
            text = text if isinstance(text, str) else json.dumps(text, ensure_ascii=False)
            print(json.dumps({"at": at, "kind": "failed" if block.get("is_error") else "result", "text": text[:600]}, ensure_ascii=False))
