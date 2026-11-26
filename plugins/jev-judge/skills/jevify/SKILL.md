---
name: jevify
description: Review a bounded set of summaries with the Jev Judge MCP tool.
disable-model-invocation: true
---

# Jevify

1. Establish the question, rubric, and probability threshold before choosing what to send. Use Noul for one yes/no check or Choice for named outcomes.
2. Identify the smallest relevant input. Prefer summaries and stable item IDs to raw diffs, logs, or transcripts. Send only the content the user has authorized for the configured external Jev endpoint. If that scope is unclear, ask before calling the tool.
3. Call `judge` on the `jev-judge_system-one` MCP server. Each request contains one state and one or more questions about that state. Follow Antigravity's permission prompts.
4. Report the flagged item IDs, the decision or probability, and what still needs review against source evidence. If Jev is unavailable, report that no judgment was obtained.
