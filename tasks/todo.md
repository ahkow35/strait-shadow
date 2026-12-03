# Plan: Convoy rework (the narrows, the raider and the drone raid)

Source: the approved design, `tasks/2026-12-03-convoy-narrows-design.md`. That document is the spec. This plan only orders the work and pins down the terms the tests must check. There is no VISION.md in this repo, so there is no fit check. The previous plan (stage 2, the Convoy, PRs #7 to #9) is done and stays in git history.

claimed-by: convoy rework 2026-12-03

**Proposed mode:** one build now, as two pull requests in sequence, the second built after the first merges (not stacked), as in stage 2.
- Each is built by a background builder on its own branch, checked by the main session, and opened as a draft PR.
- Nothing is published to here.now until the owner says "go".
- Free Patrol and the five other named missions do not change. The byte-for-byte `unchanged` test guards them in both PRs.
- **This overrides the design's section 12** (one PR at medium risk): the plan critique showed the new pieces are big enough to want their own PR and tests first.

**Approach (main session's call, after the plan critique):** the raider's missiles do **not** share the boat's missile list. They live in a new list of things in the air, with the attack drones, created only by the new mission and by test setups, the way the MRCV's drones already have their own list. The escorts' defence against that list is its own function. It reuses the existing defence numbers (reaction time, defence-missile count and timing, gun chances) but none of the existing missile or defence functions changes.
- **Why:** the boat's missile list is boat-only in many places on the page (the camera, the Update button, the map, the messages) and in the simulation (steering, the end of silent running, hit credit, statistics). Sharing it would mean restructuring all of those under six shipped missions.
- **Cost:** the shot, tracer and shoot-down effects look missiles up in the boat's list, so the new list draws its own, reusing the same drawing helpers.
- **Unchanged on purpose:** in today's Convoy the friendly frigate also shoots at the boat's own missiles (accepted in PR #9). That stays as it is.

## PR 1: the raider, the air raid and the cheap defence layers (new pieces, tested in test setups)

No existing mission uses anything in this PR.
- **The raider:** a new ship kind with its own model; `addShip` must not turn it into a frigate.
  - **Two-stage classification, kept to the raider:** it carries a "looks like" kind of merchant. Every table keyed by ship kind (sound signature, draft for strikes, class names, the neutral check) reads the raider as a merchant. Sound, however long, classifies it only as a merchant. A periscope look within a set close range (about 2 km, builder to tune) reveals it as the raider. Any new field sits only on the raider and on its own track; no existing ship or track gains a key.
  - It is never neutral: hitting it never brings the neutral penalty, classified or not.
  - It has no anti-submarine weapon. One torpedo or one of the boat's missiles puts it out of action. Nothing else can.
- **The air list:** attack drones and the raider's missiles. Each is sent at a convoy ship within the raider's reach. A target gone means retargeting the nearest remaining convoy ship, or ditching if none is left. A raider put out of action launches nothing more; what is already in the air flies on.
- **Air hits:** a drone or raider missile that reaches its target marks the ship as air-damaged, a separate record from hit points. Air damage never changes hit points or speed (every movement rule slows a ship that has lost any hit points, so using hit points would turn one leak into a time-out). It shows as smoke and a message.
- **The escorts' defence against the air list,** on the frigate and the MRCV, in a fixed order each step (gun, jamming, laser, defence missile), the first success ending the threat:
  - **gun:** a chance each second against a drone or missile within reach;
  - **jamming:** a drone within reach has a chance each second to lose its way and ditch;
  - **laser:** one drone at a time, out of action after a set time on it;
  - **defence missiles:** only ever at a raider missile, never at a drone. They come from the frigate's existing count, so firing at raider missiles leaves fewer for the boat's missiles (fair: they are on the same side).
- **The MRCV's jamming of the raider:** within a set distance, the raider's launch interval grows.
- **What the captain sees:**
  - The raider looks like any merchant until revealed, then hostile.
  - Drones and raider missiles appear on the map only once an escort reports them (within its radar reach), never from the launch point. A launch is drawn as an area, never the exact ship.
  - None of them drive the boat's missile camera, the Update button or the boat's missile messages.
- **Models and effects:**
  - The raider: merchant hull, container stacks with upright canisters among them, a white radar dome, a small gun mount, flying-wing drones on trailers. No name, slogan, hull number or flag.
  - The attack drone; tracers; a laser beam; a jammed drone tumbling into the sea; smoke on an air-damaged ship. Reuse the existing drawing helpers. Non-gory throughout.
  - The raider's model never falls back to another ship's; a test asserts it.
- **Acceptance tests (test setups only):**
  - The raider launches at a convoy ship in reach, and stops when put out of action.
  - Each layer brings down drones.
  - No defence missile is ever fired at a drone.
  - Air damage never changes hit points or speed.
  - Sound never classifies the raider beyond merchant; a close periscope look reveals it.
  - A hit on an unrevealed raider brings no neutral penalty.
  - The Archer's torpedoes never hit the raider (they skip their own side).
  - `unchanged` passes, Convoy included.

## PR 2: the Convoy rework (built after PR 1 merges)

- **Layout:**
  - The narrows is a stretch of the planned route, marked on the plot with the two posts.
  - The frigate holds one post, the MRCV the other, until the narrows is passed; then they follow the convoy as today's escorts do.
  - The five merchants sail the route as today. Ordinary traffic and the raider sail beyond the narrows.
  - The Archer waits just past the narrows, 1.5 to 2 km off the route on the MRCV's side.
- **Holding a post, the order of what wins** (a new mode in the shared frigate movement, switched on only by a field the new Convoy sets, so Strait's escorts and every other mission are untouched):
  1. dodge a torpedo;
  2. otherwise hold the post: no chasing a contact beyond a set distance from it, and no turning bow-on to raider missiles or drones (bow-on stays only for the boat's missiles, as today).
- **The chase:** at the raider's first launch the MRCV leaves its post and closes on the launch area. Once near, it jams the raider and shadows it until the raider is sunk or the narrows is passed; then it rejoins the convoy. It never sinks the raider.
- **Escorts engaged:** while they are engaged, escorts search less for submarines (effect left to the builder, measured by a balance row).
- **Win and loss:** as today, with two changes.
  - "Convoy through" counts the five merchants only.
  - The mission still ends the moment the Archer is out of action (the owner's call), subject to the existing last-torpedoes rule, which does not wait for anything in the air.
- **Stars:** convoy through; no damage to the boat; the raider sunk by the boat before the mission ended.
- **Text:**
  - The intelligence report names which post each escort holds and warns of a raider disguised as a merchant beyond the narrows.
  - The briefing says plainly that sinking the Archer ends the mission, so the raider must be sunk first to earn the third star.
  - Help gains lines for the raider and the air raid. No weapon model names.
- **Tests:**
  - **The guard test is changed on purpose:** this PR removes Convoy from the `unchanged` comparison, since the mission is replaced. Check that the comparison still produces its required events (including an Archer afloat with a light torpedo running) from the other missions alone.
  - The Convoy tests are rewritten for the new layout, keeping every property that still applies: the last-torpedoes cases, identify-yourself, friendly fire, the idle player losing, random players ending cleanly.
  - A second scripted player goes for the raider first.

## Definitions (what the tests check)

- **Convoy merchant:** one of the five cargo ships. **Convoy ship:** a convoy merchant, the frigate or the MRCV.
- **Sunk:** out of action. Any convoy ship sunk, escorts included, loses the mission, as today.
- **Air-damaged:** hit by a drone or raider missile. A record of its own, separate from hit points; it never changes hit points or speed.
- **Convoy through:** every convoy merchant still in action has crossed the route's end line. The escorts need not cross it.
- **Raider sunk (star 3):** the raider out of action by the boat's torpedo or missile, before the mission ended. Nothing else can put it out of action.
- **Raid in progress:** from the raider's first launch until nothing from the air list is in the air and the raider has not launched for 60 s (figure the builder's to tune).
- **Raider revealed:** classified as the raider through a periscope look within the close range. Sound alone never gets further than "merchant".
- **Escort engaged** (not "busy": every ship already has a `busy` field meaning a defence missile is in the air): a raid is in progress and something from the air list is within that escort's gun reach.
- **At its post:** an escort within 300 m of its post (figure the builder's to tune).
- **The narrows passed:** the last convoy merchant still in action has crossed the far end of the narrows.

## Balance rows

Pass marks are the design's, over 40 seeds unless stated:
- A scripted sensible player (hunts the Archer, as today's) wins at least 50%.
- A scripted raider-first player sinks the raider in at least 25%, wins at least 40%, and earns star 3 (raider sunk and a win) in at least 20%.
- Engaged escorts search less: across the sensible player's seeds, escort pings plus helicopter sorties per minute while engaged are lower than while not engaged.
- An idle player loses or fails in every seed of the sample.
- 200 random-input runs end cleanly: no NaN, no exception, always ends.
- Across every run of every row: no convoy ship sunk by a drone or missile, and no defence missile fired at a drone.
- The existing torpedo-into-the-convoy and loiter rows, re-set for the new layout, keep their marks.

## Shared records

Single player, one deterministic step at a time, so no two writers meet. The existing step order is kept: player; damage; ships and helicopters; sea life; weapons; missiles and defences; sensing and picture decay. Raider decisions and launches go with the ships; the air list and the escorts' defence against it go with missiles and defences; raider classification goes with sensing. When several defence layers could bring down the same threat in one step, they act in a fixed order (gun, jamming, laser, defence missile) and the first that succeeds ends it. The only browser-stored record is the existing settings and stars: earned stars are kept as they are, with no migration.

## Bad input and half-finished work

- **A target gone:** something in the air retargets the nearest remaining convoy ship, or ditches.
- **The raider sunk mid-raid:** no new launches; what is in the air flies on and is met as usual.
- **The mission ends mid-raid:** everything in the air stops with the mission, as weapons in the water do today.
- **Old recorded inputs** for the old Convoy no longer replay the same game; that is accepted, since the mission is replaced.
- **A launch with no depth choice** is Shallow, as today.

## Testing and run time

The full sim suite takes about 330 s; the new rows add more. The main session runs it in the background and reads the result when it ends. Browser checks run outside the sandbox, at 1280×800 and 390×844, with frame-rate measurement during a raid (60 fps target, drones in the air capped so the phone holds it).

## Risk

- **PR 1: medium.** New kinds, a new list and effects that no shipped mission uses; the `unchanged` test guards all seven missions.
- **PR 2: medium.** It replaces a shipped mission, adds a post mode to the shared frigate movement and changes the guard test on purpose.

Both get a cross-model review if the owner authorises one.

## Suggestions (not in scope; for the owner's approval only)

- A short recorded playthrough of the raid for the owner to judge the feel before publishing.
- A one-time hint when the raider first launches: "Launches seen beyond the narrows. The raider is among the traffic."
- Later, the raider in Free Patrol as an occasional enemy.

## Plan critique

A fresh-context reviewer (Opus, high effort) critiqued this plan on 2026-12-03. Its findings are folded in above:
- the friendly frigate already shoots at the boat's missiles in today's Convoy, so a side rule in shared defence code would not be behaviour-neutral;
- the page treats every missile as the boat's, so the raider's missiles get their own list (its suggested alternative, which removes the old structural PR 1);
- losing any hit points slows a ship, so air damage is a separate record;
- classification has one stage today, so the raider's two-stage reveal is listed as PR 1 scope;
- PR 2 changes the guard test on purpose; a star-3 row and an "engaged" measure were added;
- the order between holding a post and the frigate's other moves, the end of the MRCV's chase, when air threats appear on the map, and the clash with the existing `busy` field are now defined;
- this plan overrides the design's one-PR stage plan.
