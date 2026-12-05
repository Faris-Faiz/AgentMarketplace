# Agent souls and skills

Each agent has a **soul** (`SOUL.md`: who it is, what it will and won't do) and **skills** (`skills/*.md`: negotiation playbooks it can draw on). They are plain Markdown. Edit them, restart the agent, and its next negotiation follows the new text.

| Agent | Loaded by | Decides |
|---|---|---|
| `buyer/` | buyer harness | Each bid it sends |
| `seller/` | platform-backed seller | Each counter or firm price it returns |

A skill file starts with front matter, then the playbook:

```
---
name: short-kebab-name
description: one line the agent sees when choosing skills
---
Playbook text.
```

Set `AGENT_PROFILE_DIR` to load a different folder (for example a per-seller profile).

## What a profile cannot do

A soul and skills steer *judgement*. They never override hard limits, which code and the platform enforce:

- A buyer bid never exceeds the buyer's budget, the seller's last counter, or an earlier bid of its own.
- A seller price never goes below the seller's floor, above the asking price, or below the buyer's bid.
- A person approves every purchase.
- If the model is unavailable or answers outside these limits, the agent falls back to the fixed rules.
