# Labeling rubric

This is the single source of truth for what gets into the library. Whoever labels
(Claude in a session today, an API call or scheduled job later) follows it.

## The bar: strict

`learn = 1` only if a motivated student would come away with **specific knowledge
or a skill**. A trusted channel does not get a pass: each video is judged alone.

**Yes:** tutorials, lectures and courses, technical conference talks, explainers
and deep dives, paper walkthroughs, build-along / from-scratch sessions, technical
interviews or podcasts where the substance is the technology itself, documentaries
that teach how something works.

**No:** news, "the week in tech", drama, reactions, hot takes and rants,
memes and comedy, vlogs, channel updates, trailers and announcements, product
launches and ads, career gossip, motivation, "day in the life", giveaways,
music and art with no teaching. Also no: a video whose description says it
contains mistakes and points to a corrected upload (keep only the corrected one).
When unsure, say no.

## Fields

| field | values |
|---|---|
| `learn` | `1` or `0` |
| `topic` | one of the topics below (`-` when `learn = 0`) |
| `level` | `beginner`, `intermediate`, `advanced` (`-` when `learn = 0`) |
| `quality` | 1–5: depth, clarity, how lasting the knowledge is (`0` when `learn = 0`) |
| `summary` | ≤ 20 words: what you will learn (empty when `learn = 0`) |
| `reason` | ≤ 8 words, mostly for rejections ("news roundup", "comedy sketch") |

## Topics

`programming` (languages, idioms, tooling) · `algorithms` (DS&A, interview problems) ·
`systems` (OS, compilers, low-level, performance) · `distributed-systems` ·
`databases` · `system-design` (architecture, scaling, reliability, HA/DR) ·
`web` (frontend, backend, networking/protocols) · `ai-ml` · `math` ·
`security` · `hardware` (electronics, CPUs, retro computing) ·
`science` (physics, biology, etc.) · `engineering-craft` (careers-as-skill,
writing, design, project stories with real lessons) · `history-of-computing`

## Output format

One JSON array per batch, one row per video, in input order:

```json
[["<video id>", 1, "ai-ml", "advanced", 5, "Builds a GPT from scratch in PyTorch, step by step", ""],
 ["<video id>", 0, "-", "-", 0, "", "news roundup"]]
```
