---
name: evidence-check
description: "Find the original source for a claim, stat, quote or angle before it goes into writing. Use on \"where does this stat come from\", \"is this true\", \"source it\", \"back this up\", \"who said that first\", \"fact-check this\", \"verify these numbers\", \"check citations\", \"find me a defensible angle on X\". NOT for drafting or tone, general scraping, or comparing options."
---

# Evidence check

One job: stop invented, weak or secondhand evidence from reaching the writing.
It produces one evidence note. It does not write copy and it does not connect to anything.

## Hard limits

- Write the note only to a folder the user names. If none is named, show it in chat and ask where to save it.
- No scraping stack, no retrieval database, no stores, no new agents, no hooks. Use web search and page fetch only.
- If `source-tracer` is available, use it for the tracing step. Otherwise search directly.
- Stop after 25 sources inspected or about 80 tool calls and say what is left. Ask before going past that.

## Steps

1. **Restate the ask in one line.** The claim or question, and what the writing needs it for. If the ask is vague, pick the most likely reading and say it. Do not stall.
2. **Sort each claim by who can vouch for it.** Match the source to the kind of claim.
   - *Client or user material* (call transcripts, emails, comments, briefs, approved documents, anything the user supplied): that material is the authority. Find the line, quote it, note who said it and when. No outside source is needed.
   - *Outside-world fact* (a stat, study, market claim, third-party quote): trace it to the first source. Prefer the original study, filing, dataset or the person who said it. Many articles repeating one report count as one source.
   - *Judgment or opinion* (a view, a read of the market): no source needed. Label it as a view and attribute it.
3. **Read what you cite.** Record how much you actually read:
   - `supplied` : client or user material you were given and read
   - `full` : read the whole page or paper
   - `partial` : read part of it
   - `abstract` : abstract or summary only
   - `snippet` : search result text only
   - `blocked` : could not open it
4. **Label the claim.**
   - **Client-sourced** : stated in client or user material that you read. True as attributed ("per Ron, 10/3 call"). Fully usable. It is not checked against the outside world and does not need to be.
   - **Verified** : for an outside-world fact, the original source was read (`full` or `partial`) and says this.
   - **Reported** : only a secondary source, abstract or snippet supports it. Say "reported by", never "confirmed".
   - **Unverified** : no source found, or sources conflict.
   - **Rejected** : fabricated, misattributed, outdated or too weak to use. Say why.
5. **Show the math.** For any calculation, list the inputs with their sources and the formula. Do not round in a way that changes the claim.
6. **Judge any angle.** If the ask was for an insight or angle, give a recommendation: accept, narrow, park or reject, with the evidence for and against. The user decides. Rejecting is a normal, good outcome.

## Output: one evidence note

```
# Evidence note: <topic>
Asked: <one line>   Date: <today>   Sources inspected: <n>

## Claims
| # | Claim | Label | Source (link) | Exact words (short) | Read | Notes |

## Calculations
<inputs, sources, formula, result, or "none">

## Angle (only if asked)
Recommendation: accept | narrow | park | reject
For: ...   Against: ...   Gaps: ...

## Open items, rejected or unverified
<what is still open or was dropped, and why>
```

## Never a blocker

Flag unverified claims inline ("Unverified: no source found") and keep moving. Never stall or hold a draft for a source; the note ships with open items listed. Only run a deep trace (more than a quick pass per claim) when the user asks for one.

## Keep it proportionate

- Spend effort where a wrong claim would hurt: numbers, named people, superlatives, and anything a buyer could check. Do not chase an official source for a plain statement a client made about their own business.
- Never hold the work waiting for a source. If a claim is usable as attributed, say so and move on. If it is not, list it under open items and finish the note anyway.
- A note with some open items delivered now beats a perfect note delivered late.

## Rules for honesty

- Never present a quote or number you did not see on a page. If a link did not open, say so.
- Keep quotes short. Paraphrase the rest.
- Say "I could not find this" before guessing.
- Do not tidy a conflict away. Show both sides.
