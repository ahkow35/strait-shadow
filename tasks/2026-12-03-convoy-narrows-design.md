# Convoy rework: the narrows, the raider and the drone raid

Design for reworking the existing Convoy mission of Strait Shadow (`game/strait-shadow.html`). Written 2026-12-03 from the owner's brainstorm answers. Lines marked **(my call)** are the main session's proposals, not the owner's words; the owner may override any of them.

## 1. Intent

The owner wants the Convoy to show a modern way of protecting merchant ships through a strait:

- **Dedicated escorts** for air defence and anti-submarine work: a frigate and the Victory-class combat vessel (MRCV) with five cargo ships.
- **Cheap layers against drones** (guns, jamming, lasers), so the real defence missiles are saved for the missiles.
- **Area protection at a choke point** instead of close escort: the warships hold posts at the narrows, an umbrella over the corridor the convoy passes through, rather than sailing beside every ship.

The threat comes from a **merchant ship that is really a warship in disguise**. It launches attack drones and missiles at the convoy. The owner supplied photos of such a ship (containers on deck, upright launch canisters, a radar dome, a gun mount, flying-wing drones on trailers) as a reference for its look only.

The player sees the air raid happen around them, while their own job stays under the water: stop the Archer-class submarine, and, for a bonus, sink the disguised ship.

## 2. What the owner decided

- **Approach A:** the existing Convoy mission is reworked. No eighth mission.
- **Escorts:** a frigate and the MRCV, with five cargo ships.
- **The strategy above**, all three parts.
- **Players see the enemy drones attack the convoy.**
- **The drones and missiles come from a disguised merchant ship.** Its look follows the owner's photos, but the game shows no real name, slogan or flag.
- **The player can sink the disguised ship for a bonus.** Named missions award up to three stars, not points, so the stars become ("agreed"):
  1. the convoy gets through (unchanged);
  2. no damage to the player's boat (unchanged);
  3. **the disguised ship sunk**, replacing "No convoy ship damaged".
- **One escort leaves its post to chase the disguised ship.**
- **The mission still ends the moment the Archer is out of action** (owner, after the builder check). The bonus star is therefore a gamble: the raider must be sunk before the Archer. The briefing says so plainly, so the player knows the order matters.

## 3. Calls the main session made (the owner may override)

- **Leaks damage, never sink (my call).** A drone or missile that gets past the escorts damages a convoy ship (smoke, a message) but never sinks it. Only a torpedo sinks a convoy ship, so the mission is still lost only the way it is today. This keeps the disguised ship a true bonus.
- **The MRCV is the one that chases (my call).** The frigate stays at its post as the air-defence umbrella, the job the strategy gives it. The MRCV has speed and surface drones.
- **The chase cannot sink the disguised ship (my call).** The MRCV in the game carries no weapon that can sink a ship. When it closes on the disguised ship it jams it, which slows its launches. Only the player's weapons sink it, so the bonus star is always the player's to earn. The cost of the chase is the hole it leaves at the narrows for the Archer.
- **Where everyone is (my call).**
  - The frigate holds one post at the narrows and the MRCV the other; the convoy passes between them.
  - The disguised ship sails among ordinary traffic beyond the narrows and starts launching as the convoy comes within its reach.
  - The Archer waits just past the narrows, about 1.5 to 2 km off the route on the MRCV's side, so that the MRCV leaving its post opens the way to it. It is never in the convoy's own path.
  - The escorts hold their posts until the last convoy merchant has passed the narrows, then follow the convoy as today's escorts do.
  - "The convoy has cleared the area" counts the five merchants only; the escorts do not need to clear it. Any convoy ship sunk, escorts included, still loses the mission, as today.
- **No land is drawn (my call).** The game has no coastline today. "The narrows" is a stretch of the planned route marked on the plot, with the two posts marked. Drawing land is a separate, much larger change.
- **The disguise (my call).**
  - On sonar it sounds like any merchant.
  - Through the periscope, close enough, it shows the canisters and the dome, and the captain's classification names it.
  - Sound alone, however long, classifies it only as a merchant. Only the periscope reveals it as the raider.
  - It is never treated as neutral, even before it is identified: hitting it never brings the neutral-ship penalty, because it really is hostile. A real merchant hit by mistake keeps the existing penalty.
  - Once it launches, everyone knows something out there is launching: the plot shows an area where launches were seen, not the exact ship. The player still has to pick the right ship among the traffic, and firing on a real neutral merchant keeps its existing penalty.
- **On-screen name (my call):** "raider" ("a merchant raider", "the raider has launched"). Weapons stay generic: "attack drone", "missile", "defence missile", "gun", "laser", "jamming".
- **The player's missiles work on the raider (my call),** as on any surface ship. Firing one shows where the boat is, so the escorts and the Archer may come looking.
- **The raider cannot hurt the boat (my call).** Its weapons are for ships and aircraft; it has no anti-submarine weapon.
- **Stars already earned carry over (my call).** A player who earned the old third star keeps it, even though the third star now means something else. No saved-data change.

## 4. Goals, non-goals, anti-goals

**Goals**
- The player sees the layered defence at work: drones shot down by gunfire, knocked out by jamming, burned by a laser; missiles met by defence missiles. Defence missiles are spent only on missiles.
- The raid matters to the hunt: while the escorts fight the air raid, and while the MRCV is away chasing, they search less for submarines, which gives both the player and the Archer more room.
- A real choice for the player: spend time finding and sinking the raider for the bonus star, or stay on the Archer.
- The mission stays winnable by a sensible player at least as often as today.

**Non-goals**
- No land, coastline or terrain.
- No new player weapons, no player-launched drones.
- No change to any other mission. The other six missions must replay byte-for-byte as on `main`.
- No real ranges or specifications. Every number is a game value.

**Anti-goals (a failure even if it technically works)**
- A convoy ship sunk by a drone or missile (only torpedoes sink).
- The escorts firing defence missiles at drones.
- A raider the player can find without looking: it must not be marked exactly on the plot before the player has seen or classified it.
- The bonus star taken away by an escort sinking the raider.
- Any drop below 60 fps on a MacBook, or the phone becoming unplayable, with a raid in the air.
- Anything gory: hits show smoke, fire and debris, never people.

## 5. Hard constraints

Everything in `game/DESIGN.md` section 2 still holds: one self-contained HTML file with Three.js r128; class names hedged; no weapon model names; no hull numbers, flags or ensigns; the title-screen notes; non-gory damage; 60 fps; the Safari and iPhone rules.

Also:
- The simulation stays deterministic (seeded, 1/30 s step), with no `Math.random` inside it.
- The `unchanged` test must still pass: every existing mission except Convoy is identical to `main`, step by step.
- Never delete existing tests. The Convoy tests are rewritten for the new mission, keeping every property they checked that still applies (the last-torpedoes rule, identify-yourself, friendly fire, the idle player losing).
- `site/` is not touched by the build. The site copy is synced and published separately, on the owner's "go".

## 6. Approaches

| Approach | Trade-off |
|---|---|
| **A. Rework the Convoy (chosen by the owner)** | The new scenario replaces the old Convoy. Its tests and balance are redone from scratch; the old version stays in git history. |
| B. Add an eighth mission, "The Narrows" | Nothing shipped changes, but the title screen grows and two close-cousin convoy missions may feel like repeats. |

## 7. How the Convoy works today (what this changes)

From the code on `main` at 7be6f46:

- **Setup:** five convoy merchants in two columns, the MRCV on one flank and the frigate on the other, all sailing a 10 km planned route at 12 knots. The intelligence report names the frigate's flank. The Archer waits 7 to 8 km ahead, off the frigate's side, with six torpedoes.
- **Escorts:** they escort and listen until the convoy is threatened (the Archer fires, or a submarine is detected within 6 km of a convoy ship). Then they ping, fly the helicopter and send out drones. They share a store of up to three "friendly pictures" (soft blue circles on the plot).
- **Identify yourself:** periscope up near an escort for about 2 seconds clears suspicion of the boat for 90 seconds.
- **Win and loss:** a convoy ship sunk loses; the Archer out of action, or the convoy through, wins. Torpedoes still running when the Archer is put out of action are waited for.
- **The frigate already has missile defences** (radar, defence missiles, a gun, decoy rockets, jamming), built for the player's missiles. They are the natural starting point for the escorts' defence against the raider's missiles.
- **The MRCV is a warship with no weapons** in the game today; its drones find submarines.

What changes: the escorts' formation (posts, not flanks), a new enemy ship (the raider) with its own model, two flying threats (attack drones and the raider's missiles), escort defences against drones, the MRCV's chase, the third star, the intelligence report, briefing and help text, and the scripted test player.

## 8. The new mission, step by step

1. **Opening.** The intelligence report says the escorts hold posts at the narrows (and which side each holds), that a raider disguised as a merchant may be among the traffic beyond, and that an Archer is somewhere ahead. The plot shows the planned route, the narrows and the two posts.
2. **Approach.** The convoy sails the route. Ordinary traffic (merchants, fishing boats) moves beyond the narrows, with the raider among it.
3. **The raid.** When the convoy comes within the raider's reach, it launches waves of attack drones, with a missile now and then. The player sees drones and missiles fly over and hears and reads the escorts' calls.
4. **The defence.** Drones are met by the cheap layers: gunfire (frigate and MRCV), jamming and a laser. Missiles are met by defence missiles and the gun. Some get through and damage a convoy ship (never sinking it).
5. **The chase.** When the raid starts, the MRCV leaves its post and closes on the area the launches came from. Once near, its jamming slows the raider's launches. Its post is now empty.
6. **The Archer.** It is waiting in the gap between the posts and fires at the convoy as it passes. The player hunts it as today.
7. **The end.** Unchanged rules: lose if a convoy ship is sunk or time runs out; win if the Archer is put out of action or the convoy clears the area. Star 3 is awarded if the raider was sunk by the player before the mission ended; sinking the Archer first ends the mission and gives up the bonus.

## 9. Definitions

- **Convoy ship damaged:** hit by a drone or a missile that got through. It shows smoke and damage; its hit points never fall below what keeps it afloat; it keeps its speed **(my call: no slow-down, so the time limit is unaffected)**.
- **Raider sunk:** put out of action by the player's torpedo or missile. Damage by anything else never sinks it.
- **Raid in progress:** from the raider's first launch until no attack drone or raider missile is in the air and the raider has not launched for a set time.
- **Raider identified:** classified by the captain (periscope close enough, or the existing classification rules), after which it is shown as hostile. Before that it is shown like any merchant.
- **Escort busy:** an escort with a raid in progress and a threat within its defence range. A busy escort searches less for submarines (exact effect left to the builder, see section 11).

## 10. Shared records, bad input, half-finished work

- **One step at a time.** The simulation advances one step at a time, so two writers never meet; every new record (raider, drones, raider missiles, convoy damage) is written only inside the step.
- **A target that is gone:** a drone or missile whose target convoy ship has left the area or was sunk picks the nearest remaining convoy ship, or ditches into the sea if none is left.
- **A raider sunk mid-raid:** drones and missiles already in the air fly on and are met as usual; no new launches.
- **The last-torpedoes rule** is unchanged and does not wait for drones or missiles in the air.

## 11. Left to the builder

The builder sets these as game values and shows the balance results:
- The narrows' place on the route, the posts, the raider's reach and launch timing, wave size, drone and missile speed, and how often each defence layer works. Cap the number of drones in the air so the phone holds 60 fps.
- How "busy" reduces an escort's submarine search (for example fewer pings, or the helicopter held on deck), as long as the effect is visible in the balance numbers.
- How far the MRCV's jamming reaches and how much it slows launches.
- How the area of seen launches is drawn on the plot.
- The 3D models: the raider (merchant hull, container stacks, upright canisters among them, a white radar dome, a small gun mount, flying-wing drones on trailers), the attack drone, and the defence effects (tracers, a laser beam, a jammed drone tumbling). Reuse the existing missile, shoot-down and smoke effects where they fit.

**Balance pass marks (my call, matching today's):**
- A scripted sensible player wins at least 50% of 40 seeds.
- An idle player loses, or fails, in every seed of a sample, as `DESIGN.md` requires.
- 200 random-input runs end cleanly (no NaN, no exception, always ends).
- A scripted player that goes for the raider sinks it in at least a quarter of seeds while still winning at least 40%.
- No convoy ship is ever sunk by a drone or missile, across all runs.
- No defence missile is ever fired at a drone, across all runs.

## 12. Stage plan

One build, one PR, medium risk: it replaces a shipped mission and touches shared escort code. The `unchanged` test guards the other six missions. Afterwards the site copy is synced and published on the owner's "go".
