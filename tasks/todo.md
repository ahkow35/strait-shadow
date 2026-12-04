# Plan: Convoy rework (the narrows, the raider and the drone raid)

Source: the approved design, `tasks/2026-12-03-convoy-narrows-design.md`. That document is the spec. This plan only orders the work and pins down the terms the tests must check. There is no VISION.md in this repo, so there is no fit check. The previous plan (stage 2, the Convoy, PRs #7 to #9) is done and stays in git history.

PR 1: PR #14 (merged 2026-12-04). PR 2: claimed-by: convoy rework part 2 2026-12-04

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

## PR 2: the Convoy rework (refined 2026-12-04, after PR 1 merged)

PR 1 is merged, so this section is now written against what it actually built:
- the raider already launches by itself;
- an escort within sight already reports each launch as an area on the plot;
- the escorts' gun, jamming, laser and defence-missile layers already work;
- an MRCV within its jamming range already slows the raider's launches;
- things in the air already never make a frigate turn bow-on, because bow-on only looks at the boat's own missiles.

PR 2 puts these pieces into the Convoy and changes the escorts' movement, the stars, the text and the tests. **Built on its own branch from the new main, checked by the main session, and opened as a draft pull request. Nothing is published.**

### Layout (all distances are starting values for the builder to tune against the balance rows)

- **The route** stays as it is: 10 km, in a random direction east or west, at 12 knots, with the five merchants in two columns.
- **The narrows** is the stretch of the route from about 3 km to 5 km along it. The plot shows it as a marked band across the route, labelled "The narrows", with the two posts as small marks. No land is drawn.
- **The posts** are at the middle of the narrows (4 km along), about 1.2 km either side of the route. Which post is the frigate's and which the MRCV's is random, and the intelligence report names both.
- **Escorts at the start:** each escort starts at its post, not beside the convoy, so the convoy sails toward its umbrella.
- **The Archer** waits just past the narrows where it waits today: 7.4 to 8.4 km along the route and 1.7 to 1.9 km off it, on the MRCV's side. It creeps about there as today, with six torpedoes.
- **The raider** sails toward the convoy on a lane 3 km off the route on the frigate's side, starting about 12.5 km along it (beyond the route's end), at its merchant speed. **Two ordinary merchants** sail lanes near it (8 to 13 km along, 2 to 4 km off, either side), so the player has to pick the right ship. Today's other traffic (a lane merchant well to the other side, a trawler) stays.
- **Measured before the build (2026-12-04, 10 seeds, idle player, escorts pinned at their posts):**
  - The first draft above (narrows at 4–6 km, Archer at 6.5–7.5 km, raider 8–12 km) failed. The raider launched at the frigate's post 16 s in, and the Archer fired on the MRCV at its post as early as 30 s.
  - The layout as now written works:
    - The first launch comes at 316 to 439 s, as the lead merchant reaches 2.3 to 3.1 km along, just before the narrows.
    - The Archer's first torpedo comes at 687 s or later, always at a merchant.
    - The boat starts 1.7 to 2.3 km from the nearer post. The balance rows show whether that is too close.
  - These geometry changes keep every rule part 1 shipped: the raider still aims at the nearest convoy ship, and the Archer still listens for every convoy ship.
- **Random numbers:** the raider and the new traffic use the raider's own random stream, added in PR 1, so nothing else in the mission's draw order shifts more than it must.

### Holding a post

This is a new mode in the shared frigate movement. It is switched on only by a post the new Convoy gives a ship, so Strait's escorts and every other mission run exactly the same code path as before.

**What wins, in order:**
1. dodging a torpedo it knows of (unchanged);
2. bow-on to the boat's own missile (unchanged);
3. an evasion still running (unchanged);
4. holding the post:
   - it steers back to the post and slows to a hold within it;
   - it may go after a firm submarine contact, but only while the contact is within 2 km of the post, and it turns back once the contact is farther than that;
   - things in the air never move it.

**Leaving the post:** once the narrows is passed, the frigate takes up the close escort station it has today, beside the first convoy merchant still in action.

### The MRCV's chase

The MRCV keeps its own movement branch and gains a chase. It never learns which ship is the raider:
- **From its post,** at the first launch area an escort reports, it leaves the post and heads for the newest launch area.
- **Near the area,** it circles at about 1.5 km from the area's centre. The jamming from PR 1 works whenever the real raider is within the jamming range, whether or not the MRCV "knows" it.
- **It rejoins** behind the convoy along the route, and holds its route there as today, once the raider is out of action or the narrows is passed, whichever comes first.
- **It has no weapon that hurts the raider.**
- **Its submarine-hunting drones** keep working from wherever it is.

### Escorts engaged

While an escort is engaged (the definition below), it searches less:
- its active-sonar ping gap doubles;
- a frigate's helicopter is not sent out on a new sortie, though one already flying carries on.

These are the builder's starting values, and a balance row checks that the effect shows.

### Win, loss and stars

- **Lose:** any convoy ship sunk, escorts included (unchanged), or the time limit.
- **Win:** the Archer out of action, or the convoy through.
  - "Convoy through" now counts the convoy merchants still in action only, not the escorts.
  - The last-torpedoes rule is unchanged and never waits for anything in the air.
- **When the mission ends,** everything in the air stops with it, as PR 1 already does.
- **Stars:**
  1. convoy through, no ship sunk (a win);
  2. no damage to the boat;
  3. the raider sunk by the boat before the mission ended.
- **Stars already earned are kept as they are,** with no change to saved data.

### Text

- **The intelligence report:** "The frigate holds the north post and the combat vessel the south post at the narrows. A raider disguised as a merchant may be among the traffic beyond them." (Wording to fit the page; north and south as today.)
- **The briefing** is rewritten for posts at the narrows, the air raid and the raider. It says plainly that putting the Archer out of action ends the mission, so the raider must be sunk first to earn the third star.
- **Help:**
  - the Convoy line is updated for posts at the narrows;
  - one new line for the raider and the air raid: it looks and sounds like a merchant, only a close periscope look shows what it is, the escorts shoot down what it sends, and it cannot hurt the boat.
- **No weapon model names.**

### Tests

**The guard test, changed on purpose:**
- Convoy is removed from the `unchanged` comparison, since the mission is replaced.
- The comparison must still produce every event it requires (including an Archer afloat with a light torpedo running) from the other six missions alone. If one is now missing, the builder adds a test setup that produces it, rather than dropping the requirement.

**The Convoy rules, rewritten for the new layout,** keeping every property that still applies:
- the convoy is five merchants, the frigate and the MRCV, none neutral;
- "threatened" is set as today;
- the last-torpedoes cases;
- identify-yourself;
- friendly fire by torpedo and missile;
- a convoy ship is shown as a friend only once classified;
- the Archer's target picture follows the nearest convoy ship;
- the torpedo-into-the-middle and loiterer rows, re-set for the new layout.

**New rules:**
- each escort starts at its post. Until the narrows is passed, the frigate is never more than 2.3 km from its post (2 km of chase plus margin) except while dodging a torpedo;
- the MRCV leaves its post only after the first reported launch, and rejoins after the narrows is passed or the raider is out;
- nothing in the air ever turns an escort bow-on;
- convoy through with an escort still short of the end line is a win;
- star 3 is given only when the boat sank the raider. A raider put out of action any other way does not count, and the test checks that nothing else can do it;
- sinking the Archer ends the mission even with the raider afloat, and star 3 is then not given;
- the narrows, both posts and the launch areas are drawn as marks, and the raider is never marked exactly before it is revealed.

**Scripted players:**
- today's sensible hunter, re-aimed at the Archer's new waiting place;
- a second player that goes for the raider first: it closes on the launch area at periscope depth, looks within the reveal range, fires a torpedo at the revealed raider, then hunts the Archer.

**Browser checks:**
- the narrows, posts and launch areas drawn on the plot at 1280×800 and 390×844;
- the end card shows the new third-star text;
- the frame rate holds about 60 fps during a real Convoy raid (not a test setup), on desktop and phone;
- **the stale-screen case left NOT RUN in PR 1:** select the raider while it still shows as a merchant, reveal it with a close periscope look, and check the selection, the contact list and the fire-control target all switch to the raider without a stale merchant entry left behind.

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

The full sim suite takes about 400 s since PR 1; the new rows add more. The main session runs it in the background and reads the result when it ends. Browser checks run outside the sandbox, at 1280×800 and 390×844, with frame-rate measurement during a raid (60 fps target, drones in the air capped so the phone holds it).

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
