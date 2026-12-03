# LearnTube (working name)

A learning-only video library. Instead of filtering YouTube's feed live, it builds its
own library of approved videos ahead of time (the HackerTube approach), so YouTube's
recommendations never reach you.

Requires Node 24+. No npm installs, no API keys.

## Pipeline (M0)

| step | command | what it does |
|---|---|---|
| 1 | `npm run channels` | Resolves `pipeline/seeds/channels.json` handles to channel ids |
| 2 | `npm run collect:rss` | Latest long-form uploads per trusted channel (YouTube's long-form-only `UULF` feed, so **no Shorts**) |
| 3 | `npm run collect:hn` | YouTube videos Hacker News upvoted (`HN_MIN_POINTS`, default 300); dead videos dropped |
| 4 | `npm run label:export` | Unlabeled videos to `data/label-queue/batch-NN.txt` |
| 5 | (labeler) | Claude writes `data/labels/batch-NN.json` following `pipeline/LABELING.md` |
| 6 | `npm run label:import` | Validates labels and loads them into SQLite |
| 7 | `npm run report` | `data/review.md`: what got in, what got rejected and why |

Data lives in two SQLite files (Node's built-in `node:sqlite`), opened as one connection:

- `data/library.db`: the shared video library (videos, labels, channels). Committed to git.
- `data/personal.db`: **your** goals, feedback, progress, saved videos and notes. Git-ignored,
  never leaves your machine. Created automatically; older versions are migrated on first start.

## Web app (M1)

`npm start`, then open http://localhost:4321.

- **Home**: the best few videos per topic, one row each. A finite page, no feed.
- **Topic pages**: filter by level, 24 per page with numbered pages (no infinite scroll).
- **Search**: SQLite full-text search over titles, summaries and channels, library only.
- **Watch**: YouTube's official embedded player (privacy-enhanced). When a video ends, our
  own end screen covers YouTube's and offers only same-topic videos from the library.
  No comments, no view counts, no autoplay into the next video.
- Thumbnails are a frame from mid-video, not the uploader's designed thumbnail.
- Videos not in the library (or rejected by labeling) return "Not in the library".

The app is `app/server.ts` (routes), `app/library.ts` (queries), `app/views.ts` (HTML) and
`app/static/`. No dependencies.

## Personalization (M2)

Personalization only **reorders** the library; it never adds unchecked videos. Everything is
stored in `data/library.db` on this machine (tables `goals`, `feedback`, `progress`, `saved`),
and the server only listens on 127.0.0.1 and refuses writes from other websites.

- **Goals** (`/goals`): a topic, optional level, optional focus keywords. They drive the
  **For you** row on the home page and put goal topics first.
- **This helped / Not for me**: "helped" boosts similar topics and channels; "not for me" hides
  the video everywhere (undo on `/history`) and softly down-ranks that channel.
- **Continue learning**: resume where you stopped (saved every 10s, on pause and on leaving
  the page), plus the next part of any series you finished a part of.
- **Series**: detected from titles ("Part 3", "7.2:", "#8", "Chapter 5") within a channel. The
  watch page lists the series, and the end screen offers the next part first.
- **Saved for later** (`/saved`) and **History** (`/history`, with "Clear history").
- Ranking never uses watch time or clicks: only your goals, your "helped" / "not for me", the
  quality label, and Hacker News points. Max 2 picks per channel in For you.

## Keeping the library fresh, and the learning log (M3)

- **Daily refresh**: while the app is open it checks once a day (hourly timer) for new
  long-form uploads from trusted channels and new Hacker News favourites. Or click
  **Check now** on `/library`, or run `npm run refresh`. Set `NO_AUTO_REFRESH=1` to turn it off.
- **Review queue**: new videos are stored unlabeled and stay invisible until checked.
  `/library` lists them. To check them:
  1. `npm run label:export` writes `data/label-queue/batch-<time>-NN.txt`
  2. Ask Claude in this project to "label the new videos": it writes
     `data/labels/batch-<time>-NN.json` following `pipeline/LABELING.md`
  3. `npm run label:import`. The running app picks up new labels without a restart.
- **Add a video / add a channel** on `/library`: paste a link or `@handle`. Shorts are refused
  (Shorts URLs, and vertical videos detected via oEmbed). Everything else joins the queue and
  needs to pass the same check; "Your additions" shows what passed and why things didn't.
- **New in the library**: home shelf with videos accepted in the last 7 days.
- **Learning log**: under every video, "What did you learn?" saves a note (also offered on
  the end screen). `/log` shows all notes by day. A note counts like "This helped" for For you.

`LEARNTUBE_DB=path/to/copy.db` points the app and scripts at another database (for testing).

## Labeling

`pipeline/LABELING.md` defines the strict bar. Today, Claude subagents in a Claude Code
session do the labeling; with an Anthropic API key later, step 5 becomes a script.
