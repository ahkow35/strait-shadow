# The frigate's towed sonar

Design for changing how the enemy frigate hears the player's boat in Strait Shadow (`game/strait-shadow.html`). Written 2026-12-29 from the owner's answers. Lines marked **(my call)** are the main session's proposals, not the owner's words; the owner may override any of them. The public facts behind it are in `game/RESEARCH-PLATFORMS.md`, section 7A.

**The layer** is the boundary between warm water on top and cold water below. Sound crosses it badly. The game draws it as a dashed line on the depth gauge.

## 1. Intent

The owner asked to "remodel gameplay, design, weapons and realism" from public facts about the real ships, and then to "make my game more realistic". This is the first of several designs.

Today the frigate listens from its hull, so diving below the layer is always the right answer. The real frigate's only officially listed sonar is a **towed** one: a body lowered on a cable to a chosen depth, which the maker sells for finding submarines below the layer. So the game's main hiding rule is the opposite of the real ship's main strength.

After this change the player has to **listen, work out which side of the layer the frigate's sonar is on, and get to the other side**.

## 2. What the owner decided

- The frigate gets a towed sonar, knowing that it changes several missions.
- **"The frigate picks a side":** it lowers the sonar above or below the layer and sometimes switches. Its pings sound muffled when the layer is between it and the boat. It hears almost nothing while sprinting.
- Not objected to when told: the friendly frigate in the Convoy keeps today's hearing; battery limits stay out; the boat's side-facing sonar, the sharper Archer and the MRCV hunt are later designs.

## 3. Goals, non-goals, anti-goals

**Goals**
- No depth is always safe from a frigate. The right side of the layer depends on where its sonar is.
- **Listening decides Through the Gate.** In the other four modes it should mean being tracked for less time, but it will hardly move the win rate, because the helicopters do much of the finding there. A trial showed this (section 8). Making the layer decide those missions too would be a larger change and is not part of this one **(my call)**.
- The player can always work out the side from what the game lets them hear or see, once the frigate has pinged. This also works with the sound off and on a phone.
- The frigate has a rhythm the player can use: sprint (deaf and silent), slow down, ping, listen.
- The sonar can be seen on the model.

**Non-goals**
- No change to the MRCV, surface drones, helicopter, sonobuoys, Archer, or the Convoy's friendly frigate.
- No new player controls or weapons, no battery model, and no new save data.
- No real ranges or specifications. Every number is a game value.

**Anti-goals (a failure even if it technically works)**
- The frigate knows the boat's depth without having earned it.
- In the Gate, "always deep" or "always shallow" works as well as listening.
- The frigate switches so often that crossing the layer is pointless.
- The player is caught and cannot tell why.

## 4. Constraints

- Everything in `game/DESIGN.md` section 2 still holds: one self-contained file, no weapon model names, hull numbers or flags, non-gory, 60 frames per second, the title-screen notes.
- The simulation stays repeatable: same seed, same game. No `Math.random` in it.
- Never delete existing tests. `site/` is not touched. Publishing waits for the owner's "go".
- The owner's earlier rule applies: **do not weaken the enemies to restore old win rates.**

## 5. Approaches

| Approach | Trade-off |
|---|---|
| **1. The frigate picks a side (chosen by the owner)** | Listening matters, and hiding stays possible. Needs clear cues and new test players. |
| 2. The sonar always goes below the layer | Simplest, but it only flips today's fixed answer: shallow becomes always right. |
| 3. The frigate listens on both sides at once | Hardest on the player. The layer stops mattering against frigates. |

## 6. How it works

### 6.1 Which ships
Every **enemy frigate**: in Through the Gate, First Blood, Hunted, Strait Shadow and Free Patrol. The new record is added only to those ships, so games without an enemy frigate stay identical to today's, step for step.

### 6.2 Three states of the sonar

| State | Hears the boat | Pings |
|---|---|---|
| **In place**, above or below the layer | Today's reach on its own side, including today's loss of hearing as the ship speeds up; today's reduced share across the layer (0.3 for listening, 0.5 for pings) | As often as today |
| **Changing depth** | A tenth of the basic reach, in place of the loss for speed | No |
| **Ship too fast** (sprinting or fleeing) | A tenth of the basic reach, in place of the loss for speed | No |

- "Too fast" means above a working speed of about 11.5 m/s. Sprinting is 13 and fleeing a torpedo is 14, so both count. Tracking at 11 m/s does not. **(My call; the maker claims it works up to 22 knots, which is 11.3 m/s.)**
- When it slows down, the ping that is due comes at once. Sprint, slow, ping is the rhythm the player hears.
- **No blind side (my call).** Today the frigate is nearly deaf astern. The maker claims hearing all round, so that rule goes for these ships. Crossing astern still helps, because the frigate is moving away.
- Forcing an undamaged frigate to dodge a torpedo deafens it. That is intended. A damaged one is limited to 9 m/s today, so it never goes deaf this way; that stays.
- **The boat's torpedo launch** follows the frigate's hearing for speed and depth changes, so a launch during a sprint is heard only from very close. The layer does not muffle a launch, as today **(my call)**.
- **The boat's own ping** still gives it away to any enemy ship, even a deaf one, as today **(my call)**.
- Hearing a torpedo, seeing a mast and using radar are unchanged. Noisemakers follow the new hearing: they draw a sprinting frigate less.
- Today's small bonus for being deep, against listening and pings, stays **(my call)**.

### 6.3 Choosing a side
The frigate never reads the boat's depth. It follows one rule: **stay while it works, switch when it doesn't.**

- **Start:** a random side for each frigate, about half and half.
- **Nothing to hunt:** it keeps its side. This includes the guard in the Gate **(my call)**. Switching at random was tried and dropped: a test player who listened to every ping won 47% of Gate games, against 89% when the guard kept its side.
- **It is hunting** (it has at least a rough area to search, for example from the helicopter) **but its own sonar has not found the boat in about 40 seconds of working time:** it switches. Time spent deaf does not count.
- **Its own sonar has found the boat,** by listening, by its own ping or by hearing a launch: the 40 seconds start again. A mast, radar, a torpedo, a noisemaker or the boat's own ping does not count.
- **A change takes about 30 seconds.**
- **Shallow water:** where the seabed leaves no room below the layer, it raises the sonar above the layer and keeps it there until there is room.
- **Two frigates choose separately (my call).** In Strait Shadow and Free Patrol they may be on opposite sides, and then distance and silence are the only cover.
- **The helicopter does not tell the frigate which side (my call).** It passes on a position, as today.

The starting side uses its own random stream, so it does not disturb how the mission is set up.

### 6.4 What the player hears and sees
The sound, the text, the gauge and the map take the side only from a ping the boat could hear, never from the frigate's true state.

The one exception is the player's own eyes: the sonar body is drawn where it really is, as every ship is today. A player close enough to see it in the water, or on the torpedo camera, has earned the clue **(my call)**.

- **Sound:** clear when on the boat's side. Muffled across the layer: duller, softer, with a longer tail.
- **Alert line:** "Active sonar from the frigate, bearing 045. Clear: it is on your side of the layer." or "Muffled: the layer is between you." It is shown at once when the answer changes, and otherwise as often as today.
- **Depth gauge (my call):** a small amber mark just above or below the dashed line, showing where the last ping came from. It fades over 40 seconds, like the pings on the map.
- **Map:** the ping label adds "above the layer" or "below the layer".
- **Under water:** the ping ring spreads from the sonar's depth, not from the surface.
- **When the boat crosses the layer,** the message uses the last ping heard: the sonar was last heard on the other side, on the same side, or "no recent ping" if none was heard in the last 40 seconds.

**A frigate that does not suspect anything stays silent, as today (my call).** So in First Blood the player does not know the side until the frigate starts to search. Being slow and quiet works on either side, which is the right lesson there. The alternative is an occasional ping on patrol. It would give the clue earlier, but it would also give away the frigate the player is meant to find.

### 6.5 Words that change
All of these currently say that below the layer is safe:
- **Gate brief:** listen to the pings, keep the layer between you, cross behind the frigate and well clear of it.
- **Hunted brief and opening line:** open the range and keep the layer between you and its sonar.
- **Strait opening lines** (normal and tabletop): "close in quietly" in place of "close in below the layer".
- **Help, "Use the layer":** clear and muffled pings, the sprint, and the helicopter that still reaches both sides.
- **First-time hint** on being harder to hear.
- **The message on crossing the layer.** In missions with no enemy frigate it says only that sonar hears badly across the layer.
- `game/DESIGN.md`, the "Thermal layer" and "Sensors" lines.

### 6.6 The model
- **Stern door:** the dark panel in the flat stern becomes a two-part door, open while the sonar is out.
- **Cable and body:** a cable runs from the door down to a white body with a yellow top and tail fin, trailing astern at the sonar's current depth. It moves up or down as the frigate changes side.
- The Convoy's friendly frigate has the same door, shut.
- A frigate out of action stops pinging, and its cable hangs slack.
- The door's exact place is not confirmed by a public photo, so it is illustrative.
- Nothing collides with the cable or the body **(my call)**. Rules measure distance from the ship, not from the body.

## 7. Odd cases

- **Boat level with the layer:** it counts as above, as today. A ping is clear or muffled by the boat's side at the moment of the ping.
- **Frigate put out of action or removed while changing depth:** the change stops and nothing more is sent.
- **Both a noisemaker and the boat heard:** the noisemaker does not count as hearing the boat, so it does not hold the frigate on its side.
- **A ping with no side** (the friendly frigate, a drone, the helicopter): shown exactly as today.
- **Two pings from two frigates on different sides:** each has its own mark on the gauge and its own map label.

## 8. Tests and balance

**Today, on `main` at 89b88c3 (40 games each; balance rows as printed by the suite)**

| Mission | Scripted player wins | Pass mark |
|---|---|---|
| Through the Gate | 100% | 100% |
| First Blood | 95% | 85% |
| Hunted | 85% | 70% |
| Strait Shadow | 93% | 80% |

**Trial of these rules** (2026-12-29, on a copy in memory, 200 games per row for the Gate; indicative, not the finished build)

| Through the Gate | Wins | Firmly tracked |
|---|---|---|
| Listens and changes side | 97% | 3% |
| Always deep | 49% | 53% |
| Always shallow | 51% | 49% |
| Listens, slower test player | 89% | 3% |
| Listens, slower test player, and the guard switches at random every 2 to 4 minutes (dropped) | 47% | 56% |

The trial left out the shallow-water rule in 6.3 and the launch rule in 6.2 (a separate 200-game run of First Blood with the launch rule gave the same 91% wins).

On the 40 games the pass mark uses, the listening player won all 40. In First Blood, Hunted and Strait Shadow, today's scripted players scored within 5 points of today, over 100 games each. That is within chance.

**Second trial, with every rule in place** (2026-12-29, added after approval while writing the build plan; the rules above are unchanged). With the shallow-water rule in, always deep wins 58% of Gate games and is firmly tracked in 43%; always shallow 39% and 64%; listening 95% and 6%. Listening also lifts Hunted from 84% to 96%. These figures replace the first trial's Gate table as the ones to expect. The plan in `tasks/todo.md` has the full numbers. It also keeps all eight missions in the step-for-step comparison, by running them with the new sonar switched off, which is stricter than "leave the comparison" below.

**What must hold afterwards**
- The four pass marks stay where they are. Free Patrol keeps its own checks.
- The scripted players learn to use the ping's side. They may use only what is on screen.
- **Listening pays:** in the Gate, a player that heeds the pings is firmly tracked in at least 25 percentage points fewer games than the same player staying deep throughout, and also than the same player staying shallow. Both gaps must show, or the change has failed its purpose.
- **Time tracked** in First Blood and Strait Shadow is reported for a listening player and an always-deep one. It is not a pass mark.
- The layer row in the balance test is restated: a boat on the sonar's side is tracked at least 20 points more often than one across the layer, tested both ways up.
- The other balance rows and the missile balance keep their targets.
- New checks: no ping while too fast or changing depth; both starting sides used in roughly equal measure; and the frigate's choice of side is the same whether an unheard boat is deep or shallow.
- **Unchanged games:** Shakedown, Silent Hunt and the friendly-frigate game must match `main` step for step. Convoy joins that comparison, which proves its frigate is untouched. The five changed missions, and the missile games fought against a frigate, leave the comparison for this change only.
- In the browser at desktop and phone size: the gauge mark, map label, both alert texts, all rewritten words, the door, cable and body, and 60 frames per second.

**If a target is missed:** the builder may adjust only the numbers this design adds (timings, the working speed, the one-tenth hearing). Existing sonar reaches, the layer's shares, weapons and pass marks stay. If that is not enough, stop and report the numbers to the owner.

## 9. Left to the builder

- Exact timings near the values above, the depths of the body on each side, the length and curve of the cable, and the body's size.
- How the muffled ping is made, and the exact wording within the rules in 6.4 and 6.5.
- The drawing of the gauge mark, as long as it reads on a 390-pixel-wide phone.
- How the test holds a frigate on one side for a measurement.

## 10. Stages and risk

Two pull requests, published together on the owner's "go":
1. **Rules, cues, words and tests.** Medium risk: it changes five of the eight modes.
2. **The model:** door, cable and body. Low risk: no rule changes, so every game must match step for step.
