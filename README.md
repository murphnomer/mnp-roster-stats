# Pinball Mods

Client-side add-ons for pinball league and tournament sites, published at
https://murphnomer.github.io/mnp-roster-stats/ with an install page per mod.

## MNP Roster Stats

Adds **Points** and **POPS** columns to the team roster page of a
[Monday Night Pinball](https://www.mondaynightpinball.com/) match
(e.g. `/matches/mnp-24-5-JMF-DTP/home`).

- **Points**: points the player earned in their completed games this match.
- **POPS**: those points divided by the points available to them, as a decimal to three
  significant digits (e.g. 0.750). Each game is worth 2.5 points per player in rounds 1 and 4
  (doubles) and 3 in rounds 2 and 3 (singles).

The data comes from the match's round pages (`?round=1` to `4`), which the script loads in the background.
A round that hasn't been played yet returns the latest round instead, so the script reads each page's
own "Round: N" heading and counts each round once.

## Match Play MSNTI

Adds an **MSNTI** (Minimum Score Needed To Improve) column between Player and Result on
[Match Play Events](https://app.matchplay.events/) series standings (any `/series/<id>` page): the lowest
score in the tournament being played that would raise each player's Result.

- The data comes from the public API the page itself uses (`/api/series/<id>?includeDetails=true`).
- Result counts results according to the series' "Dropped results" setting (`removedResults`: `-N` =
  best N kept, `0` = all used, `+N` = worst N dropped, with missed tournaments counted as 0). MSNTI is
  the lowest score that would still be counted, plus 1; it's 1 when the player has fewer counted results
  than that, since any score then adds to Result.
- After MSNTI, in parentheses, is the worst finish that still earns it: `57 (T14th)`, `76 (6th)`, `1 (any)`,
  or `(–)` when even 1st wouldn't. Match Play computes series points on its server, so the table is worked
  out from results: for `bg_95_pct_mod_de` ("95% modified decay") points depend only on place, dropping
  by 5, 5, 5, 4, 4, 4, 3, 3, 3, 2, 2, 2, then 1 per place (100/95/90/85/81/77/73/70/67/64/62/60/58/57...),
  and tied players share the average of their places' points, rounded half up. That reproduces all 47
  tournaments of series 5315. `bg_90_percent_de` ("90% decay") is 100 × 0.9^(place − 1), rounded, which
  reproduces all 11 tournaments of series 5410. Tables for `bg_50_percent_de`, `bg_linear[_N]`,
  `bg_top_N`, `bg_papa[_N]` and `bg_eurovision` follow the pattern in their names and are unverified;
  custom scoring uses the series' own points list; other scorings (CAX, Hella Heart, Past Times, INDISC,
  PAPA Circuit, PAPA w/ Quick Decay) show no place. As a safeguard, a table is only used if it reproduces
  the series' own completed tournaments. Only two-way ties are considered. "any" means even last place
  would do, in the tournament in progress or, otherwise, in the series' largest field so far.
- If the rightmost tournament column isn't `completed` (per `/api/tournaments/<id>`), its live scores are
  left out, because that's the tournament being played. While it's in progress, players with a score in
  that column (as the table shows it; "–" means they aren't playing) get their name, MSNTI and Result in
  bold, and their MSNTI turns green or red depending on whether that live score already reaches it.
- The site is a single-page app that redraws its own table, so the script watches the page and re-adds
  the column whenever a standings table is showing.

## Install

The site's hub page links to each mod's install page. Each page shows only the steps for the visitor's
device: the Userscripts app or an iOS Shortcut for Safari on iPhone, a bookmarklet for Chrome on phones,
Violentmonkey/Tampermonkey on Firefox for Android and on computers, and a Chrome/Firefox extension zip.

## Development

Each mod lives in `mods/<id>/`:

- `content.js`: the mod's code, the only copy. Edit it and bump `version` in `manifest.json`.
- `manifest.json`: the browser extension manifest; its name, version, description and `matches` also
  feed the userscript header.
- `mod.json`: wording for the install page, the loader's messages, and `shortcutUrl` (the shared iOS
  Shortcut's iCloud link; until it's set, the page shows how to build the Shortcut instead).
- `page.html`: the install page's "What it adds" section.

Then run:

```
node build.mjs
```

That writes the site to `dist/site/`: the hub (`hub-page.html`), each mod's install page
(`install-page.html`), and at the site root `<id>.user.js`, `<id>.zip`, `<id>.payload.js`,
`<id>.bookmarklet.txt` and `<id>.shortcut.js`. Files stay at the root so URLs that existing installs use
keep working. Pushing to `main` builds and deploys it to GitHub Pages (`.github/workflows/pages.yml`).

The bookmarklet and the iOS Shortcut are small loaders that fetch `<id>.payload.js` from the site each
time, so they pick up new versions without being re-copied. Userscript installs pick up a new version on
their next update check.
