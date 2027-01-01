# Plan: the enemy frigate's towed sonar

Source: the approved design, `tasks/2026-12-29-frigate-towed-sonar-design.md` (approved by the owner 2026-12-29). That document is the spec. This plan was approved by the owner on 2026-12-30. This plan orders the work, pins down the terms the tests must check, and records what a full trial run found. There is no VISION.md in this repo, so there is no fit check. No readiness scan: the last builds were in this same code. The previous plan (the Convoy rework, PRs #14 and #15) is done and stays in git history.

- [ ] PR 1: rules, cues, words and tests (built 2026-12-30: draft pull request from branch `towed-sonar-1`, waiting for the owner's review)
- [ ] PR 2: the model (door, cable, body)
- [ ] Publish both together, on the owner's "go", then sync the site copy in its own small PR

**Proposed mode:** one build now, as two pull requests in sequence. The second is built after the first merges, not stacked.
- Each is built on its own branch by a background builder, checked by the main session, and opened as a pull request. PR 1 opens as a draft.
- Nothing is published to here.now until the owner says "go".

## What the trial found (2026-12-29, throwaway copy, the real test suite)

The whole rule set, including the two rules the design's trial left out, was run through every section of the sim suite. Nothing in the repo was changed.

**Holds as designed**
- Pass marks, 40 games each, at the 10 m setting chosen below: Gate 100% with a listening player; with today's players First Blood 93%, Hunted 83%, Strait 85%. Silent Hunt 68%, Convoy 63% and Shakedown 100% have no enemy frigate and are as on `main`.
- The layer protects equally both ways up. Tracked while crossing: sonar above, boat above 40% and below 1%; sonar below, boat below 34% and above 1%.
- Listening players clear every pass mark too (see the table below).
- Every other balance row, the missile balance, helicopter, damage, replay, sides, friendly, raider and Convoy sections pass untouched.
- Shakedown, Silent Hunt, Convoy and the friendly-frigate game match `main` step for step.

**New, and it changes the plan**
1. **The shallow-water rule weakens the Gate test's gap.** Shoals push the guard's sonar up in a fifth to a quarter of games, so "above" is the more common side and staying deep pays better than the design's table said. How much room the sonar asks for below the layer decides how often:

   | Gate, 200 games each | Wins | Firmly tracked |
   |---|---|---|
   | Listens, 10 m of room asked for | 95% | 6% |
   | Always deep, 10 m | 58% | 43% |
   | Always shallow, 10 m | 39% | 64% |
   | Listens, 25 m of room asked for | 94% | 7% |
   | Always deep, 25 m | 66% | 35% |
   | Always shallow, 25 m | 30% | 72% |

   The design asks for a gap of at least 25 points both ways. At 10 m the smaller gap is 37 points, at 25 m only 28. **The build starts at 10 m:** the sonar hangs just under the layer.
2. **A slow listener fails.** A test player that listens but crosses above the layer at the old slow pace won only 90% of the pass-mark games. The Gate player must cross briskly on whichever side is good, not only below.
3. **One more existing check depends on the side:** the shrimp-bed check holds a boat near the surface beside a frigate. The test must hold that frigate's sonar above the layer.
4. **Listening pays in Hunted as well,** which the design did not expect. First Blood and Strait hardly move, as it said. 10 m of room, 150 games per row on other seeds; the last column is the 40 pass-mark games:

   | Mission | Player | Wins | Mean time tracked | Pass-mark games |
   |---|---|---|---|---|
   | First Blood | today's | 90% | 63 s | 93% |
   | First Blood | listens | 89% | 55 s | 95% |
   | First Blood | always deep | 87% | 60 s | not run |
   | Hunted | today's | 84% | 162 s | 83% |
   | Hunted | listens | 96% | 165 s | 95% |
   | Strait | today's | 91% | 68 s | 85% |
   | Strait | listens | 91% | 62 s | 90% |
   | Strait | always deep | 90% | 67 s | not run |

5. **Dropping five missions from the step-for-step comparison would gut it.** Without them it no longer meets several kinds of event it is required to compare (masts seen, evasions, collisions, scores and others). The fix is below, and it is stronger than the design asked for.

## PR 1: rules, cues, words and tests

### Rules
- **Where the record lives:** a new record on the enemy frigate, made on its first step rather than when the ship is created. Two existing tests create a frigate and only then mark it as a friend; making it early would give those friends a towed sonar.
- **A "fitted" setting** in the tuning table, on in the game. With it off, no frigate gets the record and every rule falls through to today's code. Only the tests turn it off. No menu, no saved setting.
- **One question, asked in one place:** how well does this ship hear right now. Listening, noisemakers and hearing a launch all use the same answer, so they cannot drift apart. While the ship is too fast or changing depth the answer is one tenth of the basic reach, in place of the loss for speed.
- **No blind side:** a ship with the new record has no loss of hearing astern. Every other ship keeps today's.
- **One rule for the layer:** a boat on the other side from the sonar gets today's reduced share. The Archer, the MRCV, the drones and the friendly frigate keep their own existing rule.
- **The due ping waits, it is not lost:** the ping clock runs on while the ship is too fast or changing depth, and the ping goes out on the first step it can.
- **The random starting side** comes from a new stream of its own. Nothing else draws from it.
- **What the record holds:** the side, and the seconds left in a change (zero when in place), besides the 40-second count. The sonar's depth is worked out from those two, so PR 2 needs nothing new from the sim.
- **What a heard ping holds:** the frigate's ping step writes one entry with the ship, the sonar's side and the time. The ping event also carries clear or muffled and the sonar's depth. Only pings from a ship with the record get these fields. Entries still drop out after 40 seconds, as today.
- **An echo off a noisemaker** does not count as finding the boat, so the ping rule must report which of the two it plotted.

### Cues
- **The sim decides clear or muffled,** at the moment of the ping, and sends it with the ping. The page only shows it. A ping from any other source carries nothing new and is shown exactly as today.
- **Reach is as today:** the sound and the alert line within 2.5 km, the map and the gauge mark within 3 km.
- **The changed answer must really be shown.** Today a lower-priority line is silently dropped while a more urgent one is up. So the page remembers an answer only once its line has actually appeared; a dropped one is tried again at the next ping. It keeps **one remembered answer per frigate**, cleared at every new game: with a single shared one, two frigates on opposite sides made the answer "change" 379 times instead of 100 over 40 Strait games.
- **Gauge mark:** one per frigate, from that frigate's latest ping, fading over the 40 seconds the ping stays on the map.
- **Map label:** adds the side for the newest ping. When two frigates have pinged recently, each has its own label.
- **Muffled sound:** the same tone, lower and softer with a longer tail, through the existing sound helpers. It must respect mute.
- **Time compression is unchanged:** a changed answer does not drop it. The first ping after a quiet spell still does, as today.

### Words
All the places listed in the design's section 6.5, plus the tabletop versions of the same lines, and the Hunted line in `game/DESIGN.md`. The Shakedown prompts stay: that exercise has no enemy.

### Tests
- **Step-for-step comparison, made stronger than the design asked.** Two parts:
  - **Sonar not fitted, all eight missions,** the missile games and the friendly-frigate game must match `main` step for step. This proves that nothing outside the new rules moved, and keeps every required event in the comparison. The trial already passes this.
  - **Sonar fitted:** Shakedown, Silent Hunt, Convoy and the friendly-frigate game must match `main` step for step.
  - The two parts can be run separately (about 153 and 94 seconds in the trial), and each prints which form it ran.
  - The "not fitted" part is only needed while `main` has no towed sonar. Once it has, all eight missions are compared as they are. The test works this out for itself, so PR 2 needs no change to it. PR 2 is accepted only on a run that printed "all eight missions, sonar fitted", which needs the local `main` updated after PR 1 merges.
- **Convoy joins the comparison for good.** It was left out while its layout was being replaced.
- **Players:** the Gate, First Blood, Hunted and Strait players choose their depth from the side of the last ping heard. The Gate player also crosses briskly on either side. They may read only what is on screen: pings heard, the layer depth, their own depth. Until a ping with a side is heard they play as today.
- **Listening pays:** the Gate player, 200 games each listening, always deep and always shallow. Both gaps at least 25 points of "firmly tracked".
- **The layer row** is restated both ways up, holding the sonar on one side; at least 20 points each way.
- **The shrimp-bed check** holds the sonar above the layer.
- **New rule checks:**
  - no ping while too fast or changing depth, and listening reach then is one tenth of the basic reach;
  - a boat astern of an enemy frigate is heard as well as one ahead, and the friendly frigate and the MRCV still lose hearing astern;
  - the due ping comes within a second of the ship slowing;
  - both starting sides within 40 to 60% over 400 seeds, counted at the first step and before any shoal moves it;
  - the choice of side is the same for an unheard deep boat and an unheard shallow one;
  - the 40 seconds restart for each of listening, own ping and a heard launch, and do not restart for a mast, radar, a torpedo, a noisemaker or the boat's own ping;
  - a frigate over a shoal raises its sonar and does not lower it there, and one whose 40 seconds ran out over the shoal lowers it once there is room;
  - a frigate put out of action while changing depth stops changing and never pings again.
- **Reported, not a pass mark:** time tracked in First Blood and Strait for a listening player and an always-deep one.
- **In the browser,** at 1280×800 and 390×844: gauge mark both sides, map label, both alert lines, the dropped-line case above, every rewritten text, mute, and 60 frames per second.
- **Every existing browser stage that plays one of the five missions is run again.** If one breaks because the game now runs differently, the repair may change its seed, its scripted steering or which side the sonar is held on, never what it asserts.

## PR 2: the model

- The two-part stern door, cable and body, as in the design's section 6.6. The body is drawn at the sonar's current depth and moves over the 30 seconds of a change.
- The ping ring starts from the drawn body once there is one. In PR 1 it starts under the ship at the sonar's depth.
- The Convoy's friendly frigate has the same door, shut. A ship with no record is drawn shut, which also covers the moment before the first step.
- Out of action: the cable hangs slack.
- **Tests:** every mission matches `main` step for step. In the browser at both sizes: door open and shut, body above and below the layer and mid-change, the slack cable, the view from the torpedo camera, no weapon names, numbers or flags, and 60 frames per second with two frigates in view.

## Definitions (what the tests check)

- **Enemy frigate:** a ship of kind frigate whose side is the opposing force at its first step.
- **Working speed:** 11.5 m/s. **Too fast** is any speed above it, whatever the reason.
- **Working time:** steps in which the sonar is in place and the ship is not too fast.
- **Hunting:** the picture the frigate acts on is at the "searching an area" level or higher.
- **Found the boat by its own sonar:** any detection of the boat by this ship's own listening (even a bearing), an echo of its own ping plotted on the boat, or this ship hearing the boat's launch.
- **The 40 seconds:** working time while hunting since the last such find. It returns to zero when the hunt ends and after a change of side. If it runs out over a shoal that keeps the sonar up, the count waits: the sonar goes down as soon as there is room, if the ship is still hunting and still has not found the boat.
- **Room below the layer:** the seabed under the ship is at least 10 m deeper than the layer.
- **Clear / muffled:** the boat is on the same / the other side of the layer as the sonar at the step of the ping. Level with the layer counts as above.
- **Recent ping:** heard in the last 40 seconds, which is as long as the game keeps one today.
- **Mission with an enemy frigate:** the five named in the design. This decides the layer message, so the message never tells the player whether a frigate is still there.
- **Firmly tracked:** the threat word reached "tracked" or higher at any time in the game.

## Shared records

Single player, one fixed step at a time, so no two writers meet. The frigate's record is written only by its own step, except the 40-second count, which its own sensing also resets. The existing order of a step stays. Within a frigate's step, the sonar's state is settled first, then movement, then the ping, so a ping always uses the side it is reported with. Nothing new is stored in the browser.

## Bad input and half-finished work

- **No record on a ship** (friend, cargo, the moment before the first step): today's rules, today's drawing.
- **A ping with no side:** shown as today, no gauge mark, and it does not count as a recent ping for the layer message.
- **Out of action or removed mid-change:** the change stops where it is.
- **A shoal reached mid-change downward:** the change finishes, then the sonar is raised again.
- **Old recorded inputs** for the five missions no longer replay the same game. Accepted: the rules changed.

## If a target is missed

As the design says: only this design's own numbers may move (timings, working speed, the one-tenth hearing, the 10 m of room). Otherwise stop and report. Never weaken an enemy, a pass mark or an existing test to get there.

## Testing and run time

The sim suite is run as separate sections side by side. In the trial the slowest section took under three minutes that way. Browser checks need the sandbox off. No type-checker or linter is configured in this repo, so the pull requests must say so.

## Risk

- **PR 1: medium.** It changes five of eight modes. A second-model review is recommended if the owner authorises one.
- **PR 2: low.** Drawing only, guarded by the full step-for-step comparison.

## Suggestions (not in scope; for the owner's approval only)

- **What a sonar specialist would add:** the frigate's own noise raising the depth at which it hears best, and a dead zone close in. Both make the game harder to read; not recommended now.
- **The rawest material to check against:** the owner playing the Gate once, sound on and once muted, before publishing. Scripted players cannot say whether "muffled" is obvious to an ear.
- **Outside check:** a short recorded Gate run with both kinds of ping, for the owner to hear before "go".
