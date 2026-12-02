# Plan: Stage 2, the Convoy

Source: the approved design, `tasks/2026-11-27-new-enemies-design.md`, sections 8 and 10. That document is the spec. This plan only orders the work and pins down the terms the tests must check. There is no VISION.md in this repo, so there is no fit check.

Stage 1 (the Duel) is done: PRs #2 and #3, and later the capsule launch look in PR #5.

**Proposed mode:** one build now, as three pull requests in sequence, each built after the previous one merges (not stacked).
- Each is built by a background builder on its own branch, checked by the main session, and opened as a draft PR.
- Nothing is published to here.now until the owner says "go".
- Free Patrol is not touched in this stage. The MRCV joins it in stage 3.

## PR 1: every hunter, weapon and picture takes its side and its target as parameters (structural only, no new behaviour)

PR #7

Today every sensor rule, picture, hunting decision and enemy weapon assumes two things: the hunter is the opfor side, and the hunted thing is the player's boat. They read the boat's position, noise, depth, layer side, mast and exposure straight from the player record. They also read the one shown picture (`st.enemy`) for every decision. The Convoy needs a friendly side that hunts *any* submarine, the Archer included, with the same rules.

**This PR is the whole refactor, so the Convoy PR adds no restructuring. Everything below must be behaviour-neutral.**
- **Sides for everything, worked out and never stored in today's missions.**
  - **Torpedoes and noisemakers:** their numeric side gains a third value, friend (2). Nothing in today's missions creates one.
  - **Helicopters and sonobuoys:** they take the side of the ship that owns them.
  - **Ships:** a ship is friend when it carries a convoy mark that no ship in today's missions has.
  - **`hostile` is split in two:**
    - "Hunts submarines" covers a warship on the opfor or friend side.
    - "Hostile to the boat" covers opfor only.
    - Each existing use is pointed at the one it means: sensing, launch heard, own ping, collisions and datums.
- **The hunted submarine is a parameter.**
  - These are given the submarine they listen for:
    - the ship hull sonar;
    - the helicopter;
    - the sonobuoys;
    - active pings;
    - the lure rule.
  - A small function presents any submarine in one shape: position, noise, depth, below the layer, mast up and exposure.
  - For the Archer the values are computed, never stored. Its mast is always down and its exposure is 0, because it has no such fields.
- **Every decision takes a picture as a parameter.** That covers frigate steering, deck launch, pinging and the helicopter's attack. Today's missions pass `st.enemy` everywhere, so nothing changes.
- **Enemy weapons aim at "submarines not on the weapon's side", plus that side's enemies' noisemakers.**
  - A light torpedo's strike test uses the hull box of whichever submarine it reaches. The Archer's box is from stage 1.
  - Today an opfor light torpedo and the Archer are on the same side, so the Archer is never a choice. Free Patrol therefore stays identical.
- **No stored field in today's missions.** The fingerprint is the whole game state written out as JSON text, so any new key with a value breaks it. So does a change in key order, for example a rebuilt picture object.
  - So PR 1 adds no field and does not rebuild picture objects.
  - It drops the idea of a picture recording "whom it is of": nothing would aim by it, and it means nothing once two boats merge into one picture.
  - Fields the Convoy needs (friendly pictures, the threatened flag, the identify timer, drones) are created only by the missions that use them, in PR 2 and PR 3.
- **Existing function signatures keep their current argument lists.** New parameters go at the end with today's behaviour as the default. So the existing `sides` test, which calls the picture and sensing functions directly, runs unchanged.
- **Acceptance tests.**
  - **The byte-for-byte comparison, made stronger.**
    - It is compared against main as it is now, which already has the Archer's own random stream.
    - The stop at Free Patrol's first Archer wave is removed.
    - At least one compared game must run past an Archer wave with a light torpedo in the water, and the test asserts that this happened.
    - No test is deleted.
  - **A positive "twin world" check, as stage 1 did.** A frigate with its helicopter, set to hunt the Archer instead of the boat in a test setup, detects it, holds a picture of it and drops a light torpedo that can hit it. The boat's picture stays untouched.

## PR 2: the MRCV, its drones and the friendly-picture store (built after PR 1 merges)

PR #8

- **The friendly-picture store**, created only by a mission that has a convoy:
  - up to 3 pictures, none of them with an identity;
  - the threatened flag;
  - the identify timer.
- **Rules for the store:**
  - **A detection at "area" or "fix" level** updates the nearest picture whose circle it falls inside. Otherwise it starts a new picture.
  - **When all 3 are in use,** a new detection updates the nearest picture instead.
  - **A bearing-only cue** only refreshes the nearest existing picture. It starts a new one only when there are none, so cues cannot fill the slots with ghosts of one boat.
  - **A noisemaker** lures the friendly picture nearest to it.
  - **A picture that falls to level 0** is removed.
- **The MRCV as a ship kind.**
  - It has the frigate's hull sonar reach and the frigate's radar and lookout rules.
  - It is about 150 m long, a little slower and louder than the frigate, and has more hit points.
  - It carries no weapons yet; those are stage 3.
  - Its sonar class is "Combat vessel" (letter V).
- **Drones live in a list of their own, not among the ships.** Torpedoes, missiles, collisions and the hit code never see them.
  - **Surface drones, 3:**
    - they hold a line 2 to 4 km ahead of the MRCV, at least 1.5 km apart;
    - they listen at 0.6 of a frigate's reach;
    - they ping every 60 to 90 s, staggered;
    - they are slow.
  - **Air drones, 2:**
    - they sweep out to about 5 km;
    - they see a mast within 1.5 km.
  - **What drones do:** they write only to their mother ship's side's store. Before the convoy is threatened they hold station; after it, they fan out.
- **3D models** from public photos of *Victory*, at the frigate's detail, low and high:
  - a composite mast with four flat radar panels;
  - a flight deck, hangar and stern ramp;
  - a 16 m surface drone;
  - a small vertical take-off air drone.

  No hull numbers, no flags.
- **Tests:**
  - **Sim checks:**
    - the store rules above, using a picture the test supplies;
    - the drone gap always holds;
    - the drones' reach and visual range;
    - drones write only to their side's store.
  - **Browser mode `stagel`:** an MRCV with drones placed by a test hook, with screenshots at desktop and phone size.
  - **Performance:** `perf` with them on screen.
- **Unchanged:** the byte-for-byte test still passes, because no existing mission creates any of this.

## PR 3: the Convoy mission and the friendly side's behaviour (built after PR 2 merges)

claimed-by: stage 2 convoy session 2026-12-02

1. **The convoy (design 8.1).**
   - Five merchants in two columns at about 12 kn, with the frigate (and its helicopter) and the MRCV on the flanks.
   - The planned route is drawn on the plot.
   - The convoy merchants are merchant ships with the convoy mark and **without** the neutral flag. Their model is the merchant model, never a frigate fallback; a test asserts this.
   - **Convoy merchants have 2 hit points, so one torpedo sinks one (my call).** That makes the Archer's ambush decisive and the idle row reachable.
2. **The friendly side (design 8.2), through the PR 1 parameters and the PR 2 store.**
   - **Each frigate, helicopter and drone acts on** the friendly picture nearest to it inside its search area. A firm picture is attacked.
   - **Before the convoy is threatened:** they escort and do not ping.
   - **After it is threatened:**
     - the frigate pings;
     - the helicopter dips;
     - the drones fan out.
3. **The plot** in soft blue: friendly ships, and a live circle at each friendly picture, sized by its uncertainty.
4. **Identify yourself** (design 8.2).
   - The friendly side drops every picture whose circle holds the boat's position at that moment. They are told where you are, so reading the true position here is fair.
   - It forms no new picture of the boat while the mark lasts.
   - Weapons already in the water carry on.
   - **The 1.5 s with the mast up is a real risk (accepted):** the escorts may sight the mast before the mark takes effect, and that alone can make the convoy threatened.
5. **Friendly fire (design 8.3).**
   - A convoy hit gets its own message, worded by what the captain knows.
   - It is not treated as a neutral hit: no neutral penalty, and no "neutral" ending on Hard.
   - It adds no score and does not count as a hit in the statistics.
   - Sinking the friendly frigate or MRCV is not a "frigate put out of action".
6. **The Archer in the convoy (design 8.4).**
   - It hears the convoy with its own hull sonar and keeps its own picture of a target ship. It never reads true positions.
   - It lies in wait near the route, fires at the nearest convoy ship in reach, and evades.
   - **It fires again after evading while it has torpedoes and a picture (my call).**
   - It attacks the boat first if its picture of the boat is firm and the boat is closer than its target.
7. **Win, lose, stars and time limit.**
   - The time limit is the time the convoy takes to cross its route, plus 5 minutes.
   - The Archer's last torpedoes rule (see Definitions), with sim checks for: the Archer sunk while its torpedo runs and the torpedo then sinks a convoy ship (loss); the same torpedo misses (win); it only damages a ship (win).
   - A Convoy entry in `PLAYERS` (the scripted hunter), pass marks, 200 random players, and replay.
8. **Balance rows (design 8.5)**, with the setups below, within 10 points over 40 seeds.
   - **The idle row** is a check, not a tuned rate: the idle player loses on every seed the existing idle check uses (6). The Archer starts close enough to the route to fire before anything can make the convoy threatened.
9. **Help, and browser checks.**
   - Help lines for the Convoy, the friendly colour and identifying yourself.
   - A browser mode, `stagem2`: screenshots at desktop and phone size, and `perf` with the convoy on screen.

## Definitions (what the tests check)

- **Contact level, firm picture, out of action:** as in stage 1.
  - Contact level is level 2.
  - A firm picture has an underlying level of 3 and a fix no older than 8 s.
  - A ship is out of action when its hit points reach zero.
- **Convoy ship:** the five merchants, the frigate and the MRCV. Not the helicopter or the drones.
- **Threatened:** becomes true when the Archer launches a torpedo, or when any friendly detection of any submarine, at any level, puts the picture's position within 6 km of a convoy ship still in action. This matches the spec's "detects any submarine". Once true, it stays true.
  - It takes effect from the moment it is set: any unit that reads it later in the same step acts on it.
- **Damaged (convoy ship):** it has lost hit points.
- **Sunk:** out of action. Any convoy ship out of action, from any cause, loses the mission.
- **Same step (my call):** if a convoy ship is sunk and the Archer is put out of action in the same step, the mission is lost. The convoy lost a ship.
- **The Archer's last torpedoes (the owner's rule, 2026-12-01):** when the Archer is put out of action with any of its torpedoes still in the water, the mission does not end yet. Those torpedoes keep running and homing as before. The mission waits until every one of them has ended (hit, ran out of fuel, or lured away and spent):
  - if one of them sinks a convoy ship, the mission is lost;
  - if none does, it is a win. A ship it only damages is not sunk, so that is still a win.
  - While waiting, the time limit and the convoy leaving the area do not end the mission; the outcome of the last torpedoes decides it.
  - The boat can still be hit by them and lost while waiting; that is a loss, as always.
- **Intelligence report (the owner's call, 2026-12-02):** the mission tells the player which flank the escort frigate holds, in the opening message and in the objective. Without it, a scripted player that had to work the flank out by listening won 25% of 40 seeds, against a pass mark of 50%.
- **Convoy leaves the area:** every convoy ship still in action has crossed the route's end line. That is a win if none is sunk, and if no Archer torpedo is still in the water.
- **Win credit (my call):** the Archer out of action before any convoy ship is sunk is a win, whoever's weapon did it, once its last torpedoes have ended without sinking a convoy ship (see above). A kill by a weapon that is not the boat's adds no score and no hit to the statistics.
- **Inside a friendly search area:** the boat's true position is within the drawn radius of a friendly picture at level 2 or better.
- **Attacked by a friendly:** a friendly light torpedo enters the water, or a friendly helicopter starts an attack run, on a picture with the boat inside its radius.
- **Identified:** the mast held up at periscope depth for at least 1.5 s within 2 km of the frigate or the MRCV. Drones and the helicopter do not count. The mark lasts 90 s from the last time the mast was held up like this.
- **What the captain is shown (my call):** the threat word, alerts, time compression and the "tracked" counters follow the opfor surface side only, as in stage 1. In the Convoy they stay quiet. The friendly side's interest in you shows only as the blue circles, and as an incoming torpedo heard like any other.

## Balance row setups

- **Torpedo into the convoy's middle:** a scripted player 3 km abeam of the convoy fires one Shallow torpedo at the bearing of the convoy's centre, with no wire commands. The row counts the seeds where it hits a convoy ship.
- **Loiter, unidentified:**
  - **Setup:** after the convoy is threatened, a scripted player closes at 5 kn to 2.5 km from the nearest escort and holds 30 m depth for 3 minutes, never raising the mast.
  - **Counted:** the seeds where a friendly attacks it, out of 40.
  - **Excluded:** a seed where it is never inside a search area is excluded and reported. More than 10 excluded fails the row as untestable.
- **Loiter, identified:**
  - **Setup:** the same player raises the mast within 2 km of an escort before closing, and again every 80 s.
  - **Counted:** the seeds where a friendly attack is *started* after its first identification.
  - It is meaningful because a sighting during the 1.5 s can still bring an attack.

## Shared records

This is single player, with one deterministic simulation step at a time, so no two writers ever touch a record at the same moment. The existing step order is kept:
1. player;
2. damage;
3. ships and helicopters;
4. sea life;
5. weapons;
6. missiles and defences;
7. sensing, listening and picture decay.

New code slots into those phases:
- convoy, drone and Archer decisions go with the ships;
- friendly and drone sensing go with sensing.

Several friendly sensors may write the same friendly picture in one step. They do so in that fixed order, by the store rules in PR 2. The only browser-stored record is the existing settings and stars; the new mission adds a key, last write wins, as now.

## Bad input and half-finished work

- **Two submarines close together** may merge into one friendly picture. That is fair, and it is how the boat gets mistaken for the Archer.
- **A picture whose submarine is gone** decays by the existing timings and is removed at level 0.
- **Identify while a friendly torpedo runs:** the torpedo carries on homing. Only new attacks stop.
- **A launch with no depth choice** (old recorded inputs, the random players) is Shallow, as today.
- **The mission ends mid-attack:** weapons in the water stop with the mission, as today.
- **Model fallback:** the MRCV, both drones and the convoy merchants have their own models and never fall back to a frigate. A test asserts this.

## Testing and run time

The full sim suite already takes about 270 s, and the Convoy rows add more. The main session runs it in the background and reads the result when it ends, never against the 10-minute foreground limit. Browser checks run outside the sandbox as before.

## Risk

- **PR 1: high.** It touches every mission's sensing, decisions and enemy weapons. A mistake changes all existing play, which is why it has the strengthened byte-for-byte test.
- **PR 2: low to medium.** It adds a new kind, a store and drones that no existing mission uses.
- **PR 3: medium.** It is new behaviour in a new mission.

PRs 1 and 3 get a cross-model review if the owner authorises one.

## Suggestions (not in scope; for the owner's approval only)

- A short recorded playthrough (GIF) of the Convoy for the owner to judge the feel before publishing.
- A hint the first time the player enters a friendly search area while unidentified ("The escorts may take you for the Archer"), shown once per mission.

## Plan critique

A fresh-context reviewer (Opus, high effort) critiqued this plan on 2026-12-01. All eight of its findings are folded in above:
- the "unchanged" test stopped Free Patrol before the risky case;
- new stored fields break the fingerprint;
- "friend" was defined for ships only;
- the idle row contradicted the win rules;
- undefined terms and balance setups;
- the store and the threatened flag were in the wrong PR;
- same-step precedence;
- the convoy merchants' record type.
