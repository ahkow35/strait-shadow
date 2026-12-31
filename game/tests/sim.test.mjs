// Strait Shadow sim tests. Run: node game/tests/sim.test.mjs [path to the html] [-v]
// The sim is pulled out of the page's <script id="sim"> block and run here with no browser.
// -v prints every part of every check with its measured numbers; without it each check is one short line (a failed check is always printed in full).
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
// --only=name,name runs only those checks (names as printed; 'missions' is the per-mission set)
const args = process.argv.slice(2), verbose = args.includes('-v'), fileArg = args.find(a => a !== '-v' && !a.startsWith('--'));
const onlyArg = (args.find(a => a.startsWith('--only=')) || '').slice(7), want = name => !onlyArg || onlyArg.split(',').includes(name);
const htmlPath = resolve(fileArg || resolve(here, '..', 'strait-shadow.html'));
const html = readFileSync(htmlPath, 'utf8');
const m = html.match(/<script id="sim">([\s\S]*?)<\/script>/);
if (!m) { console.error('FAIL: no <script id="sim"> block in ' + htmlPath); process.exit(1); }
const simText = m[1];
const SIM = new Function(simText + '\nreturn StraitSim;')();
const { createSim, MISSIONS, STEP, wrap, bearing, pace, isThreat } = SIM;
const PI = Math.PI, clamp = (v, a, b) => v < a ? a : v > b ? b : v;

let failed = 0;
// One check is one printed line. Each part is [passed, text]; a failed part is marked in the line. A check with many numbers may give a
// shorter line to print when every part has passed.
function check(name, parts, brief) {
  const bad = parts.filter(p => !p[0]);
  if (bad.length) failed++;
  if (verbose) { console.log((bad.length ? 'FAIL ' : 'PASS ') + name); for (const p of parts) console.log('     ' + (p[0] ? 'ok   ' : 'FAIL ') + p[1]); }
  else if (brief && !bad.length) console.log('PASS ' + name + ': ' + brief);
  else console.log((bad.length ? 'FAIL ' : 'PASS ') + name + ': ' + parts.map(p => (p[0] ? '' : '[FAILED] ') + p[1]).join('; '));
}
const pct = x => (x * 100).toFixed(0) + '%';

/* ---------- players ---------- */
// Every scripted player uses only what a person can see: the gauges, the threat word, the sonar contacts, the map (marks, own torpedoes, pings it has
// heard), the Solution box (fire control's grade, range, course and speed for a contact, and its "may have turned" flag), the seeker view (what the
// torpedo on the wire is doing) and the layer depth. None of them reads where the other side really is or what it knows.
const strongest = (st, kind) => { let b = null; for (const c of st.contacts) if (c.kind === kind && (!b || c.sig > b.sig)) b = c; return b; };
// Ship contacts start as Unknown. The sound-signature panel shows the shaft rate first, then the blade count, then the class. A careful captain
// goes for the loudest contact known to be the wanted class; failing that he closes the loudest unknown one that could still be it and listens.
// He never fires on a contact that is not classified. (Game values from the help card: a frigate turns fast on 5 blades, the high-value ship slowly on 4.)
const could = (c, want) => c.cls ? c.cls === want : want === 'frigate' ? (!c.blades || c.blades === 5) && (!c.shaft || c.shaft > 90) : (!c.blades || c.blades === 4) && (!c.shaft || c.shaft < 90);
const pick = (st, want) => { let known = null, unk = null; for (const c of st.contacts) { if (c.kind !== 'ship' || !could(c, want)) continue; if (c.cls) { if (!known || c.sig > known.sig) known = c; } else if (!unk || c.sig > unk.sig) unk = c; } return known || unk; };
const steer = (inp, p, h, max) => { inp.rudder = clamp(-wrap(h - p.h) * 3, -(max || 1), max || 1); };
const blank = () => ({ rudder: 0, throttle: 0, depthCmd: 20, fire: false, ping: false, silent: false, decoy: false, mast: false, wire: 0, target: 0, cmd: '', arg: 0, launch: 0, enable: 0, runDepth: 0, search: 0 });
const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const mark = (st, kind) => st.marks.find(k => k.kind === kind);
// Steer the torpedo that is on the wire back onto the line from the boat to the contact.
function guide(st, inp, ship) {
  const p = st.player, t = st.torps.find(t => t.id === p.wireId);
  if (!t || !ship) return;
  const want = ship.brg + clamp(wrap(ship.brg - bearing(p.x, p.z, t.x, t.z)) * 4, -0.7, 0.7);
  inp.wire = clamp(-wrap(want - t.h) * 4, -1, 1);
}
// Run from a torpedo in the water: away from it, fast and deep, with one noisemaker for each new torpedo.
function evade(st, inp, torp, mem, decoys) {
  steer(inp, st.player, torp.brg + PI); inp.throttle = 4; inp.depthCmd = 160; inp.silent = false;
  if (decoys && torp.id !== mem.lastTorp) { mem.lastTorp = torp.id; inp.decoy = true; }
}

// Stage I. What the Solution box shows for a contact (grade, range, course, speed) and the torpedo that takes the wire orders, as the seeker view shows it.
const solutionOf = (st, c) => { const k = c ? st.tracks.find(q => q.id === c.id) : null; return k ? { k, q: k.sol } : { k: null, q: null }; };
const onWire = st => st.torps.find(t => t.id === st.player.wireId) || null;
// The torpedo settings both attackers use: a Swim-out launch, Short enable (the seeker listens early, so a target that has turned is still heard) and
// a Snake search. The torpedo is left to the course fire control gave it; only one that is searching with nothing in its seeker is steered by hand.
const presets = inp => { inp.launch = 0; inp.enable = 1; inp.runDepth = 0; inp.search = 1; };
const nurse = (st, inp, c) => { const t = onWire(st); if (t && t.phase === 'search') guide(st, inp, c); };
// First Blood, as played from Stage I on. Closes quietly on a zigzag, 0.8 rad either side of the bearing in 40 s legs, so that the bearings cross and
// fire control gets a range. Fires a pair, aimed by the solution, once the frigate is classified and the solution is Fair or better and inside 1,800 m
// (or, 4 minutes after closing with nothing better, on a Poor one from close in). Holds the wire while the torpedoes run, then clears the firing point.
function attacker() {
  return () => {
    const mem = { shots: 0, clearUntil: -1, side: 1, pulse: false, hold: false, lastTorp: 0, legT: 0, zig: 1, closeT: -1 };
    return st => {
      const p = st.player, inp = blank(), ship = pick(st, 'frigate'), torp = strongest(st, 'torp');
      const wired = st.torps.some(t => t.side === 0 && t.wire), { k, q } = solutionOf(st, ship);
      if (ship) inp.target = ship.id;
      presets(inp); nurse(st, inp, ship);
      if (torp) { evade(st, inp, torp, mem, true); mem.hold = false; return inp; }
      if (mem.hold) {
        if (wired && ship) { steer(inp, p, ship.brg, 0.7); inp.throttle = 1; inp.depthCmd = 60; return inp; }
        mem.hold = false; mem.clearUntil = st.t + 40; mem.side = -mem.side;
      }
      if (st.t < mem.clearUntil) { if (ship) steer(inp, p, ship.brg + mem.side * PI * 0.6); inp.throttle = 2; inp.depthCmd = 130; return inp; }
      if (!ship) { inp.throttle = 2; inp.depthCmd = 60; return inp; }
      if (st.t - mem.legT > 40) { mem.legT = st.t; mem.zig = -mem.zig; }
      const near = ship.sig >= 0.3;
      if (near && mem.closeT < 0) mem.closeT = st.t;
      const good = !!q && q.fit && q.r !== null && q.g >= 2 && q.r < 1800 && st.t - k.turnT > 20;
      const late = !!q && q.fit && q.g >= 1 && ship.sig >= 0.42 && mem.closeT >= 0 && st.t - mem.closeT > 240;
      steer(inp, p, ship.brg + (near ? mem.zig * 0.8 : 0));
      if (ship.sig < 0.1) { inp.throttle = 3; inp.depthCmd = 90; }
      else if (ship.sig < 0.27) { inp.throttle = 2; inp.depthCmd = 60; }
      else { inp.throttle = 1; inp.depthCmd = 60; inp.silent = p.readyT >= 2; }
      if (ship.cls === 'frigate' && (good || late) && p.readyT > 0) {
        mem.pulse = !mem.pulse; inp.fire = mem.pulse; inp.silent = false;
        if (st.stats.fired > mem.shots) { mem.shots = st.stats.fired; if (mem.shots % 2 === 0) mem.hold = true; }
      }
      return inp;
    };
  };
}
// The attack as it was played before Stage I, kept for the checks on the wire itself: nothing is selected, so the torpedoes leave along the bow, and
// they are steered down the wire by hand. Closes quietly, fires a pair from a good range, holds the wire and steers it, then clears the firing point.
// wire: 'steer' (default) or 'cut' (a hard turn straight after each pair, so the torpedoes run with no wire).
function hunter(opt) {
  opt = opt || {};
  return () => {
    const mem = { shots: 0, clearUntil: -1, side: 1, pulse: false, hold: false, cutUntil: -1, lastTorp: 0 };
    return st => {
      const p = st.player, inp = blank(), ship = pick(st, 'frigate'), torp = strongest(st, 'torp');
      const wired = st.torps.some(t => t.side === 0 && t.wire);
      if (opt.wire !== 'cut') guide(st, inp, ship);
      if (torp) { evade(st, inp, torp, mem, opt.decoys !== false); mem.hold = false; return inp; }
      if (st.t < mem.cutUntil) { inp.rudder = mem.side; inp.throttle = 2; inp.depthCmd = 60; return inp; }
      if (mem.hold) {
        if (wired && ship) { steer(inp, p, ship.brg, 0.7); inp.throttle = 1; inp.depthCmd = 60; return inp; }
        mem.hold = false; mem.clearUntil = st.t + 40; mem.side = -mem.side;
      }
      if (st.t < mem.clearUntil) {
        if (ship) steer(inp, p, ship.brg + mem.side * PI * 0.6);
        inp.throttle = 2; inp.depthCmd = 130; return inp;
      }
      if (!ship) { inp.throttle = 2; inp.depthCmd = 60; return inp; }
      steer(inp, p, ship.brg);
      if (ship.sig < 0.1) { inp.throttle = 3; inp.depthCmd = 90; }
      else if (ship.sig < 0.27) { inp.throttle = 2; inp.depthCmd = 60; }
      else { inp.throttle = 1; inp.depthCmd = 60; inp.silent = p.readyT >= 2; }
      if (ship.cls === 'frigate' && ship.sig >= 0.42 && Math.abs(wrap(ship.brg - p.h)) < 0.08 && p.readyT > 0) {
        mem.pulse = !mem.pulse; inp.fire = mem.pulse; inp.silent = false;
        if (st.stats.fired > mem.shots) {
          mem.shots = st.stats.fired;
          if (mem.shots % 2 === 0) { if (opt.wire === 'cut') { mem.cutUntil = st.t + 4; mem.clearUntil = st.t + 44; mem.side = -mem.side; } else mem.hold = true; }
        }
      }
      return inp;
    };
  };
}
// Shakedown. Does what the prompt on screen asks for, one step at a time.
function trainee() {
  let pulse = false;
  return st => {
    const p = st.player, inp = blank(), key = st.coach ? st.coach.key : '';
    inp.throttle = 2;
    if (key === 'steer') { const w = mark(st, 'waypoint'); steer(inp, p, bearing(p.x, p.z, w.x, w.z)); inp.throttle = 3; }
    else if (key === 'dive') inp.depthCmd = st.layer + 15;
    else if (key === 'scope') { inp.depthCmd = 9; inp.throttle = 1; inp.mast = p.depth <= 11; }
    else if (key === 'decoy') { inp.depthCmd = 9; pulse = !pulse; inp.decoy = pulse; }
    else if (key === 'shoot') {
      const hk = mark(st, 'hulk'), b = bearing(p.x, p.z, hk.x, hk.z), d = dist(p, hk), c = st.contacts.find(q => q.kind === 'hulk');
      if (c) inp.target = c.id;      // the periscope look gave a fix on it: fire control aims the shot. Not seen: the torpedo runs out along the bow.
      steer(inp, p, b); inp.throttle = d > 1000 ? 3 : 1;
      if (d < 1200 && Math.abs(wrap(b - p.h)) < 0.04 && !st.torps.length) { pulse = !pulse; inp.fire = pulse; }
    }
    return inp;
  };
}
// Which side of the layer a frigate's towed sonar was last heard on (true: above), from the pings on screen; null until one with a side has been heard.
// mode 'deep' or 'shallow' does not listen: it always takes the sonar to be above, or below. The boat belongs on the other side.
const listener = mode => { let up = mode === 'deep' ? true : mode === 'shallow' ? false : null;
  return st => { if (!mode) for (const h of st.heard) if (h.up !== undefined) up = h.up; return up; }; };
// just above the layer: where the boat goes when the sonar is below it
const overLayer = st => st.layer - 10;
// A player with its depth taken from the side listened for: `below` is its own depth under the layer. Running from a torpedo keeps the depth it always used.
const sided = (make, below, mode) => seed => { const inner = make(seed), ear = listener(mode);
  return st => { const inp = inner(st), up = ear(st); if (up === null || strongest(st, 'torp')) return inp; inp.depthCmd = up ? below(st) : overLayer(st); return overShoals(st, inp); }; };
// Through the Gate. Gets to the side of the layer the frigate's sonar is not on (under it until a ping says otherwise), keeps off the shoals that would push it
// up, waits south of the patrol line until the frigate has passed, and crosses astern of it. The frigate's place and direction come from its pings, which the
// boat hears and the map shows; the two ends of its patrol line are marked on the map.
function sneak(seed, mode) {
  const mem = { lastTorp: 0, decoyT: -99, f: null, dir: 0, side: 0 }, ear = listener(mode);
  return st => {
    const p = st.player, inp = blank(), exit = mark(st, 'exit'), line = mark(st, 'patrol'), torp = strongest(st, 'torp');
    const up = ear(st), hid = up === null ? p.below : (p.depth > st.layer) === up;      // hid: the layer is between the boat and the sonar
    inp.throttle = 2; inp.depthCmd = up === false ? overLayer(st) : Math.min(st.layer + 45, 150);
    const ping = st.heard[st.heard.length - 1];
    if (ping && (!mem.f || ping.t > mem.f.t)) { if (mem.f && Math.abs(ping.x - mem.f.x) > 20) mem.dir = Math.sign(ping.x - mem.f.x); mem.f = { x: ping.x, z: ping.z, t: ping.t }; }
    const lo = Math.min(line.x, line.x2), hi = Math.max(line.x, line.x2), lz = line.z + (line.z2 - line.z) * clamp((p.x - line.x) / (line.x2 - line.x), 0, 1);
    // where the frigate will be along its line some seconds from now, turning round at each end
    const ahead = s => { let x = mem.f.x + mem.dir * 6 * (st.t - mem.f.t), d = mem.dir; for (let k = 0; k < s; k += 5) { x += d * 30; if (x > hi) { x = hi; d = -1; k += 45; } else if (x < lo) { x = lo; d = 1; k += 45; } } return x; };
    let tx = exit.x, tz = exit.z;
    const south = p.z - lz;                                   // how far the boat still is south of the line
    if (south > -450 && st.enemy.level < 2) {
      let safe = false;
      if (mem.f && mem.dir && st.t - mem.f.t < 30) {
        const v = hid ? 7 : 5, t1 = Math.max(0, south - 450) / v, t2 = (south + 450) / v;
        safe = true; for (let s = t1; s <= t2; s += 5) if (Math.abs(p.x - ahead(s)) < 550) safe = false;
      }
      if (safe || south < 380) { tx = p.x; tz = lz - 700; if (hid) inp.throttle = 3; }       // clear: cross now, briskly once the layer is between
      else if (south < 700) { tx = p.x - mem.dir * 400; tz = p.z + 60; inp.throttle = 1; }           // wait: loiter south of the line, drifting astern of the frigate
      else { tx = p.x; tz = lz + 650; }                                                               // close up to the waiting line
    } else if (south < -900 && hid) inp.throttle = 3;
    let h = bearing(p.x, p.z, tx, tz);
    // steer round any shoal that would lift the boat above the layer
    const clear = a => { for (const d of [150, 300, 450]) { const x = p.x + Math.cos(a) * d, z = p.z - Math.sin(a) * d; for (const s of st.bed.shoals) { const need = s.h / Math.max(5, 125 - st.layer); if (need > 1 && Math.hypot(x - s.x, z - s.z) < s.r * Math.sqrt(Math.log(need)) + 80) return false; } } return true; };
    if (!clear(h)) { let best = null; for (const o of [0.3, 0.6, 0.9, 1.2, 1.5, 1.9]) { for (const sg of mem.side ? [mem.side] : [1, -1]) if (!best && clear(h + sg * o)) best = sg * o; if (best) break; } if (best) { mem.side = Math.sign(best); h += best; } } else mem.side = 0;
    if (st.enemy.level >= 3 && st.t - mem.decoyT > 20) { mem.decoyT = st.t; inp.decoy = true; }
    steer(inp, p, h);
    if (st.enemy.level >= 3 && mem.f) { steer(inp, p, bearing(mem.f.x, mem.f.z, p.x, p.z)); inp.throttle = 3; if (up !== false) inp.depthCmd = 150; }   // caught: open the range
    if (torp) evade(st, inp, torp, mem, true);
    return inp;
  };
}
// Shoot first: no stealth and no evasion. Charges the contact, slows to Half just before firing range so the wires hold, and fires pairs
// as soon as the contact is classified as a frigate.
function shootFirst() {
  let pulse = false;
  return st => {
    const p = st.player, inp = blank(), ship = pick(st, 'frigate');
    inp.throttle = (ship && ship.sig >= 0.3) || st.torps.some(t => t.side === 0 && t.wire) ? 2 : 3; inp.depthCmd = 40;
    if (!ship) return inp;
    steer(inp, p, ship.brg); guide(st, inp, ship);
    if (ship.cls === 'frigate' && ship.sig >= 0.42 && Math.abs(wrap(ship.brg - p.h)) < 0.1 && p.speed < 6.4) { pulse = !pulse; inp.fire = pulse; }
    return inp;
  };
}
const idle = () => () => ({});
// Random: holds each random order for one or two seconds, and sometimes sends values far out of range.
function randomPlayer(seed) {
  let a = seed >>> 0; const r = () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const wild = [NaN, Infinity, -Infinity, 1e9, -1e9, undefined, null, 'x'];
  // Stage I: a contact picked for fire control, an order to it or to a torpedo, and the torpedo settings. These come from a second generator, so the
  // older orders above are the same numbers as before Stage I. Some of them are nonsense: unknown orders, ids that do not exist, values far out of range.
  let b = (seed ^ 0x51ed270b) >>> 0; const r2 = () => { b = (Math.imul(b, 1664525) + 1013904223) >>> 0; return b / 4294967296; };
  const cmds = ['course+', 'course-', 'speed+', 'speed-', 'auto', 'restart', 'retarget', 'reject', 'next', 'weapon', '', '', '', 'constructor', '__proto__', 'fire', 7];
  // Stage J: the weapon and the attack chosen for the next shot, and orders to swap a tube or cancel a swap, from a third generator (so every older order is the
  // same number as before Stage J). With Missile chosen the random presses of Fire go through the launch gate. Some values are nonsense here too.
  let c = (seed ^ 0x2f6b9d1c) >>> 0; const r3 = () => { c = (Math.imul(c, 1664525) + 1013904223) >>> 0; return c / 4294967296; };
  let hold3 = 0, extra = {};
  let hold = 0, inp = {}, hold2 = 0, more = {};
  return st => {
    if (--hold3 <= 0) {
      hold3 = 10 + Math.floor(r3() * 60);
      extra = { weapon: r3() < 0.35 ? 1 : 0, attack: Math.floor(r3() * 2) }; const q = r3();
      if (q < 0.15) { extra.cmd = 'swap'; extra.arg = Math.floor(r3() * 2); } else if (q < 0.25) extra.cmd = 'unswap';
      if (r3() < 0.08) extra[['weapon', 'attack'][Math.floor(r3() * 2)]] = wild[Math.floor(r3() * wild.length)];
      inp = Object.assign({}, inp, extra);
    }
    if (--hold <= 0) {
      hold = 30 + Math.floor(r() * 30);
      inp = { rudder: r() * 2 - 1, throttle: Math.floor(r() * 5), depthCmd: r() * 220, fire: r() < 0.3, ping: r() < 0.1, silent: r() < 0.2, decoy: r() < 0.15, mast: r() < 0.25, wire: r() * 2 - 1 };
      if (r() < 0.08) { const k = ['rudder', 'throttle', 'depthCmd', 'wire', 'mast', 'decoy'][Math.floor(r() * 6)]; inp[k] = wild[Math.floor(r() * wild.length)]; }
      Object.assign(inp, more, extra);
    }
    if (--hold2 <= 0) {
      hold2 = 6 + Math.floor(r2() * 40);
      const cs = st && st.contacts ? st.contacts.filter(c => c.kind !== 'torp' && c.kind !== 'helo') : [], ts = st && st.torps ? st.torps.filter(t => t.side === 0) : [];
      more = { target: cs.length && r2() < 0.8 ? cs[Math.floor(r2() * cs.length)].id : Math.floor(r2() * 20000), cmd: cmds[Math.floor(r2() * cmds.length)], arg: ts.length && r2() < 0.7 ? ts[Math.floor(r2() * ts.length)].id : Math.floor(r2() * 50),
        launch: Math.floor(r2() * 2), enable: Math.floor(r2() * 3), runDepth: Math.floor(r2() * 2), search: Math.floor(r2() * 3) };
      if (r2() < 0.1) { const k = ['target', 'cmd', 'arg', 'launch', 'enable', 'runDepth', 'search'][Math.floor(r2() * 7)]; more[k] = wild[Math.floor(r2() * wild.length)]; }
      inp = Object.assign({}, inp, more, extra);
    }
    return inp;
  };
}
// Transit players for the detection check: both head for the contact and never fire.
const transit = (throttle, depth, silent) => () => st => {
  const p = st.player, inp = blank(), ship = pick(st, 'frigate');
  inp.throttle = throttle; inp.depthCmd = depth; inp.silent = silent; if (ship) steer(inp, p, ship.brg); return inp;
};
// For the torpedo checks: ping once so the other side gets a firm position. Then do nothing ('none'), run fast and deep ('run', with or without
// noisemakers), or only turn away at Half ('turn', with or without noisemakers).
const pingThen = (how, decoys) => () => {
  const mem = { lastTorp: 0 };
  return st => {
    const p = st.player, inp = blank(), torp = strongest(st, 'torp'), helo = strongest(st, 'helo');
    inp.throttle = 2; inp.depthCmd = 40; inp.ping = st.t > 2 && st.t < 3;
    if (how === 'none') return inp;
    if (how === 'turn') { if (torp) { steer(inp, p, torp.brg + PI); if (decoys && torp.id !== mem.lastTorp) { mem.lastTorp = torp.id; inp.decoy = true; } } return inp; }
    if (torp) evade(st, inp, torp, mem, decoys);
    else if (helo) { steer(inp, p, helo.brg + PI); inp.throttle = 4; inp.depthCmd = 160; }
    else if (st.t > 3) { inp.throttle = 1; inp.silent = true; inp.depthCmd = 160; }
    return inp;
  };
};
// Shoals are on the map: near one, order a depth that clears it.
const overShoals = (st, inp) => { const p = st.player; for (const s of st.bed.shoals) if (Math.hypot(p.x - s.x, p.z - s.z) < s.r * 1.6 + 200) inp.depthCmd = Math.min(inp.depthCmd, Math.max(20, 120 - s.h)); return inp; };
// Hunted. Dives under the layer and runs from the frigate, throws a noisemaker at each torpedo, and goes quiet whenever the threat word
// says they no longer hold a firm position.
function survivor() {
  const mem = { lastTorp: 0, away: null };
  return st => {
    const p = st.player, inp = blank(), ship = pick(st, 'frigate'), torp = strongest(st, 'torp');
    if (ship) mem.away = ship.brg + PI;
    inp.depthCmd = 160;
    if (torp) { evade(st, inp, torp, mem, true); return overShoals(st, inp); }
    if (mem.away !== null) steer(inp, p, mem.away);
    if (st.enemy.level >= 3) inp.throttle = 3; else { inp.throttle = 1; inp.silent = true; }
    return overShoals(st, inp);
  };
}
// Strait Shadow. The map shows the route the high-value ship is expected to take, so one bearing on it gives its place along that route,
// and its speed along the route carries that forward when the contact fades. Runs under the layer to a point off its near beam, zigzags there
// (0.6 rad either side of the bearing, 40 s legs) until fire control has a solution of Fair or better (or for 150 s), fires a pair aimed by that
// solution, holds the wire, then goes deep and opens the range from the frigates until clear.
// The raider plots any contact that could still be the high-value ship, but fires only once it is classified as that.
const byClass = (st, cls) => { let b = null; for (const c of st.contacts) if (c.kind === 'ship' && c.cls === cls && (!b || c.sig > b.sig)) b = c; return b; };
function raider() {
  const mem = { lastTorp: 0, pulse: false, shots: 0, hold: false, away: PI * 1.5, est: null, estT: 0, decoyT: -99, legT: 0, zig: 1, closeT: -1 };
  return st => {
    const p = st.player, inp = blank(), cargo = pick(st, 'cargo'), frig = byClass(st, 'frigate'), torp = strongest(st, 'torp');
    const wires = st.torps.filter(t => t.side === 0 && t.wire).length, route = mark(st, 'route');
    const L = Math.hypot(route.x2 - route.x, route.z2 - route.z), ux = (route.x2 - route.x) / L, uz = (route.z2 - route.z) / L;
    const known = !!cargo && cargo.cls === 'cargo', { q } = solutionOf(st, known ? cargo : null);
    if (known) inp.target = cargo.id;
    presets(inp); nurse(st, inp, cargo);
    if (frig) mem.away = frig.brg + PI;
    if (torp) { evade(st, inp, torp, mem, true); mem.hold = false; return overShoals(st, inp); }
    if (st.phase === 1) {
      steer(inp, p, mem.away); inp.throttle = 2; inp.depthCmd = 150;
      if (st.enemy.level >= 3) { inp.throttle = 3; if (st.t - mem.decoyT > 25) { mem.decoyT = st.t; inp.decoy = true; } }
      return overShoals(st, inp);
    }
    inp.depthCmd = Math.min(st.layer + 30, 140);
    // where the bearing crosses the route is where the ship is
    if (cargo) {
      const bx = Math.cos(cargo.brg), bz = -Math.sin(cargo.brg), den = bx * uz - bz * ux;
      if (Math.abs(den) > 0.15) { const s = ((route.x - p.x) * uz - (route.z - p.z) * ux) / den, k = ((route.x - p.x) * bz - (route.z - p.z) * bx) / den; if (s > 200) { mem.est = clamp(k, -500, L + 4000); mem.estT = st.t; } }
    }
    if (mem.hold) {
      if (wires && cargo) { steer(inp, p, cargo.brg, 0.7); inp.throttle = 1; return overShoals(st, inp); }
      mem.hold = false;
    }
    if (st.t - mem.legT > 40) { mem.legT = st.t; mem.zig = -mem.zig; }
    const close = known && cargo.sig >= 0.28;
    if (close && mem.closeT < 0) mem.closeT = st.t;
    if (close) { steer(inp, p, cargo.brg + mem.zig * 0.6); inp.throttle = 1; inp.silent = p.readyT >= 2 && !wires; }
    else if (mem.est === null) { inp.throttle = 2; if (cargo) steer(inp, p, cargo.brg); }
    else {
      // cut it off: the first point along its route that the boat can reach before the ship does, 1 km short of the route so the leading
      // frigate passes well clear. A long chase is run at Full.
      const now = mem.est + 5 * (st.t - mem.estT), side = Math.sign((p.x - route.x) * uz - (p.z - route.z) * ux) || 1;
      let tx = 0, tz = 0, a = 0;
      for (; a <= 4000; a += 100) { tx = route.x + ux * (now + a) + uz * side * 1050; tz = route.z + uz * (now + a) - ux * side * 1050; if (Math.hypot(tx - p.x, tz - p.z) / 5 <= a / 5 + 20) break; }
      steer(inp, p, bearing(p.x, p.z, tx, tz)); inp.throttle = a > 1500 ? 3 : Math.hypot(tx - p.x, tz - p.z) > 150 ? 2 : 1;
    }
    const good = !!q && q.fit && q.r !== null && q.g >= 2, late = !!q && q.fit && q.g >= 1 && st.t - mem.closeT > 150;
    if (close && (good || late) && p.readyT > 0 && wires < 2) {
      mem.pulse = !mem.pulse; inp.fire = mem.pulse; inp.silent = false;
      if (st.stats.fired > mem.shots) { mem.shots = st.stats.fired; if (mem.shots % 2 === 0) mem.hold = true; }
    }
    return overShoals(st, inp);
  };
}
// Silent Hunt. The stalker: it creeps quiet and slow at the depth the Archer's layer note gives, zigzags so its sonar can range it, fires one Deep torpedo
// on a good solution within 3 km, holds the wire, then clears off and goes again; any torpedo it hears, it runs from, deep, with a noisemaker.
const couldSub = c => c.kind === 'ship' && (c.cls ? c.cls === 'submarine' : (!c.blades || c.blades === 7));
const pickSub = st => { let known = null, unk = null; for (const c of st.contacts) { if (!couldSub(c)) continue; if (c.cls) { if (!known || c.sig > known.sig) known = c; } else if (!unk || c.sig > unk.sig) unk = c; } return known || unk; };
function stalker() {
  return () => {
    const mem = { shots: -1, pulse: false, hold: false, clearUntil: -1, side: 1, lastTorp: 0, legT: 0, zig: 1, last: null, lastT: -1e9, deepT: 0 };
    return st => {
      if (mem.shots < 0) mem.shots = st.stats.fired;      // a stalker that takes over from another player (the raider-first captain) counts only the torpedoes it fires itself
      const p = st.player, inp = blank(), torp = strongest(st, 'torp'); let sub = pickSub(st);
      if (sub) { mem.last = sub; mem.lastT = st.t; }
      const wired = st.torps.some(t => t.side === 0 && t.wire), { k, q } = solutionOf(st, sub);
      if (sub) inp.target = sub.id;
      presets(inp); inp.band = 1; nurse(st, inp, sub);
      const above = Math.max(25, st.layer - 20), below = st.layer + 30, side = sub && sub.layer ? (sub.layer === 'below' ? below : above) : (Math.floor(st.t / 150) % 2 ? below : above);
      if (torp) { evade(st, inp, torp, mem, true); mem.hold = false; return inp; }
      if (mem.hold) { if (wired && sub) { steer(inp, p, sub.brg, 0.7); inp.throttle = 1; inp.depthCmd = side; return overShoals(st, inp); } mem.hold = false; mem.clearUntil = st.t + 40; mem.side = -mem.side; }
      if (st.t < mem.clearUntil) { if (sub) steer(inp, p, sub.brg + mem.side * PI * 0.6); inp.throttle = 2; inp.depthCmd = side; return overShoals(st, inp); }
      inp.depthCmd = side;
      if (!sub) {
        // nothing heard: creep on, quiet, towards where it was last heard (or straight on), and turn now and then so the sonar's blind arc astern is covered
        if (mem.last && st.t - mem.lastT < 300) steer(inp, p, mem.last.brg); else inp.rudder = Math.floor(st.t / 90) % 3 === 0 ? 0.3 : 0;
        inp.throttle = 1; inp.silent = true; return overShoals(st, inp);
      }
      if (st.t - mem.legT > 40) { mem.legT = st.t; mem.zig = -mem.zig; }
      steer(inp, p, sub.brg + mem.zig * 0.8); inp.throttle = 1; inp.silent = p.readyT >= 1;
      const good = !!q && q.fit && q.r !== null && q.g >= 2 && q.r < 3000 && st.t - k.turnT > 20;
      if (sub.cls === 'submarine' && good && p.readyT > 0 && !wired) {
        mem.pulse = !mem.pulse; inp.fire = mem.pulse; inp.silent = false;
        if (st.stats.fired > mem.shots) { mem.shots = st.stats.fired; mem.hold = true; }
      }
      return overShoals(st, inp);
    };
  };
}
// The Convoy. The hunter is the stalker, sent first at full speed to the place on the convoy's route about 7.9 km along it, where the Archer waits, on the combat vessel's side
// (the opposite side to the frigate's post, which the opening intelligence report names: esc), and left to listen there; once it hears a submarine it is the stalker again.
// `late`: the hunter starts only after the raid, wherever the boat then is; it goes to the same point along the route, but 900 m off it on the boat's own side of the route,
// and runs at Full until 1 km short of it (the Archer has left where it waited and is on its way to the route).
function convoyHunter(late) {
  return seed => {
    const inner = stalker()(seed);
    return st => {
      const inp = inner(st), mk = mark(st, 'route'), p = st.player;
      if (!pickSub(st) && !strongest(st, 'torp') && mk) {
        const side = late ? Math.sign(p.z - mk.z) || 1 : -mk.esc, dir = mk.x2 > mk.x ? 1 : -1, wx = mk.x + dir * 7900, wz = mk.z + side * (late ? 900 : 1800), d = Math.hypot(wx - p.x, wz - p.z);
        if (d > 700) { steer(inp, p, bearing(p.x, p.z, wx, wz)); if (d > (late ? 1000 : 2200)) { inp.throttle = 4; inp.silent = false; } } else inp.rudder = Math.floor(st.t / 60) % 2 ? 0.4 : -0.4;
      }
      return inp;
    };
  };
}
// The Convoy, raider first. The raider looks like a neutral merchant, so the captain waits for the first launch the map shows as an area, closes on the newest area at full speed,
// then creeps at periscope depth with the mast up in 2 s looks until a look within the reveal range names a raider; he shoots at that contact (one torpedo at a time, aimed by the solution when
// there is one), and once the raider is out of action (or no launch has come by 15 minutes) he hunts the Archer as the sensible hunter does.
function convoyRaiderFirst() {
  return seed => {
    const inner = convoyHunter(true)(seed), mem = { shots: 0, pulse: false, legT: 0, zig: 1, lastTorp: 0 };
    return st => {
      const p = st.player, route = mark(st, 'route'), rd = st.contacts.find(c => c.kind === 'ship' && c.cls === 'raider'), torp = strongest(st, 'torp');
      const out = st.ships.some(q => q.kind === 'raider' && q.out), areas = st.airMarks || [], area = areas.length ? areas[areas.length - 1] : null;
      if (out || (!area && !rd && st.t > 900)) return inner(st);
      const inp = blank(); presets(inp);
      if (torp) { evade(st, inp, torp, mem, true); return overShoals(st, inp); }
      if (rd) {
        // the raider is known: close on it, mast up, and shoot when it is ahead; one torpedo is in the water at a time
        const { k, q } = solutionOf(st, rd), wires = st.torps.filter(t => t.side === 0).length;
        inp.target = rd.id; nurse(st, inp, rd); steer(inp, p, rd.brg); inp.throttle = 1; inp.depthCmd = 9; inp.mast = Math.floor(st.t / 3) % 2 === 0;
        const aimed = Math.abs(wrap(rd.brg - p.h)) < 0.1, ranged = !q || !q.fit || q.r === null || q.r < 1800;
        if (aimed && ranged && p.readyT > 0 && !wires) { mem.pulse = !mem.pulse; inp.fire = mem.pulse; inp.silent = false; }
        return overShoals(st, inp);
      }
      const dir = route.x2 > route.x ? 1 : -1, tx = area ? area.x : route.x + dir * 10000, tz = area ? area.z : route.z + route.esc * 2800, d = Math.hypot(tx - p.x, tz - p.z);
      steer(inp, p, bearing(p.x, p.z, tx, tz));
      if (d > 1500) { inp.throttle = 4; inp.depthCmd = 40; }
      else { inp.throttle = 1; inp.depthCmd = 9; inp.mast = Math.floor(st.t / 4) % 3 !== 0; if (st.t - mem.legT > 60) { mem.legT = st.t; mem.zig = -mem.zig; } if (d < 900) steer(inp, p, bearing(p.x, p.z, tx, tz) + mem.zig * 1.2); }
      return overShoals(st, inp);
    };
  };
}
// Free Patrol. The First Blood attack, repeated on whichever frigate is loudest.
// the First Blood, Hunted and Strait Shadow players, each listening for the sonar's side (mode 'deep': always under the layer)
const sidedFor = { firstblood: mode => sided(attacker(), st => st.layer + 30, mode), hunted: mode => sided(survivor, () => 160, mode), strait: mode => sided(raider, st => Math.min(st.layer + 30, 140), mode) };
const PLAYERS = { shakedown: trainee, gate: sneak, firstblood: sidedFor.firstblood(), hunted: sidedFor.hunted(), strait: sidedFor.strait(), patrol: attacker(), duel: stalker(), convoy: convoyHunter() };
// hold the sonar of every enemy frigate on one side of the layer (up: above it), in place and with no wait run up; to be called before each step
const holdSonar = (st, up) => { for (const s of st.ships) if (s.kind === 'frigate' && !s.convoy) s.tow = { up, mv: 0, miss: 0 }; };

/* ---------- runner ---------- */
function finite(o, path, bad) {
  if (typeof o === 'number') { if (!Number.isFinite(o)) bad.push(path); }
  else if (o && typeof o === 'object') for (const k in o) finite(o[k], path + '.' + k, bad);
}
function run(mission, seed, makePlayer, opt) {
  opt = opt || {};
  const sim = createSim({ mission, seed, difficulty: opt.difficulty || 'standard' }), st = sim.state, player = makePlayer(seed);
  // a set number of seconds, or until the mission's own clock ends it (Strait Shadow restarts its clock for the escape)
  const limit = opt.seconds ? Math.ceil(opt.seconds / STEP) + 2 : Infinity;
  const out = { result: '', t: 0, maxLevel: 0, firstOutT: -1, firstHitTakenT: -1, bad: [], error: null, ev: {} };
  try {
    const mwait = MISSIONS[mission].wait, wcap = st.timeLimit + SIM.V.torp.life + 5;      // the Convoy waits at the time limit only when the Archer is out of action and a torpedo of its is running: at most one torpedo life
    for (let i = 0; i < limit && !st.over && (st.t < st.timeLimit + 1 || (mwait && mwait({ st }) && st.t < wcap)); i++) {
      const inp = player(st); sim.step(STEP, inp);
      for (const e of sim.events) {
        out.ev[e.type] = (out.ev[e.type] || 0) + 1;
        // Stage J: how each missile ended, and what the solution lacked when a launch was refused for it
        const mk = e.type === 'mEnd' ? 'm:' + e.why : e.type === 'hit' && e.weapon === 'missile' ? 'm:hit' : '';
        if (mk) out.ev[mk] = (out.ev[mk] || 0) + 1;
        if (e.type === 'refuse' && e.what === 'missile' && e.why === 'solution') { const k = st.tracks.find(q => q.id === inp.target), why = !k || !k.sol.fit ? 'none' : k.sol.g < SIM.V.missile.grade ? 'grade' : k.sol.r === null ? 'range' : 'other'; out.ev['no:' + why] = (out.ev['no:' + why] || 0) + 1; }
        if (e.type === 'mFire' && (e.route || e.direct)) out.ev.mAsk = (out.ev.mAsk || 0) + 1;
        if (e.type === 'shipOut' && out.firstOutT < 0) out.firstOutT = e.t;
        if (e.type === 'playerHit' && out.firstHitTakenT < 0) out.firstHitTakenT = e.t;
      }
      if (opt.each) opt.each(st, sim.events);
      sim.events.length = 0;
      if (st.enemy.level > out.maxLevel) out.maxLevel = st.enemy.level;
      if (opt.checkEvery && i % opt.checkEvery === 0) finite(st, 'state', out.bad);
    }
    // the sea keeps moving behind the result card: a few seconds of that must not change the result or break anything
    if (st.over && opt.after) { const r = st.result, t = st.t; for (let i = 0; i < 150; i++) sim.step(STEP, player(st)); if (st.result !== r || st.t !== t || sim.events.length) out.bad.push('changed after the end'); }
  } catch (e) { out.error = e; }
  finite(st, 'state', out.bad);
  out.result = st.result; out.t = st.t; out.over = st.over; out.stats = st.stats; out.lost = st.dmg.lost; out.state = st;
  return out;
}
const rate = (n, f) => { let k = 0; for (let i = 0; i < n; i++) if (f(i)) k++; return k / n; };

/* ---------- checks ---------- */
const t0 = Date.now();
{
  const a = run('firstblood', 7, PLAYERS.firstblood), b = run('firstblood', 7, PLAYERS.firstblood);
  check('sim', [[!/Math\.random|\bDate\b|\bperformance\b|\bTHREE\b|\bdocument\b|\bwindow\b|requestAnimationFrame/.test(simText), 'pure and seeded'],
    [JSON.stringify(a.state) === JSON.stringify(b.state), 'same seed, same game'],
    [['constructor', '__proto__', 'toString', 'nonsense', '', null, 7].every(bad => { const s = createSim({ mission: bad, difficulty: bad, seed: 3 }); for (let i = 0; i < 90; i++) s.step(STEP, { throttle: 2 }); const bad2 = []; finite(s.state, 'state', bad2); return s.state.mission === 'firstblood' && s.state.difficulty === 'standard' && bad2.length === 0; }), 'bad names fall back']], 'pure, seeded, repeatable; bad names fall back');
}
const SEEDS = [11, 23, 37, 41, 59], table = [], graded = [];
// Stage I: the share of 40 games (seeds 500 to 539) the scripted player must win in each mission
const mRandom = {};
const PASS_MARK = { shakedown: 1, gate: 1, firstblood: 0.85, hunted: 0.7, strait: 0.8, duel: 0.6, convoy: 0.5 };
for (const id of want('missions') ? Object.keys(MISSIONS) : []) {
  const M = MISSIONS[id], player = PLAYERS[id], parts = [];
  if (M.endless) continue;
  // 1. the scripted player wins: at least the mission's pass mark over 40 seeds; and the fixed seed, and at least 4 of 5 other seeds.
  // In Hunted the six fixed seeds are printed but not counted: its pass mark is 70%, and at that rate (or at the 83% measured over 160 seeds, the same before
  // and after Stage I) six games cannot be asked to come out 1 and 4 of 5. Stage I took the old range-bias draws out of the shared random stream, so the same
  // seed now deals the other side different dice; its code and its game values are unchanged. Silent Hunt is the same: it is tuned to about 70% (the Duel plan).
  const loose = id === 'hunted' || id === 'duel' || id === 'convoy';
  const fixed = run(id, 1, player), tries = SEEDS.map(s => run(id, s, player)), wins = tries.filter(r => r.result === 'win').length;
  const won40 = rate(40, i => run(id, 500 + i, player).result === 'win'), six = fixed.result === 'win' && wins >= 4;
  parts.push([won40 >= PASS_MARK[id], 'scripted wins ' + pct(won40) + ' of 40 seeds (pass mark ' + pct(PASS_MARK[id]) + ')']);
  parts.push([six || loose, 'scripted wins ' + wins + '/5' + (fixed.result === 'win' ? '' : ' but loses seed 1') + (six ? '' : ' (' + (loose ? 'not counted in ' + M.name + '; ' : '') + [fixed].concat(tries).map((r, i) => r.result === 'win' ? '' : 'seed ' + [1].concat(SEEDS)[i] + ': ' + r.state.reason + ' at ' + Math.round(r.t) + ' s').filter(Boolean).join('; ') + ')')]);
  // 2. an idle player fails, on every one of those seeds; in Hunted, where waiting is the way to win, it must lose the boat
  // In the Convoy an idle boat survives about 1 game in 10 (the convoy gets through when the Archer misses), so six fixed seeds are not counted there:
  // it is judged over 40 seeds no balance setting was fitted to (2000 on), and at most 15% may not be lost (Nyan's call, 2026-12-04)
  const lazy = [1].concat(SEEDS).map(s => run(id, s, idle)), lazyOk = lazy.every(r => r.over && r.result === 'lose' && (id !== 'hunted' || r.lost));
  if (id === 'convoy') { const kept = rate(40, i => run(id, 2000 + i, idle).result !== 'lose');
    parts.push([kept <= 0.15, 'idle fails in ' + pct(1 - kept) + ' of 40 fresh seeds (at most 15% may not be lost; the six fixed seeds ' + (lazyOk ? 'all lost' : 'not all lost, not counted in Convoy') + ')']); }
  else parts.push([lazyOk, 'idle fails' + (id === 'hunted' ? ' (the boat is lost)' : '')]);
  // 3. fuzz: 200 random players
  let ended = 0, nan = 0, threw = 0, rwins = 0, late = 0, rm = 0, rs = 0;
  for (let s = 1; s <= 200; s++) {
    const r = run(id, 1000 + s, randomPlayer, { checkEvery: 300, after: true });
    if (r.over) ended++; if (r.bad.length) nan++; if (r.error) threw++; if (r.result === 'win') rwins++; if (r.t > r.state.timeLimit + STEP + (MISSIONS[id].wait ? SIM.V.torp.life + 5 : 0)) late++;
    rm += r.ev.mFire || 0; rs += r.ev.swap || 0;
    for (const k of Object.keys(r.ev)) if (k.indexOf('m:') === 0 || k.indexOf('no:') === 0 || k === 'mFire') mRandom[k] = (mRandom[k] || 0) + r.ev[k];
  }
  const clean = ended === 200 && nan === 0 && threw === 0 && late === 0;
  parts.push([clean, clean ? '200 random end cleanly (they launched ' + rm + ' missiles; ' + rs + ' tube swaps were ordered or begun)' : '200 random: ' + ended + ' ended, ' + late + ' late, ' + nan + ' bad states, ' + threw + ' errors']);
  check(id, parts);
  graded.push(fixed, ...tries, ...lazy);
  table.push(M.name + ' ' + (won40 * 100).toFixed(0) + '/' + (rwins / 2).toFixed(0));
}
// Free Patrol has no win: every game must end with the boat lost, and the score must be what the frigates put out of action are worth
if (want('patrol')) {
  const id = 'patrol', P = SIM.V.patrol.points, parts = [];
  const tally = (seed, mk, opt) => { const sim = createSim({ mission: id, seed }), st = sim.state, pl = mk(seed), bad = []; let pts = 0, outs = 0, err = null;
    try { for (let i = 0; i < 3600 * 30 && !st.over; i++) { sim.step(STEP, pl(st)); for (const e of sim.events) { if (e.type === 'score') pts += e.add; if (e.type === 'shipOut' && !e.neutral) outs++; } sim.events.length = 0; if (opt && i % 300 === 0) finite(st, 'state', bad); } } catch (e) { err = e; }
    finite(st, 'state', bad);
    return { st, pts, outs, seed, ok: !err && !bad.length && st.over && st.dmg.lost && /^Boat lost \(simulated\)/.test(st.reason) && st.result === 'lose' }; };
  const games = []; for (let i = 0; i < 20; i++) games.push(tally(100 + i, PLAYERS.patrol));
  // the score is the sum of what was reported: at least the base points for each frigate, less the fine for each neutral ship hit and each torpedo set off among sea life, never below zero
  const right = g => g.st.score === g.pts && g.st.stats.out === g.outs && g.pts >= Math.max(0, P * g.outs - SIM.V.neutral.fine * (g.st.stats.neutral + g.st.stats.bio)) && (g.outs || g.pts === 0);
  const outs = games.reduce((n, g) => n + g.outs, 0), exact = games.every(g => right(g));
  parts.push([outs >= 10 && exact, 'score rises with each of ' + outs + ' frigates put out in 20 games' + (exact ? '' : ' (wrong in seeds ' + games.filter(g => !(right(g))).map(g => g.seed + ': score ' + g.st.score + ', events ' + g.pts + ', out ' + g.st.stats.out + '/' + g.outs + ', neutral ' + g.st.stats.neutral + ', sea life ' + g.st.stats.bio).join('; ') + ')')]);
  const notOk = games.filter(g => !g.ok);
  parts.push([!notOk.length && [1].concat(SEEDS).every(s => { const g = tally(s, idle); return g.ok && g.st.score === 0; }), 'scripted and idle games end with the boat lost' + (notOk.length ? ' (not seeds ' + notOk.map(g => g.seed + ': t ' + Math.round(g.st.t) + ', ' + g.st.reason + ', score ' + g.st.score).join('; ') + ')' : '')]);
  let good = 0; for (let s = 1; s <= 200; s++) if (tally(1000 + s, randomPlayer, true).ok) good++;
  parts.push([good === 200, good === 200 ? '200 random end cleanly, boat lost' : '200 random: only ' + good + ' ended cleanly with the boat lost']);
  check(id, parts, 'score rises per frigate out; ends with the boat lost; 200 random end cleanly');
  graded.push(...games.map(g => ({ result: g.st.result, state: g.st })));
}
// stars: a win earns one to three, a loss none; Free Patrol earns them by score
if (want('stars')) {
  // a neutral ship hit, or a torpedo set off among sea life, costs one star (never in Free Patrol, where it costs points)
  const wrong = graded.filter(r => { const g = r.state.grade, n = g ? g.stars : -1, st = r.state, hits = st.stats.neutral + st.stats.bio, fine = hits > 0 && st.mission !== 'patrol' ? 1 : 0;
    if (!g || g.lines.length !== 3 || n !== Math.max(0, g.lines.filter(l => l.ok).length - fine) || !!g.penalty !== hits > 0) return true;
    if (st.mission === 'patrol') return n !== (st.score >= 1200 ? 3 : st.score >= 500 ? 2 : st.score >= 100 ? 1 : 0); return r.result === 'win' ? !(n >= 1 - fine && n <= 3 - fine) : n !== 0; });
  const hitN = graded.filter(r => r.state.stats.neutral > 0).length, hitB = graded.filter(r => r.state.stats.bio > 0).length;
  check('stars', [[!wrong.length, 'a win earns 1 to 3, a loss 0, in ' + graded.length + ' games (' + hitN + ' with a neutral ship hit, ' + hitB + ' with sea life hit)' + (wrong.length ? ': wrong in ' + wrong.map(r => r.state.mission + ' seed ' + r.state.seed).join(', ') : '')]], 'win 1 to 3, loss 0, in ' + graded.length + ' games');
}
// balance, all on First Blood unless said
if (want('balance')) {
  const N = 40, id = 'firstblood', parts = [];
  const sf = []; for (let i = 0; i < N; i++) sf.push(run(id, 300 + i, shootFirst));
  const sfWin = sf.filter(r => r.result === 'win').length / N;
  parts.push([sfWin >= 0.6, 'shoot at first contact wins ' + pct(sfWin)]);
  const hitRate = (mk, n) => rate(n || N, i => run(id, 700 + i, mk, { seconds: 240 }).stats.taken > 0);
  const passive = hitRate(pingThen('none')), evading = hitRate(pingThen('run', false));
  parts.push([passive >= 0.6 && evading <= 0.4, 'tracked boat hit: idle ' + pct(passive) + ', running deep ' + pct(evading)]);
  const found = mk => rate(200, i => run(id, 900 + i, mk, { seconds: 420 }).maxLevel >= 2);
  const loud = found(transit(3, 20, false)), quiet = found(transit(1, 160, true));
  parts.push([loud >= quiet + 0.3 && quiet >= 0.15 && quiet <= 0.35, 'located: fast and shallow ' + pct(loud) + ', silent and deep ' + pct(quiet)]);
  // noisemakers: the same weak evasion (only turning away at Half) with and without them
  const bare = hitRate(pingThen('turn', false), 100), decoyed = hitRate(pingThen('turn', true), 100);
  parts.push([decoyed <= bare - 0.2, 'hit without noisemakers ' + pct(bare) + ', with ' + pct(decoyed)]);
  // wire: the same attack with the wire held and steered, and with the wire cut straight after firing
  const shots = mk => { let f = 0, h = 0, w = 0; for (let i = 0; i < 100; i++) { const r = run(id, 1300 + i, mk); f += r.stats.fired; h += r.stats.hits; if (r.result === 'win') w++; } return { per: h / Math.max(1, f), win: w / 100 }; };
  const held = shots(hunter({ wire: 'steer' })), cut = shots(hunter({ wire: 'cut' }));
  parts.push([held.per >= cut.per + 0.15 && held.win > cut.win, 'hits per torpedo: wire held ' + pct(held.per) + ', cut ' + pct(cut.per)]);
  // layer: the frigate's own sonar, held on one side of the layer and then the other, against a boat crossing its line at Slow just above or just below it
  // (Through the Gate, where the helicopter starts on deck), and the helicopter's dipping sonar against a boat that pinged once and then creeps just above or below it
  const cross = (up, off) => rate(100, i => run('gate', 1500 + i, () => st => { holdSonar(st, up); const inp = blank(), ex = mark(st, 'exit'); inp.throttle = 1; inp.depthCmd = st.layer + off; steer(inp, st.player, bearing(st.player.x, st.player.z, ex.x, ex.z)); return inp; }, { seconds: 420 }).maxLevel >= 3);
  const dips = off => { let close = 0, fix = 0; for (let i = 0; i < 100; i++) { const sim = createSim({ mission: id, seed: 1700 + i }), st = sim.state; for (let n = 0; n < 9000 && !st.over; n++) { const inp = blank(), f0 = st.enemy.fixAge; inp.throttle = 1; inp.depthCmd = st.layer + off; inp.ping = st.t > 2 && st.t < 3; inp.silent = st.t > 3; sim.step(STEP, inp); for (const e of sim.events) if (e.type === 'ping' && e.src === 'dip' && e.d < 650) { close++; if (st.enemy.fixAge < f0 && st.enemy.fixAge < 0.1) fix++; } sim.events.length = 0; } } return fix / Math.max(1, close); };
  const upUp = cross(true, -12), upDown = cross(true, 12), downDown = cross(false, 12), downUp = cross(false, -12), dipUp = dips(-12), dipDown = dips(12);
  parts.push([upUp >= upDown + 0.2 && downDown >= downUp + 0.2, 'sonar above the layer: the frigate tracks a crossing above it ' + pct(upUp) + ', below ' + pct(upDown) + '; sonar below: below ' + pct(downDown) + ', above ' + pct(downUp)]);
  parts.push([dipDown >= 0.5 && dipDown >= 0.7 * dipUp, 'dipping sonar fixes a boat above the layer ' + pct(dipUp) + ', below ' + pct(dipDown)]);
  // search: the boat is put 4 km from the frigate (staged), pings once or not at all, then creeps away silent. Does the frigate come over 1 km closer to that spot within 3 minutes?
  const closes = ping => rate(100, i => { const sim = createSim({ mission: id, seed: 1900 + i }), st = sim.state, s = st.ships[0], p = st.player; p.x = s.x + 4000; p.z = s.z; const x0 = p.x, z0 = p.z; let dmin = 4000; for (let n = 0; n < 5400 && !st.over; n++) { const inp = blank(); inp.throttle = 1; inp.depthCmd = 160; inp.silent = st.t > 3; inp.ping = ping && st.t > 2 && st.t < 3; sim.step(STEP, inp); sim.events.length = 0; dmin = Math.min(dmin, Math.hypot(s.x - x0, s.z - z0)); } return dmin < 3000; });
  const drawn = closes(true), undrawn = closes(false);
  parts.push([drawn >= 0.6 && undrawn <= 0.3, 'frigate closes on a ping from 4 km ' + pct(drawn) + ', unpinged ' + pct(undrawn)]);
  // periscope: a short look is a small risk, a long one is very likely seen
  const seen = look => rate(200, i => { const sim = createSim({ mission: id, seed: 2100 + i }), st = sim.state; let up = 0, got = false; for (let n = 0; n < 6000 && !st.over && up < look * 30; n++) { const inp = blank(); inp.throttle = 1; inp.depthCmd = 9; inp.mast = st.t >= 60; if (inp.mast) up++; sim.step(STEP, inp); for (const e of sim.events) if (e.type === 'mastSeen') got = true; sim.events.length = 0; } return got; });
  const quick = seen(3), long = seen(20);
  parts.push([quick <= 0.12 && long >= 0.5, 'mast seen in a 3 s look ' + pct(quick) + ', 20 s ' + pct(long)]);
  check('balance', parts, parts.length + ' measured rules hold (-v lists them)');
}
// The frigate's towed sonar (the towed sonar plan, PR 1). Each rule is staged in First Blood with the helicopter and the shoals taken away, the frigate held in
// one place at a set speed and the boat put where the rule needs it. A rule that could come out differently on the two sides is run from both.
if (want('towed')) {
  const V = SIM.V, T = V.tow, parts = [], SIDES = [true, false], side = up => up ? 'above' : 'below';
  const both = f => SIDES.map(f), all = (a, f) => a.every(f);
  const blankPic = () => ({ base: 0, level: 0, x: 0, z: 0, err: 0, age: 0, fixAge: 0, cues: 0 });
  // w.v: the frigate's speed; w.d: how far east of it the boat is held; w.depth: the boat's depth; w.hunt: whether its side has an area to search, 3 km east of it
  const stage = (up, o) => { o = o || {}; const sim = createSim({ mission: 'firstblood', seed: o.seed || 3 }), st = sim.state, p = st.player, s = st.ships.find(q => q.kind === 'frigate');
    st.bed.shoals.length = 0; st.helos.length = 0; if (up !== null) s.tow = { up, mv: 0, miss: 0 };
    const w = { sim, st, p, s, X: s.x, Z: s.z, v: 5, d: 30000, depth: up === false ? st.layer + 10 : st.layer - 10, hunt: true, ev: [] };
    w.step = inp => { s.x = w.X; s.z = w.Z; s.speed = w.v; p.x = w.X + w.d; p.z = w.Z; p.depth = p.depthCmd = w.depth; p.speed = 0; p.vd = 0;
      const e = st.enemy; if (w.hunt) { e.base = Math.max(e.base, 2); e.x = w.X + 3000; e.z = w.Z; e.err = 400; e.age = 0; } else e.base = e.level = 0;
      sim.step(STEP, Object.assign({ throttle: 0, depthCmd: w.depth }, inp)); const got = sim.events.slice(); w.ev.push(...got); sim.events.length = 0; return got; };
    w.run = (secs, each) => { for (let i = 0; i < Math.round(secs * 30); i++) { w.step(); if (each) each(i); } };
    // seconds of running until f is true, or -1
    w.until = (max, f) => { for (let i = 1; i <= Math.round(max * 30); i++) { w.step(); if (f()) return i * STEP; } return -1; };
    w.pings = () => w.ev.filter(e => e.type === 'ping' && e.src === 'ship' && e.id === s.id).length;
    // a shoal under the frigate that leaves this much water below the layer
    w.shoal = room => { st.bed.shoals.length = 0; st.bed.shoals.push({ x: w.X, z: w.Z, r: 800, h: sim.seabed(w.X, w.Z) - (st.layer + room) }); };
    return w; };
  // of so many listening passes by a ship's own sensors, how many pick the boat up: the boat d metres off, `off` round from the bow, with noise 1
  const heard = (w, s, d, off, below, n) => { const p = w.p; p.x = s.x + Math.cos(s.h + off) * d; p.z = s.z - Math.sin(s.h + off) * d; p.depth = 30; p.below = below; p.noise = 1; p.mask = 0; p.mast = false;
    let k = 0; for (let i = 0; i < n; i++) { const tr = blankPic(); w.sim.pictures.shipSense(s, tr, false, d, 1); if (tr.base) k++; } return k; };

  { const r = both(up => { const quiet = (v, mv) => { const w = stage(up); w.v = v; if (mv) w.s.tow.mv = mv; w.run(T.move - 0.2); return w.pings(); };
      const c = stage(up); c.s.tow.mv = T.move; c.run(T.move + 2);
      return { sprint: quiet(13, 0), flee: quiet(14, 0), changing: quiet(5, T.move), working: quiet(11, 0), after: c.pings(), flipped: c.s.tow.up === !up && c.s.tow.mv === 0 }; });
    parts.push([all(r, q => q.sprint === 0 && q.flee === 0 && q.changing === 0 && q.working > 0 && q.after > 0 && q.flipped), 'no ping at 13 or 14 m/s or while changing depth, from either side (pings sprinting/fleeing/changing: ' + r.map(q => q.sprint + '/' + q.flee + '/' + q.changing).join(', ') + '; at 11 m/s ' + r.map(q => q.working).join(', ') + '; after the change ' + r.map(q => q.after).join(', ') + ')']); }
  { // listening reach, noise 1: the full reach is V.sonar.hull, so a tenth of it is 320 m whatever the speed
    const tenth = V.sonar.hull * T.deaf;
    const r = both(up => { const w = stage(up), s = w.s; const at = (v, mv, d) => { s.speed = v; s.tow.mv = mv; return heard(w, s, d, 0, !up, 1000); };
      const deaf = [[13, 0], [14, 0], [11.6, 0], [0, 10]].map(([v, mv]) => [at(v, mv, tenth - 20), at(v, mv, tenth + 5)]);
      return { deaf, near: at(11, 0, tenth + 20), far: at(11, 0, V.sonar.hull * (1.15 - 0.065 * 11) + 5) }; });
    parts.push([all(r, q => all(q.deaf, d => d[0] > 0 && d[1] === 0) && q.near > 0 && q.far === 0), 'too fast or changing depth, listening reaches ' + tenth.toFixed(0) + ' m, a tenth of the basic reach (heard at ' + (tenth - 20) + ' m and not at ' + (tenth + 5) + ' m: ' + r.map(q => q.deaf.map(d => d[0] + '/' + d[1]).join(' ')).join(', ') + '); at 11 m/s today\'s reach for the speed (' + r.map(q => q.near + '/' + q.far).join(', ') + ')']); }
  { // across the layer: listening keeps the share V.layer.hull, whichever side the sonar is on
    const full = V.sonar.hull * (1.15 - 0.065 * 5), r = both(up => { const w = stage(up), s = w.s; s.speed = 5;
      return [heard(w, s, full * V.layer.hull - 40, 0, up, 1000), heard(w, s, full * V.layer.hull + 5, 0, up, 1000), heard(w, s, full * V.layer.hull + 60, 0, !up, 1000)]; });
    parts.push([all(r, q => q[0] > 0 && q[1] === 0 && q[2] > 0), 'across the layer from the sonar listening reaches ' + pct(V.layer.hull) + ' as far, both ways up (inside, outside, and the same range on the sonar\'s side: ' + r.map(q => q.join('/')).join(', ') + ')']); }
  { const r = both(up => { const w = stage(up), s = w.s; s.speed = 5; const d = V.sonar.hull * (1.15 - 0.065 * 5) * 0.5; return [heard(w, s, d, 0, !up, 1000), heard(w, s, d, PI, !up, 1000)]; });
    const w = stage(true), s = w.s, d = V.sonar.hull * (1.15 - 0.065 * 5) * 0.5; s.speed = 5;
    const old = ['frigate', 'mrcv'].map(kind => { const f = Object.assign({}, s, { kind, convoy: true, tow: undefined }); return [heard(w, f, d, 0, false, 1000), heard(w, f, d, PI, false, 1000)]; });
    parts.push([all(r, q => q[0] > 100 && q[1] > q[0] * 0.8) && all(old, q => q[0] > 100 && q[1] === 0), 'a boat astern of an enemy frigate is heard as well as one ahead (ahead/astern ' + r.map(q => q.join('/')).join(', ') + '); the friendly frigate and the MRCV are still deaf there (' + old.map(q => q.join('/')).join(', ') + ')']); }
  { const r = both(up => { const w = stage(up); w.v = 13; w.run(31.5); const before = w.pings(); w.v = 5; const slow = w.until(3, () => w.pings() > before);
      const c = stage(up); c.s.tow.mv = T.move; c.s.pingT = 1.5; c.until(T.move + 2, () => c.s.tow.mv === 0); const n = c.pings(); const after = n ? 0 : c.until(3, () => c.pings() > 0);
      return { before, slow, after }; });
    parts.push([all(r, q => q.before === 0 && q.slow >= 0 && q.slow <= 1 && q.after >= 0 && q.after <= 1), 'the due ping waits and goes out within 1 s of the ship slowing (' + r.map(q => q.slow.toFixed(2) + ' s').join(', ') + ') or of a change ending (' + r.map(q => q.after.toFixed(2) + ' s').join(', ') + ')']); }
  { let up = 0; const N = 400; for (let seed = 1; seed <= N; seed++) { const sim = createSim({ mission: 'firstblood', seed }), s = sim.state.ships.find(q => q.kind === 'frigate'); sim.step(STEP, {}); if (s.tow && s.tow.up) up++; }
    parts.push([up >= 0.4 * N && up <= 0.6 * N, 'the starting side over ' + N + ' seeds: above ' + pct(up / N) + ', below ' + pct(1 - up / N) + ' (40 to 60%)']); }
  { // the starting side has a random stream of its own: with the sonar fitted or not, the frigate's sprints and drifts (drawn from the main stream) come at the same moments
    const legs = (seed, fit) => { const was = T.fit; T.fit = fit; const w = stage(null, { seed }); let t = '', on = null; w.run(120, i => { if (w.s.sprint !== on) { on = w.s.sprint; t += i + (on ? 's ' : 'd '); } }); T.fit = was; return { t, tow: !!w.s.tow }; };
    let same = 0, turns = 99; for (let seed = 1; seed <= 8; seed++) { const a = legs(seed, true), b = legs(seed, false); if (a.t === b.t && a.tow && !b.tow) same++; turns = Math.min(turns, a.t.split(' ').length - 1); }
    parts.push([same === 8 && turns >= 4, 'drawing the starting side disturbs no other draw: the frigate sprints and drifts at the same moments with the sonar fitted or not (' + same + ' of 8 games of 120 s, at least ' + turns + ' legs each)']); }
  { // the same games with an unheard boat deep and shallow: the sides chosen, second by second, are the same
    let same = 0, least = 99; const starts = { true: 0, false: 0 };
    for (let seed = 1; seed <= 12; seed++) { const trace = depth => { const w = stage(null, { seed }); w.depth = depth; let t = '', n = 0, was = 0;
        w.run(300, i => { const q = w.s.tow; if (q.mv > 0 && !was) n++; was = q.mv > 0; if (i % 30 === 0) t += (q.up ? 'a' : 'b') + (q.mv > 0 ? '*' : ''); }); return { t, n }; };
      const a = trace(20), b = trace(150); starts[a.t[0] === 'a']++; if (a.t === b.t) same++; least = Math.min(least, a.n); }
    parts.push([same === 12 && least >= 2 && starts.true > 0 && starts.false > 0, 'the choice of side is the same for an unheard boat at 20 m and at 150 m (' + same + ' of 12 games of 300 s; each changed side at least ' + least + ' times; ' + starts.true + ' started above, ' + starts.false + ' below)']); }
  { const r = both(up => { const w = stage(up); const wait = w.until(60, () => w.s.tow.mv > 0), during = w.s.tow.up === up, took = w.until(60, () => w.s.tow.mv === 0);
      const done = w.s.tow.up === !up && w.s.tow.miss === 0, again = w.until(60, () => w.s.tow.mv > 0);
      const d = stage(up); d.v = 13; d.run(100); const deaf = d.s.tow.miss === 0 && d.s.tow.mv === 0;
      const n = stage(up); n.hunt = false; n.run(200); const idle = n.s.tow.up === up && n.s.tow.mv === 0 && n.s.tow.miss === 0;
      const e = stage(up); e.run(30); const had = e.s.tow.miss; e.hunt = false; e.step(); const ended = e.s.tow.miss;
      return { wait, took, during, done, again, deaf, idle, had, ended }; });
    parts.push([all(r, q => Math.abs(q.wait - T.wait) < 0.2 && Math.abs(q.took - T.move) < 0.2 && q.during && q.done && Math.abs(q.again - T.wait) < 0.2), 'hunting and finding nothing it changes after ' + r.map(q => q.wait.toFixed(1)).join(', ') + ' s, the change takes ' + r.map(q => q.took.toFixed(1)).join(', ') + ' s with the old side until it is done, and the next comes ' + r.map(q => q.again.toFixed(1)).join(', ') + ' s later']);
    parts.push([all(r, q => q.deaf && q.idle && q.had > 25 && q.ended === 0), '100 s too fast counts for nothing, 200 s with nothing to hunt keeps the side, and the hunt ending restarts the count (from ' + r.map(q => q.had.toFixed(0)).join(', ') + ' to ' + r.map(q => q.ended.toFixed(0)).join(', ') + ')']); }
  { // what restarts the 40 seconds. Each is brought about after 20 s of counting; the ship's own ping is stopped unless it is the thing tried
    const count = up => { const w = stage(up); w.run(20); return w; };
    const listen = both(up => { const w = count(up); w.d = 60; w.s.pingT = 1e9; const had = w.s.tow.miss, n = w.pings(); return { had, t: w.until(12, () => w.s.tow.miss < 1.5), pings: w.pings() - n }; });
    const echo = both(up => { const run = ping => { const w = count(up); w.d = 900; if (!ping) w.s.pingT = 1e9; const n = w.pings(); const t = w.until(15, () => { w.s.pingT = ping ? Math.min(w.s.pingT, 2) : 1e9; return w.s.tow.miss < 1; }); return { t, pings: w.pings() - n }; }; return { on: run(true), off: run(false) }; });
    // a launch: the boat across the layer and 900 m off, out of the listening reach even with the noise of the tube
    const launch = (up, v, d) => { let n = 0, reset = 0, missed = 0, kept = 0;
      for (let seed = 1; seed <= 12; seed++) { const w = stage(up, { seed }); w.run(20); w.s.pingT = 1e9; w.v = v; w.d = d; w.depth = up ? w.st.layer + 10 : w.st.layer - 10; const had = w.s.tow.miss; w.step({ fire: true });
        if (w.s.fleeT > 0) { n++; if (w.s.tow.miss < 0.1) reset++; } else { missed++; if (w.s.tow.miss >= had) kept++; } } return { n, reset, missed, kept }; };
    const work = both(up => launch(up, 5, 900)), sprint = both(up => launch(up, 13, 300)), close = both(up => launch(up, 13, 100));
    parts.push([all(listen, q => q.had > 19 && q.t >= 0 && q.pings === 0), 'the count restarts when its own listening finds the boat (' + listen.map(q => q.had.toFixed(0) + ' s, restarted in ' + q.t.toFixed(1)).join(', ') + ' s)']);
    parts.push([all(echo, q => q.on.t >= 0 && q.on.pings > 0 && q.off.t < 0), 'when its own ping is plotted on the boat (900 m off, out of listening reach: restarted in ' + echo.map(q => q.on.t.toFixed(1)).join(', ') + ' s after ' + echo.map(q => q.on.pings).join(', ') + ' ping(s); with no ping ' + echo.map(q => q.off.t < 0 ? 'not' : 'RESTARTED').join(', ') + ')']);
    parts.push([all(work, q => q.n > 0 && q.reset === q.n && q.kept === q.missed), 'and when it hears the boat\'s launch (' + work.map(q => q.reset + ' of ' + q.n + ' heard at 900 m').join(', ') + ')']);
    parts.push([all(sprint, q => q.n === 0) && all(close, q => q.n > 0 && q.reset === q.n), 'a sprinting frigate hears a launch only from very close (at 300 m ' + sprint.map(q => q.n + ' of 12').join(', ') + '; at 100 m ' + close.map(q => q.n + ' of 12').join(', ') + ')']); }
  { // what does not restart it: every step is watched, and the count (put back to 10 whenever it nears 30, so that no change comes) must never fall
    const watch = (up, set, each, seen) => { const w = stage(up); set(w); w.run(1); let n = 0, fell = 0;
      for (let i = 0; i < 400 * 30 && n < 5; i++) { if (w.s.tow.miss > 30) w.s.tow.miss = 10; each(w); const had = w.s.tow.miss, got = w.step(w.inp); if (seen(w, got)) n++; if (w.s.tow.miss < had) fell++; } return { n, fell }; };
    const fixed = w => w.st.enemy.fixAge < 0.05;
    const cases = {
      mast: up => watch(up, w => { w.d = 2000; w.depth = 9; w.inp = { mast: true }; }, w => { w.s.pingT = 1e9; }, (w, got) => got.some(e => e.type === 'mastSeen')),
      radar: up => watch(up, w => { w.d = 3000; w.depth = 0; }, w => { w.s.pingT = 1e9; }, fixed),
      torpedo: up => watch(up, w => { w.inp = { fire: true }; w.step(w.inp); w.inp = {}; }, w => { w.s.pingT = 1e9; w.s.threat = 0; for (const t of w.st.torps) { t.x = w.X + 600; t.z = w.Z; t.life = 90; t.run = 0; } }, (w, got) => got.some(e => e.type === 'shipEvade')),
      noisemaker: up => watch(up, w => { w.st.decoys.push({ id: 990001, side: 0, x: w.X + 400, z: w.Z, depth: 20, life: 1e9 }); }, w => { w.s.pingT = 1e9; w.st.enemy.x = 0; }, w => Math.abs(w.st.enemy.x - w.X - 400) <= 80),
      'the boat\'s own ping': up => watch(up, w => { w.d = 3000; w.inp = {}; }, w => { w.s.pingT = 1e9; w.p.pingCd = 0; w.inp = { ping: w.st.tick % 60 === 0 }; }, fixed)
    };
    const got = Object.keys(cases).map(k => ({ k, r: both(cases[k]) }));
    parts.push([all(got, q => all(q.r, x => x.n >= 3 && x.fell === 0)), 'the count does not restart for ' + got.map(q => q.k + ' (' + q.r.map(x => x.n + ' times, fell ' + x.fell).join('; ') + ')').join(', ')]); }
  { // an echo off a noisemaker: the boat 1,500 m off with its noisemaker 300 m beyond it, out of the noisemaker's pull on the listening
    const r = both(up => { let boat = 0, decoy = 0, bad = 0;
      const w = stage(up); w.d = 1500; w.st.decoys.push({ id: 990002, side: 0, x: w.X + 1800, z: w.Z, depth: 20, life: 1e9 });
      for (let i = 0; i < 900 * 30 && (boat < 3 || decoy < 3); i++) { if (w.s.tow.miss > 30) w.s.tow.miss = 10; w.s.pingT = Math.min(w.s.pingT, 2); const had = w.s.tow.miss; w.step(); const e = w.st.enemy;
        if (e.fixAge >= 0.05) continue;
        if (Math.abs(e.x - w.X - 1500) < 80) { boat++; if (w.s.tow.miss >= 1) bad++; } else if (Math.abs(e.x - w.X - 1800) < 80) { decoy++; if (w.s.tow.miss < had) bad++; } }
      return { boat, decoy, bad }; });
    parts.push([all(r, q => q.boat >= 3 && q.decoy >= 3 && q.bad === 0), 'an echo off a noisemaker does not restart it, the boat\'s own echo does (' + r.map(q => q.boat + ' on the boat, ' + q.decoy + ' on the noisemaker, ' + q.bad + ' wrong').join('; ') + ')']); }
  { // a noisemaker draws a sprinting frigate less
    const lured = (up, v) => { const w = stage(up); w.v = v; w.st.decoys.push({ id: 990003, side: 0, x: w.X + 350, z: w.Z, depth: 20, life: 1e9 }); let n = 0;
      w.run(60, () => { w.s.pingT = 1e9; if (Math.abs(w.st.enemy.x - w.X - 350) <= 80) n++; }); return n; };
    const r = both(up => [lured(up, 5), lured(up, 13)]);
    parts.push([all(r, q => q[0] > 0 && q[1] === 0), 'a noisemaker 350 m off pulls a working frigate and not a sprinting one (steps pulled ' + r.map(q => q.join('/')).join(', ') + ')']); }
  { // shoals. No room below the layer: up it comes, and stays until there is room and the wait has run out without a find
    const r = both(up => { const w = stage(up); w.shoal(0); w.hunt = false; w.run(T.move + 1); const raised = w.s.tow.up && w.s.tow.mv === 0;
      w.hunt = true; let moved = 0; w.run(150, () => { if (w.s.tow.mv > 0) moved++; }); w.st.bed.shoals.length = 0; const lower = w.until(2, () => w.s.tow.mv > 0), down = w.until(T.move + 1, () => w.s.tow.mv === 0) >= 0 && !w.s.tow.up;
      const n = stage(true); n.shoal(0); n.run(100); n.hunt = false; n.step(); n.st.bed.shoals.length = 0; let stirred = 0; n.run(100, () => { if (n.s.tow.mv > 0) stirred++; });
      const early = stage(true); early.shoal(0); early.run(20); early.st.bed.shoals.length = 0; const rest = early.until(60, () => early.s.tow.mv > 0);
      return { raised, moved, lower, down, stirred, rest }; });
    parts.push([all(r, q => q.raised && q.moved === 0 && q.lower >= 0 && q.lower < 0.1 && q.down), 'over a shoal the sonar is raised and not lowered (from either side: raised ' + r.map(q => q.raised).join(', ') + ', changes begun there in 150 s of hunting ' + r.map(q => q.moved).join(', ') + '); with the wait run out it goes down ' + r.map(q => q.lower.toFixed(2)).join(', ') + ' s after there is room']);
    parts.push([all(r, q => q.stirred === 0 && Math.abs(q.rest - (T.wait - 20)) < 0.2), 'with nothing to hunt it stays up when room returns, and with 20 s of the wait run it goes down ' + r.map(q => q.rest.toFixed(1)).join(', ') + ' s later']);
    const edge = [-0.5, 0.5].map(d => { const w = stage(false); w.hunt = false; w.shoal(T.room + d); w.step(); return w.s.tow.mv > 0; });
    const mid = stage(true); mid.until(60, () => mid.s.tow.mv > 0); mid.run(T.move / 2); mid.shoal(0); const fin = mid.until(T.move, () => mid.s.tow.mv === 0), wasDown = !mid.s.tow.up; mid.step(); const back = mid.s.tow.mv > 0; mid.run(T.move + 1);
    parts.push([T.below < T.room && edge[0] && !edge[1], 'room is ' + T.room + ' m of water below the layer (half a metre less raises it: ' + edge[0] + '; half a metre more does not: ' + !edge[1] + '), and the sonar hangs ' + T.below + ' m below']);
    parts.push([fin >= 0 && Math.abs(fin - T.move / 2) < 0.2 && wasDown && back && mid.s.tow.up, 'a shoal reached half way down: the change finishes (' + fin.toFixed(1) + ' s more, below ' + wasDown + ') and the sonar comes up again (' + mid.s.tow.up + ')']); }
  { const r = both(up => ['out', 'removed'].map(how => { const w = stage(up); w.s.tow.mv = T.move / 2; if (how === 'out') w.s.out = true; else w.sim.api.removeShip(w.s); w.run(90);
      return { still: w.s.tow.mv === T.move / 2 && w.s.tow.up === up, pings: w.pings() }; }));
    parts.push([all(r, q => all(q, x => x.still && x.pings === 0)), 'put out of action or removed half way through a change, it stops changing and never pings again (' + r.map(q => q.map(x => x.still + ' ' + x.pings).join('/')).join(', ') + ')']); }
  { // what a ping carries: from either side, with the boat above, below and level with the layer
    const r = both(up => [-10, 10, 0].map(off => { const w = stage(up); w.d = 2000; w.depth = w.st.layer + off; w.until(20, () => w.pings() > 0); const e = w.ev.find(q => q.type === 'ping' && q.src === 'ship'), h = w.st.heard.find(q => q.src === 'ship');
      return !!e && !!h && e.up === up && e.muffled === ((off > 0) === up) && e.sd === w.st.layer + (up ? -T.above : T.below) && h.up === up && h.ship === w.s.id; }));
    parts.push([all(r, q => all(q, x => x)), 'a ping from the towed sonar says its side, muffled or clear (level with the layer counts as above) and its depth, and the heard entry its ship and side (' + r.map(q => q.join(' ')).join(', ') + ')']); }
  { // many helicopters pinging do not push a frigate's last ping out of the log before its 40 seconds are up
    const r = both(up => { const g = createSim({ mission: 'hunted', seed: 1 }), st = g.state, f = st.ships.find(q => q.kind === 'frigate'), p = st.player; g.step(STEP, {}); f.tow.up = up; f.guard = true; f.speed = 5; f.pingT = 0; p.x = f.x + 2000; p.z = f.z; g.step(STEP, {});
      const mine = () => st.heard.filter(h => h.ship === f.id), had = mine().length; let dips = 0; f.pingT = 1e9;
      for (let i = 0; i < 40; i++) { for (const h of st.helos) { h.phase = 'dip'; h.pt = 0; h.pingT = 0; h.x = p.x + 1500; h.z = p.z; } g.events.length = 0; g.step(STEP, {}); dips += g.events.filter(e => e.type === 'ping' && e.src === 'dip').length; }
      const kept = mine().length, size = st.heard.length, order = st.heard.every((h, i) => !i || h.t >= st.heard[i - 1].t); st.t += 41; for (let i = 0; i < 30; i++) g.step(STEP, {}); return { had, dips, kept, size, order, gone: mine().length }; });
    parts.push([all(r, q => q.had === 1 && q.dips > 30 && q.kept === 1 && q.size <= 24 && q.order && q.gone === 0), 'a frigate\'s last ping stays in the log for its 40 seconds through ' + r.map(q => q.dips).join(', ') + ' newer helicopter pings (kept ' + r.map(q => q.kept).join(', ') + ' of a log of ' + r.map(q => q.size).join(', ') + ', then gone)']); }
  { // every other source carries none of it: in the Convoy with its escorts searching, a mission with a helicopter, and with the sonar not fitted
    const KEYS = ['up', 'muffled', 'sd'], seen = {}; let bad = 0, entries = 0;
    const listen = (sim, secs, inp, tag) => { const st = sim.state; for (let i = 0; i < secs * 30 && !st.over; i++) { if (st.friend) st.friend.threatened = true; sim.step(STEP, inp(st));
        for (const e of sim.events) if (e.type === 'ping' && e.src !== 'own') { const k = tag + ' ' + e.src + (e.fr ? ' friendly' : ''); seen[k] = (seen[k] || 0) + 1; if (KEYS.some(q => q in e)) bad++; }
        sim.events.length = 0; for (const h of st.heard) { entries++; if ('ship' in h || 'up' in h) bad++; } } };
    for (let seed = 1; seed <= 3; seed++) { const g = createSim({ mission: 'convoy', seed }), st = g.state, f = st.ships.find(q => q.kind === 'frigate'); listen(g, 300, () => { st.player.x = f.x + 2000; st.player.z = f.z; return { depthCmd: 100 }; }, 'convoy'); if (f.tow) bad++; }
    // a frigate marked a friend's after it is made, as two older checks do, gets no towed sonar
    { const g = createSim({ mission: 'gate', seed: 1 }), f = g.state.ships.find(q => q.kind === 'frigate'); f.convoy = true; listen(g, 60, () => ({}), 'marked'); if (f.tow) bad++; }
    const fit = T.fit; T.fit = false;
    for (const id of Object.keys(MISSIONS)) { const g = createSim({ mission: id, seed: 1 }); listen(g, 120, st => { const s = st.ships.find(q => q.kind === 'frigate'); if (s) { st.player.x = s.x + 2000; st.player.z = s.z; } return { depthCmd: 30, ping: st.t > 2 && st.t < 3 }; }, 'unfitted'); if (g.state.ships.some(s => s.tow)) bad++; }
    T.fit = fit;
    const need = ['convoy ship friendly', 'convoy dip friendly', 'convoy drone friendly', 'marked ship friendly', 'unfitted ship', 'unfitted dip'];
    parts.push([bad === 0 && entries > 0 && need.every(k => seen[k] > 0), 'no other ping carries any of it: ' + need.map(k => (seen[k] || 0) + ' ' + k).join(', ') + ' (' + bad + ' wrong)']); }
  { const w = stage(true), L = 60, at = q => SIM.towDepth(q, L); let n = 0, jump = 0, first = 0, last = 0, rising = 0, prev = null; const layer = w.st.layer;
    w.until(60, () => w.s.tow.mv > 0); w.run(T.move + 1, () => { const d = SIM.towDepth(w.s.tow, layer); if (prev !== null) { jump = Math.max(jump, Math.abs(d - prev)); if (d < prev - 1e-9) rising++; } else first = d; prev = last = d; n++; });
    const fixed = [at({ up: true, mv: 0 }), at({ up: false, mv: 0 }), at({ up: true, mv: T.move }), at({ up: true, mv: T.move / 2 }), at({ up: false, mv: T.move / 2 })];
    parts.push([JSON.stringify(fixed) === JSON.stringify([L - T.above, L + T.below, L - T.above, L, L]) && Math.abs(first - (layer - T.above)) < 0.1 && last === layer + T.below && rising === 0 && jump < 0.1,
      'towDepth: ' + T.above + ' m above the layer or ' + T.below + ' m below it, and a change moves smoothly between (at a 60 m layer ' + fixed.join(', ') + '; through a change the most it moves in a step is ' + jump.toFixed(3) + ' m and it never goes back)']); }
  check('towed', parts, parts.length + ' rules hold (-v lists them)');
}
// Listening pays (Through the Gate): the player that takes its depth from the pings against the same player always under the layer, and always above it.
// Firmly tracked: the threat word reached "tracked" or higher at any time. Then, reported and not a pass mark, the time tracked in First Blood and Strait Shadow.
if (want('listening-pays')) {
  const N = 200, row = make => { let win = 0, firm = 0; for (let i = 0; i < N; i++) { const r = run('gate', 500 + i, make); if (r.result === 'win') win++; if (r.stats.maxLevel >= 3) firm++; } return { win: win / N, firm: firm / N }; };
  const hear = row(PLAYERS.gate), deep = row(s => sneak(s, 'deep')), shallow = row(s => sneak(s, 'shallow'));
  const say = q => 'won ' + pct(q.win) + ', firmly tracked ' + pct(q.firm);
  check('listening-pays', [[deep.firm - hear.firm >= 0.25 && shallow.firm - hear.firm >= 0.25, 'Through the Gate over ' + N + ' games each: listening ' + say(hear) + '; always deep ' + say(deep) + '; always shallow ' + say(shallow) + ' (both gaps in firmly tracked at least 25 points)']]);
  for (const id of ['firstblood', 'strait']) { const G = 100, mean = mode => { const pl = sidedFor[id](mode); let t = 0, win = 0; for (let i = 0; i < G; i++) { const r = run(id, 700 + i, pl); t += r.stats.trackedT; if (r.result === 'win') win++; } return (t / G).toFixed(0) + ' s tracked, won ' + pct(win / G); };
    console.log('Reported (not a pass mark), ' + MISSIONS[id].name + ' over ' + G + ' games: listening ' + mean() + '; always deep ' + mean('deep')); }
}
// neutral traffic: sonar clutter in every mission but the exercise
if (want('traffic')) {
  const parts = [], combat = Object.keys(MISSIONS).filter(id => id !== 'shakedown'), n = {}; let near = 0, moved = 0, total = 0;
  for (const id of Object.keys(MISSIONS)) {
    n[id] = [99, 0];
    for (let s = 1; s <= 30; s++) {
      const sim = createSim({ mission: id, seed: s }), st = sim.state, neu = st.ships.filter(q => q.neutral), at = neu.map(q => [q.x, q.z]);
      n[id][0] = Math.min(n[id][0], neu.length); n[id][1] = Math.max(n[id][1], neu.length);
      for (const q of neu) { total++; if (Math.hypot(q.x, q.z) < 900 || st.ships.some(o => !o.neutral && Math.hypot(o.x - q.x, o.z - q.z) < 500)) near++; }
      for (let i = 0; i < 900; i++) sim.step(STEP, { throttle: 1 });
      neu.forEach((q, i) => { if (Math.hypot(q.x - at[i][0], q.z - at[i][1]) > 30) moved++; });
    }
  }
  // Convoy has exactly 4: the lane merchant and the trawler of every mission's kind, and the two ordinary merchants (V.post.traffic) on lanes toward the convoy beyond the narrows
  parts.push([n.shakedown[1] === 0 && combat.every(id => id === 'convoy' ? n[id][0] === 4 && n[id][1] === 4 : n[id][0] >= 2 && n[id][1] <= 3), 'none in Shakedown, 2 to 3 in each other mission, exactly 4 in Convoy']);
  parts.push([near === 0 && moved === total, total + ' placed clear of the boat and the warships, all under way']);
  check('traffic', parts, 'neutral ships in every mission but Shakedown, placed clear, under way');
}
// classification: a contact starts Unknown and listening works it out, shaft rate first, then blades, then class
if (want('classification')) {
  const parts = []; let firstUnknown = 0, firsts = 0, order = 0, classed = 0, wrong = 0, leak = 0, byKind = {};
  for (let seed = 1; seed <= 20; seed++) {
    const sim = createSim({ mission: seed % 2 ? 'firstblood' : 'strait', seed }), st = sim.state, seenIds = new Map();
    for (let i = 0; i < 300 * 30 && !st.over; i++) {
      sim.step(STEP, { throttle: 1, depthCmd: 20 }); sim.events.length = 0;
      if (i % 30) continue;
      for (const c of st.contacts) {
        if (c.kind !== 'ship') continue;
        const truth = st.ships.find(q => q.id === c.id), was = seenIds.get(c.id);
        if (!was) { firsts++; if (!c.cls && c.ident < 1 && !c.shaft && !c.blades) firstUnknown++; seenIds.set(c.id, { stage: 0, bad: false, done: false }); }
        const m = seenIds.get(c.id), stage = c.cls ? 3 : c.blades ? 2 : c.shaft ? 1 : 0;
        if (stage < m.stage || (c.blades && !c.shaft && !truth.out) ) m.bad = true; m.stage = stage;
        if (c.cls && !m.done) { m.done = true; classed++; byKind[c.cls] = (byKind[c.cls] || 0) + 1; if (c.cls !== truth.kind) wrong++; }
        // nothing the boat is shown may give the class away early
        const k = st.tracks.find(t => t.id === c.id);
        if (!c.cls && (JSON.stringify(c).includes(truth.kind) || (k && JSON.stringify(k).includes(truth.kind)) || 'neutral' in c)) leak++;
      }
    }
    for (const m of seenIds.values()) if (m.bad) order++;
  }
  parts.push([firsts >= 40 && firstUnknown === firsts, firsts + ' new contacts all start Unknown']);
  parts.push([order === 0 && classed >= 30 && wrong === 0 && leak === 0, classed + ' classified by listening, all correctly (' + Object.keys(byKind).sort().map(k => byKind[k] + ' ' + k).join(', ') + '); shaft rate, then blades, then class; nothing shown early']);
  // staged: the boat is held 2 km south of the merchant, bow on. How long until it is classified, stopped and at Full?
  const stage = (seed, mission, kind, dist, input, secs, fn) => { const sim = createSim({ mission, seed }), st = sim.state, s = st.ships.find(q => q.kind === kind), p = st.player; let out = -1;
    for (let i = 0; i < secs * 30 && !st.over; i++) { p.x = s.x; p.z = s.z + dist; p.h = PI / 2; sim.step(STEP, typeof input === 'function' ? input(st, i) : input); const r = fn(st, s, sim.events, i); sim.events.length = 0; if (r !== undefined) { out = r; break; } } return out; };
  const timeTo = thr => { let sum = 0, n = 0, never = 0; for (let seed = 1; seed <= 10; seed++) { const t = stage(seed, 'firstblood', 'merchant', 2000, { throttle: thr, depthCmd: 20 }, 240, (st, s) => { const c = st.contacts.find(c => c.id === s.id); return c && c.cls ? st.t : undefined; }); if (t < 0) never++; else { sum += t; n++; } } return { mean: n ? sum / n : Infinity, never }; };
  const slow = timeTo(0), fast = timeTo(3);
  parts.push([slow.never === 0 && slow.mean < 25 && (fast.never > 0 || fast.mean > slow.mean * 1.8), 'a merchant at 2 km is classified in ' + slow.mean.toFixed(0) + ' s stopped, ' + (fast.mean === Infinity ? 'never' : fast.mean.toFixed(0) + ' s') + ' at Full']);
  // a look through the periscope classifies at once; a ping gives a range but no class
  let sight = 0, pinged = 0;
  for (let seed = 1; seed <= 10; seed++) {
    if (stage(seed, 'firstblood', 'fishing', 1500, { throttle: 0, depthCmd: 9, mast: true }, 40, (st, s, ev) => { const c = st.contacts.find(c => c.id === s.id); return st.player.mast && st.player.mastT > 3 ? (c && c.cls === 'fishing' && c.range > 0 ? 1 : 0) : undefined; }) === 1) sight++;
    if (stage(seed, 'firstblood', 'merchant', 5300, st => ({ throttle: 2, depthCmd: 20, ping: st.t > 2 && st.t < 3 }), 9, (st, s) => { const c = st.contacts.find(c => c.id === s.id); return st.t > 6 ? (c && c.range > 0 && !c.cls && c.ident < 0.1 && !c.shaft && !c.blades ? 1 : 0) : undefined; }) === 1) pinged++;
  }
  parts.push([sight === 10 && pinged === 10, 'a periscope look classifies at once (' + sight + '/10); a ping gives range but no class (' + pinged + '/10)']);
  // sprint and drift: the slower the boat, the farther it hears. The boat is held at each range in turn until the merchant is heard.
  const reach = thr => { const sim = createSim({ mission: 'firstblood', seed: 3 }), st = sim.state, s = st.ships.find(q => q.kind === 'merchant'), p = st.player;
    for (let d = 7000; d >= 500; d -= 100) { for (let i = 0; i < (d === 7000 ? 1500 : 90); i++) { p.x = s.x; p.z = s.z + d; p.h = PI / 2; sim.step(STEP, { throttle: thr, depthCmd: 20 }); sim.events.length = 0; } if (st.contacts.some(c => c.id === s.id)) return { d, hear: p.hear }; } return { d: 0, hear: p.hear }; };
  const r0 = reach(0), r2 = reach(2), r4 = reach(4);
  parts.push([r0.d >= r2.d * 1.4 && r2.d >= r4.d * 2 && r0.hear > 1.5 && Math.abs(r2.hear - 1) < 0.01 && r4.hear < 0.35, 'a merchant is heard from ' + (r0.d / 1000).toFixed(1) + ' km stopped, ' + (r2.d / 1000).toFixed(1) + ' km at Half, ' + (r4.d / 1000).toFixed(1) + ' km at Flank']);
  check('classification', parts, 'contacts start Unknown; listening, or a periscope look, classifies them; slow and quiet hears farther');
}
// hitting a neutral ship: a star lost, the mission failed on Hard, points lost in Free Patrol
if (want('neutral')) {
  const parts = [];
  // staged: the boat is put 600 m south of the fishing boat, bow on, and fires once. After that the usual First Blood attack carries on.
  const strike = (seed, difficulty, mission, score) => { const sim = createSim({ mission: mission || 'firstblood', seed, difficulty }), st = sim.state, s = st.ships.find(q => q.kind === 'fishing'), p = st.player, pl = PLAYERS.firstblood(seed);
    const o = { hitT: -1, overAtHit: false, add: null, st };
    if (score) st.score = score;
    p.x = s.x; p.z = s.z + 600; p.h = PI / 2;
    for (let i = 0; i < 1200 * 30 && !st.over; i++) {
      const inp = o.hitT < 0 && st.t < 90 ? { throttle: 0, depthCmd: 20, fire: st.t > 1 && st.t < 1.2 } : mission === 'patrol' ? {} : pl(st);
      sim.step(STEP, inp);
      for (const e of sim.events) { if (e.type === 'hit' && e.neutral && o.hitT < 0) { o.hitT = st.t; o.overAtHit = st.over; } if (e.type === 'score' && e.neutral) o.add = e.add; }
      sim.events.length = 0;
      if (mission === 'patrol' && o.hitT >= 0) break;
    }
    return o; };
  const std = [], hard = [], easy = [];
  for (let seed = 1; seed <= 12; seed++) { std.push(strike(seed, 'standard')); hard.push(strike(seed, 'hard')); easy.push(strike(seed, 'relaxed')); }
  const hits = std.filter(o => o.hitT >= 0), wins = hits.filter(o => o.st.result === 'win');
  const fined = o => { const g = o.st.grade, earned = g.lines.filter(l => l.ok).length; return o.st.stats.neutral >= 1 && g.stars === Math.max(0, earned - 1) && /neutral/i.test(g.penalty); };
  parts.push([hits.length >= 10 && hits.every(o => !o.overAtHit) && wins.length >= 3 && hits.every(fined),
    'Standard: ' + hits.length + '/12 staged shots hit; the mission goes on; ' + wins.length + ' later won, each one star short of what it earned']);
  const hh = hard.filter(o => o.hitT >= 0);
  parts.push([hh.length >= 10 && hh.every(o => o.overAtHit && o.st.result === 'lose' && /neutral/.test(o.st.reason) && o.st.grade.stars === 0), 'Hard: all ' + hh.length + ' hits end the mission at once']);
  const eh = easy.filter(o => o.hitT >= 0);
  parts.push([eh.length >= 10 && eh.every(o => !o.overAtHit && fined(o)), 'Relaxed: the mission goes on, a star is lost']);
  const pa = strike(5, 'standard', 'patrol', 400), pb = strike(5, 'standard', 'patrol', 100), fine = SIM.V.neutral.fine;
  parts.push([pa.hitT >= 0 && pa.add === -fine && pa.st.score === 400 - fine && pb.add === -100 && pb.st.score === 0 && !pa.st.over, 'Free Patrol: ' + fine + ' points lost, never below zero']);
  // a careless captain: random players on Standard are never failed for it; on Hard the first neutral hit is the end
  let stdEnd = 0, hardHit = 0, hardBio = 0, hardWrong = 0, bad = 0;
  for (let s = 1; s <= 100; s++) {
    const a = run('strait', 3000 + s, randomPlayer, { after: true }), b = run('strait', 3000 + s, randomPlayer, { difficulty: 'hard', after: true });
    if (/neutral|sea life/.test(a.state.reason)) stdEnd++; if (a.error || a.bad.length || b.error || b.bad.length || !a.over || !b.over) bad++;
    if (b.stats.neutral > 0) { hardHit++; if (b.stats.neutral !== 1 || b.result !== 'lose' || !/neutral/.test(b.state.reason)) hardWrong++; }
    if (b.stats.bio > 0) { hardBio++; if (b.stats.bio !== 1 || b.result !== 'lose' || !/sea life/.test(b.state.reason)) hardWrong++; }
  }
  parts.push([stdEnd === 0 && hardWrong === 0 && bad === 0, '100 random games each way end cleanly (' + hardHit + ' on Hard ended by a neutral hit, ' + hardBio + ' by a torpedo among sea life, none on Standard)']);
  check('neutral penalty', parts, 'a neutral hit costs a star, fails the mission on Hard, costs points in Free Patrol');
}
// sea life: pods of whales and dolphins and schools of fish. They are sonar contacts like any other, they start Unknown, and a torpedo set off among them is penalised
if (want('sealife')) {
  const parts = [], B = SIM.V.bio, names = { whale: 'whales', dolphin: 'dolphins', fish: 'fish' };
  const seg = (x, z, ax, az, bx, bz) => { const dx = bx - ax, dz = bz - az, L = dx * dx + dz * dz || 1, k = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / L)); return Math.hypot(x - ax - dx * k, z - az - dz * k); };
  // present in every mission, a few in the exercise; for ten minutes none comes near the start or a marked route, and each wanders near where it began
  const counts = {}, kinds = {}; let nearStart = 1e9, nearRoute = 1e9, farHome = 0, lazy = 0, pods = 0;
  for (const id of Object.keys(MISSIONS)) {
    counts[id] = [];
    for (let seed = 1; seed <= 10; seed++) {
      const sim = createSim({ mission: id, seed }), st = sim.state, from = new Map(st.bios.map(b => [b.id, { b, x: b.x, z: b.z, lx: b.x, lz: b.z, path: 0 }]));
      counts[id].push(st.bios.length); for (const b of st.bios) kinds[id + ' ' + b.kind] = 1;
      for (let i = 0; i < 600 * 30; i++) {
        sim.step(STEP, {}); sim.events.length = 0; if (i % 30) continue;
        for (const b of st.bios) {
          nearStart = Math.min(nearStart, Math.hypot(b.x, b.z));
          for (const m of st.marks) { nearRoute = Math.min(nearRoute, seg(b.x, b.z, 0, 0, m.x, m.z)); if (m.x2 || m.z2) nearRoute = Math.min(nearRoute, seg(b.x, b.z, m.x, m.z, m.x2, m.z2)); }
          const f = from.get(b.id); if (!f) continue;
          f.path += Math.hypot(b.x - f.lx, b.z - f.lz); f.lx = b.x; f.lz = b.z; farHome = Math.max(farHome, Math.hypot(b.x - f.x, b.z - f.z) / B[b.kind].home);
        }
      }
      for (const f of from.values()) { pods++; if (f.path < 100) lazy++; }
    }
  }
  const fixed = Object.keys(MISSIONS).filter(id => MISSIONS[id].life), few = counts.shakedown, all = id => ['whale', 'dolphin', 'fish'].every(k => kinds[id + ' ' + k]);
  parts.push([fixed.length === 7 && fixed.every(id => counts[id].every(n => n === MISSIONS[id].life.length) && all(id)) && few.every(n => n === 3) && fixed.every(id => MISSIONS[id].life.length >= 3) && counts.patrol.every(n => n >= 2 && n <= B.max),
    'pods per game: ' + fixed.map(id => MISSIONS[id].name + ' ' + counts[id][0]).join(', ') + ', Free Patrol ' + Math.min(...counts.patrol) + ' to ' + Math.max(...counts.patrol) + '; whales, dolphins and fish in every mission']);
  parts.push([nearStart >= 450 && nearRoute >= 450 && farHome < 1.3 && lazy === 0, 'over 10 minutes in ' + Object.keys(MISSIONS).length * 10 + ' games none comes within ' + Math.round(Math.min(nearStart, nearRoute)) + ' m of the start or a marked route; all ' + pods + ' wander, none beyond ' + farHome.toFixed(2) + ' of its range']);
  // the boat can sail straight through dolphins or fish: nothing is hit and nothing is lost. Through whales it brushes one (Stage G): a small jolt,
  // no breach, the animal unharmed and the pod scattering, and nothing that counts against the mission but the "no damage" star
  let through = 0, bumps = 0, tries = 0;
  for (let seed = 1; seed <= 6; seed++) { const sim = createSim({ mission: 'strait', seed }), st = sim.state, p = st.player, b = st.bios[seed % st.bios.length]; let ev = 0, bump = 0;
    for (let i = 0; i < 20 * 30; i++) { p.x = b.x; p.z = b.z; p.depth = Math.min(100, b.depth); p.vd = 0; sim.step(STEP, { throttle: 2, depthCmd: Math.min(100, b.depth) }); for (const e of sim.events) { if (e.type === 'bioHit' || e.type === 'bioScatter' || e.type === 'breach') ev++; if (e.type === 'collide' && e.with === 'bio') bump++; } sim.events.length = 0; }
    const clean = !st.over && st.stats.bio === 0 && st.stats.taken === 0 && st.stats.breaches === 0;
    if (b.kind === 'whale') { tries++; if (clean && bump === 1 && b.scareT > 0 && st.stats.collisions === 1) bumps++; }
    else if (clean && ev === 0 && bump === 0 && b.scareT <= 0 && st.stats.collisions === 0) through++; }
  parts.push([through === 6 - tries && bumps === tries && tries > 0, 'the boat sails through dolphins and fish unharmed, and they do not mind (' + through + '/' + (6 - tries) + '); through whales it brushes one: a jolt, no breach, the pod scatters (' + bumps + '/' + tries + ')']);
  // classification: a pod starts Unknown like any contact; listening works out that it is alive, and then which animal
  let firsts = 0, firstUnknown = 0, classed = 0, wrong = 0, early = 0, back = 0, told = 0; const byKind = {};
  for (let seed = 1; seed <= 24; seed++) {
    const sim = createSim({ mission: ['firstblood', 'strait', 'gate', 'shakedown'][seed % 4], seed }), st = sim.state, seen = new Map();
    for (let i = 0; i < 300 * 30 && !st.over; i++) {
      sim.step(STEP, { throttle: 1, depthCmd: 20 });
      for (const e of sim.events) if (e.type === 'classified' && e.kind === 'bio' && e.by === 'sound') told++;
      sim.events.length = 0; if (i % 30) continue;
      for (const c of st.contacts) {
        if (c.kind !== 'bio') continue;
        const truth = st.bios.find(q => q.id === c.id), k = st.btracks.find(t => t.id === c.id); let m = seen.get(c.id);
        if (!m) { firsts++; if (!c.cls && !c.bio && c.ident < 1) firstUnknown++; seen.set(c.id, m = { ident: 0, done: false }); }
        if (c.ident < m.ident || c.shaft || c.blades) back++; m.ident = c.ident;
        // nothing the boat is shown gives the animal away early
        if (!c.cls && (c.bio || JSON.stringify(c).includes(truth.kind) || !k || k.cls || JSON.stringify(k).includes(truth.kind))) early++;
        if (c.cls && !m.done) { m.done = true; classed++; byKind[c.bio] = (byKind[c.bio] || 0) + 1; if (c.cls !== 'bio' || c.bio !== truth.kind || k.cls !== 'bio') wrong++; }
      }
    }
  }
  parts.push([firsts >= 40 && firstUnknown === firsts, firsts + ' new sea-life contacts all start Unknown']);
  parts.push([classed >= 30 && wrong === 0 && early === 0 && back === 0 && told === classed && ['whale', 'dolphin', 'fish'].every(k => byKind[k] >= 3),
    classed + ' classified as Biologic by listening, all correctly (' + Object.keys(byKind).sort().map(k => byKind[k] + ' ' + names[k]).join(', ') + '); never a shaft rate; nothing shown early']);
  // staged: the boat is held south of a pod, bow on
  const held = (seed, kind, dist, input, secs, fn) => { const sim = createSim({ mission: 'firstblood', seed }), st = sim.state, b = st.bios.find(q => q.kind === kind), p = st.player; let out = -1;
    for (let i = 0; i < secs * 30 && !st.over; i++) { p.x = b.x; p.z = b.z + dist; p.h = PI / 2; sim.step(STEP, typeof input === 'function' ? input(st, i) : input); const r = fn(st, b, sim.events, i); sim.events.length = 0; if (r !== undefined) { out = r; break; } } return out; };
  // a look through the periscope settles it at once for animals at the surface; a ping gives a range and nothing more
  let sight = 0, pinged = 0, songs = 0;
  for (let seed = 1; seed <= 10; seed++) {
    if (held(seed, 'dolphin', 1200, { throttle: 0, depthCmd: 9, mast: true }, 40, st => { const c = st.contacts.find(c => c.kind === 'bio' && c.bio === 'dolphin'); return st.player.mast && st.player.mastT > 3 ? (c && c.cls === 'bio' && c.range > 0 ? 1 : 0) : undefined; }) === 1) sight++;
    if (held(seed, 'fish', 2600, st => ({ throttle: 2, depthCmd: 20, ping: st.t > 2 && st.t < 3 }), 9, (st, b) => { const c = st.contacts.find(c => c.id === b.id); return st.t > 6 ? (c && c.range > 0 && !c.cls && !c.bio && c.ident < 0.1 ? 1 : 0) : undefined; }) === 1) pinged++;
    // a whale is heard only while it sings: the contact comes and goes, but it is reported as a new contact once
    const w = { on: 0, off: 0, news: 0 };
    held(seed, 'whale', 1500, { throttle: 0, depthCmd: 20 }, 240, (st, b, ev, i) => { for (const e of ev) if (e.type === 'contact' && e.ship === b.id) w.news++; if (i % 30 === 29) { if (st.contacts.some(c => c.id === b.id)) w.on++; else w.off++; } });
    if (w.on >= 20 && w.off >= 20 && w.news === 1) songs++;
  }
  parts.push([sight === 10 && pinged === 10 && songs === 10, 'a periscope look classifies dolphins at once (' + sight + '/10); a ping gives range but no class (' + pinged + '/10); a whale is heard only while it sings, and is one contact (' + songs + '/10)']);
  // a torpedo fired straight at a pod from 600 m. After that the usual First Blood attack carries on.
  const shoot = (seed, kind, difficulty, mission, score) => { const sim = createSim({ mission: mission || 'firstblood', seed, difficulty }), st = sim.state, p = st.player, b = st.bios.find(q => kind ? q.kind === kind : q.kind !== 'fish'), pl = PLAYERS.firstblood(seed);
    const o = { hitT: -1, overAtHit: false, add: null, scat: 0, scatT: -1, away: -1, quiet: false, running: false, st, b };
    if (!b) return o; if (score) st.score = score;
    p.x = b.x; p.z = b.z + 600; p.h = PI / 2; let at = null, d0 = 0;
    for (let i = 0; i < 1200 * 30 && !st.over; i++) {
      const inp = o.hitT < 0 && st.t < 110 ? { throttle: 0, depthCmd: 20, fire: st.t > 1 && st.t < 1.2 } : mission === 'patrol' ? {} : pl(st);
      sim.step(STEP, inp);
      for (const e of sim.events) {
        if (e.type === 'bioHit' && o.hitT < 0) { o.hitT = st.t; o.overAtHit = st.over; at = [e.x, e.z]; d0 = Math.hypot(b.x - e.x, b.z - e.z); }
        if (e.type === 'bioScatter' && e.pod === b.id) { o.scat++; if (o.scatT < 0) o.scatT = st.t; } if (e.type === 'score' && e.bio) o.add = e.add;
      }
      sim.events.length = 0;
      if (at && o.away < 0 && st.t >= o.hitT + 15) { o.away = Math.hypot(b.x - at[0], b.z - at[1]) - d0; o.quiet = !b.call && b.scareT > 0; if (mission === 'patrol') break; }
      // a school of fish: watch until the torpedo is well past it
      if (kind === 'fish' && (st.t > 110 || (o.scatT >= 0 && st.t >= o.scatT + 8))) { o.running = st.torps.some(t => t.side === 0); break; }
    }
    return o; };
  const std = [], hard = [], easy = [], fish = [];
  for (let seed = 1; seed <= 12; seed++) { const kind = seed % 2 ? 'whale' : 'dolphin'; std.push(shoot(seed, kind, 'standard')); hard.push(shoot(seed, kind, 'hard')); easy.push(shoot(seed, kind, 'relaxed')); fish.push(shoot(seed, 'fish', 'standard')); }
  const hits = std.filter(o => o.hitT >= 0), wins = hits.filter(o => o.st.result === 'win');
  const fined = o => { const g = o.st.grade, earned = g.lines.filter(l => l.ok).length; return o.st.stats.bio >= 1 && g.stars === Math.max(0, earned - 1) && (o.st.stats.neutral ? /neutral/ : /sea life/).test(g.penalty); };
  parts.push([hits.length >= 10 && hits.every(o => !o.overAtHit && o.scat >= 1 && o.away > 20 && o.quiet) && wins.length >= 3 && hits.every(fined),
    'Standard: ' + hits.length + '/12 torpedoes fired at whales and dolphins go off among them; the pod scatters and falls silent; the mission goes on; ' + wins.length + ' later won, each one star short']);
  const hh = hard.filter(o => o.hitT >= 0), eh = easy.filter(o => o.hitT >= 0);
  parts.push([hh.length >= 10 && hh.every(o => o.overAtHit && o.st.result === 'lose' && /sea life/.test(o.st.reason) && o.st.grade.stars === 0) && eh.length >= 10 && eh.every(o => !o.overAtHit && fined(o)), 'Hard: all ' + hh.length + ' end the mission at once. Relaxed: the mission goes on, a star is lost']);
  const past = fish.filter(o => o.hitT < 0 && o.scat === 1 && o.running && o.st.stats.bio === 0 && o.b.scareT > 0).length;
  parts.push([past === 12, 'a torpedo runs straight through a school of fish: the school scatters, nothing goes off, the torpedo runs on, no penalty (' + past + '/12)']);
  let ps = 0; for (let s = 1; s <= 30 && !ps; s++) if (createSim({ mission: 'patrol', seed: s }).state.bios.some(q => q.kind !== 'fish')) ps = s;
  const pa = shoot(ps, '', 'standard', 'patrol', 400), pb = shoot(ps, '', 'standard', 'patrol', 100), fine = SIM.V.neutral.fine;
  parts.push([ps > 0 && pa.hitT >= 0 && pa.add === -fine && pa.st.score === 400 - fine && pb.add === -100 && pb.st.score === 0 && !pa.st.over, 'Free Patrol: ' + fine + ' points lost, never below zero']);
  check('sea life', parts, 'present; classify as Biologic; hits penalised; routes clear');
}
// snapping shrimp crackle over every shoal. A boat on a bed is harder to hear, and hears less itself; a ping is not affected
if (want('shrimp')) {
  const parts = [], sp = SIM.V.shrimp;
  // two places to hold the boat: the middle of the first shoal, and a point well clear of every shoal
  const spot = (sim, on) => { const st = sim.state, q = st.bed.shoals[0]; if (on) return [q.x, q.z];
    for (let k = 2.2; k < 8; k += 0.4) for (let a = 0; a < 8; a++) { const x = q.x + Math.cos(a * PI / 4) * q.r * k, z = q.z + Math.sin(a * PI / 4) * q.r * k; if (st.bed.shoals.every(o => Math.hypot(x - o.x, z - o.z) > o.r * 2.2) && sim.shrimp(x, z) === 0) return [x, z]; }
    throw new Error('no place clear of the shoals'); };
  // every shoal carries a bed: full over the middle, gone well before two shoal widths out
  let shoals = 0, good = 0;
  for (const id of Object.keys(MISSIONS)) for (let seed = 1; seed <= 5; seed++) { const sim = createSim({ mission: id, seed }); for (const q of sim.state.bed.shoals) { shoals++; if (sim.shrimp(q.x, q.z) === 1 && sim.shrimp(q.x + q.r * sp.reach * 0.8, q.z) > 0.3 && sim.shrimp(q.x + 30000, q.z) === 0) good++; } }
  parts.push([shoals >= 60 && good === shoals && sp.cut > 0.2 && sp.cut < 0.7, 'all ' + shoals + ' shoals in 30 games carry a bed: full over the middle, still there four fifths of the way out, none far away']);
  // their side. The boat is held in one place at Full; one listener is held a set distance north of it, and everything else is kept far away.
  // How many games out of 12 have the enemy alerted within 90 seconds?
  const alerted = (on, what, D) => { let n = 0, mask = 0;
    for (let seed = 1; seed <= 12; seed++) { const sim = createSim({ mission: 'firstblood', seed }), st = sim.state, p = st.player, f = st.ships.find(q => q.kind === 'frigate'), h = st.helos[0], at = spot(sim, on);
      if (what === 'buoy') st.buoys.push({ id: 99999, x: at[0], z: at[1] - D, life: 1e9, known: true });
      for (let i = 0; i < 90 * 30 && !st.over && st.stats.firstAlert < 0; i++) {
        p.x = at[0]; p.z = at[1]; p.h = PI / 2; f.x = at[0]; f.z = at[1] - (what === 'hull' ? D : 9000); f.h = 0;
        holdSonar(st, true);      // the boat is near the surface, so the frigate's sonar is held on its side of the layer
        if (what === 'dip') { h.phase = 'dip'; h.pt = 0; h.x = h.tx = at[0]; h.z = h.tz = at[1] - D; h.alt = SIM.V.helo.alt; h.cable = 99; }
        sim.step(STEP, { throttle: 3, depthCmd: 20 }); sim.events.length = 0;
      }
      if (st.stats.firstAlert >= 0) n++; mask += p.mask; }
    return { n, mask: mask / 12 }; };
  const hOff = alerted(false, 'hull', 1500), hOn = alerted(true, 'hull', 1500), hNear = alerted(true, 'hull', 800);
  parts.push([hOff.mask === 0 && hOn.mask === 1 && hOff.n >= 10 && hOn.n <= 2 && hNear.n >= 10, 'at Full 1.5 km from a listening frigate the boat is heard in ' + hOff.n + '/12 games off a bed and ' + hOn.n + '/12 on one; at 800 m it is heard on the bed too (' + hNear.n + '/12)']);
  const bOff = alerted(false, 'buoy', 500), bOn = alerted(true, 'buoy', 500), dOff = alerted(false, 'dip', 1000), dOn = alerted(true, 'dip', 1000), dNear = alerted(true, 'dip', 400);
  parts.push([bOff.n >= 10 && bOn.n <= 2 && dOff.n >= 10 && dOn.n <= 2 && dNear.n >= 10, 'a sonobuoy 500 m away hears it in ' + bOff.n + '/12 off a bed and ' + bOn.n + '/12 on one; a dipping sonar 1 km away in ' + dOff.n + '/12 and ' + dOn.n + '/12, but its ping still finds the boat at 400 m (' + dNear.n + '/12)']);
  // the boat's side. Stopped and listening, how far off is a merchant first heard? And does a ping still reach it?
  const reach = (seed, on) => { const sim = createSim({ mission: 'firstblood', seed }), st = sim.state, p = st.player, s = st.ships.find(q => q.kind === 'merchant'), at = spot(sim, on);
    for (let d = 7000; d >= 300; d -= 100) { for (let i = 0; i < (d === 7000 ? 600 : 90); i++) { p.x = at[0]; p.z = at[1]; p.h = PI / 2; s.x = at[0]; s.z = at[1] - d; sim.step(STEP, { throttle: 0, depthCmd: 20 }); sim.events.length = 0; } if (st.contacts.some(c => c.id === s.id)) return d; } return 0; };
  let off = 0, on = 0; for (let seed = 1; seed <= 4; seed++) { off += reach(seed, false) / 4; on += reach(seed, true) / 4; }
  const echo = on => { let n = 0; for (let seed = 1; seed <= 6; seed++) { const sim = createSim({ mission: 'firstblood', seed }), st = sim.state, p = st.player, s = st.ships.find(q => q.kind === 'merchant'), at = spot(sim, on);
    for (let i = 0; i < 8 * 30; i++) { p.x = at[0]; p.z = at[1]; p.h = PI / 2; s.x = at[0]; s.z = at[1] - 4500; sim.step(STEP, { throttle: 0, depthCmd: 20, ping: st.t > 2 && st.t < 3 }); sim.events.length = 0; }
    const c = st.contacts.find(c => c.id === s.id); if (c && c.range > 0) n++; } return n; };
  const eOn = echo(true), eOff = echo(false);
  parts.push([on > 0 && on <= off * 0.7 && on >= off * 0.4 && eOn === 6 && eOff === 6, 'a merchant is heard from ' + (off / 1000).toFixed(1) + ' km off a bed and ' + (on / 1000).toFixed(1) + ' km on one; a ping from the bed still ranges it at 4.5 km (' + eOn + '/6)']);
  check('shrimp', parts, 'masks passive sonar both ways');
}
// time compression: the page runs the same fixed steps at 1x, 2x and 4x, only more of them per frame, and drops to 1x when something new happens
if (want('time')) {
  const parts = [];
  // frames arrive unevenly, as they do in a browser
  const frames = seed => { let a = seed >>> 0; return () => { a = (Math.imul(a, 1664525) + 1013904223) >>> 0; const r = a / 4294967296; return r < 0.8 ? 1 / 60 : r < 0.95 ? 1 / 30 : 1 / 12; }; };
  const play = (id, seed, warp0, auto, ticks) => { const sim = createSim({ mission: id, seed }), st = sim.state, pl = PLAYERS[id](seed), clock = { acc: 0 }, dt = frames(seed);
    let warp = warp0, n = 0, real = 0, drops = 0, lateSteps = 0, calm = 0;
    outer: while (!st.over && st.tick < ticks) {
      const k = pace(clock, dt(), warp); n++; real += 1;
      for (let i = 0; i < k; i++) {
        sim.step(STEP, pl(st)); let threat = false;
        for (const e of sim.events) if (isThreat(e, st)) threat = true;
        sim.events.length = 0;
        if (st.over || st.tick >= ticks) break outer;
        if (threat) { calm = 0; if (auto && warp > 1) { warp = 1; clock.acc = 0; drops++; break; } } else calm++;
      }
      if (auto && warp === 1 && calm > 20 * 30) warp = warp0;   // the captain puts it back up once things have been quiet for 20 seconds
    }
    return { json: JSON.stringify(st), n, drops, tick: st.tick, warp }; };
  let same = 0, total = 0, faster = 0, dropped = 0; const ratio = [];
  for (const [id, seed] of [['firstblood', 4], ['firstblood', 9], ['gate', 5], ['hunted', 6], ['strait', 8], ['patrol', 12], ['shakedown', 2]]) {
    const a = play(id, seed, 1, false, 12000), b = play(id, seed, 2, false, 12000), c = play(id, seed, 4, false, 12000), d = play(id, seed, 4, true, 12000);
    total++; if (a.json === b.json && a.json === c.json && a.json === d.json && a.tick === c.tick) same++;
    if (c.n < a.n / 2.5 && b.n < a.n / 1.6) faster++; if (d.drops > 0 || id === 'shakedown') dropped++;
    ratio.push((a.n / c.n).toFixed(1));
  }
  parts.push([same === total, 'the same game at 1x, 2x, 4x and 4x with automatic drops, in ' + same + '/' + total + ' missions']);
  parts.push([faster === total && dropped === total, '4x takes ' + ratio.join(', ') + ' times fewer frames; a new threat drops it to 1x in every combat mission']);
  // pace: never more steps than the cap, bad values are safe, and a threat is recognised
  const clock = { acc: 0 }; let okPace = pace(clock, 1 / 60, 1) === 0 && pace(clock, 1 / 60, 1) === 1 && pace({ acc: 0 }, 5, 4) <= 16 && pace({ acc: 0 }, NaN, 4) === 0 && pace({ acc: 0 }, 1 / 30, 'x') === 1 && pace({ acc: 0 }, 1 / 30, 3) === 1 && pace({ acc: 0 }, 1 / 30, 4) === 4;
  const stH = { heard: [{ src: 'ship' }] };
  const okThreat = isThreat({ type: 'alert', level: 2, prev: 1 }, stH) && !isThreat({ type: 'alert', level: 1, prev: 2 }, stH) && isThreat({ type: 'splash' }, stH) && isThreat({ type: 'contact' }, stH) && !isThreat({ type: 'reload' }, stH)
    && !isThreat({ type: 'ping', src: 'own', d: 0 }, stH) && isThreat({ type: 'ping', src: 'ship', d: 900 }, stH) && !isThreat({ type: 'ping', src: 'ship', d: 900 }, { heard: [{ src: 'ship' }, { src: 'ship' }] });
  parts.push([okPace && okThreat, 'step pacing is capped and safe with bad values; threats are told from routine reports']);
  check('time compression', parts, 'same game at 1x, 2x and 4x; drops to 1x on a new threat');
}
// Helicopters keep clear of ships. Over a ship's hull a flying helicopter is above the ship's top; it never lowers its sonar onto a ship; and a whole sortie
// (lift off, dip, come back, land, take on fuel, lift off again) still completes, so the rule has not left one hovering for ever.
if (want('helicopter')) {
  const TOPS = SIM.V.tops || {}, FLY = { transit: 1, lower: 1, dip: 1, raise: 1, return: 1 }, parts = [];
  let low = 0, over = 0, onShip = 0, sorties = 0, longest = 0, games = 0, worst = '';
  for (const [id, seeds] of [['hunted', [1, 11, 23, 37, 41, 59]], ['strait', [1, 11, 23]], ['patrol', [100, 101, 102, 103]], ['firstblood', [1, 11]]]) for (const seed of seeds) {
    const sim = createSim({ mission: id, seed }), st = sim.state, pl = PLAYERS[id](seed), log = {}; games++;
    for (let i = 0; i < 1200 * 30 && !st.over; i++) {
      sim.step(STEP, pl(st)); sim.events.length = 0;
      for (const h of st.helos) {
        const g = log[h.id] || (log[h.id] = { p: '', seq: '', n: 0 });
        if (h.phase !== g.p) { g.p = h.phase; g.seq += h.phase + ','; g.n = 0; } else if (h.phase === 'return' || h.phase === 'transit') { g.n++; if (g.n > longest) longest = g.n; }
        if (!FLY[h.phase]) continue;
        for (const s of st.ships) {
          const B = TOPS[s.kind]; if (!B) continue;
          const c = Math.cos(s.h), n = Math.sin(s.h), dx = h.x - s.x, dz = h.z - s.z, x = dx * c - dz * n, z = dx * n + dz * c;
          if (Math.abs(z) > B.hw || x > B.x1) continue;
          if (x >= B.x0) { over++; if (h.alt < B.top) { low++; if (!worst) worst = id + ' seed ' + seed + ' at ' + st.t.toFixed(1) + ' s: ' + h.alt.toFixed(1) + ' m over a ' + s.kind + ' (' + B.top + ' m)'; } }
          if (x >= (B.aft || B.x0) && h.phase !== 'transit' && h.phase !== 'return') onShip++;
        }
      }
    }
    for (const k in log) if (/lift,(?:[a-z]+,)*?dip,(?:[a-z]+,)*?return,land,spindown,deck,spinup,lift,/.test(log[k].seq)) sorties++;
  }
  parts.push([low === 0 && over > 300, 'over a ship a helicopter is above its top: ' + over + ' steps over a hull in ' + games + ' games, ' + low + ' too low' + (worst ? ' (' + worst + ')' : '')]);
  parts.push([onShip === 0, 'the sonar is never lowered onto a ship (' + onShip + ' steps)']);
  parts.push([sorties >= 6 && longest < 150 * 30, sorties + ' helicopters flew a whole sortie and lifted off again; the longest single flight leg took ' + (longest / 30).toFixed(0) + ' s']);
  check('helicopter', parts, 'clears ship tops; never dips onto a ship; ' + sorties + ' full sorties');
}
// damage control (Stage G): flooding, the pumps, the blow, crush depth, the seabed, ships overhead, torpedo hits and fire. Each is staged in the
// exercise, which has no enemy, at a place deep enough for the test.
if (want('damage')) {
  const parts = [], K = SIM.V.dmg;
  const stage = (seed, minBed, mission, difficulty) => {
    const sim = createSim({ mission: mission || 'shakedown', seed, difficulty: difficulty || 'standard' }), st = sim.state, p = st.player;
    let at = null; for (let r = 0; r < 20000 && !at; r += 150) for (let a = 0; a < 16 && !at; a++) { const x = Math.cos(a * PI / 8) * r, z = Math.sin(a * PI / 8) * r; let ok = true; for (let k = -2; k <= 2; k++) for (let j = -2; j <= 2; j++) if (sim.seabed(x + k * 120, z + j * 120) < minBed) ok = false; if (ok) at = [x, z]; }
    if (!at) throw new Error('no place with ' + minBed + ' m of water');
    p.x = at[0]; p.z = at[1]; return sim;
  };
  // hold the boat at a depth for some seconds
  const hold = (sim, depth, secs, inp) => { const p = sim.state.player; for (let i = 0; i < secs * 30; i++) { p.depth = depth; p.vd = 0; sim.step(STEP, Object.assign({ throttle: 0, depthCmd: depth }, inp)); sim.events.length = 0; } };
  const evs = (sim, secs, inp, stop) => { const st = sim.state, out = []; for (let i = 0; i < secs * 30 && !st.over && !(stop && stop(st)); i++) { sim.step(STEP, typeof inp === 'function' ? inp(st) : inp); out.push(...sim.events); sim.events.length = 0; } return out; };
  // a lightweight torpedo put right against the hull, so far along it (bow +)
  const strike = (sim, along) => { const st = sim.state, p = st.player, c = Math.cos(p.h), s = Math.sin(p.h);
    st.torps.push({ id: 99000 + st.tick, side: 1, phase: 'home', x: p.x + c * along, z: p.z - s * along, depth: p.depth, alt: 0, h: p.h + PI / 2, speed: 0.1, vy: 0, run: 0, st: 0, life: 30, target: 0, pod: 0, spin: 1, wire: false, lock: 0, bait: 0, seen: [], tx: 0, tz: 0 }); };

  // 1. flooding: the same breach at 150 m and at 30 m, the team sent to it
  const flood = depth => { const sim = stage(3, 175), dm = sim.state.dmg; hold(sim, depth, 1); dm.on = true; dm.sec[1].breach = 0.3; hold(sim, depth, 20, { team: 3 }); return dm.sec[1].water; };
  const w150 = flood(150), w30 = flood(30);
  parts.push([w150 > 0.15 && w30 < 0.02, 'one breach held 20 s, the team busy elsewhere: ' + pct(w150) + ' of the Control room flooded at 150 m, ' + pct(w30) + ' at 30 m (the pumps win shallow and lose deep)']);

  // 2. the blow: from 120 m with the Control room flooded, and again with the Torpedo room breached as well (ruptured forward tanks)
  const blow = fore => { const sim = stage(4, 160), st = sim.state, dm = st.dmg; hold(sim, 120, 1, { throttle: 2 }); dm.on = true; dm.sec[1].water = 1; dm.sec[1].lost = true;
    if (fore) { dm.sec[0].breach = 0.25; dm.tanks = true; }
    let t0 = st.t, up = -1, n = 0; const ev = evs(sim, 150, st => ({ throttle: 2, depthCmd: 120, blow: st.t < t0 + 0.5 || (st.t > t0 + 1 && st.t < t0 + 1.5) }), st => st.dmg.surfaced && st.player.depth < 1);
    for (const e of ev) if (e.type === 'surfaced') { up = e.t - t0; n++; }
    return { up, over: st.over, blows: ev.filter(e => e.type === 'blow').length };
  };
  const still = (() => { const sim = stage(4, 160), st = sim.state, dm = st.dmg; hold(sim, 120, 1, { throttle: 2 }); dm.on = true; dm.sec[1].water = 1; dm.sec[1].lost = true; evs(sim, 40, { throttle: 2, depthCmd: 20 }); return st.player.depth; })();
  const b0 = blow(false), b1 = blow(true);
  parts.push([b0.up > 0 && !b0.over && b0.blows === 1 && b1.up > b0.up * 1.2 && !b1.over && still > 60, 'with the Control room flooded at 120 m the boat ordered up at Half is still at ' + Math.round(still) + ' m after 40 s; the blow (one shot) surfaces it in ' + b0.up.toFixed(0) + ' s, ' + b1.up.toFixed(0) + ' s with the forward tanks ruptured']);

  // 3. crush depth: a hull stressed to its limit, ordered below its crush depth
  const crush = (() => { const sim = stage(5, 175), st = sim.state, dm = st.dmg; dm.stress = 1; dm.crush = Math.max(K.crushMin, K.crush - K.crushStress); const ev = evs(sim, 200, { throttle: 2, depthCmd: 160 });
    return { warn: ev.some(e => e.type === 'crushWarn'), creak: ev.filter(e => e.type === 'creak').length, over: st.over, result: st.result, reason: st.reason, depth: st.player.depth, crush: dm.crush }; })();
  const sound = (() => { const sim = stage(5, 175), st = sim.state; evs(sim, 120, { throttle: 2, depthCmd: 160 }); return !st.over && st.player.depth > 150; })();
  parts.push([crush.warn && crush.creak >= 2 && crush.result === 'lose' && /hull collapsed under pressure/.test(crush.reason) && sound, 'a sound hull holds at 160 m; one stressed to its limit (crush depth ' + crush.crush + ' m) creaks, warns, and at ' + Math.round(crush.depth) + ' m is lost: "' + crush.reason + '"']);

  // 4. the seabed: driven into it at Slow and at Flank
  const bed = speed => { const sim = stage(6, 120), st = sim.state, p = st.player, b = sim.seabed(p.x, p.z); p.depth = b - SIM.V.keel + 0.05; p.speed = speed; p.vd = 0.5;
    const ev = evs(sim, 1, { throttle: speed > 5 ? 4 : 1, depthCmd: 200 }); return { ev, st }; };
  const slow = bed(2.5), fast = bed(11), hurtN = r => r.ev.filter(e => e.type === 'injured').reduce((n, e) => n + e.n, 0);
  const slowOk = slow.ev.some(e => e.type === 'ground' && e.scrape) && !slow.ev.some(e => e.type === 'breach') && slow.st.stats.collisions === 0 && hurtN(slow) === 0;
  const fastOk = fast.ev.some(e => e.type === 'breach' && e.sec === 0 && e.why === 'bed') && hurtN(fast) >= 3 && fast.st.dmg.bow && fast.st.dmg.stress > 0;
  parts.push([slowOk && fastOk, 'aground at Slow: a scrape, no breach; at Flank: the Torpedo room breached (' + pct(fast.st.dmg.sec[0].breach) + '), bow sonar damaged, ' + hurtN(fast) + ' hurt']);

  // 5. a ship's hull overhead: the boat waits at periscope depth on a merchant's track, and again at 20 m
  const under = depth => { let got = null;
    for (let seed = 1; seed <= 6 && !got; seed++) { const sim = createSim({ mission: 'firstblood', seed }), st = sim.state, p = st.player, s = st.ships.find(q => q.kind === 'merchant'); if (!s) continue;
      p.x = s.x + Math.cos(s.h) * 160; p.z = s.z - Math.sin(s.h) * 160; p.depth = depth; p.depthCmd = depth;
      const ev = evs(sim, 60, { throttle: 0, depthCmd: depth }); got = { hit: ev.find(e => e.type === 'collide' && e.with === 'ship'), st, ev, sim }; }
    return got; };
  const pd = under(SIM.V.periscope), deep = under(20);
  const mastAfter = pd && (() => { evs(pd.sim, 5, { throttle: 0, depthCmd: 9, mast: true }); return !pd.st.player.mast; })();
  parts.push([!!pd.hit && pd.st.dmg.fin && mastAfter && pd.ev.some(e => e.type === 'breach' && e.sec === 1) && pd.st.stats.incidents === 1 && !pd.st.over && !deep.hit, 'at periscope depth under a merchant the fin strikes its hull (masts out, a small leak in the Control room, a neutral incident with no harm to the ship); at 20 m it passes under']);

  // 6. a torpedo hit: the section struck matches where along the hull it hit; it hurts crew, and a captain who climbs and sends the team
  // survives it, while a boat left idle at 150 m is lost
  const where = [25, 7, -7, -25].map(a => { const sim = stage(7, 175), st = sim.state; hold(sim, 60, 1); strike(sim, a); const ev = evs(sim, 0.2, { throttle: 0, depthCmd: 60 }); const h = ev.find(e => e.type === 'playerHit'), b = ev.find(e => e.type === 'breach'), n = ev.filter(e => e.type === 'injured').reduce((k, e) => k + e.n, 0); return h && b && h.sec === b.sec ? [h.sec, n] : [-1, n]; });
  parts.push([where.map(w => w[0]).join() === '0,1,2,3' && where.every(w => w[1] > 0), 'hits 25 m forward, 7 m forward, 7 m aft and 25 m aft of amidships breach sections ' + where.map(w => w[0]).join(', ') + ' and hurt ' + where.map(w => w[1]).join(', ')]);
  const after = (seed, respond, diff) => { const sim = stage(seed, 168, 'shakedown', diff), st = sim.state;
    hold(sim, 150, 1); const along = [25, 7, -7, -25, 7][seed % 5]; strike(sim, along);
    // the responder sends the team to the section that was holed, once the hit has landed
    evs(sim, 300, st => { const sec = st.dmg.sec.findIndex(s => s.breach > 0 || s.water > 0); return respond && st.stats.taken > 0 ? { throttle: 3, depthCmd: 30, team: sec } : { throttle: 0, depthCmd: 150 }; });
    return { lost: st.dmg.lost, reason: st.reason, water: st.dmg.water }; };
  const saved = [1, 2, 3, 4, 5].map(s => after(s, true)), idleLost = [1, 2, 3, 4, 5].map(s => after(s, false)), hardSaved = [1, 2, 3, 4, 5].map(s => after(s, true, 'hard'));
  const nSaved = saved.filter(r => !r.lost).length, nLost = idleLost.filter(r => r.lost).length, nHard = hardSaved.filter(r => !r.lost).length;
  parts.push([nSaved >= 4 && nLost >= 4, 'hit at 150 m on Standard: climbing at Full and sending the team saves the boat in ' + nSaved + '/5 (on Hard ' + nHard + '/5); left idle it is lost in ' + nLost + '/5 (' + [...new Set(idleLost.filter(r => r.lost).map(r => r.reason.replace('Boat lost (simulated): ', '')))].join(' / ') + ')']);
  // two hits in the same section are usually fatal, even for a captain who climbs and sends the team
  const twice = seed => { const sim = stage(seed, 168), st = sim.state; hold(sim, 100, 1, { throttle: 2 }); const along = [25, 7, -7, -25][seed % 4]; strike(sim, along); let n = 0;
    evs(sim, 300, st => { if (++n === 15 * 30) strike(sim, along); const sec = st.dmg.sec.findIndex(s => s.breach > 0 || s.water > 0); return { throttle: 3, depthCmd: 30, team: sec }; });
    return st.stats.taken === 2 && st.dmg.lost; };
  const nTwice = [1, 2, 3, 4, 5].filter(twice).length;
  parts.push([nTwice >= 4, 'two hits 15 s apart in the same section at 100 m sink the boat in ' + nTwice + '/5 even with the climb and the team']);
  // one hit must not leave a boat evading at 160 m below its crush depth
  const crushAfter = d => Math.max(K.crushMin, K.crush - K.crushStress * K.hit.stress * d);
  parts.push([crushAfter(1) > 160 + 5, 'crush depth ' + K.crush + ' m sound, ' + crushAfter(1) + ' m after one hit, ' + crushAfter(2) + ' m after two, never below ' + K.crushMin + ' m']);

  // 7. fire: left alone it spreads smoke and hurts crew; fought it goes out
  const fire = team => { const sim = stage(8, 120), st = sim.state, dm = st.dmg; hold(sim, 40, 1); dm.on = true; dm.sec[2].fire = K.fire.start;
    const ev = evs(sim, 60, { throttle: 1, depthCmd: 40, team }); return { out: ev.some(e => e.type === 'fireOut' && e.sec === 2), smoke: Math.max(dm.sec[1].smoke, dm.sec[3].smoke), hurt: ev.filter(e => e.type === 'injured' && e.why === 'smoke').length, fire: dm.sec[2].fire }; };
  const left = fire(0), fought = fire(2);
  parts.push([!left.out && left.smoke > 0.2 && left.hurt >= 1 && fought.out && fought.hurt === 0, 'a Battery fire left for a minute: smoke ' + pct(left.smoke) + ' next door, ' + left.hurt + ' hurt by smoke; fought by the team it goes out']);
  // seal and starve: the fire dies, everyone in the section is hurt
  const sealed = (() => { const sim = stage(8, 120), st = sim.state, dm = st.dmg; hold(sim, 40, 1); dm.on = true; dm.sec[3].fire = 0.8; const crew = dm.sec[3].crew;
    const ev = evs(sim, 30, st => ({ throttle: 1, depthCmd: 40, team: 0, seal: st.t > 1.2 && st.t < 1.5 ? 3 : -1 })); return { out: ev.some(e => e.type === 'fireOut' && e.sec === 3), hurt: dm.sec[3].hurt, crew, used: dm.sec[3].sealUsed, open: !dm.sec[3].sealed }; })();
  parts.push([sealed.out && sealed.hurt === sealed.crew && sealed.used && sealed.open, 'sealing the burning Engine room starves the fire, and all ' + sealed.crew + ' inside are hurt']);

  // 8. damage to the systems: a flooded Torpedo room cuts the bow sonar and jams the reloads; a damaged Engine room caps the speed
  const sys = (() => { const sim = stage(9, 120), st = sim.state, dm = st.dmg, p = st.player; hold(sim, 40, 2, { throttle: 2 }); const h0 = p.hear; p.tube[0].s = 'empty'; p.tube[0].w = '';   // Stage J: one of the six torpedo tubes is emptied (the count used to be set to 5 of 8)
    dm.on = true; dm.sec[0].water = 1; dm.sec[0].lost = true; dm.sec[3].sys = 0.6; hold(sim, 40, 30, { throttle: 4 }); return { hear: p.hear / h0, speed: p.speed, tubes: p.readyT }; })();
  parts.push([sys.hear < 0.5 && sys.speed <= K.speed.aft + 0.01 && sys.tubes === 5, 'Torpedo room flooded: hearing ×' + sys.hear.toFixed(2) + ', no reloads; Engine room machinery worn by fire: speed held to ' + sys.speed.toFixed(1)]);

  // 9. new inputs with wild values never break the game
  let bad = 0;
  for (let s = 1; s <= 60; s++) { const pl = randomPlayer(7000 + s), r2 = (() => { let a = s; return () => { a = (Math.imul(a, 1664525) + 1013904223) >>> 0; return a / 4294967296; }; })(), wild = [NaN, Infinity, -5, 9, undefined, null, 'x', 2.6];
    const r = run(['firstblood', 'hunted', 'strait'][s % 3], 7000 + s, () => st => { const inp = Object.assign({}, pl(st)); inp.blow = r2() < 0.01; inp.team = r2() < 0.1 ? wild[Math.floor(r2() * wild.length)] : Math.floor(r2() * 5) - 1; inp.seal = r2() < 0.02 ? Math.floor(r2() * 4) : r2() < 0.01 ? wild[Math.floor(r2() * wild.length)] : -1; return inp; }, { checkEvery: 300, after: true });
    if (r.error || r.bad.length || !r.over) bad++; }
  parts.push([bad === 0, '60 random games with the blow, the team and sealing pressed at random (wild values too) end cleanly']);
  check('damage', parts, parts.length + ' damage-control rules hold (-v lists them)');
}
/*STAGE-I-BEGIN*/
/* ---------- Stage I: fire control, torpedo settings, orders to a torpedo on its wire ---------- */
// Staging for these checks. One ship of the First Blood sea is made the target and moved by hand along a straight track (so the check knows the truth);
// every other ship is kept 40 km away. The boat is driven by its ordinary controls.
const KN = 0.5144, DEG = PI / 180;
const hdgOf = deg => (90 - deg) * DEG;                          // a compass course as the sim's heading
const fnv = s => { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } return h.toString(16); };
function fcWorld(seed, o) {
  o = o || {};
  const sim = createSim({ mission: 'firstblood', seed, solver: o.solver }), st = sim.state, p = st.player;
  const tgt = st.ships.find(q => q.kind === (o.kind || 'merchant')), others = st.ships.filter(q => q !== tgt), extra = [];
  // the picture the boat formed of the sea as the mission laid it out is dropped: the check moves the ships by hand, they did not sail to where it puts them
  const forget = q => { for (let i = st.tracks.length - 1; i >= 0; i--) if (!q || st.tracks[i].id === q.id) st.tracks.splice(i, 1); };
  forget(); st.btracks.length = 0;
  const w = { sim, st, p, tgt, extra, ev: [], x: 60000, z: 0, c: 0, v: 0, t0: 0,
    // put the target at this range and compass bearing from the boat, on this compass course at this speed (m/s)
    place(range, brgDeg, courseDeg, v) { const b = hdgOf(brgDeg); forget(tgt); w.x = p.x + Math.cos(b) * range; w.z = p.z - Math.sin(b) * range; w.c = hdgOf(courseDeg); w.v = v; w.t0 = st.t; w.hold(); },
    turn(byDeg) { const dt = st.t - w.t0; w.x += Math.cos(w.c) * w.v * dt; w.z -= Math.sin(w.c) * w.v * dt; w.t0 = st.t; w.c = wrap(w.c - byDeg * DEG); },
    hold() { const dt = st.t - w.t0; tgt.x = w.x + Math.cos(w.c) * w.v * dt; tgt.z = w.z - Math.sin(w.c) * w.v * dt; tgt.h = w.c; tgt.speed = w.v; tgt.out = false;
      others.forEach((q, i) => { if (extra.indexOf(q) < 0) { q.x = 40000 + i * 900; q.z = 40000; } }); for (const b of st.bios) { b.x = -40000; b.z = 40000; b.hx = b.x; b.hz = b.z; b.tx = b.x; b.tz = b.z; } },
    // one more ship held still at a place of its own
    also(kind, x, z, h) { const q = others.find(q => q.kind === kind && extra.indexOf(q) < 0); extra.push(q); q.fx = x; q.fz = z; q.fh = h || 0; forget(q); return q; },
    step(inp) { w.hold(); for (const q of extra) { q.x = q.fx; q.z = q.fz; q.h = q.fh; q.speed = 0; } sim.step(STEP, inp); for (const e of sim.events) w.ev.push(e); sim.events.length = 0; },
    run(secs, inp, each) { for (let i = 0; i < Math.round(secs * 30); i++) { w.step(typeof inp === 'function' ? inp(st, i) : inp); if (each && each(st, i) === false) return false; } return true; },
    track() { return st.tracks.find(k => k.id === tgt.id) || null; },
    range() { return Math.hypot(tgt.x - p.x, tgt.z - p.z); }
  };
  return w;
}
// the boat steers a compass course at Half
const settled = (seed, courseDeg, o) => { const w = fcWorld(seed, o); w.p.h = hdgOf(courseDeg); w.run(15, onCourse(courseDeg)); return w; };
const onCourse = (deg, more) => st => Object.assign({ throttle: 2, depthCmd: 20, rudder: clamp(-wrap(hdgOf(deg) - st.player.h) * 3, -0.8, 0.8) }, more || {});
const angle = (a, b) => Math.abs(wrap(a - b));

if (want('fc')) {
  const parts = [], F = SIM.V.fc;
  // 1. the log. Bearings at least 2 s apart, 60 entries at most, one 'ping' entry per echoing ship per ping, a 'scope' entry every 5 s while a ship is in sight,
  //    and nothing written in a step with no ping, no look and no listening pass.
  {
    let pingsOk = 0, pings = 0, stray = 0, gapBad = 0, over = 0, scopeN = 0, scopeBad = 0, keys = 0;
    for (let seed = 1; seed <= 6; seed++) {
      const sim = createSim({ mission: seed % 2 ? 'firstblood' : 'strait', seed }), st = sim.state, p = st.player; let first = null;
      for (let i = 0; i < 200 * 30 && !st.over; i++) {
        const n0 = st.fcObs, before = new Map(st.tracks.concat(st.btracks).map(k => [k.id, k.obs.filter(e => e.k === 'ping').length]));
        sim.step(STEP, { throttle: 1, depthCmd: st.t > 100 ? 9 : 20, mast: st.t > 120 && st.t < 150, ping: (st.t > 30 && st.t < 30.2) || (st.t > 60 && st.t < 60.2) });
        const pinged = sim.events.some(e => e.type === 'ping' && e.src === 'own'), listened = st.contacts[0] !== first; first = st.contacts[0]; sim.events.length = 0;
        if (st.fcObs > n0 && !pinged && !listened) stray++;
        if (pinged) { pings++; let ok = true;
          for (const s of st.ships) { const k = st.tracks.find(k => k.id === s.id), d = Math.hypot(s.x - p.x, s.z - p.z), got = k ? k.obs.filter(e => e.k === 'ping').length - (before.get(s.id) || 0) : 0; if (got !== (d < 6000 && !s.out ? 1 : 0)) ok = false; }
          if (ok) pingsOk++; }
        if (i % 30 === 0) for (const k of st.tracks.concat(st.btracks)) {
          if (k.obs.length > F.keep) over++;
          const b = k.obs.filter(e => e.k === 'bearing'), sc = k.obs.filter(e => e.k === 'scope');
          for (let j = 1; j < b.length; j++) if (b[j].t - b[j - 1].t < 2) gapBad++;
          for (let j = 1; j < sc.length; j++) { scopeN++; if (sc[j].t - sc[j - 1].t < 4.9) scopeBad++; }
          for (const e of k.obs) for (const key in e) if (!['t', 'x', 'z', 'b', 's', 'k', 'r', 'rs', 'c', 'cs'].includes(key)) keys++;
        }
      }
    }
    parts.push([pings >= 10 && pingsOk === pings && stray === 0 && gapBad === 0 && over === 0 && scopeN >= 10 && scopeBad === 0 && keys === 0,
      'the log: ' + pingsOk + '/' + pings + ' pings wrote exactly one fix per echoing ship; ' + stray + ' entries written in a step with no ping, look or listening pass; bearings 2 s apart or more; never over ' + F.keep + ' entries; ' + scopeN + ' periscope fixes 5 s apart']);
  }
  // 2. no truth leak. The solver is given the track's log and plain numbers, nothing else; and once nothing new is observed, where the ship really goes makes no difference.
  {
    let calls = 0, bad = 0;
    const plain = v => v === null || typeof v === 'number' || typeof v === 'boolean';
    for (let seed = 1; seed <= 4; seed++) {
      let st = null;
      const spy = (obs, o) => { calls++;
        if (st) { const mine = st.tracks.concat(st.btracks).some(k => k.obs === obs); if (!mine && obs.length) bad++; }
        for (const key in o) { if (key === 'prev') { const q = o[key]; if (q) for (const f in q) if (!plain(q[f])) bad++; } else if (!['t', 'x', 'z', 'from', 'holdC', 'holdS', 'still', 'wide'].includes(key) || !plain(o[key])) bad++; }
        return SIM.solveTrack(obs, o); };
      const sim = createSim({ mission: seed % 2 ? 'firstblood' : 'strait', seed, solver: spy }); st = sim.state;
      for (let i = 0; i < 120 * 30 && !st.over; i++) { sim.step(STEP, { throttle: 2, depthCmd: 20, ping: st.t > 20 && st.t < 20.2 }); sim.events.length = 0; }
    }
    // two copies of one game; from 90 s on the target is taken out of hearing, to two different places
    const far = side => { const w = fcWorld(5); w.place(1500, 20, 250, 5); w.run(40, onCourse(340)); w.run(50, onCourse(20));
      const n = st => st.fcObs; const n0 = w.st.fcObs; w.x = side * 60000; w.z = side * 30000; w.v = side > 0 ? 0 : 9; w.t0 = w.st.t;
      const sols = []; w.run(40, onCourse(20), (st, i) => { if (i % 30 === 29) sols.push(JSON.stringify(w.track().sol)); });
      return { sols, grew: w.st.tracks.find(k => k.id === w.tgt.id).obs.filter(e => e.t > 91).length, n0 }; };
    const a = far(1), b = far(-1);
    // and the solver itself: the same log and numbers give the same answer whatever else exists
    const w = fcWorld(6); w.place(1500, 20, 250, 5); w.run(60, onCourse(340));
    const k = w.track(), o = { t: w.st.t, x: w.p.x, z: w.p.z, from: 0, holdC: null, holdS: null, still: false, prev: null, wide: true }, s1 = JSON.stringify(SIM.solveTrack(k.obs, o));
    w.tgt.x += 5000; w.tgt.z -= 3000; const s2 = JSON.stringify(SIM.solveTrack(k.obs, o));
    parts.push([calls > 300 && bad === 0 && a.sols.length === 40 && a.sols.join() === b.sols.join() && a.grew === 0 && b.grew === 0 && s1 === s2,
      'no truth leak: ' + calls + ' solver calls were given only a track log and plain numbers; with nothing new observed, 40 s of solutions are identical wherever the ship really went']);
  }
  // 3. geometry. A merchant 1,200 m off, crossing; the boat at Half.
  {
    const N = 20; let straightGood = 0, straightKnown = 0, straightFlag = 0, zigGood = 0, zigOk = 0, zigFlag = 0, turned = 0, turnT = [], falseTurn = 0, pingPos = 0, pingCourse = 0, hulk = 0;
    for (let seed = 1; seed <= N; seed++) {
      const brg0 = (seed * 47) % 360, course = brg0 + 100 + (seed * 31) % 160, v = 4 + seed % 4;
      // a straight leg for 180 s
      { const w = settled(seed, brg0 + 20); w.place(1200, brg0, course, v); let good = false, known = false;
        w.run(180, onCourse(brg0 + 20), st => { const k = w.track(); if (k && k.sol.g >= 3) good = true; if (k && k.sol.r !== null) known = true; });
        if (good) straightGood++; if (known) straightKnown++; if (w.ev.some(e => e.type === 'fcTurn')) straightFlag++; }
      // 90 s one side of the bearing, a 40 degree zig, 90 s more
      { const w = settled(seed, brg0 + 20); w.place(1200, brg0, course, v); w.run(90, onCourse(brg0 + 20)); w.run(90, onCourse(brg0 - 20));
        const k = w.track(), s = k.sol; if (w.ev.some(e => e.type === 'fcTurn')) zigFlag++;
        if (s.g >= 3) { zigGood++; if (Math.abs(s.r - w.range()) / w.range() < 0.15 && angle(s.c, w.c) < 20 * DEG) zigOk++; } }
      // the same, then the target turns 60 degrees
      { const w = settled(seed, brg0 + 20); w.place(1200, brg0, course, v); w.run(90, onCourse(brg0 + 20)); w.run(90, onCourse(brg0 - 20));
        if (w.ev.some(e => e.type === 'fcTurn')) falseTurn++;
        w.ev.length = 0; w.turn(seed % 2 ? 60 : -60); const t0 = w.st.t; let at = -1;
        w.run(30, onCourse(brg0 - 20), st => { if (at < 0 && w.ev.some(e => e.type === 'fcTurn')) at = st.t - t0; });
        if (at >= 0) { turned++; turnT.push(at); } }
      // one ping and nothing else: the place is known, the course is not
      { const w = fcWorld(seed); w.place(3900, brg0, course, v); w.run(4, st => ({ throttle: 0, depthCmd: 20, ping: st.t > 1 && st.t < 1.2 }));
        const s = w.track().sol; if (s.pg >= 3 && Math.abs(s.r - w.range()) / w.range() < 0.15) pingPos++; if (s.g < 3 && s.c === null) pingCourse++; }
    }
    // a hulk is known to lie still: one fix is enough
    { const sim = createSim({ mission: 'shakedown', seed: 3 }), st = sim.state; for (let i = 0; i < 6 * 30; i++) { sim.step(STEP, { throttle: 1, depthCmd: 20, ping: st.t > 1 && st.t < 1.2 }); } const k = st.tracks[0]; if (k && k.cls === 'hulk' && k.sol.g >= 3 && k.sol.c === null) hulk = 1; }
    turnT.sort((a, b) => a - b);
    parts.push([straightGood === 0 && straightKnown === 0 && straightFlag === 0, 'a straight leg, 180 s: grade Good in ' + straightGood + '/' + N + ', range known in ' + straightKnown + '/' + N + ', false turn flags ' + straightFlag]);
    parts.push([zigGood >= N * 0.8 && zigOk >= N * 0.8 && zigFlag === 0, 'a 40 degree zig then 90 s: Good in ' + zigGood + '/' + N + ', of which ' + zigOk + ' have the range within 15% and the course within 20 degrees; false turn flags ' + zigFlag]);
    parts.push([turned >= N * 0.8, 'the target turns 60 degrees: flagged within 30 s in ' + turned + '/' + N + (turnT.length ? ' (median ' + turnT[turnT.length >> 1].toFixed(0) + ' s)' : '')]);
    parts.push([pingPos === N && pingCourse === N && hulk === 1, 'a single ping: position Good in ' + pingPos + '/' + N + ', course unknown and grade below Good in ' + pingCourse + '/' + N + '; a hulk, known to lie still, grades Good on one fix']);
  }
  // 4. manual correction: a course set by hand is held through 30 automatic updates, the fit works round it, and Auto gives it back
  {
    const w = fcWorld(9); w.place(1200, 30, 200, 5); w.run(60, onCourse(50)); w.run(60, onCourse(10));
    const id = w.tgt.id, k0 = w.track(), n0 = k0.n;
    w.run(0.1, onCourse(10, { target: id, cmd: 'course+' })); w.run(0.1, onCourse(10, { target: id }));
    const held = w.track().holdC, deg = ((90 - held / DEG) % 360 + 360) % 360;
    let kept = true; w.run(31, onCourse(10, { target: id }), () => { const k = w.track(); if (k.holdC !== held || !k.sol.hc || Math.abs(wrap(k.sol.c - held)) > 1e-9 || k.sol.cs !== 0) kept = false; });
    const updates = w.track().n - n0;
    w.run(0.1, onCourse(10, { target: id, cmd: 'course+' })); w.run(0.1, onCourse(10, { target: id })); const up = ((90 - w.track().holdC / DEG) % 360 + 360) % 360;
    w.run(0.1, onCourse(10, { target: id, cmd: 'speed+' })); w.run(0.1, onCourse(10, { target: id })); const spd = w.track().holdS / KN;
    // Restart fit clears the log and keeps what is held
    w.run(0.1, onCourse(10, { target: id, cmd: 'restart' })); const afterRestart = w.track(), cleared = afterRestart.obs.length <= 1 && afterRestart.holdC !== null && afterRestart.holdS !== null;
    w.run(0.1, onCourse(10, { target: id })); w.run(0.1, onCourse(10, { target: id, cmd: 'auto' })); const auto = w.track().holdC === null && w.track().holdS === null;
    w.run(3, onCourse(10, { target: id })); const free = !w.track().sol.hc && !w.track().sol.hs;
    // a held course that is wrong: the newest bearings say so, and the value stays
    const w2 = fcWorld(9); w2.place(1200, 30, 200, 6); w2.run(90, onCourse(50)); w2.run(60, onCourse(10));
    const tc = ((90 - w2.c / DEG) % 360 + 360) % 360; let off = false;
    for (let i = 0; i < 9; i++) { w2.run(0.1, onCourse(10, { target: w2.tgt.id, cmd: 'course+' })); w2.run(0.1, onCourse(10, { target: w2.tgt.id })); }
    const wrongC = w2.track().holdC; w2.run(40, onCourse(10, { target: w2.tgt.id }), () => { if (w2.track().sol.off) off = true; });
    parts.push([Math.abs(deg % 10) < 1e-6 && kept && updates >= 30 && Math.abs(wrap((up - deg - 10) * DEG)) < 1e-6 && Math.abs(spd - Math.round(spd)) < 1e-6 && cleared && auto && free && off && w2.track().holdC === wrongC,
      'by hand: a course of ' + deg.toFixed(0) + ' held through ' + updates + ' updates, +10 gives ' + up.toFixed(0) + ', a speed of ' + spd.toFixed(0) + ' kn; Restart fit clears the log and keeps both; Auto frees both; a wrong course (true ' + tc.toFixed(0) + ') is kept and reported as disagreeing']);
  }
  // 5. the solver's budget: at most 1 ms of solver time for each simulated second with 6 tracks (so 4 ms a second at 4x time). The ships are set around the boat by hand
  //    and jump to new tracks every 90 s, which is the costly case: every jump is a turn, and the fit starts again from scratch.
  {
    const budget = () => { let ms = 0, calls = 0, least = 99, most = 0;
      const timed = (obs, o) => { const t0 = performance.now(), r = SIM.solveTrack(obs, o); ms += performance.now() - t0; calls++; return r; };
      const sim = createSim({ mission: 'strait', seed: 2, solver: timed }), st = sim.state, p = st.player, n = st.ships.length;
      for (let i = 0; i < 300 * 30 && !st.over; i++) {
        st.ships.forEach((q, j) => { const a = j * 2 * PI / n, c = a + 2 + j, v = 3 + j % 5, dt = st.t % 90; q.x = p.x + Math.cos(a) * (900 + 150 * j) + Math.cos(c) * v * dt; q.z = p.z - Math.sin(a) * (900 + 150 * j) - Math.sin(c) * v * dt; q.h = c; q.speed = v; q.out = false; });
        st.bios.forEach((b, j) => { b.x = p.x + 700 + 200 * j; b.z = p.z + 500; b.hx = b.x; b.hz = b.z; b.tx = b.x; b.tz = b.z; });
        sim.step(STEP, { throttle: 2, depthCmd: 20, rudder: clamp(-wrap(PI / 2 + (Math.floor(st.t / 70) % 2 ? 1 : -1) * 25 * DEG - p.h) * 3, -0.8, 0.8) }); sim.events.length = 0;
        if (st.t > 30) { const k = st.tracks.length + st.btracks.length; least = Math.min(least, k); most = Math.max(most, k); }
      }
      return { per: ms / st.t, each: ms / calls, rate: calls / st.t, least, most }; };
    budget(); const b = [budget(), budget(), budget()].sort((x, y) => x.per - y.per)[1];      // the middle one of three, after a warm-up
    parts.push([b.least >= 5 && b.per < 1 && b.each * 10 < 1, 'the budget: ' + b.per.toFixed(3) + ' ms of solver time for each simulated second with ' + b.least + ' to ' + b.most + ' tracks (' + b.rate.toFixed(1) + ' fits a second, ' + (b.each * 1000).toFixed(0) + ' microseconds each; ten tracks would take ' + (b.each * 10).toFixed(3) + ' ms); the limit is 1 ms']);
  }
  check('fire control', parts, parts.length + ' rules hold: the log, no truth leak, geometry, correction by hand, the solver budget (-v lists them)');
}

if (want('weapon')) {
  const parts = [], T = SIM.V.torp, K = SIM.V.attack;
  const fires = w => w.ev.filter(e => e.type === 'fire' && e.id);
  const hits = (w, s) => w.ev.filter(e => e.type === 'hit' && (!s || e.ship === s.id));
  // a target lying still dead ahead at this range; one ping, then a shot with these settings on the selected contact
  const shot = (seed, range, set, opt) => {
    opt = opt || {};
    const w = fcWorld(seed); w.p.h = PI / 2; w.place(range, 0, 90, 0); const prof = []; let id = 0, enable = 0, max = 0;
    w.run(4, st => ({ throttle: 1, depthCmd: 20, ping: opt.ping !== false && st.t > 1 && st.t < 1.2 }));
    const inp = st => Object.assign({ throttle: 1, depthCmd: 20, target: opt.select === false ? 0 : w.tgt.id, fire: st.t > 4.1 && st.t < 4.4 }, set);
    w.run(opt.secs || 110, inp, st => { const t = st.torps.find(t => t.side === 0); if (t) { id = t.id; enable = t.enable; max = t.max; prof.push([t.run, t.depth, t.phase]); } if (!t && id && opt.stop !== false) return false; });
    return { w, prof, enable, max, fire: fires(w)[0], hit: hits(w, w.tgt)[0] };
  };
  // depth: shallow and deep runs at a target 1,200 m off with a Short enable both hit, by different roads
  {
    const sh = shot(3, 1200, { enable: 1, runDepth: 0 }), dp = shot(3, 1200, { enable: 1, runDepth: 1 });
    const deepest = r => Math.max(...r.prof.map(q => q[1])), atEnable = r => { const q = r.prof.find(q => q[0] >= r.enable); return q ? q[1] : 99; };
    parts.push([!!sh.hit && !!dp.hit && deepest(sh) < 25 && deepest(dp) >= K.deep.run - 1 && atEnable(dp) <= T.depth + 1 && sh.enable === K.short && dp.enable === K.short,
      'run depth: at 1,200 m with a Short enable a shallow run (deepest ' + deepest(sh).toFixed(0) + ' m) and a deep run (deepest ' + deepest(dp).toFixed(0) + ' m, at ' + atEnable(dp).toFixed(0) + ' m by the enable point) both hit']);
    // a Long enable, and a ship lying across the track 800 m out: the deep run passes under it, the shallow run hits it
    const under = shot(3, 800, { enable: 2, runDepth: 1 }, { select: false, ping: false, secs: 50, stop: false }), over = shot(3, 800, { enable: 2, runDepth: 0 }, { select: false, ping: false, secs: 50 });
    const at800 = under.prof.find(q => q[0] >= 800);
    parts.push([!under.hit && !!over.hit && at800 && at800[1] >= 30 && at800[0] >= K.arm, 'a ship across the track at 800 m of run: the deep run passes under it (armed, at ' + (at800 ? at800[1].toFixed(0) : '?') + ' m), the shallow run hits']);
    // too close for a deep run: the torpedo climbs from the tube
    const close = SIM.firePlan(0, 0, 1, 150, null, null, null);
    parts.push([close.close && !close.deep && !SIM.firePlan(0, 1, 1, 20, null, null, null).close, 'a deep run with too short an enable distance is refused: the torpedo climbs from the tube']);
  }
  // enable and reach
  {
    let worst = 0, n = 0, ok = true;
    for (const launch of [0, 1]) for (const enable of [0, 1, 2]) for (const run of [null, 200, 900, 1700, 2500, 5000]) { const q = SIM.firePlan(launch, enable, 0, 20, run, run, run === null ? null : run * 0.1); n++; worst = Math.max(worst, q.enable / q.max); if (q.enable > q.max + 1e-9 || Math.abs(q.max - 0.65 * q.reach) > 1e-6) ok = false; }
    const swim = SIM.firePlan(0, 0, 0, 20, null, null, null), imp = SIM.firePlan(1, 0, 0, 20, null, null, null);
    const far = shot(4, 2400, { enable: 0 }, { secs: 3 }), beyond = shot(4, 5000, { enable: 0 }, { secs: 3 }), near = shot(4, 1200, { enable: 0 }, { secs: 3 });
    parts.push([ok && far.enable <= far.max && Math.abs(far.enable - far.max) < 1 && near.enable > K.short && near.enable < 800 && !near.fire.beyond && !far.fire.beyond && beyond.fire.beyond && beyond.fire.aimed && beyond.enable <= beyond.max,
      'enable: never past 0.65 of the reach in ' + n + ' settings (reach ' + swim.reach.toFixed(0) + ' m swim-out, ' + imp.reach.toFixed(0) + ' m impulse); Auto gives ' + near.enable.toFixed(0) + ' m on a 1,200 m solution and the most (' + far.enable.toFixed(0) + ' m) on a 2,400 m one; a 5 km solution fires and is reported beyond torpedo reach']);
  }
  // aim: fire control leads a crossing target from its solution, never from the truth; with nothing selected the torpedo runs out along the bow
  {
    let led = 0, bow = 0, N = 8, hitN = 0;
    for (let seed = 1; seed <= N; seed++) {
      const w = fcWorld(seed); w.p.h = PI / 2; w.place(1300, 20, 270, 6);
      w.run(60, onCourse(40)); w.run(75, onCourse(0));
      const k = w.track(), s = k.sol, lead = SIM.intercept(w.p.x + Math.cos(w.p.h) * 36, w.p.z - Math.sin(w.p.h) * 36, s.x, s.z, s.v !== null ? s.vx : 0, s.v !== null ? s.vz : 0, T.speed, SIM.firePlan(0, 0, 0, 20, null, null, null).lag);
      w.run(0.2, onCourse(0, { target: w.tgt.id, fire: true })); const f = fires(w)[0], t = w.st.torps.find(t => t.side === 0);
      if (f && f.aimed && t && Math.abs(wrap(t.gyro - lead.h)) < 0.02 && s.g >= 2) led++;
      w.run(100, onCourse(0, { target: w.tgt.id }), st => st.torps.some(t => t.side === 0)); if (hits(w, w.tgt).length) hitN++;
      const w2 = fcWorld(seed); w2.p.h = PI / 2; w2.place(1300, 20, 270, 6); w2.run(30, onCourse(0)); w2.run(0.2, onCourse(0, { fire: true }));
      const f2 = fires(w2)[0], t2 = w2.st.torps.find(t => t.side === 0); if (f2 && !f2.aimed && t2 && !t2.aimed && t2.enable === T.enable) bow++;
    }
    parts.push([led >= N - 1 && bow === N && hitN >= N - 2, 'aim: ' + led + '/' + N + ' shots on a Fair or better solution leave on the lead course fire control worked out, and ' + hitN + ' hit the crossing ship; ' + bow + '/' + N + ' shots with nothing selected run out along the bow with the 250 m enable']);
  }
  // the defensive snap shot in Hunted: with nothing selected, or with a contact selected that has no solution yet, Fire sends the torpedo out along the bow
  // on that very step; and with the frigate 700 m off the bow such a shot hits it
  {
    const N = 5; let bow = 0, none = 0, hitN = 0;
    for (let seed = 1; seed <= N; seed++) {
      const sim = createSim({ mission: 'hunted', seed }), st = sim.state, p = st.player, ev = [];
      const go = (sec, inp) => { for (let i = 0; i < Math.round(sec * 30) && !st.over; i++) { sim.step(STEP, inp); for (const e of sim.events) ev.push(e); sim.events.length = 0; } };
      const shots = () => ev.filter(e => e.type === 'fire' && e.id);
      go(3, { throttle: 2, depthCmd: 20 });
      const c = st.contacts.find(q => q.kind === 'ship'), k = c ? st.tracks.find(q => q.id === c.id) : null, h0 = p.h;
      go(1 / 30, { throttle: 2, depthCmd: 20, fire: true, target: c ? c.id : 0 });
      const f = shots()[0], t = f ? st.torps.find(q => q.id === f.id) : null;
      if (k && k.sol.g === 0 && f && !f.aimed && f.enable === T.enable && t && !t.aimed && Math.abs(wrap(t.h - h0)) < 0.02) none++;
      go(8, { throttle: 2, depthCmd: 20 });
      const fr = st.ships.find(q => q.kind === 'frigate'); fr.x = p.x + Math.cos(p.h) * 700; fr.z = p.z - Math.sin(p.h) * 700; fr.speed = 0;
      const n0 = shots().length, h1 = p.h, t1 = st.t;
      go(1 / 30, { throttle: 2, depthCmd: 20, fire: true });
      const f2 = shots()[n0], t2 = f2 ? st.torps.find(q => q.id === f2.id) : null;
      if (f2 && Math.abs(f2.t - t1) < 2 * STEP && !f2.aimed && f2.enable === T.enable && t2 && Math.abs(wrap(t2.h - h1)) < 0.02) bow++;
      go(60, { throttle: 2, depthCmd: 20 });
      if (f2 && ev.some(e => e.type === 'hit' && e.id === f2.id && e.ship === fr.id)) hitN++;
    }
    parts.push([none === N && bow === N && hitN >= N - 1, 'the Hunted snap shot: ' + none + '/' + N + ' shots with a contact selected that has no solution yet, and ' + bow + '/' + N + ' with nothing selected, leave along the bow on the step Fire is pressed, with the ' + T.enable + ' m enable; ' + hitN + '/' + N + ' of those hit the frigate 700 m off the bow']);
  }
  // arming: a ship 200 m ahead is passed harmlessly
  {
    const w = fcWorld(2); w.p.h = PI / 2; w.place(200, 0, 90, 0); let inside = 0, early = 0;
    w.run(1, { throttle: 0, depthCmd: 20 }); w.run(12, st => ({ throttle: 0, depthCmd: 20, fire: st.t > 1.1 && st.t < 1.4 }), st => { const t = st.torps.find(t => t.side === 0); if (t && t.run < K.arm) { const dx = t.x - w.tgt.x, dz = t.z - w.tgt.z, c = Math.cos(w.tgt.h), s = Math.sin(w.tgt.h); if (Math.abs(dx * c - dz * s) < w.tgt.hl && Math.abs(dx * s + dz * c) < w.tgt.hb && t.depth < 13) inside++; } });
    for (const e of hits(w)) { if (e.t < 1.4 + 11) early++; }
    const first = w.ev.find(e => e.type === 'hit');
    parts.push([inside > 0 && !w.ev.some(e => e.type === 'hit' && e.t < 9), 'arming: a ship 200 m ahead is run through for ' + inside + ' steps before the ' + K.arm + ' m mark without going off' + (first ? ' (it comes back armed and hits at ' + first.t.toFixed(0) + ' s)' : '')]);
  }
  // swim-out: slower off the mark, and heard by a frigate at a shorter range than an impulse launch
  {
    const speedAt = launch => { const w = fcWorld(2); w.p.h = PI / 2; w.place(3000, 0, 90, 0); w.run(1, { throttle: 0, depthCmd: 20 }); w.run(0.2, { throttle: 0, depthCmd: 20, fire: true, launch }); const v0 = w.st.torps[0].speed; w.run(6, { throttle: 0, depthCmd: 20, launch }); const v6 = w.st.torps[0].speed; w.run(7, { throttle: 0, depthCmd: 20, launch }); return [v0, v6, w.st.torps[0].speed, w.st.torps[0].run]; };
    const sw = speedAt(0), im = speedAt(1);
    // a frigate lying stopped, bow on, at this range: how often does the launch alert it?
    const heard = (launch, d) => rate(40, i => { const w = fcWorld(100 + i, { kind: 'frigate' }); w.p.h = PI / 2; w.place(d, 0, 180, 0); w.run(0.5, { throttle: 0, depthCmd: 150, silent: true }); const a0 = w.st.stats.firstAlert; w.run(0.3, { throttle: 0, depthCmd: 150, fire: true, launch }); return a0 < 0 && w.st.stats.firstAlert >= 0; });
    const s14 = heard(0, 1400), s155 = heard(0, 1550), i155 = heard(1, 1550), i17 = heard(1, 1700);
    parts.push([sw[0] <= K.swim.speed + 0.5 && sw[1] < T.speed - 5 && sw[2] === T.speed && im[1] === T.speed && sw[3] < im[3] - 100 && s14 >= 0.6 && s155 === 0 && i155 >= 0.6 && i17 === 0,
      'swim-out leaves at ' + sw[0].toFixed(0) + ' m/s and is at run speed by 13 s (' + (im[3] - sw[3]).toFixed(0) + ' m behind an impulse launch); a stopped frigate hears it at 1,400 m in ' + pct(s14) + ' of launches and at 1,550 m in ' + pct(s155) + ', an impulse launch at 1,550 m in ' + pct(i155) + ' and at 1,700 m in ' + pct(i17)]);
  }
  // orders down the wire
  {
    // A lies 700 m ahead, B 1,500 m off on the starboard bow. The torpedo is fired along the bow, locks on to A, and is then sent to B.
    const w = fcWorld(7); w.p.h = PI / 2; w.place(700, 0, 90, 0); const A = w.tgt, B = w.also('fishing', w.p.x + 1100, w.p.z - 1100, 0);
    w.run(4, st => ({ throttle: 0, depthCmd: 20, ping: st.t > 1 && st.t < 1.2 }));
    w.run(40, st => ({ throttle: 0, depthCmd: 20, enable: 1, launch: 1, fire: st.t > 4.1 && st.t < 4.4 }), st => !st.torps.some(t => t.phase === 'home'));
    const t = w.st.torps.find(t => t.side === 0), lockedA = !!t && t.phase === 'home' && t.target === A.id, gB = w.st.tracks.find(k => k.id === B.id).sol.g;
    w.run(0.1, { throttle: 0, depthCmd: 20, target: B.id, cmd: 'retarget' });
    let transit = 0, reacq = 0, hadA = 0;
    w.run(60, { throttle: 0, depthCmd: 20, target: B.id }, st => { const q = st.torps.find(q => q.id === t.id); if (!q) return false;
      if (q.phase === 'transit') { transit++; if (q.target || q.pod || q.bait) reacq++; const d = Math.hypot(A.x - q.x, A.z - q.z); if (d < T.seek && Math.abs(wrap(bearing(q.x, q.z, A.x, A.z) - q.h)) < T.cone) hadA++; }
      if (q.target === A.id) reacq++; });
    const hitB = hits(w, B).length > 0, re = w.ev.find(e => e.type === 'retarget');
    parts.push([lockedA && gB >= 1 && !!re && transit > 30 && hadA > 0 && reacq === 0 && hitB, 'Retarget: locked on a ship 700 m ahead, the torpedo is sent to another contact; for ' + (transit / 30).toFixed(0) + ' s of transit it locks on to nothing (the first ship lay in its cone for ' + hadA + ' steps), then finds and hits the second']);
    // refused: a contact with no solution, or one that is no longer tracked
    const w3 = fcWorld(7); w3.p.h = PI / 2; w3.place(3000, 0, 90, 0); w3.run(2, { throttle: 0, depthCmd: 20 }); w3.run(0.3, { throttle: 0, depthCmd: 20, fire: true }); w3.ev.length = 0;
    w3.run(0.1, { throttle: 0, depthCmd: 20, target: w3.tgt.id, cmd: 'retarget' }); const none = w3.ev.find(e => e.type === 'refuse');
    w3.run(0.1, { throttle: 0, depthCmd: 20, target: 0 }); w3.run(0.1, { throttle: 0, depthCmd: 20, target: 424242, cmd: 'retarget' }); const gone = w3.ev.filter(e => e.type === 'refuse')[1];
    parts.push([!!none && none.why === 'grade' && !!gone && gone.why === 'target' && w3.st.torps[0].phase === 'run', 'Retarget is refused, with the reason, for a contact with no solution and for one no longer tracked']);
  }
  {
    // Reject: a torpedo circling a noisemaker is told to leave it; it searches again and does not go back
    const w = fcWorld(8); w.p.h = PI / 2; w.place(1500, 0, 90, 0);
    w.run(2, { throttle: 0, depthCmd: 20 }); w.run(18, st => ({ throttle: 0, depthCmd: 20, enable: 1, launch: 1, fire: st.t > 2.1 && st.t < 2.4 }));
    const t = w.st.torps.find(t => t.side === 0), dc = { id: 77777, side: 1, x: t.x + Math.cos(t.h) * 150, z: t.z - Math.sin(t.h) * 150, depth: 6, life: 60 };
    w.st.decoys.push(dc); t.phase = 'bait'; t.bait = dc.id; t.seen.push(dc.id);
    w.run(1, { throttle: 0, depthCmd: 20 }); const view = w.st.seeker, cue = view && view.lock && !view.lock.moving && !view.lock.mach;
    w.run(0.1, { throttle: 0, depthCmd: 20, cmd: 'reject' }); const after = t.phase, rej = t.rej.slice(); let back = 0;
    w.run(30, { throttle: 0, depthCmd: 20 }, st => { if (t.bait === dc.id) back++; return st.torps.includes(t); });
    // a ship lock reads as moving, with machinery; and rejecting it throws the chance away
    const w2 = fcWorld(8); w2.p.h = PI / 2; w2.place(900, 350, 90, 5);
    w2.run(2, { throttle: 0, depthCmd: 20 }); w2.run(40, st => ({ throttle: 0, depthCmd: 20, enable: 1, launch: 1, fire: st.t > 2.1 && st.t < 2.4 }), st => !st.torps.some(t => t.phase === 'home'));
    w2.run(0.2, { throttle: 0, depthCmd: 20 }); const v2 = w2.st.seeker, cue2 = v2 && v2.lock && v2.lock.moving && v2.lock.mach, t2 = w2.st.torps.find(t => t.side === 0);
    w2.run(0.1, { throttle: 0, depthCmd: 20, cmd: 'reject' }); let again = 0; w2.run(40, { throttle: 0, depthCmd: 20 }, st => { if (t2.target === w2.tgt.id) again++; return st.torps.includes(t2); });
    // the list holds two: a third rejection drops the oldest
    t.rej = [1, 2]; t.phase = 'home'; t.target = 3; if (!w.st.torps.includes(t)) w.st.torps.push(t); t.wire = true; t.life = 50; w.p.wireId = t.id; w.run(1 / 30, { throttle: 0, depthCmd: 20, cmd: 'reject' });
    // with no lock there is nothing to reject
    const w4 = fcWorld(8); w4.p.h = PI / 2; w4.place(3000, 0, 90, 0); w4.run(2, { throttle: 0, depthCmd: 20 }); w4.run(0.3, { throttle: 0, depthCmd: 20, fire: true }); w4.ev.length = 0; w4.run(0.1, { throttle: 0, depthCmd: 20, cmd: 'reject' });
    const no = w4.ev.find(e => e.type === 'refuse');
    parts.push([cue && after === 'search' && rej.length === 1 && rej[0] === dc.id && back === 0 && cue2 && again === 0 && t.rej.join() === '2,3' && !!no && no.why === 'nolock',
      'Reject: a lock on a noisemaker reads "stationary, no machinery" in the seeker view; rejected, the torpedo searches again and never returns to it. A ship reads "moving, machinery"; rejected, it is never locked on to again. The list keeps the last two. With no lock the order is refused.']);
  }
  {
    // selection: the newest torpedo takes the wire orders; another can be picked; when the picked one is gone the orders fall to the next still on its wire
    const w = fcWorld(9); w.p.h = PI / 2; w.place(900, 0, 90, 0);
    w.run(2, { throttle: 0, depthCmd: 20 }); w.run(0.3, { throttle: 0, depthCmd: 20, fire: true, launch: 1 }); const a = w.st.torps[0].id;
    w.run(4, { throttle: 0, depthCmd: 20 }); w.run(0.3, { throttle: 0, depthCmd: 20, fire: true, launch: 1 }); const b = w.st.torps[1].id, newest = w.p.wireId === b;
    w.run(0.1, { throttle: 0, depthCmd: 20, cmd: 'weapon', arg: a }); const picked = w.p.wireId === a;
    w.run(0.1, { throttle: 0, depthCmd: 20 }); w.run(0.1, { throttle: 0, depthCmd: 20, cmd: 'next' }); const nxt = w.p.wireId === b;
    w.run(0.1, { throttle: 0, depthCmd: 20 }); w.run(0.1, { throttle: 0, depthCmd: 20, cmd: 'weapon', arg: a });
    let fell = false, stale = 0; w.run(60, { throttle: 0, depthCmd: 20 }, st => { const ids = st.torps.filter(t => t.side === 0 && t.wire).map(t => t.id); if (st.player.wireId && !ids.includes(st.player.wireId)) stale++; if (!ids.includes(a) && ids.includes(b) && st.player.wireId === b) fell = true; return ids.length > 0; });
    // homing does not end the selection (it did before Stage I)
    const w2 = fcWorld(9); w2.p.h = PI / 2; w2.place(900, 0, 90, 0); w2.run(2, { throttle: 0, depthCmd: 20 }); let homingSel = false;
    w2.run(40, st => ({ throttle: 0, depthCmd: 20, launch: 1, fire: st.t > 2.1 && st.t < 2.4 }), st => { const t = st.torps.find(t => t.side === 0); if (t && t.phase === 'home' && st.player.wireId === t.id && st.seeker && st.seeker.id === t.id) homingSel = true; });
    parts.push([newest && picked && nxt && fell && stale === 0 && w.p.wireId === 0 && homingSel, 'selection: the newest torpedo is selected; another can be picked, by name or with Next; when the picked one hits, the orders fall to the other still on its wire, and to none when that is gone; a homing torpedo stays selected']);
  }
  {
    // the wire cut: every wire order is refused aloud
    const w = fcWorld(10); w.p.h = PI / 2; w.place(3000, 0, 90, 0);
    w.run(2, { throttle: 2, depthCmd: 20 }); w.run(0.3, { throttle: 2, depthCmd: 20, fire: true }); const t = w.st.torps[0];
    w.run(12, { throttle: 4, depthCmd: 20 }); const cut = w.ev.find(e => e.type === 'wireCut'); w.ev.length = 0;
    for (const c of [{ cmd: 'retarget', target: w.tgt.id }, { cmd: 'reject' }, { cmd: 'next' }, { cmd: 'weapon', arg: t.id }, { wire: 1 }]) { w.run(0.1, Object.assign({ throttle: 2, depthCmd: 20 }, c)); w.run(0.1, { throttle: 2, depthCmd: 20 }); }
    const ref = w.ev.filter(e => e.type === 'refuse'), h0 = t.h; w.run(1, { throttle: 2, depthCmd: 20, wire: 1 });
    parts.push([!!cut && cut.sel === true && !t.wire && w.p.wireId === 0 && w.st.seeker === null && ref.length === 5 && ref.every(e => e.why === 'wire') && Math.abs(wrap(t.h - h0)) < 1e-9 && t.rej.length === 0,
      'the wire cut (by speed): the selected weapon is dropped, and Retarget, Reject, Next, picking it and steering are each refused with an event (' + ref.map(e => e.what).join(', ') + ')']);
  }
  {
    // search patterns: with nothing to find, a Snake sweeps 30 degrees either side and gets less far along its course than a Straight run; a Circle turns once round
    const road = search => { const w = fcWorld(11); w.p.h = PI / 2; w.place(30000, 0, 90, 0); w.run(1, { throttle: 0, depthCmd: 20 }); const hs = []; let x0 = 0, z0 = 0, turned = 0, prev = null;
      w.run(70, st => ({ throttle: 0, depthCmd: 20, launch: 1, enable: 1, search, fire: st.t > 1.1 && st.t < 1.4 }), st => { const t = st.torps[0]; if (!t) return; if (prev !== null) turned += wrap(t.h - prev); prev = t.h; hs.push(wrap(t.h - PI / 2)); });
      const t = w.st.torps[0]; return { adv: t.z, swing: [Math.min(...hs), Math.max(...hs)], turned }; };
    const st0 = road(0), sn = road(1), ci = road(2);
    parts.push([Math.abs(st0.swing[0]) < 1e-6 && Math.abs(st0.swing[1]) < 1e-6 && sn.swing[0] < -0.5 && sn.swing[1] > 0.5 && sn.swing[1] < 0.54 && -sn.adv < -st0.adv - 50 && Math.abs(Math.abs(ci.turned) - 2 * PI) < 0.05,
      'search: Straight holds its course; Snake swings ' + (sn.swing[1] / DEG).toFixed(0) + ' degrees either side and is ' + (sn.adv - st0.adv).toFixed(0) + ' m less far along after 70 s; Circle turns once round (' + (Math.abs(ci.turned) / DEG).toFixed(0) + ' degrees) and runs on']);
  }
  check('weapon', parts, parts.length + ' rules hold: run depth, enable and reach, aim, arming, swim-out, Retarget, Reject, selection, the wire cut, search patterns (-v lists them)');
}
/*STAGE-I-END*/
/*STAGE-J-BEGIN*/
/* ---------- Stage J: the anti-ship missile, the tubes and the rack, and the frigate's defences ---------- */
// Staging for these checks: the fixed scene that section 5 of the brief sets for its balance table. The boat is at 30 m and 4 knots; one ship of the First
// Blood sea is the target, due north at 5,000 m, crossing at 8 knots; every other ship and all sea life is far away. Fire control's solution for the target is
// exact: it is fitted to a log of noiseless fixes, so the scene measures the missile and the defences, not the aim. The target is moved by hand along its
// track until a frigate first sees a missile; from then on the ships sail themselves. Options change one thing at a time (range, depth, target kind, ...).
const MQ = SIM.V.missile, MSG = SIM.MSG;
const brgTo = (ax, az, bx, bz) => Math.atan2(-(bz - az), bx - ax);
function mWorld(seed, o) {
  o = o || {};
  // whenever the sim fits the target's track again it is handed the noiseless log (until the ship starts to react, when its last exact fit stands); 'plain' leaves the sim's own fitter alone
  let K = null, clean = null;
  const solver = o.plain ? undefined : (obs, q) => K && obs === K.obs ? (w.free ? K.sol : SIM.solveTrack(clean(q.t), Object.assign({}, q, { from: -1e9, holdC: null, holdS: null, wide: true }))) : SIM.solveTrack(obs, q);
  // build: another build of the sim to make the world in (the 'unchanged' check; 'plain' worlds only, as the fitter handed in above is this build's)
  const sim = (o.build || SIM).createSim({ mission: o.mission || 'firstblood', seed, solver, difficulty: o.difficulty || 'standard' }), st = sim.state, p = st.player;
  const tgt = o.convoy ? st.ships[0] : st.ships.find(q => q.kind === (o.kind || 'frigate'));
  const w = { sim, st, p, tgt, ev: [], free: false, launched: false, pins: [], inp: { throttle: 1, depthCmd: o.depth || 30, weapon: 1, attack: o.attack || 0, route: o.route || 0, mast: !!o.mast, target: tgt.id } };
  if (!o.convoy) for (const q of st.ships) if (q !== tgt) { q.x = 60000 + q.id * 500; q.z = 60000; q.wp = [{ x: q.x + 1e5, z: q.z }]; q.wi = 0; }
  for (const b of st.bios) { b.x = b.hx = b.tx = -60000; b.z = b.hz = b.tz = 60000; }
  for (const h of st.helos) h.fuel = 1e9;
  st.bed.shoals.length = 0;
  const place = () => { p.h = PI / 2; p.depth = o.depth || 30; p.depthCmd = p.depth; p.speed = (o.knots || 4) * KN; };
  p.x = 0; p.z = 0; place();
  // the escorted row: the Strait Shadow convoy sails for 20 s to settle on its stations, then the boat is put off the high-value ship's beam
  if (o.convoy) { for (let i = 0; i < 600; i++) sim.step(STEP, { throttle: 1, depthCmd: p.depth }); sim.events.length = 0; p.x = tgt.x; p.z = tgt.z + (o.range || 5000); place(); st.tracks.length = 0; }
  const R = o.range || 5000;
  w.tx = 0; w.tz = -R; w.c = o.course === undefined ? 0 : o.course; w.v = (o.tknots === undefined ? 8 : o.tknots) * KN; w.t0 = 0;
  w.hold = () => { for (const q of w.pins) { q.s.x = q.x; q.s.z = q.z; q.s.h = q.h; q.s.speed = 0; }
    if (w.free || o.convoy) return; const dt = st.t - w.t0; tgt.x = w.tx + Math.cos(w.c) * w.v * dt; tgt.z = w.tz - Math.sin(w.c) * w.v * dt; tgt.h = w.c; tgt.speed = w.v; };
  // the ship turns by so much, where it is, and holds the new course
  w.turn = by => { const dt = st.t - w.t0; w.tx += Math.cos(w.c) * w.v * dt; w.tz -= Math.sin(w.c) * w.v * dt; w.t0 = st.t; w.c += by; w.hold(); };
  // one more ship, held still at a place of its own
  w.also = (kind, x, z, h) => { const s = st.ships.find(q => q.kind === kind && q !== tgt && !w.pins.some(n => n.s === q)); w.pins.push({ s, x, z, h: h || 0 }); return s; };
  // the alert level the other side holds, with no idea where the boat is
  w.level = l => { const e = st.enemy; e.base = l; e.level = l; e.x = 30000; e.z = 30000; e.err = 260; e.age = 0; e.fixAge = 99; e.cues = l ? 4 : 0; };
  w.step = inp => { w.hold(); p.speed = Math.min(p.speed, (o.knots || 4) * KN); if (o.level !== undefined && !w.launched) w.level(o.level); if (w.pre) w.pre();
    sim.step(STEP, Object.assign({}, w.inp, inp || {})); for (const e of sim.events) { w.ev.push(e); if (e.type === 'mFire') w.launched = true; } sim.events.length = 0;
    if (!w.free) for (const m of st.missiles) if (Object.keys(m.seen).length) w.free = true; };
  w.run = (secs, inp, each) => { for (let i = 0; i < Math.round(secs * 30); i++) { w.step(typeof inp === 'function' ? inp(st, i) : inp); if (each && each(st, i) === false) return false; } return true; };
  w.track = () => st.tracks.find(q => q.id === tgt.id) || null;
  // the boat has to have heard the ship once for fire control to hold a track of it: the ship is shown to it close by for a moment
  w.hear = () => { let k = w.track(); if (k) return k; const was = w.free, sx = tgt.x, sz = tgt.z; w.free = true;
    for (let i = 0; i < 45 && !k; i++) { tgt.x = p.x; tgt.z = p.z - 900; sim.step(STEP, { throttle: 1, depthCmd: p.depth }); k = w.track(); }
    w.free = was; sim.events.length = 0; tgt.x = sx; tgt.z = sz; w.hold(); return k; };
  // noiseless fixes of the ship's steady track over the last two minutes, as the boat would have logged them (dx, dz: the whole log put this far off the truth)
  const fixes = (now, dx, dz) => { const obs = [], vx = Math.cos(tgt.h) * tgt.speed, vz = -Math.sin(tgt.h) * tgt.speed, bvx = Math.cos(p.h) * p.speed, bvz = -Math.sin(p.h) * p.speed, lead = now - st.t;
    for (let a = 120; a >= 0; a -= 3) { const ox = p.x - bvx * a, oz = p.z - bvz * a, sx = tgt.x + (dx || 0) - vx * (a - lead), sz = tgt.z + (dz || 0) - vz * (a - lead);
      obs.push({ t: now - a, x: ox, z: oz, b: Math.atan2(oz - sz, sx - ox), s: 0.002, k: 'ping', r: Math.hypot(sx - ox, sz - oz), rs: 10 }); }
    return obs; };
  w.exact = (dx, dz) => { const k = w.hear(); w.hold(); clean = now => fixes(now, dx, dz); K = k;
    k.sol = SIM.solveTrack(clean(st.t), { t: st.t, x: p.x, z: p.z, from: -1e9, holdC: null, holdS: null, still: false, prev: k.sol, wide: true }); return k; };
  // the same fixes written into fire control's own log, for the sim's own fitter to work on ('plain' worlds)
  w.log = (dx, dz) => { const k = w.hear(); w.hold(); k.obs.length = 0; for (const q of fixes(st.t, dx, dz)) k.obs.push(q); k.from = -1e9; k.holdC = null; k.holdS = null; return k; };
  // the tubes and the rack set by hand: one letter a tube, T a torpedo, M a missile, - empty
  w.load = (tubes, rack) => { tubes.split('').forEach((c, i) => { const u = p.tube[i], x = c === 'T' ? 'torpedo' : c === 'M' ? 'missile' : ''; u.s = x || 'empty'; u.w = x; u.to = ''; u.q = ''; u.t = 0; });
    if (rack) { p.rack.torpedo = rack.torpedo; p.rack.missile = rack.missile; } p.readyT = p.tube.filter(u => u.s === 'torpedo').length; p.readyM = p.tube.filter(u => u.s === 'missile').length; };
  // Fire pressed n times, one fire gap apart (or so many seconds apart). Gives the missiles' ids; 0 for a press that was refused.
  w.fire = (n, gap) => { const ids = []; for (let i = 0; i < (n || 1); i++) { const n0 = w.ev.length; w.step({ fire: true }); const e = w.ev.slice(n0).find(q => q.type === 'mFire'); ids.push(e ? e.id : 0);
      if (!e) w.refused = w.ev.slice(n0).find(q => q.type === 'refuse'); if (i + 1 < (n || 1)) w.run(gap || SIM.V.fireGap + 0.05); } return ids; };
  // an order given once: the step that carries it, then a step without it, so that the same order can be given again
  w.tap = inp => { w.step(inp); w.step(); };
  w.fly = (max, each) => { w.run(max || 90, null, (s, i) => { if (each) each(s, i); return st.missiles.length > 0 || st.shots.length > 0; }); return w; };
  w.of = type => w.ev.filter(e => e.type === type);
  w.ends = () => w.ev.filter(e => e.type === 'mEnd' || (e.type === 'hit' && e.weapon === 'missile'));
  w.bare = keep => { tgt.sam = 0; tgt.chaff = keep && keep.chaff || 0; tgt.gun = !!(keep && keep.gun); return w; };
  return w;
}
// one row of the balance table: so many seeds, every missile's one outcome counted
function mRow(o, n) {
  const r = { n: 0, hit: 0, other: 0, sam: 0, gun: 0, decoyed: 0, missed: 0, jammed: 0, fore: 0, mid: 0, aft: 0, launches: 0, through: 0, shots: 0, pulls: 0, tries: 0, far: 0, refused: 0, taken: 0, two: 0, pulled: [], looks: 0, takes: 0, lured: 0, luredHit: 0, luredEnd: 0, luredShot: 0, seen: 0, flank: 0, slow: 0, updates: 0, updRefused: 0, relock: 0, direct: 0, time: 0 };
  for (let seed = 1; seed <= n; seed++) {
    const w = mWorld(seed, o); w.exact(o.dx, o.dz);
    const ids = w.fire(o.salvo || 1); if (ids.some(i => !i)) { r.refused++; continue; }
    // o.turn: the target turns { by } so much { at } so many seconds after the launch. o.update: so many seconds after the launch fire control's solution is made exact again and Update missile is ordered once.
    const t0 = w.st.t, each = st => { for (const s of st.ships) if (st.shots.filter(d => d.ship === s.id).length > 1) r.two++; }; let turned = !o.turn, sent = !o.update, tap = 0;
    if (o.turn || o.update) w.run(150, () => tap-- > 0 ? { cmd: 'mupdate' } : null, st => { each(st);
      if (!turned && st.t - t0 >= o.turn.at) { turned = true; w.turn(o.turn.by); } if (!sent && st.t - t0 >= o.update) { sent = true; w.exact(); tap = 1; }
      return st.missiles.length > 0 || st.shots.length > 0 || !sent; });
    else w.fly(120, each);
    let got = 0;
    for (const e of w.ev) {
      if (e.type === 'mSeen') { r.seen++; if (e.flank) r.flank++; if (e.alert && e.flank) r.slow++; }
      else if (e.type === 'mUpdate') { r.updates++; if (e.lock) r.relock++; }
      else if (e.type === 'refuse' && e.what === 'update') r.updRefused++;
      else if (e.type === 'mFire') { if (e.direct) r.direct++; const end = w.ev.find(q => (q.type === 'mEnd' || (q.type === 'hit' && q.weapon === 'missile')) && q.id === e.id); if (end) r.time += end.t - e.t; }
      if (e.type === 'hit' && e.weapon === 'missile') { r.n++; r.hit++; got++; r[e.where]++; if (e.ship !== w.tgt.id) r.other++; }
      else if (e.type === 'mEnd') { r.n++; r[e.why]++; if (e.why === 'missed' && e.jam) r.jammed++; }
      else if (e.type === 'samFire') r.shots++;
      else if (e.type === 'chaff') { if (e.kind === 'near') { r.tries++; if (e.pull) { r.pulls++; r.pulled.push(seed); } } else r.far++; }
      else if (e.type === 'mLock' && e.cloud && !w.ev.some(q => q.type === 'chaff' && q.cloud === e.cloud && q.pull && q.id === e.id)) r.taken++;
      else if (e.type === 'chaffLook') { r.looks++; if (e.take) r.takes++; }
    }
    // the missiles whose lock a distraction cloud took, and how many of those went on to hit a ship after all
    for (const id of new Set(w.ev.filter(e => e.type === 'mLock' && e.cloud && w.ev.some(q => q.type === 'chaff' && q.cloud === e.cloud && q.kind === 'far')).map(e => e.id))) {
      r.lured++; const end = w.ev.find(e => e.type === 'mEnd' && e.id === id);
      if (w.ev.some(e => e.type === 'hit' && e.weapon === 'missile' && e.id === id)) r.luredHit++; else if (end && end.why === 'decoyed') r.luredEnd++; else if (end && (end.why === 'sam' || end.why === 'gun')) r.luredShot++; }
    r.launches++; if (got > 0) r.through++;
  }
  r.stop = 100 * (r.n - r.hit) / Math.max(1, r.n); r.thru = 100 * r.through / Math.max(1, r.launches);
  return r;
}
const mShow = r => { const q = x => (100 * x / Math.max(1, r.n)).toFixed(1) + '%';
  return 'stopped ' + r.stop.toFixed(1) + '% of ' + r.n + ' missiles (defence missile ' + q(r.sam) + ', gun ' + q(r.gun) + ', decoyed ' + q(r.decoyed) + ', missed ' + q(r.missed) + ', of which jammed ' + q(r.jammed) + '); hits ' + q(r.hit)
    + ' (forward ' + r.fore + ', amidships ' + r.mid + ', aft ' + r.aft + '; on a ship other than the target ' + r.other + '); at least one through in ' + r.thru.toFixed(1) + '% of ' + r.launches + ' launches; ' + (r.shots / Math.max(1, r.launches)).toFixed(2)
    + ' defence missiles fired per launch; seduction took ' + r.pulls + ' of ' + r.tries + ' locks; ' + r.far + ' distraction clouds, which came into a seeker\'s view ' + r.looks + ' times and were taken ' + r.takes + ' times; a cloud chosen by the seeker itself ' + r.taken + ' times; ' + r.lured + ' missiles lured by a distraction cloud: ' + r.luredEnd + ' ended at it (' + (100 * r.luredEnd / Math.max(1, r.n - r.hit)).toFixed(1) + '% of all stops), ' + r.luredShot + ' were shot down on the way and ' + r.luredHit + ' still hit a ship'
    + '; ' + (r.time / Math.max(1, r.n)).toFixed(1) + ' s from launch to the end; ' + r.slow + ' of ' + r.seen + ' first sights by an alert frigate came from the flank (slow reaction)' + (r.updates || r.updRefused ? '; ' + r.updates + ' updates taken (' + r.relock + ' let go of a lock), ' + r.updRefused + ' refused' : '') + (r.direct ? '; ' + r.direct + ' dog-legs flown direct' : ''); };
const mLines = [];
if (want('missile')) {
  const near = (a, b, tol) => Math.abs(a - b) <= tol, f1 = x => x.toFixed(1), sec = (w, type, k) => { const e = w.of(type)[k || 0]; return e ? e.t : -1; };

  // 1. the launch gate: every refusal, each with its own words, in the order the brief lists them
  {
    const parts = [], TEXT = { target: 'Select a ship first.', solution: 'No usable solution for a missile yet: it needs a range.', close: 'Too close for a missile.', far: 'Beyond missile reach.', deep: 'Too deep to launch a missile.', fast: 'Too fast to launch a missile.', tube: 'No missile tube is ready.' };
    const press = (w, inp) => { const tg = inp && inp.target !== undefined ? inp.target : w.tgt.id, g = w.sim.gate(tg), n0 = w.ev.length, m0 = w.st.missiles.length; w.step(Object.assign({ fire: true }, inp || {}));
      const ev = w.ev.slice(n0), r = ev.find(e => e.type === 'refuse' && e.what === 'missile'); return { fired: ev.some(e => e.type === 'mFire'), why: r ? r.why : '', gate: g, flew: w.st.missiles.length - m0 }; };
    const made = (o, exact) => { const w = mWorld(5, o); if (exact !== false) w.exact(); if (o && o.knots) w.p.speed = o.knots * KN; return w; };
    const got = {
      target: press(made(), { target: 0 }),
      solution: (() => { const w = made({}, false), k = w.hear(); w.run(1); const r = press(w); r.note = 'grade ' + k.sol.g; return r; })(),
      close: press(made({ range: 1400 })), far: press(made({ range: 9200 })), deep: press(made({ depth: 61 })), fast: press(made({ knots: 7 })),
      tube: (() => { const w = made(); w.fire(2); w.run(SIM.V.fireGap + 0.05); return press(w); })()
    };
    for (const k of Object.keys(TEXT)) { const r = got[k];
      parts.push([r.why === k && !r.fired && r.flew === 0 && MSG[k] === TEXT[k] && r.gate.why === k && r.gate.text === TEXT[k] && !r.gate.ok, 'refused "' + TEXT[k] + '"' + (r.why === k ? '' : ' (got: ' + (r.why || 'a launch') + ')') + (r.note ? ' (' + r.note + ')' : '')]); }
    // several things wrong at once: the first in the list is the one named
    const many = press(made({ range: 1400, depth: 61, knots: 7 })), two = press(made({ depth: 61, knots: 7 }));
    parts.push([many.why === 'close' && two.why === 'deep', 'too close, too deep and too fast at once is refused as "' + MSG[many.why] + '"; too deep and too fast as "' + MSG[two.why] + '"']);
    // and at the limits it is accepted
    const edge = press(made({ range: 8900, depth: 60, knots: 6 })), low = press(made({ range: 1600 }));
    parts.push([edge.fired && edge.gate.ok && low.fired, 'accepted at 60 m and 6 kn from 8,900 m, and from 1,600 m']);
    // a rough aim is enough: a solution graded Poor is accepted when it gives a range at all (here bearings on a steady course and two rough range fixes, each 40% uncertain, fitted by
    // the sim's own fitter); bearings alone give no range, and that is still refused. The torpedo's rules are not touched.
    { const rough = fixes => { const w = mWorld(5, { plain: true }), k = w.log(); k.obs.forEach((q, i) => { if (fixes && i % 20 === 10) q.rs = 0.4 * q.r; else { q.k = 'bearing'; q.s = 0.02; delete q.r; delete q.rs; } });
        k.sol = SIM.solveTrack(k.obs, { t: w.st.t, x: w.p.x, z: w.p.z, from: -1e9, holdC: null, holdS: null, still: false, prev: null });
        const g = k.sol.g, r = k.sol.r, res = press(w); return { g, r, res, n: k.obs.length, d: Math.hypot(w.tgt.x - w.p.x, w.tgt.z - w.p.z) }; };
      const a = rough(true), b = rough(false);
      parts.push([MQ.grade === 1 && a.g === 1 && a.r !== null && a.res.gate.ok && a.res.fired && b.r === null && !b.res.fired && b.res.why === 'solution',
        'a solution graded Poor (grade ' + a.g + ': ' + a.n + ' bearings, two of them with a rough range; it puts the ship at ' + (a.r === null ? 'no range' : Math.round(a.r) + ' m, truly ' + Math.round(a.d) + ' m') + ') is accepted: ' + (a.res.fired ? 'launched' : 'refused as ' + a.res.why)
        + '; bearings alone (grade ' + b.g + ', no range) are refused: "' + (MSG[b.res.why] || 'launched') + '"']); }
    check('missile gate', parts, parts.length + ' rules hold: every refusal has its own words (-v lists them)');
  }

  // 2. no truth leak, and the aim's allowance for the capsule's rise and the boost
  {
    const parts = [];
    // Two launches from the same log of fixes. In the second the real ship is moved 800 m before firing, and nothing new is heard of it. The aim point is the same to the last digit.
    const shot = move => { const w = mWorld(9, { plain: true }); w.log(); w.run(1.4); if (move) { w.tx += move; w.hold(); w.run(0.2); } else w.run(0.2);
      const k = w.track(), log = JSON.stringify(k.obs), sol = JSON.stringify(k.sol), at = { x: w.tgt.x, z: w.tgt.z }; w.fire(1); const f = w.of('mFire')[0]; return { w, log, sol, at, f, grade: k.sol.g }; };
    const a = shot(0), b = shot(800), moved = Math.hypot(a.at.x - b.at.x, a.at.z - b.at.z);
    parts.push([!!a.f && !!b.f && a.log === b.log && a.sol === b.sol && moved > 790 && a.f.ax === b.f.ax && a.f.az === b.f.az,
      'two launches with the same log of fixes (' + JSON.parse(a.log).length + ' fixes, grade ' + a.grade + ') and the real ship ' + Math.round(moved) + ' m apart are aimed at the same point' + (a.f && b.f ? ' (' + Math.round(a.f.ax) + ', ' + Math.round(a.f.az) + ' and ' + Math.round(b.f.ax) + ', ' + Math.round(b.f.az) + ')' : ': a launch was refused')]);
    // after the launch the real ship is moved a kilometre: the missile's aim point does not change
    if (a.f) { const m = a.w.st.missiles[0], ax = m.ax, az = m.az; a.w.free = true; a.w.tgt.x += 1000; a.w.run(8); const m2 = a.w.st.missiles[0];
      parts.push([!!m2 && m2.ax === ax && m2.az === az && ax === a.f.ax, 'a ship that moves 1,000 m after the launch does not move the aim point']); }
    // the lag: a launch from deep takes longer to reach the surface, so the aim point is set further along the ship's track. Without the allowance the ship would be 80 m on.
    const lagged = depth => { const w = mWorld(4, { kind: 'merchant', tknots: 16, depth }); w.exact(); w.fire(1); const f = w.of('mFire')[0]; w.fly(80); const h = w.ev.find(e => e.type === 'hit' && e.weapon === 'missile');
      return { lag: f ? f.lag : -1, want: MQ.speed * (depth / MQ.rise + MQ.boost), off: f && h ? Math.hypot(f.ax - w.tgt.x, f.az - w.tgt.z) : -1, wait: (depth / MQ.rise + MQ.boost) * 16 * KN }; };
    const deep = lagged(56), shallow = lagged(8);
    parts.push([near(deep.lag, deep.want, 1e-6) && near(shallow.lag, shallow.want, 1e-6) && deep.lag > shallow.lag && deep.off >= 0 && deep.off < 20 && shallow.off >= 0 && shallow.off < 20,
      'the aim allows for the capsule\'s rise and the boost: fired from 56 m at a ship crossing at 16 kn, the ship is ' + f1(deep.off) + ' m from the aim point when the missile strikes (it sails ' + Math.round(deep.wait) + ' m while the capsule rises and the booster burns); from 8 m, ' + f1(shallow.off) + ' m']);
    check('missile aim', parts, parts.length + ' rules hold: no truth leak, the aim point is fixed at launch, the lag covers the rise and the boost');
  }

  // 3. the tubes, the rack and the one handling team
  {
    const parts = [], tw = seed => { const w = mWorld(seed || 3); w.inp.weapon = 0; w.inp.target = 0; return w; }, rk = p => p.rack.torpedo + 'T ' + p.rack.missile + 'M';
    // every mission starts with 6 torpedoes and 2 missiles in the tubes and 4 and 2 in the rack
    const loads = Object.keys(MISSIONS).map(id => { const p = createSim({ mission: id, seed: 2 }).state.player; return p.tube.map(u => u.s[0]).join('') + ' ' + rk(p); });
    parts.push([loads.every(l => l === 'ttttttmm 4T 2M'), 'every mission starts with 6 torpedo tubes and 2 missile tubes loaded, and 4 torpedoes and 2 missiles in the rack']);
    // a swap takes 60 s; the tube cannot fire meanwhile; the rack gives one and takes one
    { const w = tw(), p = w.p; w.tap({ cmd: 'swap', arg: 1 }); const i = p.job, u = p.tube[i], t0 = sec(w, 'swap', 1); let held = true, r29 = '', r31 = '';
      w.run(59, null, st => { if (u.s !== 'swapping' || p.readyT !== 5 || p.readyM !== 2) held = false; if (near(st.t - t0, 29, 0.02)) r29 = rk(p); if (near(st.t - t0, 31, 0.02)) r31 = rk(p); });
      w.run(1.2); const e = w.of('swapEnd')[0];
      parts.push([i >= 0 && held && r29 === '4T 2M' && r31 === '5T 2M' && rk(p) === '5T 1M' && !!e && near(e.t - t0, SIM.V.swap, 0.1) && u.s === 'missile' && p.readyT === 5 && p.readyM === 3,
        'a swap to a missile takes ' + (e ? f1(e.t - t0) : '?') + ' s; the tube is out of use throughout; the rack goes 4T 2M, then ' + r31 + ' at half time (the torpedo is back), then ' + rk(p) + ' (the missile is in the tube)']); }
    { const w = tw(), p = w.p; w.tap({ cmd: 'swap', arg: 1 }); const u = p.tube[p.job]; w.run(3); const ids = []; for (let k = 0; k < 6; k++) { const n0 = w.ev.length; w.step({ fire: true }); ids.push(w.ev.slice(n0).find(e => e.type === 'fire' || e.type === 'refuse')); w.run(SIM.V.fireGap + 0.05); }
      const fired = ids.filter(e => e && e.type === 'fire').length, last = ids[5];
      parts.push([fired === 5 && !!last && last.type === 'refuse' && last.why === 'onlyM' && u.s === 'swapping' && u.w === 'torpedo', 'with a tube in the middle of a swap, the other 5 torpedoes fire and the sixth press is refused ("' + (last && last.why ? MSG[last.why] : '?') + '"): the torpedo still inside the swapping tube cannot be fired']); }
    // a cancel in the first half keeps the weapon; after that the tube is left empty and is reloaded like any other
    { const w = tw(), p = w.p; w.tap({ cmd: 'swap', arg: 1 }); const u = p.tube[p.job]; w.run(20); w.tap({ cmd: 'unswap' }); const e = w.of('swapEnd')[0];
      const early = !!e && e.why === 'cancel' && e.kept === 'torpedo' && u.s === 'torpedo' && p.readyT === 6 && rk(p) === '4T 2M' && p.held.torpedo === 0 && p.held.missile === 0 && p.job === -1;
      const w2 = tw(), p2 = w2.p; w2.tap({ cmd: 'swap', arg: 1 }); const u2 = p2.tube[p2.job]; w2.run(40); w2.tap({ cmd: 'unswap' }); const e2 = w2.of('swapEnd')[0], mid = u2.s + ' ' + rk(p2); w2.run(SIM.V.reload + 0.5);
      parts.push([early && !!e2 && e2.kept === '' && mid === 'empty 5T 2M' && p2.held.missile === 0 && u2.s === 'torpedo' && rk(p2) === '4T 2M' && p2.readyT === 6,
        'a swap cancelled after 20 s leaves the torpedo in its tube and the rack at ' + rk(p) + '; cancelled after 40 s it leaves the tube ' + mid + ', and the team then reloads it as any empty tube']); }
    // silent running pauses the team; a flooded Torpedo room jams it
    { const w = tw(), p = w.p; w.tap({ cmd: 'swap', arg: 1 }); const u = p.tube[p.job], t0 = sec(w, 'swap', 1); w.run(10); const a = u.t; w.run(30, { silent: true }); const b = u.t; w.run(52); const e = w.of('swapEnd')[0];
      const w2 = tw(), p2 = w2.p, dm = w2.st.dmg; w2.tap({ cmd: 'swap', arg: 1 }); const u2 = p2.tube[p2.job]; w2.run(10); const c = u2.t; dm.on = true; dm.sec[0].water = 1; dm.sec[0].lost = true; w2.run(10); const d = u2.t;
      parts.push([near(b, a, 0.05) && !!e && near(e.t - t0, SIM.V.swap + 30, 0.2) && near(d, c, 0.05) && u2.s === 'swapping' && !w2.st.over,
        '30 s of silent running pause a swap (work done ' + f1(a) + ' s before and ' + f1(b) + ' s after; it ends ' + (e ? f1(e.t - t0) : '?') + ' s after it began); with the Torpedo room flooded it stops (' + f1(c) + ' s, and ' + f1(d) + ' s ten seconds later)']); }
    // the queue: a reload of an empty tube goes before a waiting swap, but never interrupts the one in hand
    { const w = tw(), p = w.p; w.tap({ cmd: 'swap', arg: 1 }); const a = p.job, t0 = sec(w, 'swap', 1); w.tap({ cmd: 'swap', arg: 1 }); const b = p.swaps[0]; w.run(5); w.step({ fire: true }); const e0 = p.tube.findIndex(u => u.s === 'empty'); let same = true;
      w.run(54, null, () => { if (p.job !== a) same = false; }); w.run(100);
      const seq = w.ev.filter(e => (e.type === 'swap' && e.start) || e.type === 'swapEnd' || e.type === 'reload').map(e => (e.type === 'swap' ? 'swap starts' : e.type === 'reload' ? 'reload done' : 'swap done') + ' tube ' + (e.tube + 1) + ' at ' + Math.round(e.t - t0) + ' s');
      const want = ['swap starts tube ' + (a + 1) + ' at 0 s', 'swap done tube ' + (a + 1) + ' at 60 s', 'reload done tube ' + (e0 + 1) + ' at 82 s', 'swap starts tube ' + (b + 1) + ' at 82 s', 'swap done tube ' + (b + 1) + ' at 142 s'];
      parts.push([same && a !== b && e0 >= 0 && JSON.stringify(seq) === JSON.stringify(want), 'one swap in hand, one waiting, then a torpedo is fired: ' + seq.join(', ') + (same ? '' : ' (the swap in hand was interrupted)')]); }
    // two orders for the last rack missile: one accepted, one refused; a cancel gives the missile back once
    { const w = tw(), p = w.p, held = [], said = () => { const e = w.ev[w.ev.length - 1]; return e && e.type === 'refuse' ? e.why : e ? e.type : ''; };
      w.tap({ cmd: 'swap', arg: 1 }); held.push(p.held.missile); w.tap({ cmd: 'swap', arg: 1 }); held.push(p.held.missile); const n0 = w.ev.length; w.tap({ cmd: 'swap', arg: 1 }); const third = w.ev.slice(n0).find(e => e.type === 'refuse'); held.push(p.held.missile);
      w.tap({ cmd: 'unswap' }); held.push(p.held.missile); const n1 = w.ev.length; w.tap({ cmd: 'swap', arg: 1 }); const again = w.ev.slice(n1).some(e => e.type === 'swap' && !e.start); held.push(p.held.missile);
      w.tap({ cmd: 'unswap' }); held.push(p.held.missile); w.tap({ cmd: 'unswap' }); held.push(p.held.missile); const n2 = w.ev.length; w.tap({ cmd: 'unswap' }); const none = w.ev.slice(n2).find(e => e.type === 'refuse'); held.push(p.held.missile);
      const n3 = w.ev.length; w.load('TTTTTTTT', { torpedo: 4, missile: 1 }); w.tap({ cmd: 'swap', arg: 1 }); w.tap({ cmd: 'swap', arg: 1 }); const last = w.ev.slice(n3).filter(e => e.type === 'swap' && !e.start).length + '/' + w.ev.slice(n3).filter(e => e.type === 'refuse' && e.why === 'rackM').length;
      parts.push([held.join(',') === '1,2,2,1,2,1,0,0' && !!third && third.why === 'rackM' && MSG.rackM === 'No missile in the rack.' && again && !!none && none.why === 'none' && last === '1/1' && rk(p) === '4T 1M',
        'missiles spoken for after each order (swap, swap, swap, cancel, swap, cancel, cancel, cancel): ' + held.join(', ') + '; the third swap is refused ("' + (third ? MSG[third.why] : '?') + '"), the last cancel too ("' + (none ? MSG[none.why] : '?') + '"); with one missile in the rack, two orders give ' + last + ' accepted/refused']); }
    // a swap to a torpedo with no torpedo in the rack, and with no loaded tube of the other kind
    { const w = tw(); w.load('TTTTTTMM', { torpedo: 0, missile: 2 }); const n0 = w.ev.length; w.tap({ cmd: 'swap', arg: 0 }); const a = w.ev.slice(n0).find(e => e.type === 'refuse');
      w.load('MMMMMMMM', { torpedo: 4, missile: 2 }); const n1 = w.ev.length; w.tap({ cmd: 'swap', arg: 1 }); const b = w.ev.slice(n1).find(e => e.type === 'refuse');
      parts.push([!!a && a.why === 'rackT' && MSG.rackT === 'No torpedo in the rack.' && !!b && b.why === 'tubeT', 'a swap to a torpedo with none in the rack is refused ("' + (a ? MSG[a.why] : '?') + '"); a swap to a missile with no loaded torpedo tube too ("' + (b ? MSG[b.why] : '?') + '")']); }
    // an unfunded reload: a waiting swap holds the last rack torpedo; another tube then fires and has to wait
    { const w = tw(), p = w.p; w.load('TTTTTTMM', { torpedo: 2, missile: 0 }); w.step({ fire: true }); const A = p.job; w.tap({ cmd: 'swap', arg: 0 }); const S = p.swaps[0], heldT = p.held.torpedo; w.run(SIM.V.fireGap); w.step({ fire: true }); const t1 = w.st.t;
      const B = p.tube.findIndex((u, i) => u.s === 'empty' && i !== A); let empty = true, stalled = false, idle = 0;
      w.run(SIM.V.reload + SIM.V.swap + 1, null, () => { if (p.tube[B].s !== 'empty') empty = false; if (p.job < 0 && p.swaps.length) { if (++idle > 2) stalled = true; } else idle = 0; });
      const rel = w.of('reload')[0], st1 = w.ev.find(e => e.type === 'swap' && e.start), en1 = w.of('swapEnd')[0], after = p.tube.map(u => u.s[0]).join('') + ' ' + rk(p) + ' held ' + p.held.torpedo + '/' + p.held.missile;
      w.run(SIM.V.reload + 0.5, { weapon: 1 });
      parts.push([heldT === 2 && B >= 0 && empty && !stalled && !!rel && rel.tube === A && !!st1 && st1.tube === S && near(st1.t, rel.t, 0.1) && !!en1 && near(en1.t - st1.t, SIM.V.swap, 0.1) && p.tube[S].s === 'torpedo' && after.endsWith('0T 1M held 0/0') && p.tube[B].s === 'missile',
        'two torpedoes in the rack, one being loaded and the other held for a waiting swap: the second tube fired stays empty for the ' + Math.round(SIM.V.reload + SIM.V.swap) + ' s the reload and the swap take, the swap starts as the reload ends (' + (st1 && rel ? f1(st1.t - rel.t) : '?') + ' s later) and runs its 60 s, and the team is never idle with work waiting. Afterwards: ' + after + '; with Missile chosen the empty tube then takes the missile the swap put back']); }
    // the last weapon aboard, inside a swapping tube: the mission is not lost; with nothing at all aboard it is
    { const w = tw(), p = w.p; w.load('T-------', { torpedo: 0, missile: 1 }); w.tap({ cmd: 'swap', arg: 1 }); let least = 99, over = false; w.run(61, null, st => { least = Math.min(least, p.carried); if (st.over) over = true; if (p.tube[0].s === 'swapping' && p.readyT + p.readyM !== 0) over = true; });
      const w2 = tw(); w2.load('--------', { torpedo: 0, missile: 0 }); w2.run(0.2);
      parts.push([!over && least >= 1 && p.readyM === 1 && w2.st.over && w2.st.reason === 'Mission failed: no weapons left.', 'with no tube ready and the only torpedo inside a swapping tube the mission goes on (never fewer than ' + least + ' weapon counted aboard); with nothing aboard at all it ends: ' + w2.st.reason]); }
    // only missiles loaded: a torpedo shot is refused in words, and the "close enough to shoot" hint is not offered
    { const w = tw(), p = w.p; w.load('------MM', { torpedo: 0, missile: 0 }); const n0 = w.ev.length; w.step({ fire: true }); const r = w.ev.slice(n0).find(e => e.type === 'refuse'), shot = w.ev.slice(n0).some(e => e.type === 'fire' || e.type === 'mFire');
      const hint = /\['shoot',\(st,p\)=>\{[^\n]*?p\.readyT>0/.test(html);
      parts.push([!!r && r.what === 'fire' && r.why === 'onlyM' && MSG.onlyM === 'Only missiles are loaded.' && !shot && w.st.torps.length === 0 && p.readyM === 2 && hint, 'with only missile tubes loaded and Torpedo chosen, Fire is refused ("' + (r ? MSG[r.why] : '?') + '") and nothing leaves; the page offers its torpedo hint only while a torpedo tube is loaded' + (hint ? '' : ' (NOT found in the page)')]); }
    check('missile tubes', parts, parts.length + ' rules hold: the load, the swap, cancelling, silent running, flooding, the queue, reservations, the loss rule, typed readiness (-v lists them)');
  }

  // 4. the flight: silent running, the alarm, first sighting, jamming, the loss rule
  {
    const parts = [];
    // silent running ends at the breach and stays off until it is ordered afresh
    { const w = mWorld(6); w.exact(); w.inp.silent = true; w.run(2); const was = w.p.silent; w.fire(1); w.run(12, null, () => !w.of('mBreach').length); const off = w.of('silentOff').length; let stayed = true; w.run(5, null, () => { if (w.p.silent) stayed = false; });
      w.inp.silent = false; w.step(); w.inp.silent = true; w.run(0.2);
      parts.push([was && off === 1 && stayed && w.p.silent, 'the breach ends silent running, and it stays off for the next 5 s with the order still held; given afresh, it is on again']); }
    // a missile launch leaves the wire torpedoes alone
    { const w = mWorld(6); w.exact(); w.step({ weapon: 0, fire: true }); const tp = w.st.torps.find(t => t.side === 0), id0 = w.p.wireId; w.run(SIM.V.fireGap + 0.1); w.fire(1); w.run(6);
      parts.push([!!tp && id0 === tp.id && w.p.wireId === id0 && tp.wire && !w.of('wireCut').length && w.of('mFire').length === 1 && w.of('mBreach').length === 1, 'a missile launch does not change which torpedo the wire orders go to, and cuts no wire']); }
    // the alarm: 15 s after the breach, never at it; the estimate is at the launch point, not where the boat went
    { const w = mWorld(8, { range: 6000, level: 0 }), s = w.tgt, st = w.st; w.exact(); w.fire(1); const f = w.of('mFire')[0]; w.p.x -= 1000;      // the boat is a kilometre away by the time the capsule is up
      let before = 0, at = null, mode0 = -1, first = -1; const seenAt = () => { const m = st.missiles[0]; return m && m.seen[s.id] ? m.seen[s.id] : null; }; let sn = null;
      w.run(60, null, () => { const d = w.of('datum')[0]; if (!d) before = Math.max(before, st.enemy.level); else if (!at) at = { lvl: st.enemy.level, x: st.enemy.x, z: st.enemy.z, t: d.t };
        const q = seenAt(); if (q && !sn) sn = { t: q.t, at: q.at }; if (mode0 < 0 && s.mode === 'defend') mode0 = st.t; return st.missiles.length > 0 || st.shots.length > 0 || st.t < f.t + 30; });
      const b = w.of('mBreach')[0], seen = w.of('mSeen')[0], acts = w.ev.filter(e => e.type === 'samFire' || e.type === 'gunFire' || (e.type === 'chaff' && e.kind === 'near')); first = acts.length ? acts[0].t : -1;
      const off = at ? Math.hypot(at.x - f.x, at.z - f.z) : -1, boat = at ? Math.hypot(at.x - w.p.x, at.z - w.p.z) : -1;
      parts.push([!!b && !!at && near(at.t - b.t, MQ.datum, 0.1) && before === 0 && at.lvl >= 2, 'the alarm reaches the ships ' + (at && b ? f1(at.t - b.t) : '?') + ' s after the breach: the level is ' + before + ' until then and ' + (at ? at.lvl : '?') + ' after']);
      parts.push([off >= 0 && off <= 260 && boat > 700, 'they are given an area ' + Math.round(off) + ' m from the launch point, ' + Math.round(boat) + ' m from where the boat has gone']);
      // seen before the alarm, with the alarm arriving before the reaction is over: the reaction time stays 8 s
      parts.push([!!seen && !!sn && !seen.alert && !!at && seen.t < at.t && at.t < sn.at && near(sn.at - sn.t, MQ.react[0], 0.05) && first >= sn.at - 0.05 && mode0 >= sn.at - 0.05 && mode0 < sn.at + 0.2,
        'a missile first seen ' + (seen && b ? f1(seen.t - b.t) : '?') + ' s after the breach, before the alarm: the frigate still takes ' + (sn ? f1(sn.at - sn.t) : '?') + ' s to react, though the alarm came ' + (sn && at ? f1(sn.at - at.t) : '?') + ' s before that; it turns ' + (sn ? f1(mode0 - sn.t) : '?') + ' s after the sighting and first fires ' + (first >= 0 && sn ? f1(first - sn.t) : 'never') + ' s after']);
      // an alert frigate reacts in 4 s
      const w2 = mWorld(8, { range: 6000, level: 2 }); w2.exact(); w2.fire(1); let q2 = null; w2.fly(60, st2 => { const m = st2.missiles[0]; if (m && m.seen[w2.tgt.id] && !q2) q2 = { t: m.seen[w2.tgt.id].t, at: m.seen[w2.tgt.id].at }; });
      parts.push([!!q2 && near(q2.at - q2.t, MQ.react[1], 0.05) && w2.of('mSeen')[0].alert, 'an alert frigate reacts ' + (q2 ? f1(q2.at - q2.t) : '?') + ' s after the sighting']); }
    // a fresh fix is not replaced by the alarm
    { const w = mWorld(8, { range: 6000 }), e = w.st.enemy; w.exact(); w.fire(1); const f = w.of('mFire')[0]; e.base = 3; e.level = 3; e.x = 2000; e.z = 500; e.err = 45; e.age = 0; e.fixAge = 0; let at = null;
      w.run(30, null, () => { if (w.of('datum').length && !at) at = { x: e.x, z: e.z }; return !at; });
      parts.push([!!at && Math.hypot(at.x - 2000, at.z - 500) < 1 && Math.hypot(at.x - f.x, at.z - f.z) > 1500, 'a fresh fix they already hold (2 km from the launch point) is still their estimate after the alarm']); }
    // first sighting, on the same shot from 8,000 m: a pop-up as its climb starts, a sea-skimmer much later
    { const sight = attack => { const w = mWorld(12, { range: 8000, level: 0, attack }); w.exact(); w.fire(1); w.fly(80); const e = w.of('mSeen')[0]; return e ? e.d : -1; }, pop = sight(1), low = sight(0);
      parts.push([near(pop, MQ.pop.at, 150) && near(low, MQ.see.low, 150), 'the same shot from 8,000 m is first seen ' + Math.round(pop) + ' m from the frigate as a pop-up and ' + Math.round(low) + ' m as a sea-skimmer']); }
    // jamming: the seeker's reach near a frigate that is alert
    { const lock = o => { const w = mWorld(13, Object.assign({ range: 8000 }, o)); w.exact(); w.fire(1); let d = -1; w.fly(80, st => { const m = st.missiles[0]; if (m && d < 0 && (m.lock || m.cloud)) d = Math.hypot(m.x - w.tgt.x, m.z - w.tgt.z); }); return d; };
      const calm = lock({ level: 0 }), alert = lock({ level: 2 }), one = lock({ level: 1 }), three = lock({ level: 3 }), lone = lock({ level: 2, kind: 'merchant' });
      parts.push([near(calm, MQ.seek, 30) && near(one, MQ.seek, 30) && near(alert, MQ.jam.lock, 30) && near(three, MQ.jam.lock, 30) && near(lone, MQ.seek, 30),
        'the seeker locks ' + Math.round(calm) + ' m from a frigate at level 0 and ' + Math.round(one) + ' m at level 1, ' + Math.round(alert) + ' m at level 2 and ' + Math.round(three) + ' m at level 3; a merchant with no frigate within reach is locked at ' + Math.round(lone) + ' m whatever the level']); }
    // the loss rule: the last weapon is a missile in flight, and the mission waits for it
    { const last = hp => { const w = mWorld(14, { level: 0 }), st = w.st; w.exact(); w.load('------M-', { torpedo: 0, missile: 0 }); w.bare(); w.tgt.hp = hp; w.fire(1); let waited = 0, early = false; const c0 = w.p.carried;
        w.run(60, null, () => { if (st.missiles.length) { waited++; if (st.over) early = true; } return !st.over; }); return { c0, waited, early, res: st.result, why: st.reason, hit: w.ev.some(e => e.type === 'hit' && e.weapon === 'missile') }; };
      const a = last(4), b = last(1);
      parts.push([a.c0 === 0 && a.waited > 300 && !a.early && a.hit && a.res === 'lose' && a.why === 'Mission failed: no weapons left.' && b.c0 === 0 && !b.early && b.res === 'win',
        'with nothing left aboard and a missile in flight the mission goes on for the ' + f1(a.waited / 30) + ' s it flies; it ends only then (' + a.why + '), or is won if that hit puts the frigate out (' + b.res + ')']); }
    check('missile flight', parts, parts.length + ' rules hold: silent running, the wire left alone, the 15 s alarm and its place, reaction times, first sighting, jamming, the loss rule (-v lists them)');
  }

  // 5. damage by where the missile strikes; the torpedo as before
  {
    const parts = [];
    // a frigate with no missile defence and no decoys left, and up to 8 missiles one after another
    let hits = 0, wrong = 0, twoMid = 0, fourEnds = 0, threeEnds = 0, foreN = 0, gunLeft = 0, gunAfter = 0, chances = 0, outside = 0;
    for (let seed = 1; seed <= 120; seed++) {
      const w = mWorld(seed, { level: 0 }), s = w.tgt; w.exact(); w.load('MMMMMMMM'); w.bare({ gun: true }); let hp = s.hp, gunOut = -1; const seq = [];
      for (let k = 0; k < 8; k++) { w.step({ fire: true }); w.run(4, null, st => { if (gunOut >= 0 && s.gun) gunLeft++; if (gunOut >= 0) for (const m of st.missiles) { const d = Math.hypot(m.x - s.x, m.z - s.z), e = m.seen[s.id]; if (!s.out && m.lock === s.id && e && st.t >= e.at && d <= MQ.gun.from && d >= MQ.gun.to) chances++; } if (gunOut < 0 && !s.gun) gunOut = st.t; }); }
      w.fly(60);
      for (const e of w.ev) { if (e.type === 'gunFire' && gunOut >= 0 && e.t > gunOut) gunAfter++; if (e.type !== 'hit' || e.weapon !== 'missile' || e.ship !== s.id || hp <= 0) continue;
        const pts = e.where === 'mid' ? MQ.mid : MQ.end, left = Math.max(0, hp - pts); hits++; if (e.hp !== left || Math.abs(e.off) > s.hl + 1e-9) wrong++; if (Math.abs(e.off) > s.hl + 1e-9) outside++;
        if (e.where === 'fore') { foreN++; if (seq.indexOf('fore') < 0 && !e.gun) wrong++; } seq.push(e.where); hp = left; }
      if ((hp <= 0) !== s.out) wrong++;
      if (seq.length === 2 && seq[0] === 'mid' && seq[1] === 'mid' && s.out) twoMid++;
      if (seq.length === 4 && seq.every(x => x !== 'mid') && s.out) fourEnds++;
      if (seq.length >= 3 && seq.slice(0, 3).every(x => x !== 'mid')) threeEnds++;
    }
    parts.push([hits > 300 && wrong === 0 && outside === 0, hits + ' missile hits on 120 frigates: every hit amidships takes ' + MQ.mid + ' points and every hit forward or aft ' + MQ.end + ', and no hit point lies beyond the bow or the stern' + (wrong ? ' (' + wrong + ' wrong)' : '')]);
    parts.push([twoMid > 0 && fourEnds > 0 && threeEnds >= fourEnds, twoMid + ' frigates were put out by exactly 2 hits amidships, and ' + fourEnds + ' by exactly 4 hits at the ends (all ' + threeEnds + ' that took 3 end hits first were still in action after the third)']);
    parts.push([foreN > 20 && gunLeft === 0 && gunAfter === 0 && chances > 1000, foreN + ' hits forward: each first one put the gun out of action, and it never fired again, though a missile locked on the ship was inside its reach for ' + Math.round(chances / 30) + ' s in all']);
    // the torpedo is as it was: one hit leaves the frigate hurt, a second puts it out. The words give its state, never a count of shots.
    { const w = mWorld(21, { range: 700, tknots: 0 }), s = w.tgt; w.inp.weapon = 0; w.inp.target = 0; w.inp.throttle = 0; w.step({ fire: true }); w.run(70, null, () => !w.of('hit').length); const h1 = w.of('hit')[0], hp1 = s.hp, out1 = s.out, text1 = h1 ? SIM.hitText(h1) : '';
      w.step({ fire: true }); w.run(70, null, () => w.of('hit').length < 2); const h2 = w.of('hit')[1], text2 = h2 ? SIM.hitText(h2) : '';
      parts.push([!!h1 && hp1 === 2 && h1.max === 4 && !out1 && !!h2 && s.hp === 0 && s.out && w.of('shipOut').length === 1, 'one torpedo hit leaves a frigate at ' + hp1 + ' of 4 points and in action; a second puts it out']);
      parts.push([text1 === 'Hit! The frigate is badly damaged.' && /damaged/.test(text1) && !/\d/.test(text1) && text2 === 'Hit!', 'after one torpedo hit the message is "' + text1 + '": the ship\'s state, with no count of shots']);
      const words = [SIM.hitText({ kind: 'frigate', weapon: 'missile', where: 'fore', hp: 3, max: 4, gun: true }), SIM.hitText({ kind: 'frigate', weapon: 'missile', where: 'mid', hp: 2, max: 4 }), SIM.hitText({ kind: 'cargo', weapon: 'missile', where: 'aft', hp: 3, max: 4 })];
      parts.push([words[0] === 'Missile hit forward. The frigate is damaged. Their gun is out of action.' && words[1] === 'Missile hit amidships. The frigate is badly damaged.' && words[2] === 'Missile hit aft. The high-value ship is damaged.', 'missile hits are reported as: ' + words.join(' / ')]); }
    // where the hit falls, measured on a merchant ship (it neither turns nor defends): 200 seeds each way
    { const fall = o => { const r = { n: 0, fore: 0, mid: 0, aft: 0, out: 0 }; for (let seed = 1; seed <= 200; seed++) { const w = mWorld(seed, Object.assign({ kind: 'merchant' }, o)); w.exact(); w.fire(1); w.fly(60); const h = w.ev.find(e => e.type === 'hit' && e.weapon === 'missile' && e.ship === w.tgt.id); if (!h) continue; r.n++; r[h.where]++; if (Math.abs(h.off) > w.tgt.hl + 1e-9) r.out++; } r.share = r.mid / Math.max(1, r.n); return r; };
      const beam = fall({ course: 0 }), end = fall({ course: PI / 2 }), beamPop = fall({ course: 0, attack: 1 }), endPop = fall({ course: PI / 2, attack: 1 }), t = r => r.fore + ' forward, ' + r.mid + ' amidships, ' + r.aft + ' aft';
      parts.push([beam.n >= 195 && end.n >= 195 && beam.share > 0.8 && end.share < 0.6 && end.fore > 30 && end.aft > 30 && beam.out + end.out + beamPop.out + endPop.out === 0, 'sea-skim hits over 200 seeds: beam-on ' + t(beam) + ' (' + pct(beam.share) + ' amidships); end-on ' + t(end) + ' (' + pct(end.share) + '); none beyond the hull']);
      parts.push([beamPop.n >= 195 && endPop.n >= 195 && endPop.share > end.share + 0.1 && beamPop.share >= beam.share, 'pop-up hits: beam-on ' + t(beamPop) + ' (' + pct(beamPop.share) + '); end-on ' + t(endPop) + ' (' + pct(endPop.share) + '): more often amidships than sea-skim']); }
    // the seeker takes whatever ship lies nearest its aim point: here a merchant, 1,400 m from the frigate the wrong solution was for
    { const wrongAim = difficulty => { const w = mWorld(11, { level: 0, difficulty }); w.exact(1400, 0); w.bare(); w.fire(1); const f = w.of('mFire')[0], n = w.also('merchant', f.ax + 60, f.az - 40, 0); w.fly(60);
        const lock = w.of('mLock')[0], hit = w.ev.find(e => e.type === 'hit' && e.weapon === 'missile'); return { w, n, lock, hit, far: Math.hypot(f.ax - w.tgt.x, f.az - w.tgt.z) }; };
      const a = wrongAim('standard'), b = wrongAim('hard');
      parts.push([!!a.lock && a.lock.ship === a.n.id && !!a.hit && a.hit.ship === a.n.id && a.hit.neutral === true && a.w.st.stats.neutral === 1 && a.w.st.stats.hits === 0 && !a.w.st.over && a.w.tgt.hp === 4
        && b.w.st.over && b.w.st.result === 'lose' && b.w.st.reason === 'Mission failed: a weapon struck a neutral ship.',
        'aimed ' + Math.round(a.far) + ' m wide of the frigate, with a merchant ship beside the aim point: the seeker locks the merchant and hits it. It counts as a neutral ship hit (the star is lost; on Hard: ' + b.w.st.reason + ')']); }
    check('missile damage', parts, parts.length + ' rules hold: points by hit place, the gun, 2 amidships or 4 end hits, the torpedo as before, the hurt message, hit location, a merchant locked (-v lists them)');
  }

  // 6. the defences: the magazine, the one fire channel, the rockets, the clouds, turning
  {
    const parts = [];
    // eight pop-up missiles, 5 s apart, at one alert frigate
    { const w = mWorld(15, { level: 2, attack: 1 }), s = w.tgt, st = w.st; w.exact(); w.load('MMMMMMMM'); s.hp = 99; let two = 0, idle = 0, salvoT = -1; const tally = () => { if (st.shots.filter(d => d.ship === s.id).length > 1) two++;
        if (s.sam === 0 && !s.busy && !s.out) for (const m of st.missiles) { const e = m.seen[s.id], d = Math.hypot(m.x - s.x, m.z - s.z); if (e && st.t >= e.at && !(m.cloud && !m.lure) && !m.done && d <= MQ.sam.range && d >= MQ.sam.min) { idle++; break; } } };
      for (let k = 0; k < 8; k++) { w.step({ fire: true }); w.run(5, null, tally); } w.fly(60, tally);
      const fired = w.of('samFire').filter(e => e.ship === s.id), salvos = w.of('chaff').filter(e => e.ship === s.id); if (salvos.length) salvoT = salvos[salvos.length - 1].t;
      const later = w.of('mSeen').filter(e => e.ship === s.id && e.t > salvoT).length, launched = w.of('mFire').length;
      parts.push([launched === 8 && fired.length === MQ.sam.n && s.sam === 0 && fired[fired.length - 1].left === 0 && idle > 30, 'against 8 missiles a frigate fires its ' + fired.length + ' defence missiles and no more: afterwards a missile it could have engaged was in reach for ' + f1(idle / 30) + ' s with nothing fired']);
      parts.push([two === 0 && fired.length === 8, 'it never has two defence missiles in the air at once (' + fired.length + ' fired, each after the one before had arrived)']);
      parts.push([salvos.length === MQ.chaff.n / MQ.chaff.salvo && s.chaff === 0 && later >= 2, 'its decoy rockets are gone after ' + salvos.length + ' salvos of ' + MQ.chaff.salvo + '; the ' + later + ' missiles first seen after that draw none']); }
    // the seeker chooses among ships and seduction clouds left in the water by their distance from its aim point. The cloud here is put in place by hand, 300 m beyond the ship, before the seeker comes on.
    // A distraction cloud is taken only by the seeker's one draw (Revision 5: whether or not the seeker holds a lock): the chance is set to 0 for one shot (it never counts) and to 1 for another (it always does).
    { const C = MQ.chaff, keep = C.pullFar;
      const choose = (dz, kind, chance) => { C.pullFar = chance; const w = mWorld(16, { level: 0, range: 8000 }), st = w.st, s = w.tgt; w.exact(0, dz); w.fire(1); let c = null, got = null, held = 0;
        w.fly(60, () => { const m = st.missiles[0]; if (!m) return; if (!c && m.phase === 'fly') { c = { id: 990001, ship: s.id, kind, x: s.x + 40, z: s.z - 300, life: 40 }; st.clouds.push(c); }
          if (c && !got && (m.lock || m.cloud)) got = { cloud: m.cloud === c.id, dc: Math.hypot(c.x - m.ax, c.z - m.az), ds: Math.hypot(s.x - m.ax, s.z - m.az), seek: Math.hypot(m.ax - m.x, m.az - m.z) };
          if (got && m.lock === s.id) held++; if (got && m.cloud === c.id) got.took = true; });
        C.pullFar = keep; if (got) { got.looks = w.of('chaffLook').filter(e => e.cloud === 990001); got.held = held; got.hit = w.ev.some(e => e.type === 'hit' && e.weapon === 'missile'); } return got; };
      const wide = choose(-500, 'near', keep), true0 = choose(0, 'near', keep), blind = choose(-500, 'far', 0), drawn = choose(0, 'far', 1);
      parts.push([!!wide && wide.cloud && wide.dc < wide.ds && near(wide.seek, MQ.seek, 30) && !!true0 && !true0.cloud && true0.ds < true0.dc,
        'at Seeker on, with the aim point ' + (wide ? Math.round(wide.dc) + ' m from a seduction cloud left in the water and ' + Math.round(wide.ds) + ' m from the ship' : '?') + ', the seeker takes the cloud; with the aim point ' + (true0 ? Math.round(true0.ds) + ' m from the ship and ' + Math.round(true0.dc) + ' m from the cloud' : '?') + ', the ship']);
      parts.push([!!blind && !blind.cloud && !blind.took && blind.dc < blind.ds && blind.looks.length === 1 && !blind.looks[0].take && C.pullFar === keep,
        'a seeker draws once for a distraction cloud: when the draw fails it ignores that cloud and takes the ship, though the cloud lies nearer its aim point (' + (blind ? Math.round(blind.dc) + ' m against ' + Math.round(blind.ds) + ' m; ' + blind.looks.length + ' draw' : '?') + ')']);
      parts.push([!!drawn && !drawn.cloud && drawn.held > 0 && drawn.took && drawn.looks.length === 1 && drawn.looks[0].take && drawn.looks[0].lock === 0 + drawn.looks[0].lock && drawn.looks[0].lock > 0 && drawn.ds < drawn.dc,
        'when the draw passes, a seeker that already holds the ship lets go of it and flies for the distraction cloud, though the ship lies nearer its aim point (' + (drawn ? Math.round(drawn.ds) + ' m against ' + Math.round(drawn.dc) + ' m; it had held the ship for ' + f1(drawn.held / 30) + ' s' : '?') + ')']); }
    // where a distraction cloud bursts: between the ship and the missile, 600 to 900 m from the ship, 35 degrees off the line to the missile on the side the ship is steaming away from, and off the missile's path
    { let n = 0, good = 0, eg = ''; const C = MQ.chaff;
      for (let seed = 1; seed <= 20; seed++) { const w = mWorld(seed, { level: 2 }), st = w.st, s = w.tgt; w.exact(); w.fire(1); let at = null;
        w.fly(60, () => { const m = st.missiles[0], c = w.of('chaff').find(e => e.kind === 'far'); if (m && c && !at) at = { mx: m.x, mz: m.z, mh: m.h, sx: s.x, sz: s.z, sh: s.h, c }; });
        if (!at) continue; n++; const c = at.c, d = Math.hypot(c.x - at.sx, c.z - at.sz), off = Math.abs(SIM.wrap(brgTo(at.sx, at.sz, c.x, c.z) - brgTo(at.sx, at.sz, at.mx, at.mz)));
        const astern = Math.cos(brgTo(at.sx, at.sz, c.x, c.z) - at.sh) < 0, nearer = Math.hypot(c.x - at.mx, c.z - at.mz) < Math.hypot(at.sx - at.mx, at.sz - at.mz);
        const side = Math.abs(Math.sin(brgTo(at.mx, at.mz, c.x, c.z) - at.mh)) * Math.hypot(c.x - at.mx, c.z - at.mz);
        if (d >= C.far[0] - 30 && d <= C.far[1] + 30 && near(off, C.farOff, 0.03) && astern && nearer && side > 250) { good++; if (!eg) eg = 'seed ' + seed + ': ' + Math.round(d) + ' m from the ship, ' + Math.round(off * 180 / PI) + ' degrees off the line to the missile, ' + Math.round(side) + ' m to the side of the missile\'s path'; } }
      parts.push([n >= 18 && good === n, 'a distraction cloud bursts between the ship and the missile, astern of the ship\'s beam and off the missile\'s path, in ' + good + ' of ' + n + ' games (' + eg + ')']); }
    // a missile lured by a distraction cloud is still coming, and the ship goes on firing at it (unlike one drawn off by seduction chaff close in); with no other ship about, none of them hits
    { let n = 0, shot = 0, fired = 0, hit = 0, ended = 0; const C = MQ.chaff, keep = C.pullFar; C.pullFar = 1;
      for (let seed = 1; seed <= 20; seed++) { const w = mWorld(seed, { level: 2 }); w.exact(); const id = w.fire(1)[0]; w.fly(90);
        const lk = w.ev.find(e => e.type === 'mLock' && e.id === id && e.cloud); if (!lk) continue; n++;
        if (w.ev.some(e => (e.type === 'samFire' || e.type === 'gunFire') && e.id === id && e.t >= lk.t)) fired++;
        const end = w.ev.find(e => e.type === 'mEnd' && e.id === id); if (end && (end.why === 'sam' || end.why === 'gun')) shot++; else if (end && end.why === 'decoyed') ended++;
        if (w.ev.some(e => e.type === 'hit' && e.weapon === 'missile')) hit++; }
      C.pullFar = keep;
      parts.push([n === 20 && fired >= 15 && shot >= 1 && ended >= 1 && shot + ended === n && hit === 0, 'with the distraction chance set to 1, ' + n + ' of 20 missiles are lured; the ship still fires at ' + fired + ' of them after that, ' + shot + ' are shot down, ' + ended + ' end at the cloud, and ' + hit + ' hit']); }
    // a missile drawn off by seduction chaff looks again at the cloud; a ship in that cone is locked and hit, and that missile is a hit, not a decoyed one
    { let seed = 0, base = null; for (let s0 = 1; s0 <= 60 && !seed; s0++) { const w = mWorld(s0, { level: 0 }); w.exact(); w.fire(1); w.fly(60); if (w.of('chaff').some(e => e.kind === 'near' && e.pull)) { seed = s0; base = w; } }
      const w = mWorld(seed || 1, { level: 0 }), st = w.st; w.exact(); w.fire(1); let n = null;
      w.fly(60, () => { const c = w.of('chaff').find(e => e.kind === 'near' && e.pull), m = st.missiles[0]; if (c && m && !n) { const dx = c.x - m.x, dz = c.z - m.z, d = Math.hypot(dx, dz); n = w.also('merchant', c.x + dx / d * 1000, c.z + dz / d * 1000, 0); } });
      const again = n ? w.ev.find(e => e.type === 'mLock' && e.again && e.ship === n.id) : null, hit = n ? w.ev.find(e => e.type === 'hit' && e.weapon === 'missile' && e.ship === n.id) : null, s1 = st.stats, s0 = base ? base.st.stats : {};
      parts.push([!!seed && !!base && s0.mDecoyed === 1 && s0.mHit === 0 && base.of('mEnd')[0].why === 'decoyed' && !!again && !!hit && s1.mHit === 1 && s1.mDecoyed === 0 && !w.of('mEnd').length,
        'seed ' + seed + ': the missile is drawn to a chaff cloud and, with no ship beyond it, ends there (decoyed 1, hits 0). The same shot with a merchant ship 1,000 m beyond the cloud: it locks again and hits (decoyed ' + s1.mDecoyed + ', hits ' + s1.mHit + ')']); }
    // the second missile of a salvo can take the first one's cloud: a frigate with one salvo of rockets fires it at the first missile, and the second missile, when its own draw comes up,
    // goes to that same cloud (staged with the distraction chance set to 1 and the hard-kill defences taken away, so that both missiles end at the cloud)
    { let n = 0, took = 0, eg = ''; const C = MQ.chaff, keep = C.pullFar; C.pullFar = 1;
      for (let seed = 1; seed <= 20; seed++) { const w = mWorld(seed, { level: 2 }); w.exact(); w.bare({ chaff: MQ.chaff.salvo }); const ids = w.fire(2); w.fly(60);
        const c = w.of('chaff').find(e => e.id === ids[0]), lk = c ? w.ev.find(e => e.type === 'mLock' && e.id === ids[1] && e.cloud === c.cloud) : null, end = w.ev.find(e => e.type === 'mEnd' && e.id === ids[1]);
        if (c && w.of('chaff').length === 1) { n++; if (lk && end && end.why === 'decoyed') { took++; if (!eg) eg = 'seed ' + seed + ': the cloud burst at ' + f1(c.t) + ' s for the first missile, the second locked it at ' + f1(lk.t) + ' s and ended there'; } } }
      C.pullFar = keep;
      parts.push([n >= 15 && took >= n - 2, 'a two-missile salvo at a frigate with one salvo of rockets left: in ' + took + ' of ' + n + ' games the second missile took the cloud fired at the first (' + eg + ')']); }
    // turning bow-on
    { const off = (s, m) => Math.abs(wrap(brgTo(s.x, s.z, m.x, m.z) - s.h));
      const w = mWorld(7, { level: 2 }), s = w.tgt, st = w.st; w.exact(); w.bare(); w.fire(1); let a0 = -1, a1 = -1, defend = 0, other = 0, endT = -1, after = 0, afterN = 0;
      w.run(60, null, () => { const m = st.missiles[0], e = m && m.seen[s.id]; if (m && e && st.t > e.at + STEP) { const a = off(s, m); if (a0 < 0) a0 = a; a1 = a; if (s.mode === 'defend') defend++; else other++; }
        if (!m && w.launched && endT < 0 && w.ends().length) endT = st.t; if (endT >= 0 && st.t > endT) { afterN++; if (s.mode === 'defend') after++; } return endT < 0 || st.t < endT + 5; });
      parts.push([a0 > 1.3 && a0 - a1 > 0.4 && defend > 200 && other === 0, 'a frigate that has seen a missile turns its bow towards it: from ' + Math.round(a0 / DEG) + '° off the bow to ' + Math.round(a1 / DEG) + '° in ' + f1(defend / 30) + ' s']);
      parts.push([afterN > 100 && after === 0 && !s.out, 'when the missile is gone the turn ends: in the 5 s after, the ship is back to its own business (' + s.mode + ')']);
      // a torpedo it knows of comes first
      const w2 = mWorld(7, { level: 2 }), s2 = w2.tgt; w2.exact(); w2.bare(); w2.step({ weapon: 0, fire: true, target: 0 }); const tp = w2.st.torps.find(t => t.side === 0); w2.pre = () => { if (tp && w2.st.torps.indexOf(tp) >= 0) s2.threat = tp.id; };
      w2.run(SIM.V.fireGap + 0.1); w2.fire(1); let ev2 = 0, df2 = 0; w2.fly(60, st2 => { const m = st2.missiles[0], e = m && m.seen[s2.id]; if (m && e && st2.t > e.at + STEP) { if (s2.mode === 'evade') ev2++; else if (s2.mode === 'defend') df2++; } });
      parts.push([!!tp && ev2 > 200 && df2 === 0, 'with a torpedo it knows of in the water as well, it runs from the torpedo for all ' + f1(ev2 / 30) + ' s that it could have turned to the missile']);
      // two missiles from different sides: it faces the nearer one, and the other once that one is gone
      const w3 = mWorld(7, { level: 2 }), s3 = w3.tgt, st3 = w3.st; w3.exact(); w3.bare(); s3.hp = 99; const A = w3.fire(1)[0]; w3.run(SIM.V.fireGap + 0.1); w3.p.x = s3.x + 6000; w3.p.z = s3.z; w3.p.h = PI; w3.exact(); const B = w3.fire(1)[0];
      let both = 0, toNear = 0, toFar = 0, alone = 0, toB = 0, h0 = s3.h;
      w3.fly(80, () => { const a = st3.missiles.find(m => m.id === A), b = st3.missiles.find(m => m.id === B), ea = a && a.seen[s3.id], eb = b && b.seen[s3.id], dh = wrap(s3.h - h0); h0 = s3.h;
        const ra = a && ea && st3.t > ea.at + STEP, rb = b && eb && st3.t > eb.at + STEP; if (Math.abs(dh) < 1e-6) return;
        if (ra && rb) { const na = Math.hypot(a.x - s3.x, a.z - s3.z) < Math.hypot(b.x - s3.x, b.z - s3.z) ? a : b, fa = na === a ? b : a, wn = wrap(brgTo(s3.x, s3.z, na.x, na.z) - s3.h), wf = wrap(brgTo(s3.x, s3.z, fa.x, fa.z) - s3.h); if (wn * wf < 0) { both++; if (dh * wn > 0) toNear++; else toFar++; } }
        else if (!a && rb) { alone++; if (dh * wrap(brgTo(s3.x, s3.z, b.x, b.z) - s3.h) > 0) toB++; } });
      // (the step on which the nearer missile ends is turned before that missile is stepped, so one step either way is allowed)
      parts.push([!!A && !!B && both > 60 && toNear >= both - 1 && toFar <= 1 && alone > 60 && toB >= alone - 1, 'two missiles from different sides: while both are seen and call for opposite turns it turns towards the nearer one (' + toNear + ' of ' + both + ' steps); once that one is gone it turns towards the other (' + toB + ' of ' + alone + ' steps)']); }
    check('missile defences', parts, parts.length + ' rules hold: 8 defence missiles, one in the air at a time, 5 salvos of rockets, the cloud choice, the re-lock, a second missile on the first one\'s cloud, turning bow-on (-v lists them)');
  }

  // 6b. Revision 5, the dog-leg route: the waypoint, the longer way, the seeker kept off on the first leg, the alarm as before, the slow reaction from the flank, and flying direct when the ship is too close
  {
    const parts = [], L = MQ.leg;
    // one shot at a frigate that cannot shoot back (unless `armed`), watched all the way
    const shot = (o, armed, each) => { const w = mWorld(21, Object.assign({ level: 2, range: 6000 }, o)), st = w.st; w.exact(); if (!armed) w.bare(); if (each) each(w, null);
      const g = w.sim.gate(w.tgt.id, o.route || 0), id = w.fire(1)[0], f = w.of('mFire')[0], q = { w, g, f, id, alt: 0, turnAt: -1, popAt: -1, lockAt: -1, lockShip: 0, seekOnLeg: false, legSeen: -1, ship0: { x: w.tgt.x, z: w.tgt.z, h: w.tgt.h, v: w.tgt.speed } };
      w.fly(150, () => { const m = st.missiles.find(n => n.id === id); if (!m) return; q.alt = Math.max(q.alt, m.alt); if (m.leg && (m.seek || m.lock)) q.seekOnLeg = true; if (each) each(w, m);
        const e = m.seen[w.tgt.id]; if (e && q.legSeen < 0) { q.legSeen = m.leg; q.seen = { t: e.t, at: e.at, d: e.d, off: Math.abs(SIM.wrap(brgTo(w.tgt.x, w.tgt.z, m.x, m.z) - brgTo(w.tgt.x, w.tgt.z, m.lx, m.lz))) }; } });
      const tn = w.of('mTurn')[0], pp = w.of('mPop')[0], lk = w.of('mLock')[0], end = w.ends()[0];
      if (tn) { q.turnAt = tn.t; q.turnD = Math.hypot(tn.x - f.wx, tn.z - f.wz); } if (pp) q.popAt = pp.t; if (lk) { q.lockAt = lk.t; q.lockShip = lk.ship; }
      q.end = end; q.hit = !!end && end.type === 'hit'; q.time = end ? end.t - f.t : -1;
      // where the waypoint lies from the aim point: so far short of it along the line of fire, and so far to the left of that line (the left of a heading (ux, uz) is (uz, -ux))
      const d = Math.hypot(f.ax - f.x, f.az - f.z), ux = (f.ax - f.x) / d, uz = (f.az - f.z) / d, rx = f.wx - f.ax, rz = f.wz - f.az; q.run = d; q.back = -(rx * ux + rz * uz); q.left = rx * uz - rz * ux;
      q.len = Math.hypot(f.wx - f.x, f.wz - f.z) + Math.hypot(rx, rz);
      return q; };
    const direct = shot({}), left = shot({ route: 1 }), right = shot({ route: 2 });
    parts.push([L.off === 4200 && L.back === 1600 && left.f.route === 1 && right.f.route === 2 && near(left.back, L.back, 1) && near(left.left, L.off, 1) && near(right.back, L.back, 1) && near(right.left, -L.off, 1) && left.f.wx < left.f.ax && direct.f.route === 0
      && left.g.ok && left.g.route === 1 && Math.hypot(left.g.wx - left.f.wx, left.g.wz - left.f.wz) < 5 && Math.hypot(left.g.ax - left.f.ax, left.g.az - left.f.az) < 5,
      'a dog-leg has one waypoint, ' + Math.round(left.back) + ' m short of the aim point and ' + Math.round(left.left) + ' m to the left of the line of fire (Dog-leg left) or ' + Math.round(-right.left) + ' m to the right (Dog-leg right); the plan shown before the launch is the one flown']);
    // the longer way round, and an aim point that allows for it: where the ship will be after the rise, the boost and the whole way by the waypoint
    { const ahead = q => { const T = (q.f.lag + (q.f.route ? q.len : q.run)) / MQ.speed; return Math.hypot(q.ship0.x + Math.cos(q.ship0.h) * q.ship0.v * T - q.f.ax, q.ship0.z - Math.sin(q.ship0.h) * q.ship0.v * T - q.f.az); };
      const more = (left.len - left.run) / MQ.speed;
      parts.push([direct.hit && left.hit && right.hit && left.time > direct.time + 10 && near(left.time - direct.time, more, 2.5) && ahead(left) < 5 && ahead(direct) < 5,
        'it flies ' + Math.round(left.len) + ' m instead of ' + Math.round(left.run) + ' m and hits ' + f1(left.time - direct.time) + ' s later than the direct shot (' + f1(left.time) + ' s against ' + f1(direct.time) + ' s); its aim point is where the ship will be by then (' + f1(ahead(left)) + ' m off the reckoning)']); }
    // the seeker stays off until the missile has turned for its aim point: a merchant ship dead ahead on the first leg is flown past
    { const mid = shot({ route: 1 }, false, (w, m) => { if (!m && !w.blocker) { const g = w.sim.gate(w.tgt.id, 1); w.blocker = w.also('merchant', (w.p.x + g.wx) / 2, (w.p.z + g.wz) / 2, 0); } });
      parts.push([left.turnAt > 0 && near(left.turnD, L.turn, 12) && !left.seekOnLeg && left.lockAt > left.turnAt && left.lockShip === left.w.tgt.id && mid.hit && !mid.seekOnLeg && mid.lockShip === mid.w.tgt.id && mid.end.ship === mid.w.tgt.id && !!mid.w.blocker,
        'it turns for its aim point ' + Math.round(left.turnD) + ' m short of the waypoint; the seeker is off until then (first lock ' + f1(left.lockAt - left.turnAt) + ' s after the turn), so a merchant ship dead ahead half-way along the first leg is flown past and the frigate is hit']); }
    // the alarm does not change: 15 s after the breach, at the launch point
    { const dat = q => { const b = q.w.of('mBreach')[0], d = q.w.of('datum')[0]; return b && d ? { dt: d.t - b.t, off: Math.hypot(d.x - q.f.x, d.z - q.f.z) } : null; }, a = dat(direct), b = dat(left);
      parts.push([!!a && !!b && near(a.dt, MQ.datum, 0.1) && near(b.dt, MQ.datum, 0.1) && a.off < 1 && b.off < 1, 'the alarm is the same as for a direct shot: ' + (b ? f1(b.dt) : '?') + ' s after the breach, at the launch point (' + (b ? f1(b.off) : '?') + ' m from it)']); }
    // the gain: an alert frigate sees the missile only on its final leg, more than 60 degrees off the bearing of the breach, and reacts as slowly as an unaware one
    { const a = shot({ route: 1 }, true), b = shot({}, true), sa = a.w.of('mSeen')[0], sb = b.w.of('mSeen')[0];
      parts.push([!!a.seen && !!sa && sa.alert && sa.flank && a.legSeen === 0 && a.seen.off > L.flank && near(a.seen.at - a.seen.t, MQ.react[2], 0.05) && MQ.react[2] > MQ.react[1] && MQ.react[2] < MQ.react[0] && a.seen.d <= MQ.see.low + 1 && !!b.seen && !!sb && sb.alert && !sb.flank && near(b.seen.at - b.seen.t, MQ.react[1], 0.05) && !a.w.of('chaff').some(e => e.kind === 'far') && b.w.of('chaff').some(e => e.kind === 'far'),
        'an alert frigate first sees a dog-leg missile on its final leg, ' + (a.seen ? Math.round(a.seen.d) + ' m off and ' + Math.round(a.seen.off * 180 / PI) : '?') + ' degrees off the bearing of the breach: it takes ' + (a.seen ? f1(a.seen.at - a.seen.t) : '?') + ' s to react and fires no distraction rockets; the direct shot is seen ' + (b.seen ? Math.round(b.seen.off * 180 / PI) : '?') + ' degrees off, reacted to in ' + (b.seen ? f1(b.seen.at - b.seen.t) : '?') + ' s, and draws a distraction salvo']);
      // the 60 degrees is a threshold: a dog-leg that comes in less wide gets no such gain (the waypoint is moved by hand for this one shot)
      const keep = [L.off, L.back]; L.off = 1500; L.back = 2600; const c = shot({ route: 1 }, true), sc = c.w.of('mSeen')[0]; L.off = keep[0]; L.back = keep[1];
      parts.push([!!c.seen && !!sc && !sc.flank && c.seen.off < L.flank && near(c.seen.at - c.seen.t, MQ.react[1], 0.05) && L.off === 4200 && L.back === 1600, 'a dog-leg that comes in only ' + (c.seen ? Math.round(c.seen.off * 180 / PI) : '?') + ' degrees off that bearing (its waypoint moved for the test) is reacted to in ' + (c.seen ? f1(c.seen.at - c.seen.t) : '?') + ' s, like a direct shot']); }
    // room: the first leg stays outside the frigate's radar reach, from the shortest dog-leg up, even with the solution's range 600 m wrong either way (the ship is where it is; the route is laid out from the solution).
    // With the starting values first tried (3,400 m to the side, 1,200 m short, from 4,500 m) the first leg passed within about 3,230 m of the ship and the missile was seen on it.
    { let n = 0, early = 0, flank = 0; const cases = [];
      for (const R of [L.min + 100, 6000, 7500]) for (const dz of [-600, 0, 600]) { let k = 0;
        for (let s = 1; s <= 4; s++) { const w = mWorld(600 + s, { level: 2, range: R, route: 1 }); w.exact(0, dz); if (!w.fire(1)[0] || w.of('mFire')[0].direct) continue; w.fly(150); n++; k++;
          const seen = w.of('mSeen')[0], turn = w.of('mTurn')[0]; if (!seen || !turn || seen.t < turn.t) early++; if (seen && seen.flank) flank++; }
        cases.push(R + ' m' + (dz ? (dz > 0 ? ' +' : ' ') + dz : '') + ': ' + k); }
      parts.push([n >= 28 && early === 0 && flank === n, 'the first leg keeps outside the frigate\'s radar reach: in ' + n + ' dog-legs from ' + (L.min + 100) + ', 6,000 and 7,500 m, with the solution\'s range exact and 600 m wrong either way, ' + early + ' were seen before the turn and ' + flank + ' were first seen from the flank']); }
    // too close for a dog-leg: the missile flies direct, and the launch says so
    { const a = shot({ route: 1, range: 4000 }), b = shot({ range: 4000 }), far = shot({ route: 1, range: 5200 });
      parts.push([L.min === 5000 && a.f.route === 0 && a.f.direct === true && a.g.ok && a.g.direct && a.g.route === 0 && a.turnAt < 0 && a.hit && b.hit && near(a.time, b.time, 0.05) && far.f.route === 1 && !far.f.direct && !direct.f.direct,
        'with the aim point ' + Math.round(a.run) + ' m off (under ' + L.min + ' m) a missile set to Dog-leg flies direct and the launch says so: it hits after ' + f1(a.time) + ' s, as the direct shot does (' + f1(b.time) + ' s); from ' + Math.round(far.run) + ' m it flies the dog-leg']); }
    // a pop-up by the dog-leg: it climbs on the way, dives and hits
    { const a = shot({ route: 1, attack: 1 });
      parts.push([a.hit && a.popAt > 0 && a.alt > MQ.pop.alt - 20 && a.end.pop === true, 'a pop-up flown by the dog-leg climbs to ' + Math.round(a.alt) + ' m ' + (a.popAt < a.turnAt ? f1(a.turnAt - a.popAt) + ' s before' : f1(a.popAt - a.turnAt) + ' s after') + ' its turn, dives and hits']); }
    check('missile route', parts, parts.length + ' rules hold: the waypoint, the longer way and its aim point, the seeker off on the first leg, the alarm, the slow reaction from the flank and its 60 degrees, room on the first leg, direct when too close, the pop-up (-v lists them)');
  }

  // 6c. Revision 5, Update missile: who may send it, what it changes, and what it cannot do
  {
    const parts = [], TEXT = { uNone: 'No missile in flight to update.', uDeep: 'Too deep to update a missile: come up to periscope depth.', uMast: 'No mast is up: raise the mast to update a missile.', uSolution: 'No usable solution to send: it needs a range.' };
    // the order given once; what came of it
    const order = (w, inp) => { const n0 = w.ev.length, aims = w.st.missiles.map(m => m.ax + ',' + m.az).join(';'); w.step(Object.assign({ cmd: 'mupdate' }, inp || {})); const ev = w.ev.slice(n0); w.step(inp);
      const r = ev.find(e => e.type === 'refuse' && e.what === 'update'); return { why: r ? r.why : '', ups: ev.filter(e => e.type === 'mUpdate'), same: aims === w.st.missiles.map(m => m.ax + ',' + m.az).join(';') }; };
    // the boat at periscope depth with its mast up (unless told otherwise), an alert frigate 8,000 m off, one missile (or more) launched and flown for so many seconds
    const made = (o, secs, n) => { const w = mWorld(22, Object.assign({ level: 2, range: 8000, depth: 9, mast: true }, o)); w.exact(o && o.dx, 0); if (!(o && o.armed)) w.bare(o && o.keep); w.run(3); w.ids = n === 0 ? [] : w.fire(n || 1); if (secs) w.run(secs); return w; };
    const mis = (w, k) => w.st.missiles.find(m => m.id === w.ids[k || 0]);
    // 1. the refusals, each with its own words, in the order they are tried
    { const got = {
        uNone: order(made({}, 0, 0)),
        uDeep: order(made({ depth: 30 }, 8)),
        uMast: order(made({ mast: false }, 8)),
        uSolution: (() => { const w = made({}, 8); w.free = true; const k = w.track(); k.sol = Object.assign({}, k.sol, { r: null }); return order(w); })() };
      for (const k of Object.keys(TEXT)) { const r = got[k]; parts.push([r.why === k && r.ups.length === 0 && r.same && MSG[k] === TEXT[k], 'refused "' + TEXT[k] + '"' + (r.why === k ? '' : ' (got: ' + (r.why || 'an update') + ')')]); }
      // a mast only just raised is not up yet; a capsule still under water is not in flight; and of several things wrong the first in the list is named
      const rising = (() => { const w = made({ mast: false }, 8); return order(w, { mast: true }); })(), capsule = (() => { const w = made({ depth: 9 }, 0); return { r: order(w), phase: w.st.missiles[0] ? w.st.missiles[0].phase : '?' }; })();
      const both = order(made({ depth: 30, mast: false }, 0, 0)), deepNoMast = order(made({ depth: 30, mast: false }, 8));
      parts.push([rising.why === 'uMast' && capsule.r.why === 'uNone' && capsule.phase === 'capsule' && both.why === 'uNone' && deepNoMast.why === 'uDeep',
        'a mast raised that same moment is not up yet ("' + MSG[rising.why] + '"); a capsule still under water is not in flight ("' + MSG[capsule.r.why] + '"); too deep with no mast is refused as "' + MSG[deepNoMast.why] + '"']); }
    // 2. accepted: the new aim point is where the solution now puts the ship, by the launch's own intercept rule, from where the missile is. The first aim point was 3,000 m wrong.
    { const w = made({ dx: 3000 }, 10), st = w.st, m = mis(w), k = w.exact(), s = k.sol, a0 = { x: m.ax, z: m.az }, t1 = st.t + STEP, dt = t1 - s.t;
      const want = SIM.intercept(m.x, m.z, s.x + s.vx * dt, s.z + s.vz * dt, s.v !== null ? s.vx : 0, s.v !== null ? s.vz : 0, MQ.speed, 0), r = order(w), u = r.ups[0];
      const moved = u ? Math.hypot(u.ax - a0.x, u.az - a0.z) : 0, off = u ? Math.hypot(u.ax - want.x, u.az - want.z) : -1; w.fly(90); const end = w.ends()[0];
      parts.push([!r.why && r.ups.length === 1 && u.id === w.ids[0] && off >= 0 && off < 2 && moved > 2500 && !!end && end.type === 'hit' && end.ship === w.tgt.id && w.st.stats.mUpdates === 1,
        'accepted at periscope depth with the mast up: the aim point moves ' + Math.round(moved) + ' m, to where the solution now puts the ship when the missile gets there (' + f1(off) + ' m from the reckoning), and the missile, first aimed 3,000 m wrong, hits']);
      // the same shot never updated finds nothing
      const w0 = made({ dx: 3000 }, 10); w0.fly(90); const e0 = w0.ends()[0];
      parts.push([!!e0 && e0.type === 'mEnd' && e0.why === 'missed', 'the same shot with no update: ' + (e0 ? (e0.why || 'hit') : '?')]); }
    // 3. it reads the solution, never the ship: with the same solution the update is the same wherever the ship truly is (in the second game the ship is moved 2,000 m just before the order)
    { const go = shift => { const w = made({ dx: 1500 }, 10); w.exact(); w.free = true; if (shift) { w.tgt.x += shift; w.tgt.z -= shift; } const r = order(w); return r.ups[0] || null; }, a = go(0), b = go(2000);
      parts.push([!!a && !!b && a.ax === b.ax && a.az === b.az, 'the same solution gives the same new aim point, to the last digit, with the ship moved 2,000 m: no truth leak']); }
    // 4. a seeker that had locked lets go and searches again from the new aim point
    { const w = made({}, 0), st = w.st; let lk = false; w.run(60, null, () => { const m = mis(w); lk = !!m && m.lock === w.tgt.id; return !lk; }); w.run(1); w.exact(); const r = order(w), u = r.ups[0], m = mis(w), after = m ? { lock: m.lock, seek: m.seek } : null;
      w.fly(90); const again = w.ev.slice(w.ev.indexOf(u) + 1).find(e => e.type === 'mLock'), end = w.ends()[0];
      // (the lock is let go in the order's own step; with the ship still in view the seeker takes it again within a step or two)
      parts.push([lk && !!u && u.lock === w.tgt.id && !!again && again.again === true && again.ship === w.tgt.id && again.t - u.t < 2 && !!end && end.type === 'hit',
        'a missile locked on the frigate lets go of its lock when updated, searches again from the new aim point and locks again ' + (again && u ? f1(again.t - u.t) : '?') + ' s later; it hits']); }
    // 5. an update takes a missile off a chaff cloud, and it does not go back to that cloud
    { const C = MQ.chaff, keep = C.pullFar; C.pullFar = 1; const w = made({ range: 6000, keep: { chaff: 2 } }, 0), st = w.st; let lured = false;
      w.run(60, null, () => { const m = mis(w); lured = !!m && !!m.cloud && m.lure; return !lured; }); const cl = lured ? mis(w).cloud : 0; w.run(0.5); w.exact(); const r = order(w), u = r.ups[0];
      const n0 = w.ev.length; w.fly(90); C.pullFar = keep; const back = w.ev.slice(n0).some(e => e.type === 'mLock' && e.cloud === cl), end = w.ends()[0];
      parts.push([lured && !!u && u.cloud === cl && cl > 0 && !back && !!end && end.type === 'hit' && C.pullFar === keep, 'a missile flying at a distraction cloud is taken off it by an update, does not go back to that cloud, and hits the frigate']); }
    // 6. an update onto empty water: the missile turns for the new aim point, finds nothing there and is soon a miss; it does not circle
    { const w = made({}, 8), st = w.st; w.exact(5000, 0); const m = mis(w), r = order(w), u = r.ups[0], d0 = u ? Math.hypot(u.ax - m.x, u.az - m.z) : 0; let turned = 0, h0 = m.h; w.fly(150, () => { const q = mis(w); if (q) { turned += Math.abs(SIM.wrap(q.h - h0)); h0 = q.h; } });
      const end = w.ends()[0], took = end && u ? end.t - u.t : -1;
      parts.push([!!u && !!end && end.type === 'mEnd' && end.why === 'missed' && took > 0 && took < (d0 + MQ.past) / MQ.speed + 6 && turned < PI,
        'updated onto empty water ' + Math.round(d0) + ' m away, the missile turns ' + Math.round(turned * 180 / PI) + ' degrees in all, flies there and is a miss ' + f1(took) + ' s after the update']); }
    // 7. no missile flies for ever: updated every 6 s between two aim points far apart, it runs out of fuel
    { const w = made({}, 6), st = w.st, f = w.of('mFire')[0]; let n = 0, side = 1; w.run(200, null, (s, i) => { if (!mis(w)) return false; if (i % 180 === 0) { w.exact(6000 * side, 0); side = -side; if (!order(w).why) n++; } });
      const end = w.ends()[0], took = end ? end.t - f.t : -1;
      parts.push([MQ.fuel === 20000 && n >= 8 && !!end && end.type === 'mEnd' && end.why === 'missed' && near(took, MQ.fuel / MQ.speed, 8), 'sent to and fro by ' + n + ' updates, the missile ends as a miss ' + f1(took) + ' s after its launch, with its ' + MQ.fuel + ' m of fuel gone']); }
    // 8. one order reaches every missile in the air; a dog-leg missile on its first leg keeps its dog-leg, the waypoint moved with the aim point
    { const w = made({ range: 8000, route: 2 }, 0, 2); w.run(9); w.exact(-1200, 0); const before = w.st.missiles.map(m => m.leg), r = order(w), L = MQ.leg;
      const ok = r.ups.length === 2 && r.ups.every(u => { const m = w.st.missiles.find(q => q.id === u.id), d = Math.hypot(u.ax - m.lx, u.az - m.lz), ux = (u.ax - m.lx) / d, uz = (u.az - m.lz) / d, rx = u.wx - u.ax, rz = u.wz - u.az;
        return u.leg === 1 && near(-(rx * ux + rz * uz), L.back, 1) && near(rx * uz - rz * ux, -L.off, 1); });
      parts.push([before.length === 2 && before.every(l => l === 1) && ok, 'one order updates both missiles of a salvo; each is still on the first leg of its dog-leg and keeps it, the waypoint moved with the aim point']); }
    check('missile update', parts, parts.length + ' rules hold: four refusals with their own words, the new aim point, no truth leak, the lock let go, off a chaff cloud, empty water, the fuel, every missile at once (-v lists them)');
  }

  // 6d. Revision 5: the new inputs with wild values never break the game. Sixty random games in which Route and Update missile are pressed at random too, with the boat often shallow and its mast up.
  {
    let bad = 0, ups = 0, refused = 0, legs = 0, fired = 0, asked = 0;
    for (let s = 1; s <= 60; s++) { const pl = randomPlayer(9000 + s), r2 = (() => { let a = s * 31 + 7; return () => { a = (Math.imul(a, 1664525) + 1013904223) >>> 0; return a / 4294967296; }; })(), wild = [NaN, Infinity, -5, 9, undefined, null, 'x', 2.6]; let hold = 0, x = {};
      const r = run(['firstblood', 'hunted', 'strait'][s % 3], 9000 + s, () => st => { const inp = Object.assign({}, pl(st)); if (--hold <= 0) { hold = 10 + Math.floor(r2() * 60); x = { route: r2() < 0.1 ? wild[Math.floor(r2() * wild.length)] : Math.floor(r2() * 3), weapon: r2() < 0.6 ? 1 : 0, up: r2() < 0.4, shallow: r2() < 0.5 }; }
        inp.route = x.route; inp.weapon = x.weapon; if (x.shallow) { inp.depthCmd = 9; inp.mast = true; } if (x.up) inp.cmd = 'mupdate'; return inp; }, { checkEvery: 300, after: true });
      if (r.error || r.bad.length || !r.over) bad++; ups += r.ev.mUpdate || 0; refused += r.ev['refuse'] || 0; legs += r.ev.mTurn || 0; fired += r.ev.mFire || 0; asked += r.ev.mAsk || 0; }
    check('missile inputs', [[bad === 0 && fired > 0, '60 random games with Route and Update missile pressed at random (wild values too) end cleanly: ' + fired + ' missiles launched, ' + asked + ' of them set to Dog-leg (' + legs + ' flew one to its turn: these players fire from close in, where a dog-leg is flown direct), ' + ups + ' updates were taken']]);
  }

  // 7. the balance table of section 5: each row over 200 seeds, every layer counted together
  {
    // 200 seeds a row is the test; MN=1000 in the environment measures the same rows over more seeds (the pass marks are meant for 200)
    const parts = [], N = +process.env.MN || 200, C = MQ.chaff;
    const ROWS = [['One sea-skimmer, one frigate, unaware', { attack: 0, level: 0 }, 35, 'stop'], ['One sea-skimmer, one frigate, alert', { attack: 0, level: 2 }, 50, 'stop'], ['One pop-up, one frigate, alert', { attack: 1, level: 2 }, 55, 'stop'],
      ['Two-missile salvo, one frigate, alert', { attack: 0, level: 2, salvo: 2 }, 65, 'thru'], ['One missile, escorted high-value ship, alert', { mission: 'strait', convoy: true, level: 2 }, 70, 'stop']];
    const got = ROWS.map(q => mRow(q[1], N));
    ROWS.forEach((q, i) => { const r = got[i], v = r[q[3]], whole = r.refused === 0 && r.n === N * (q[1].salvo || 1) && r.hit + r.sam + r.gun + r.decoyed + r.missed === r.n;
      parts.push([whole && Math.abs(v - q[2]) <= 10, q[0] + ': ' + (q[3] === 'thru' ? 'at least one through in ' : 'stopped ') + v.toFixed(1) + '% (target about ' + q[2] + '%)' + (whole ? '' : ' [' + r.refused + ' launches refused, ' + r.n + ' outcomes]')]);
      mLines.push('  ' + q[0] + ' (target ' + (q[3] === 'thru' ? 'one through in ' : 'stopped ') + 'about ' + q[2] + '%): ' + mShow(r)); });
    const extra = mRow({ mission: 'strait', convoy: true, level: 0 }, N); mLines.push('  (not a target row) One missile, escorted high-value ship, unaware: ' + mShow(extra));
    // not target rows either: the same alert sea-skimmer with the whole log put wrong, to show what a poor aim point and distraction chaff do together (the ship crosses the line of fire)
    for (const q of [['700 m beyond the ship', 0, -700], ['1,500 m ahead of the ship', 1500, 0]])
      mLines.push('  (not a target row) One sea-skimmer, one frigate, alert, the aim point ' + q[0] + ': ' + mShow(mRow({ attack: 0, level: 2, dx: q[1], dz: q[2] }, N)));
    // Revision 5, printed and not targets: the dog-leg, and one mid-flight update. Each has the same shot without it beside it. They are fired from 6,000 m and 8,000 m, because a dog-leg needs
    // room and an update needs time; the boat of the update rows is at periscope depth with its mast up.
    const R5 = [['One sea-skimmer, one frigate, alert, from 6,000 m, direct', { level: 2, range: 6000 }], ['the same by a dog-leg', { level: 2, range: 6000, route: 1 }],
      ['One pop-up, one frigate, alert, from 6,000 m, direct', { level: 2, range: 6000, attack: 1 }], ['the same by a dog-leg', { level: 2, range: 6000, attack: 1, route: 1 }],
      ['One sea-skimmer, one frigate, alert, from 8,000 m; the target turns 90 degrees 5 s after the launch; no update', { level: 2, range: 8000, depth: 9, mast: true, turn: { at: 5, by: PI / 2 } }],
      ['the same with one update 15 s after the launch', { level: 2, range: 8000, depth: 9, mast: true, turn: { at: 5, by: PI / 2 }, update: 15 }],
      ['One sea-skimmer, one frigate, alert, from 8,000 m, the first aim point 3,000 m ahead of the ship (a rough solution); no update', { level: 2, range: 8000, depth: 9, mast: true, dx: 3000 }],
      ['the same with one update 15 s after the launch', { level: 2, range: 8000, depth: 9, mast: true, dx: 3000, update: 15 }]];
    const r5 = R5.map(q => { const r = mRow(q[1], N); mLines.push('  (not a target row) ' + q[0] + ': ' + mShow(r)); return r; });
    const midShare = r => r.mid / Math.max(1, r.hit);
    parts.push([midShare(got[2]) > midShare(got[1]), 'pop-up hits fall amidships more often than sea-skim hits: ' + pct(midShare(got[2])) + ' against ' + pct(midShare(got[1]))]);
    // seduction: the share of locks the chaff takes is the configured chance, for a low missile and for one in the pop-up
    const low = { p: got[0].pulls + got[1].pulls, n: got[0].tries + got[1].tries }, pop = { p: got[2].pulls, n: got[2].tries }, rl = 100 * low.p / Math.max(1, low.n), rp = 100 * pop.p / Math.max(1, pop.n);
    parts.push([low.n >= 2 * N - 0.2 * N && pop.n >= N - 0.2 * N && Math.abs(rl - 100 * C.pull) <= 5 && Math.abs(rp - 100 * C.pullPop) <= 5 && Math.abs(100 * got[0].pulls / got[0].tries - 100 * C.pull) <= 5 && Math.abs(100 * got[1].pulls / got[1].tries - 100 * C.pull) <= 5,
      'seduction takes ' + rl.toFixed(1) + '% of ' + low.n + ' low missiles\' locks (set to ' + (100 * C.pull).toFixed(0) + '%; ' + f1(100 * got[0].pulls / got[0].tries) + '% unaware, ' + f1(100 * got[1].pulls / got[1].tries) + '% alert) and ' + rp.toFixed(1) + '% of ' + pop.n + ' pop-ups\' (set to ' + (100 * C.pullPop).toFixed(0) + '%)']);
    // distraction: a seeker takes the configured share of the clouds that come into its view (the three single-frigate alert rows), and a lured missile hits no more often than the rest
    const dl = got.slice(1, 4).reduce((n, r) => n + r.looks, 0), dt = got.slice(1, 4).reduce((n, r) => n + r.takes, 0), rd = 100 * dt / Math.max(1, dl);
    const lured = got.reduce((n, r) => n + r.lured, 0), luredHit = got.reduce((n, r) => n + r.luredHit, 0), allHit = got.reduce((n, r) => n + r.hit, 0), all = got.reduce((n, r) => n + r.n, 0);
    parts.push([dl >= 3 * N && Math.abs(rd - 100 * C.pullFar) <= 5 && got[0].far === 0 && got.slice(1, 3).every(r => r.luredEnd >= 1),
      'distraction takes ' + rd.toFixed(1) + '% of the ' + dl + ' clouds that came into a seeker\'s view (set to ' + (100 * C.pullFar).toFixed(0) + '%); it ended ' + got.slice(1, 5).map(r => r.luredEnd).join(', ') + ' missiles in the four alert rows ('
      + got.slice(1, 5).map(r => (100 * r.luredEnd / Math.max(1, r.n - r.hit)).toFixed(1) + '%').join(', ') + ' of their stops); an unaware frigate fires none']);
    parts.push([lured >= 20 && luredHit / lured <= allHit / all, 'of ' + lured + ' missiles lured by a distraction cloud ' + luredHit + ' still hit a ship (' + pct(luredHit / Math.max(1, lured)) + ', against ' + pct(allHit / all) + ' of all missiles): distraction does not help the missile']);
    // Revision 5. The escorted row after the jamming change: whom the hits fell on.
    parts.push([got[4].hit > 0, 'escorted row: of ' + got[4].hit + ' hits, ' + (got[4].hit - got[4].other) + ' fell on the high-value ship the missile was fired at and ' + got[4].other + ' on an escort or another ship']);
    if (r5.length) {
      const [d0, d1, p0, p1, t0, t1, a0, a1] = r5;
      parts.push([d1.refused === 0 && d1.direct === 0 && d1.slow === d1.seen && d1.seen >= N && d0.slow === 0 && d1.stop < d0.stop - 5 && d1.time / d1.n > d0.time / d0.n + 10 && p1.stop < p0.stop,
        'from 6,000 m at an alert frigate (not targets): a dog-leg sea-skimmer is stopped ' + d1.stop.toFixed(1) + '% of the time against ' + d0.stop.toFixed(1) + '% direct, and flies ' + f1(d1.time / d1.n) + ' s against ' + f1(d0.time / d0.n) + ' s; all ' + d1.slow + ' first sights came from the flank; a dog-leg pop-up ' + p1.stop.toFixed(1) + '% against ' + p0.stop.toFixed(1) + '%']);
      parts.push([t1.updates === N && t1.updRefused === 0 && a1.updates === N && Math.abs(t1.stop - t0.stop) <= 10 && a0.hit === 0 && a1.hit > N / 4,
        'one update 15 s after the launch, from 8,000 m at an alert frigate (not targets): after the target turned 90 degrees, stopped ' + t1.stop.toFixed(1) + '% against ' + t0.stop.toFixed(1) + '% with no update (the seeker\'s own view covers a turn); with the first aim point 3,000 m wrong, ' + a1.hit + ' of ' + a1.n + ' hit against ' + a0.hit + ' of ' + a0.n + ' with no update']);
    }
    const two = got.reduce((n, r) => n + r.two, 0);
    parts.push([two === 0, 'in all ' + got.reduce((n, r) => n + r.launches, 0) + ' launches no frigate ever had two defence missiles in the air at once']);
    check('missile balance', parts);
  }
}
/*STAGE-J-END*/
// Replay. The same seed and the same orders, step for step, give the same game: every number in the state at the end is the same. (Until Stage I this place
// held a check that undamaged games matched Stage F exactly. Fire control changed what the boat knows of every contact, so no game matches Stage F any more;
// the old Stage F record it was checked against has been removed.) Each game is played by the mission's scripted player with a second hand on the fire-control
// panel: it picks contacts, sets courses and speeds by hand, changes the torpedo settings and sends orders down the wire. Every order of every step is written
// down and played back into a fresh game.
// The second hand, the fingerprint of a state and the missile games are also used by the 'unchanged' check below.
const fiddle = seed => { let a = (seed * 7919) >>> 0; const r = () => { a = (Math.imul(a, 1664525) + 1013904223) >>> 0; return a / 4294967296; }; let a5 = (seed * 15485863) >>> 0; const r5 = () => { a5 = (Math.imul(a5, 1664525) + 1013904223) >>> 0; return a5 / 4294967296; };
  const cmds = ['course+', 'course-', 'speed+', 'speed-', 'auto', 'restart', 'retarget', 'reject', 'next', 'weapon', 'swap', 'unswap']; let hold = 0, more = {};
  return st => { if (--hold <= 0) { hold = 8 + Math.floor(r() * 50); const cs = st.contacts.filter(c => c.kind === 'ship' || c.kind === 'hulk' || c.kind === 'bio'), ts = st.torps.filter(t => t.side === 0);
    more = { target: cs.length ? cs[Math.floor(r() * cs.length)].id : 0, cmd: st.seeker && st.seeker.lock && r() < 0.3 ? 'reject' : r() < 0.6 ? cmds[Math.floor(r() * cmds.length)] : '', arg: ts.length ? ts[Math.floor(r() * ts.length)].id : 0, launch: Math.floor(r() * 2), enable: Math.floor(r() * 3), runDepth: Math.floor(r() * 2), search: Math.floor(r() * 3) };
    // Stage J: the weapon and the attack chosen for the next shot, which way a swap goes, and now and then a press of Fire with Missile chosen (most are refused, and the refusal is part of the game)
    more.weapon = r() < 0.3 ? 1 : 0; more.attack = Math.floor(r() * 2); if (more.cmd === 'swap') more.arg = Math.floor(r() * 2); if (more.weapon === 1 && r() < 0.6) more.fire = true;
    // Revision 5: the route chosen for the next missile, and now and then Update missile, from a generator of their own (so the older orders are the same numbers as before)
    more.route = Math.floor(r5() * 3); if (!more.cmd && r5() < 0.15) more.cmd = 'mupdate'; }
    return more; }; };
const stateText = st => JSON.stringify(st, (k, v) => typeof v === 'number' && !isFinite(v) ? String(v) : v), hash = st => fnv(stateText(st));
const mSetup = (seed, o, build) => { const w = mWorld(seed, { plain: true, range: o.range, level: 2, depth: o.scope ? 9 : 0, build }); w.log(o.dx || 0, 0); w.level(2); w.free = true; return w; };
const mHand = (seed, id, o) => { let a = (seed * 104729) >>> 0; const r = () => { a = (Math.imul(a, 1664525) + 1013904223) >>> 0; return a / 4294967296; }; let hold = 0, more = {};
  let a5 = (seed * 15485863) >>> 0; const r5 = () => { a5 = (Math.imul(a5, 1664525) + 1013904223) >>> 0; return a5 / 4294967296; };
  return () => { if (--hold <= 0) { hold = 10 + Math.floor(r() * 80); const c = r();
    more = { throttle: 1, depthCmd: r() < 0.1 ? 70 : 30, target: r() < 0.9 ? id : 0, weapon: r() < 0.85 ? 1 : 0, attack: Math.floor(r() * 2) * (o.low ? 0 : 1), fire: r() < 0.6, cmd: c < 0.12 ? 'swap' : c < 0.2 ? 'unswap' : '', arg: Math.floor(r() * 2), silent: r() < 0.05 };
    more.route = Math.floor(r5() * 3); if (!more.cmd && r5() < (o.scope ? 0.5 : 0.2)) more.cmd = 'mupdate'; if (o.scope) { more.depthCmd = 9; more.mast = true; } }
    return more; }; };
const M_GAMES = [[1, { range: 5000 }], [2, { range: 5000 }], [3, { range: 6000 }], [4, { range: 6000 }], [5, { range: 7000 }], [6, { range: 7000 }], [7, { range: 5000 }], [8, { range: 6000 }], [9, { range: 7000, dx: 5000, low: true }], [10, { range: 7000, dx: -5000, low: true }],
  [11, { range: 6000, scope: true }], [12, { range: 7000, scope: true }], [13, { range: 8000, dx: 2500, low: true, scope: true }]];
if (want('replay')) {
  // what the orders and the game held, counted from the events
  const seen = {}, mOut = { launched: 0, hit: 0, sam: 0, gun: 0, decoyed: 0, missed: 0 }, mGames = { launched: 0 };
  const note = (e, from) => { const J = ['missile', 'swap', 'fire', 'update'];
    if (e.type === 'mUpdate') seen['missile updated'] = (seen['missile updated'] || 0) + 1; if (e.type === 'mFire' && e.route) seen['dog-leg launched'] = (seen['dog-leg launched'] || 0) + 1;
    const key = e.type === 'fire' ? (e.id ? 'launch' + e.launch + (e.aimed ? ' aimed' : ' bow') : '') : e.type === 'refuse' ? 'refuse ' + e.what + (J.includes(e.what) ? ' ' + e.why : '') : ['fcEdit', 'fcTurn', 'retarget', 'reject', 'weapon', 'enabled'].includes(e.type) ? e.type + (e.what ? ' ' + e.what : '')
      : e.type === 'swap' ? (e.start ? '' : 'swap ordered') : e.type === 'swapEnd' ? (e.why === 'cancel' ? 'swap cancelled' : 'swap done') : e.type === 'mFire' ? 'missile launched' : '';
    if (key) seen[key] = (seen[key] || 0) + 1;
    const end = e.type === 'mEnd' ? e.why : e.type === 'hit' && e.weapon === 'missile' ? 'hit' : '';
    if (e.type === 'refuse' && e.what === 'missile' && e.why === 'solution') from.poor = (from.poor || 0) + 1;
    if (e.type === 'mFire') { mOut.launched++; from.launched++; } else if (end) { mOut[end]++; from[end] = (from[end] || 0) + 1; } };
  const switches = tape => { let n = 0; for (let i = 1; i < tape.length; i++) if ((tape[i].weapon || 0) !== (tape[i - 1].weapon || 0)) n++; if (n) seen['weapon switched'] = (seen['weapon switched'] || 0) + n; };
  let games = 0, same = 0, steps = 0; const differ = [], inMissions = { launched: 0 };
  for (const id of Object.keys(MISSIONS)) for (const seed of [3, 17, 29]) {
    const tape = [], a = createSim({ mission: id, seed }), pl = PLAYERS[id](seed), fd = fiddle(seed);
    for (let i = 0; i < 9000 && !a.state.over; i++) { const inp = Object.assign({}, pl(a.state), fd(a.state)); tape.push(inp); a.step(STEP, inp);
      for (const e of a.events) note(e, inMissions);
      a.events.length = 0; }
    const b = createSim({ mission: id, seed }); for (const inp of tape) { b.step(STEP, inp); b.events.length = 0; }
    games++; steps += tape.length; switches(tape); if (hash(a.state) === hash(b.state) && a.state.tick === b.state.tick) same++; else differ.push(id + ':' + seed);
  }
  // Stage J: missile games. In the mission games a missile launch is seldom accepted (it needs a solution with a range, from at least 1,500 m), so the set gains games that begin
  // from the fixed scene of the missile checks: an alert frigate 5,000 to 7,000 m off, with two minutes of clean fixes already in fire control's log. From there on nothing
  // is staged: the ships sail themselves, the sim's own fitter works the log, and a hand keeps Missile chosen and presses Fire, swaps tubes, cancels and changes the
  // attack. In two of the games the log is 5,000 m wrong and the hand keeps to Sea-skim, so those missiles pass the frigate unseen and find nothing. Each game is played,
  // its orders written down, and played back.
  // Revision 5: the hand also chooses the route and now and then orders Update missile (refused while the boat is deep); in the last three games the boat stays at periscope depth with its mast up, so updates go out.
  let mSame = 0, mSteps = 0;
  for (const g of M_GAMES) {
    const a = mSetup(g[0], g[1]), hand = mHand(g[0], a.tgt.id, g[1]), tape = [];
    for (let i = 0; i < 4500 && !a.st.over; i++) { const inp = Object.assign({}, hand()); tape.push(inp); a.sim.step(STEP, inp); for (const e of a.sim.events) note(e, mGames); a.sim.events.length = 0; }
    const b = mSetup(g[0], g[1]); for (const inp of tape) { b.sim.step(STEP, inp); b.sim.events.length = 0; }
    mSteps += tape.length; switches(tape); if (hash(a.st) === hash(b.st) && a.st.tick === b.st.tick) mSame++; else differ.push('missile game ' + g[0]);
  }
  const need = ['fcEdit course+', 'fcEdit speed-', 'fcEdit auto', 'fcEdit restart', 'retarget', 'reject', 'weapon', 'launch0 aimed', 'launch1 aimed'], missing = need.filter(k => !seen[k]);
  const needJ = ['missile launched', 'swap ordered', 'swap cancelled', 'swap done', 'weapon switched', 'missile updated', 'dog-leg launched', 'refuse update uDeep', 'refuse update uNone'], missingJ = needJ.filter(k => !seen[k]).concat(Object.keys(seen).some(k => k.indexOf('refuse missile') === 0) ? [] : ['a refused launch']);
  const down = mOut.sam + mOut.gun, flying = mOut.launched - mOut.hit - down - mOut.decoyed - mOut.missed;
  check('replay', [[same === games && games === Object.keys(MISSIONS).length * 3 && !missing.length && !missingJ.length, same + '/' + games + ' games (every mission, 3 seeds, ' + steps + ' steps) end in exactly the same state when their orders are played back'
    + (differ.length ? ': differ in ' + differ.join(', ') : '') + '. The orders held ' + Object.keys(seen).sort().map(k => seen[k] + ' ' + k).join(', ') + (missing.length || missingJ.length ? '; MISSING: ' + missing.concat(missingJ).join(', ') : '')],
    [mSame === M_GAMES.length, mSame + '/' + M_GAMES.length + ' missile games (' + mSteps + ' steps) end in exactly the same state when their orders are played back'],
    [mOut.launched >= 6 && mOut.hit >= 1 && down >= 1 && mOut.decoyed >= 1 && mOut.missed >= 1 && flying >= 0, 'missile launches accepted across the replay set: ' + mOut.launched + ' (' + inMissions.launched + ' in the 18 mission games, against ' + (inMissions.poor || 0) + ' launches refused there for the solution; they ended as hit ' + (inMissions.hit || 0) + ', shot down ' + ((inMissions.sam || 0) + (inMissions.gun || 0)) + ', decoyed ' + (inMissions.decoyed || 0) + ', missed ' + (inMissions.missed || 0) + '; ' + mGames.launched + ' in the missile games); in all they ended as: hit ' + mOut.hit
      + ', shot down ' + down + ' (' + mOut.sam + ' by a defence missile, ' + mOut.gun + ' by the gun), decoyed ' + mOut.decoyed + ', missed ' + mOut.missed + (flying ? ', still in flight when the game stopped ' + flying : '')]]);
}
// The Duel (the plan, PR 2: tasks/todo.md). The Archer's rules, what the captain is never told while only the Archer hunts, and the balance rows of the
// design (section 7.7), each measured over 200 seeds and held within 10 points of its target.
if (want('duel')) {
  const V = SIM.V, A = V.archer, TAU = 2 * PI, parts = [], sub = st => st.ships.find(s => s.kind === 'submarine');
  const world = seed => { const g = createSim({ mission: 'duel', seed }), st = g.state; return { g, st, p: st.player, a: sub(st) }; };
  // 1. its noise is the boat's curve times 1.15, plus its own transient; the boat's own noise follows the same curve
  { const { g, st, a } = world(3); let worst = 0; for (let i = 0; i < 30 * 120; i++) { g.step(STEP, { throttle: 2 }); g.events.length = 0; worst = Math.max(worst, Math.abs(a.noise - (SIM.hullNoise(a.speed, a.depth) + a.spike) * A.noise)); }
    parts.push([A.noise === 1.15 && worst < 1e-12, 'its noise is the boat\'s curve times ' + A.noise + ' (largest difference over 120 s: ' + worst + ')']); }
  // 2. it sees a raised mast only from periscope depth: deep, the mast up or down makes no difference at all; at periscope depth the mast is seen
  { const look = (seed, deep, mast) => { const { g, st, p, a } = world(seed); a.x = p.x + 2500; a.z = p.z; a.mode = 'listen'; a.modeT = 1e9; a.depth = a.wantD = deep ? st.layer + 30 : V.periscope; p.depth = V.periscope;
      let hit = false; for (let i = 0; i < 30 * 90; i++) { a.modeT = 1e9; a.wantD = a.depth; g.step(STEP, { throttle: 0, depthCmd: V.periscope, mast: mast, silent: true }); g.events.length = 0; if (a.pic.base >= 2) hit = true; } return { pic: JSON.stringify(a.pic), hit }; };
    let same = 0, upSeen = 0, downSeen = 0; for (let s = 1; s <= 20; s++) { const u = look(s, true, true), d = look(s, true, false); if (u.pic === d.pic) same++; if (look(s, false, true).hit) upSeen++; if (look(s, false, false).hit) downSeen++; }
    parts.push([same === 20 && upSeen >= 15 && upSeen > downSeen, 'a raised mast: from below the layer it changes nothing in its picture (' + same + '/20 the same as with the mast down); from periscope depth it is seen in ' + upSeen + '/20 (mast down: ' + downSeen + '/20)']); }
  // 3. the layer note: a classified submarine contact says which side of the layer the Archer was on when it was classified
  { let noted = 0, right = 0; for (let s = 1; s <= 12; s++) { const { g, st, a } = world(600 + s), pl = PLAYERS.duel(600 + s);
      for (let i = 0; i < 30 * 1800 && !st.over; i++) { g.step(STEP, pl(st)); g.events.length = 0; const c = st.contacts.find(q => q.id === a.id); if (c && c.cls === 'submarine' && c.layer) { noted++; if (c.layer === (a.depth > st.layer ? 'below' : 'above')) right++; break; } } }
    parts.push([noted >= 8 && right === noted, 'once classified, the contact has a layer note in ' + noted + '/12 games, right (the side the Archer is on) in ' + right]); }
  // 4. Deep: the search depth from the layer note; a launch with no depth setting is Shallow and plays exactly as one set Shallow
  { const bd = SIM.bandDepth, okD = bd(60, false) === 90 && bd(60, true) === 30 && bd(30, true) === 20;
    // the mission's own end is held off here (its tick is set aside for these games), so the Archer can be watched after it is out of action
    const fire = (band, depth, ears) => { const tick = MISSIONS.duel.tick; MISSIONS.duel.tick = () => {}; const { g, st, p, a } = world(7); const e0 = A.ears; A.ears = ears === undefined ? A.ears : ears;
      a.x = p.x + Math.cos(p.h) * 1600; a.z = p.z - Math.sin(p.h) * 1600; a.depth = a.wantD = depth === undefined ? st.layer + V.band.below : depth; a.mode = 'listen'; a.modeT = 1e9; A.sonar0 = A.sonar; A.sonar = 0;
      let t = null, fired = 0, n20 = null; const log = [];
      for (let i = 0; i < 30 * 150 && !st.over; i++) { if (!a.out) { a.speed = 0; a.modeT = 1e9; a.wantD = a.depth; } else if (n20 === null && a.outT >= 20) n20 = a.noise;
        const inp = { throttle: 0, depthCmd: p.depth, fire: !fired && p.readyT > 0 && (fired = 1), launch: 0, enable: 0 }; if (band !== undefined) inp.band = band;
        g.step(STEP, inp); for (const e of g.events) log.push(JSON.stringify(e)); g.events.length = 0; t = t || st.torps.find(q => q.side === 0); }
      A.sonar = A.sonar0; delete A.sonar0; A.ears = e0; MISSIONS.duel.tick = tick; return { st, a, t, n20, log: log.join('\n'), text: JSON.stringify(st) }; };
    const none = fire(undefined, 40, 0), shallow = fire(0, 40, 0), deep = fire(1, undefined, 0), deep6 = fire(1, 40, 0);
    parts.push([okD && none.text === shallow.text && none.log === shallow.log && !shallow.t.band && deep.t.band === 1 && deep.t.sd === deep.st.layer + V.band.below,
      'Deep searches at the layer plus ' + V.band.below + ' m below it, half the layer (at least ' + V.band.above + ' m) above it, and below it with no note (the torpedo fired at a contact with no note was set to ' + Math.round(deep.t.sd) + ' m, the layer at ' + Math.round(deep.st.layer) + ' m); a launch with no setting plays exactly as one set Shallow (same events and state)']);
    // 5. the hull box: a Shallow torpedo passes over the Archer at 40 m; a Deep one at its depth puts it out of action; out of action it goes quiet within 20 s
    const hitOver = shallow.a.hp === shallow.a.max && !shallow.a.out, outT = deep.a.outT;
    parts.push([hitOver && deep.a.out && deep.n20 === 0 && deep.a.torps === A.torps && !deep.st.torps.some(t => t.owner === deep.a.id),
      'a Shallow torpedo runs over the Archer 40 m down and does it no harm (hull points ' + shallow.a.hp + '/' + shallow.a.max + '); a Deep one at its depth puts it out of action, and 20 s later it makes no noise (' + deep.n20 + '; ' + Math.round(outT) + ' s out by the end) and has fired nothing']);
    // 6. a ship the boat did not sink is not the captain's success: the Archer out of action by another weapon loses Silent Hunt; by the boat, wins it
    const end = scored => { const { g, st, a } = world(9); a.out = true; a.hp = 0; if (scored) a.scored = true; g.step(STEP, {}); return st.result; };
    parts.push([end(true) === 'lose' && end(false) === 'win', 'Silent Hunt is won only when the boat puts the Archer out of action (by another weapon: ' + end(true) + '; by the boat: ' + end(false) + ')']);
  }
  // 7. hidden awareness: the Archer hears the boat and attacks it, sees its mast, and hears a torpedo coming. The threat indicator (the surface picture), the
  // statistics and the messages that announce a detection stay as they were, and no event of the Archer's own drops time compression. The only events that may
  // drop it are those of the boat's own senses: a contact it hears, a torpedo homing on it once it can hear that torpedo, and the hits and the boat's own damage that follow.
  { const MAY = ['contact', 'homing', 'hit', 'playerHit', 'breach', 'flood', 'fire', 'crushWarn', 'ground', 'collide', 'over'], told = ['alert', 'mastSeen', 'shipEvade'];
    const run = (seed, setup, inp, secs) => { const { g, st, p, a } = world(seed); setup(st, p, a); const r = { threats: {}, told: 0, bad: [], max: 0, evade: false, attack: false };
      for (let i = 0; i < 30 * secs && !st.over; i++) { g.step(STEP, inp(st, p, a)); for (const e of g.events) { if (told.includes(e.type)) r.told++; if (isThreat(e, st)) { r.threats[e.type] = (r.threats[e.type] || 0) + 1; if (!MAY.includes(e.type) || e.quiet) r.bad.push(e.type); } }
        g.events.length = 0; r.max = Math.max(r.max, a.pic.base); if (a.mode === 'evade') r.evade = true; if (a.torps < A.torps) r.attack = true; }
      r.quiet = st.enemy.level === 0 && st.stats.firstAlert < 0 && st.stats.maxLevel === 0 && st.stats.trackedT === 0; return r; };
    const near = (d, deep) => (st, p, a) => { a.x = p.x + d; a.z = p.z; a.depth = a.wantD = deep ? st.layer + 30 : V.periscope; a.mode = 'listen'; a.modeT = 30; };
    // the boat lies stopped (not silent) 1.8 km off: the Archer hears it, closes until its picture is firm and fires
    const hear = run(21, near(1800, false), () => ({ throttle: 0, depthCmd: 30 }), 600);
    const mast = run(22, near(2500, false), (st, p, a) => { if (a.pic.base < 2) { a.mode = 'listen'; a.modeT = 30; a.wantD = V.periscope; } return { throttle: 0, depthCmd: V.periscope, mast: true, silent: true }; }, 120);
    const torp = run(23, (st, p, a) => { near(1600, true)(st, p, a); p.h = 0; A.sonar0 = A.sonar; A.sonar = 0; }, (st, p) => ({ throttle: 0, depthCmd: p.depth, fire: st.t > 5 && st.t < 6, band: 1 }), 90); A.sonar = A.sonar0; delete A.sonar0;
    const all = [hear, mast, torp], fine = all.every(r => r.quiet && !r.told && !r.bad.length);
    parts.push([fine && hear.max >= 2 && hear.attack && mast.max >= 2 && torp.evade, 'hidden awareness: the Archer heard the boat (picture level ' + hear.max + ') and attacked it (' + (hear.attack ? 'fired' : 'did not fire') + '), saw its mast (level ' + mast.max + ') and heard a torpedo coming (' + (torp.evade ? 'evaded' : 'did not evade') + '); through all of it the surface picture, the statistics and the detection messages stayed quiet ('
      + all.map(r => (r.quiet ? 'quiet' : 'MOVED') + ', ' + r.told + ' told').join('; ') + '), and the only events that dropped time compression were the boat\'s own senses (' + all.map(r => JSON.stringify(r.threats)).join(' ') + (all.some(r => r.bad.length) ? '; NOT ALLOWED: ' + all.map(r => r.bad.join(',')).join(' ') : '') + ')']); }
  // 7b. an Archer torpedo the boat cannot hear is reported quietly: the Archer fires at the boat, the boat is moved 9 km away at once, and every event of that
  // torpedo (its lock, a noisemaker taking it, its end) carries quiet, because the boat never comes within hearing of it
  // (once on its own, when it takes sea life, and once with a neutral ship held 400 m ahead of it until it locks on, so that it locks on to a ship)
  { const unheard = ship => { const { g, st, p, a } = world(21); a.x = p.x + 1800; a.z = p.z; a.depth = a.wantD = V.periscope; a.mode = 'listen'; a.modeT = 30;
    let tid = 0, far = true; const evs = [];
    for (let i = 0; i < 30 * 900 && !st.over; i++) { g.step(STEP, { throttle: 0, depthCmd: 30 });
      const t = st.torps.find(q => q.owner === a.id);
      if (t && !tid) { tid = t.id; p.x = t.x - 9000; p.z = t.z; }
      const n = ship && t && !evs.some(e => e.type === 'homing') && st.ships.find(q => q.neutral && !q.out); if (n) { n.x = t.x + Math.cos(t.h) * 400; n.z = t.z - Math.sin(t.h) * 400; }
      if (tid) { const u = st.torps.find(q => q.id === tid); if (u && Math.hypot(u.x - p.x, u.z - p.z) <= V.sonar.torp) far = false; }
      for (const e of g.events) if (tid && e.id === tid && ['homing', 'fooled', 'torpEnd'].includes(e.type)) evs.push(e);
      g.events.length = 0; if (tid && !st.torps.some(q => q.id === tid)) break; }
    return { ok: tid && far && evs.some(e => e.type === (ship ? 'homing' : 'torpEnd')) && !evs.some(e => !e.quiet), text: '(fired ' + (tid ? 'yes' : 'no') + ', always beyond ' + V.sonar.torp + ' m: ' + far + ') ' + evs.map(e => e.type + (e.on ? ' on ' + e.on : '') + (e.quiet ? ' quiet' : ' LOUD')).join(', '), on: evs.filter(e => e.on).map(e => e.on) }; };
    const alone = unheard(false), shipAhead = unheard(true);
    parts.push([alone.ok && shipAhead.ok && shipAhead.on.includes('neutral'), 'an Archer torpedo the boat never hears is reported quietly: on its own ' + alone.text + '; with a neutral ship ahead of it ' + shipAhead.text]); }
  // 7c. a heavy torpedo's seeker hears only within its hearing depth and its cone, for the Archer as for a noisemaker, and lets go of what it was told to reject
  { const T = V.torp, H = V.band.hears, SUBT = -1;
    // the boat's torpedo, launched Deep at the Archer held still 1,600 m ahead (its own sonar off), returned as soon as it is in the water
    const launch = seed => { const { g, st, p, a } = world(seed); a.x = p.x + Math.cos(p.h) * 1600; a.z = p.z - Math.sin(p.h) * 1600; a.depth = a.wantD = st.layer + V.band.below; a.mode = 'listen'; a.modeT = 1e9; A.sonar0 = A.sonar; A.sonar = 0;
      let t = null; for (let i = 0; i < 30 * 10 && !t; i++) { g.step(STEP, { throttle: 0, depthCmd: p.depth, fire: p.readyT > 0, band: 1 }); g.events.length = 0; t = st.torps.find(q => q.side === 0); }
      A.sonar = A.sonar0; delete A.sonar0; return { g, st, p, a, t }; };
    const hold = a => { a.speed = 0; a.mode = 'listen'; a.modeT = 1e9; a.wantD = a.depth; };
    // (a) the Deep window is measured from the chosen search depth: search depth 90 m, the torpedo at 130 m, the Archer 300 m ahead at 169 m is not heard; at 120 m it is
    const window = archerD => { const { g, st, a, t } = launch(7); t.phase = 'search'; t.sd = 90; t.depth = 130; t.run = t.enable = 2000; t.h = bearing(t.x, t.z, a.x, a.z);
      a.x = t.x + Math.cos(t.h) * 300; a.z = t.z - Math.sin(t.h) * 300; a.depth = archerD; let lock = false;
      for (let i = 0; i < 10; i++) { hold(a); a.depth = archerD; g.step(STEP, { throttle: 0 }); g.events.length = 0; if (t.target === SUBT) lock = true; } return lock; };
    const outside = window(169), inside = window(120);
    parts.push([!outside && inside, 'Deep: search depth 90 m, the torpedo at 130 m: the Archer at 169 m (79 m from the search depth) is ' + (outside ? 'TAKEN' : 'not heard') + '; at 120 m it is ' + (inside ? 'taken' : 'NOT TAKEN')]);
    // (b) the seeker view shows the Archer only within that hearing depth: a Shallow torpedo searching near the surface does not show it 130 m down
    const view = archerD => { const { g, st, p, a, t } = launch(8); t.band = 0; t.phase = 'search'; t.depth = T.depth; t.run = t.enable = 2000; t.h = bearing(t.x, t.z, a.x, a.z);
      a.x = t.x + Math.cos(t.h) * 300; a.z = t.z - Math.sin(t.h) * 300; hold(a); a.depth = archerD; p.wireId = t.id; g.step(STEP, { throttle: 0 }); g.events.length = 0;
      const d = Math.hypot(a.x - t.x, a.z - t.z); return !!st.seeker && st.seeker.echoes.some(e => Math.abs(e.d - d) < 30); };
    const deepShown = view(130), shallowShown = view(T.depth);
    parts.push([!deepShown && shallowShown, 'the seeker view: a Shallow torpedo shows the Archer 130 m down: ' + (deepShown ? 'SHOWN' : 'no') + '; at its own running depth: ' + (shallowShown ? 'shown' : 'NOT SHOWN')]);
    // (c) Reject: a torpedo homing on the Archer that is told to reject it lets it go and does not take it again
    { const { g, st, p, a, t } = launch(7); let locked = false;
      for (let i = 0; i < 30 * 120 && !locked && st.torps.includes(t); i++) { hold(a); g.step(STEP, { throttle: 0, depthCmd: p.depth }); g.events.length = 0; locked = t.target === SUBT; }
      hold(a); g.step(STEP, { throttle: 0, depthCmd: p.depth, cmd: 'reject' }); const ev = g.events.map(e => e.type); g.events.length = 0; let again = t.target === SUBT;
      for (let i = 0; i < 30 * 5 && st.torps.includes(t); i++) { hold(a); g.step(STEP, { throttle: 0, depthCmd: p.depth }); g.events.length = 0; if (t.target === SUBT) again = true; }
      parts.push([locked && ev.includes('reject') && !again, 'Reject: a torpedo locked on the Archer (' + (locked ? 'locked' : 'NEVER LOCKED') + ') is told to reject it (' + ev.join(',') + ') and ' + (again ? 'TAKES IT AGAIN' : 'leaves it alone for the next 5 s')]); }
    // (d) a noisemaker works only where the seeker hears: an Archer torpedo at 90 m with a noisemaker of the boat's 60 m behind it at 10 m is not fooled;
    // one 60 m ahead of it at its own depth is (fooling set certain for this check)
    const bait = ahead => { const { g, st, p, a } = world(21); a.x = p.x + 1800; a.z = p.z; a.depth = a.wantD = V.periscope; a.mode = 'listen'; a.modeT = 30; let t = null;
      for (let i = 0; i < 30 * 900 && !t && !st.over; i++) { g.step(STEP, { throttle: 0, depthCmd: 30 }); g.events.length = 0; t = st.torps.find(q => q.owner === a.id); }
      if (!t) return null; p.x = t.x - 9000; p.z = t.z; const f0 = T.fool, f1 = T.foolWire; T.fool = T.foolWire = 1;
      t.phase = 'search'; t.sd = t.depth = 90; t.run = t.enable = 2000; t.target = 0; t.pod = 0;
      const k = ahead ? 1 : -1, dc = { id: st.nextId++, side: 0, x: t.x + k * Math.cos(t.h) * 60, z: t.z - k * Math.sin(t.h) * 60, depth: ahead ? 90 : 10, life: 30 }; st.decoys.push(dc);
      let fooled = false; for (let i = 0; i < 5; i++) { g.step(STEP, { throttle: 0 }); if (g.events.some(e => e.type === 'fooled')) fooled = true; g.events.length = 0; }
      T.fool = f0; T.foolWire = f1; return fooled; };
    const behind = bait(false), front = bait(true);
    parts.push([behind === false && front === true, 'a noisemaker of the boat\'s against an Archer torpedo at 90 m: 60 m behind it at 10 m it is ' + (behind ? 'TAKEN' : behind === null ? 'NOT TRIED (no torpedo)' : 'not heard') + '; 60 m ahead at 90 m it is ' + (front ? 'taken' : 'NOT TAKEN')]);
    // (e) Free Patrol: an Archer 1.5 km off that hears the boat going at Standard, and is then removed from the sea still adds "Heard by the Archer" to the debrief
    { const s0 = MISSIONS.patrol.setup; let api = null;
      MISSIONS.patrol.setup = G => { s0(G); api = G; const p = G.st.player; G.addShip({ kind: 'submarine', x: p.x + 1500, z: p.z, h: PI, target: true, wave: 3, depth: V.periscope }); };
      const g = createSim({ mission: 'patrol', seed: 21 }), st = g.state; MISSIONS.patrol.setup = s0; const a = sub(st); a.mode = 'listen'; a.modeT = 30;
      for (let i = 0; i < 30 * 600 && a.pic.base < 2 && !st.over; i++) { g.step(STEP, { throttle: 3, depthCmd: 30 }); g.events.length = 0; }
      const heard = a.pic.base >= 2; api.removeShip(a); api.end('lose', 'test'); const line = st.grade ? st.grade.stealth : '';
      parts.push([heard && !sub(st) && /Heard by the Archer/.test(line), 'Free Patrol: the Archer heard the boat (' + heard + ') and was removed (' + !sub(st) + '); the debrief still says: ' + line]); } }
  // 8. balance (design 7.7): each row over 200 seeds, within 10 points of its target
  { const pct = n => Math.round(100 * n / 200), row = (name, got, lo, hi) => parts.push([got >= lo && got <= hi, name + ': ' + got + '% (target ' + lo + ' to ' + hi + '%)']);
    // detected first: both boats 5 km apart on the same side of the layer, heading roughly for each other
    const first = (kn, akn) => { let pf = 0, af = 0; for (let seed = 1; seed <= 200; seed++) { const { g, st, p, a } = world(seed), v = kn * 0.5144, va = akn * 0.5144, dep = Math.max(20, st.layer - 25);
        const b = (seed * 2.399) % TAU; a.x = Math.cos(b) * 5000; a.z = -Math.sin(b) * 5000; a.depth = a.wantD = p.depth = dep;
        const r = [0.618, 0.414, 0.732, 0.236].map(k => (seed * k) % 1), mx = a.x / 2 + (r[0] - 0.5) * 3000, mz = a.z / 2 + (r[1] - 0.5) * 3000, nx = a.x / 2 + (r[2] - 0.5) * 3000, nz = a.z / 2 + (r[3] - 0.5) * 3000;
        a.wp = [{ x: mx, z: mz }, { x: 2 * mx - a.x, z: 2 * mz - a.z }]; a.wi = 0; a.mode = 'creep'; a.h = Math.atan2(-(mz - a.z), mx - a.x); p.h = Math.atan2(-nz, nx); let who = null;
        for (let i = 0; i < 30 * 1500 && !who; i++) { p.speed = v; a.speed = va; a.modeT = 1e9; if (a.pic.base < 2) a.mode = 'creep'; g.step(STEP, { throttle: 1, depthCmd: dep }); g.events.length = 0; if (a.pic.base >= 2) who = 'a'; else if (st.tracks.some(k => k.id === a.id)) who = 'p'; }
        if (who === 'p') pf++; if (who === 'a') af++; } return { pf, af }; };
    row('the boat hears the Archer first, both at 4 kn', pct(first(4, 4).pf), 55, 75);
    row('the Archer hears a careless boat first, the boat at 12 kn and the Archer creeping at 4 kn', pct(first(12, 4).af), 80, 100);
    let att = 0, won = 0; for (let seed = 1; seed <= 200; seed++) { const { g, st, a } = world(seed); while (!st.over) { g.step(STEP, { throttle: 0, depthCmd: 9 }); g.events.length = 0; } if (a.torps < A.torps) att++; if (st.result === 'win') won++; }
    parts.push([won === 0 && pct(att) >= 50, 'an idle boat never wins (' + won + ' wins) and the Archer attacks it in ' + pct(att) + '% (at least 50%)']);
    // one Deep torpedo on a Good solution inside 3 km at an Archer creeping on a straight course, unaware; and the same with the Archer alerted at the launch
    const shot = alert => { let hits = 0; for (let seed = 1; seed <= 200; seed++) { const { g, st, p, a } = world(seed), son = A.sonar; A.sonar = 0;
        const b = (seed * 2.399) % TAU; a.x = Math.cos(b) * 2200; a.z = -Math.sin(b) * 2200; a.h = b + PI / 2 + ((seed * 0.618) % 1 - 0.5); a.wp = [{ x: a.x + Math.cos(a.h) * 20000, z: a.z - Math.sin(a.h) * 20000 }]; a.wi = 0;
        a.mode = 'creep'; a.modeT = 1e9; a.depth = a.wantD = seed % 2 ? st.layer + 30 : Math.max(25, st.layer - 20); p.depth = a.depth; p.h = b;
        const mem = { legT: 0, zig: 1, pulse: false }; let fired = null, out = '';
        for (let i = 0; i < 30 * 900 && !st.over && !out; i++) {
          a.modeT = 1e9; if (a.mode !== 'evade' && a.mode !== 'listen') a.mode = 'creep';
          const inp = blank(); presets(inp); inp.band = 1; inp.depthCmd = a.depth > st.layer ? st.layer + 30 : Math.max(25, st.layer - 20);
          const c = st.contacts.find(q => q.id === a.id); if (c) inp.target = c.id;
          if (!fired) { if (c) { if (st.t - mem.legT > 40) { mem.legT = st.t; mem.zig = -mem.zig; } steer(inp, p, c.brg + mem.zig * 0.8); } inp.throttle = 1; inp.silent = true;
            const { k, q } = solutionOf(st, c); if (c && c.cls === 'submarine' && q && q.fit && q.r !== null && q.g >= 2 && q.r < 3000 && st.t - k.turnT > 20) { mem.pulse = !mem.pulse; inp.fire = mem.pulse; inp.silent = false; } }
          else { nurse(st, inp, c); if (c) steer(inp, p, c.brg, 0.7); inp.throttle = 1; }
          g.step(STEP, inp);
          for (const e of g.events) { if (e.type === 'fire' && e.id !== undefined) { fired = e; A.sonar = son; if (alert) a.threat = e.id; } if (e.type === 'hit' && e.ship === a.id) out = 'hit'; if (e.type === 'torpEnd' && fired && e.id === fired.id) out = 'miss'; }
          g.events.length = 0; }
        A.sonar = son; if (out === 'hit') hits++; } return pct(hits); };
    row('one Deep torpedo on a Good solution hits an unaware Archer', shot(false), 50, 70);
    row('the same, with the Archer alerted at the launch and evading with a noisemaker', shot(true), 25, 45);
  }
  check('duel', parts);
}
// Unchanged. A change that only rearranges the rules must leave every game exactly as it was (the Duel plan, PR 1: tasks/todo.md).
// Two forms while main has no towed sonar (the towed sonar plan, PR 1), each run by its own name too: 'unchanged-unfitted' (the sonar not fitted: every mission,
// the missile games and the friendly-frigate game must match, so nothing outside the new rules moved) and 'unchanged-fitted' (the sonar fitted: only the games
// with no enemy frigate). Once main has the sonar, the one comparison is every game, sonar fitted. The game file as it stands on
// the main branch is taken from git and its sim is run beside the one under test: the same mission, the same seed and the same player in each, step for step.
// Every event is compared as it is emitted (events are not part of the saved state), and with it whether it would drop time compression. The whole state is
// compared after every step, so a difference that lasts one step and is then put right is still found. At the end the result, the reason, the tick, the score,
// the statistics and the whole state must be the same: the state is compared as text, which is what the replay check's fingerprint is taken from.
// The games: in every mission the scripted player on six seeds, an idle player, twelve random players and the three replay games with the second hand on
// the panel; then the 13 missile games. A game file that cannot be read from git fails the check: it is never skipped.
// Free Patrol may part from the old game at its first Archer wave (the Duel plan, PR 2: that wave is drawn from a fourth random stream the old game does not
// have); a Free Patrol game is compared up to that wave and stops there, and only there: a Free Patrol game must have run at least 300 s to stop that way.
if (want('unchanged') || want('unchanged-unfitted') || want('unchanged-fitted')) {
  const BASE = 'main:game/strait-shadow.html', kinds = { scripted: [1].concat(SEEDS), idle: [1], random: [1001, 1002, 1003, 1004, 1005, 1006, 1007, 1008, 1009, 1010, 1011, 1012], replay: [3, 17, 29] };
  let OLD = null, why = '', sameText = false;
  // local main can be stale, and the comparison is only as good as it: say so (read-only, nothing is fetched)
  try {
    const behind = +execFileSync('git', ['rev-list', '--count', 'main..origin/main'], { cwd: here, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    if (behind) console.log('WARNING: local main is ' + behind + ' commit(s) behind origin/main, so the unchanged check compares with an old game. Update main and run it again.');
  } catch (e) { /* no origin/main here: nothing to compare main with */ }
  try {
    const om = execFileSync('git', ['show', BASE], { cwd: here, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] }).match(/<script id="sim">([\s\S]*?)<\/script>/);
    if (om) { OLD = new Function(om[1] + '\nreturn StraitSim;')(); sameText = om[1] === simText; } else why = 'it has no <script id="sim"> block';
  } catch (e) { why = String((e && e.message) || e).split('\n').filter(Boolean).slice(0, 2).join(' '); }
  // Two states looked at side by side, value for value and key for key in the same order. It is quicker than writing both out as text, and it never calls two
  // states alike whose texts differ, so a pair it calls different is then compared as text, which has the last word.
  const alike = (x, y) => {
    if (x === y) return true;
    if (typeof x !== 'object' || typeof y !== 'object' || !x || !y) return typeof x === 'number' && typeof y === 'number' && !isFinite(x) && String(x) === String(y);
    if (Array.isArray(x) !== Array.isArray(y)) return false;
    if (Array.isArray(x)) { if (x.length !== y.length) return false; for (let i = 0; i < x.length; i++) if (!alike(x[i], y[i])) return false; return true; }
    const kx = Object.keys(x), ky = Object.keys(y); if (kx.length !== ky.length) return false;
    for (let i = 0; i < kx.length; i++) { const k = kx[i]; if (k !== ky[i] || !alike(x[k], y[k])) return false; }
    return true;
  };
  const towMain = !!(OLD && OLD.V.tow);      // main already has a towed sonar
  // what the games with no enemy frigate can produce (the form with the sonar fitted, while main has none)
  const FEW = ['sighted', 'homing side 0', 'homing side 1', 'fooled', 'lostLock', 'wireCut', 'hit', 'playerHit', 'heloLaunch'];
  // one comparison. tow: whether the sim under test has its sonar fitted; frigates: whether the games against enemy frigates (and the missile games) are in it
  const compare = (name, form, tow, frigates) => {
  const diffs = [], mixed = [], held = {}, fit0 = SIM.V.tow.fit; SIM.V.tow.fit = tow;
  let games = 0, steps = 0, evs = 0, threats = 0;
  // one game played in both: a is the sim from git and b the one under test, pa and pb their players. It stops at the first difference and says where.
  const pair = (label, a, b, pa, pb, cap) => {
    const A = a.state, B = b.state; let seen = false; games++;
    for (let i = 0; i < cap && !A.over && !B.over && B.t < B.timeLimit + 1; i++) {
      a.step(STEP, pa(A)); b.step(STEP, pb(B)); steps++;
      for (let k = 0; k < Math.max(a.events.length, b.events.length); k++) {
        const ea = a.events[k], eb = b.events[k], ta = JSON.stringify(ea), tb = JSON.stringify(eb), threat = !!eb && isThreat(eb, B);
        if (ta !== tb || (!!ea && OLD.isThreat(ea, A)) !== threat) { diffs.push(label + ' at tick ' + B.tick + ': event ' + ta + ' became ' + tb + (ta === tb ? ' (it drops time compression in one and not the other)' : '')); return; }
        const key = eb.type + (eb.type === 'homing' ? ' side ' + eb.side : ''); held[key] = (held[key] || 0) + 1; evs++; if (threat) threats++;
      }
      a.events.length = 0; b.events.length = 0;
      if (!alike(A, B) && stateText(A) !== stateText(B)) { diffs.push(label + ' at tick ' + B.tick + ': the state ' + hash(A) + ' became ' + hash(B)); return; }
      // the case the sides could get wrong: an Archer afloat and a light torpedo of the frigates' side in the water at the same time (that torpedo must never take the Archer)
      if (!seen && B.ships.some(s => s.kind === 'submarine' && !s.out) && B.torps.some(t => t.side !== 0 && !t.owner)) { seen = true; mixed.push(label + ' at ' + Math.round(B.t) + ' s'); }
    }
    const bad = [], was = (name, x, y) => { if (x !== y) bad.push(name + ' ' + x + ' became ' + y); };
    was('over', A.over, B.over); was('result', A.result, B.result); was('reason', A.reason, B.reason); was('end tick', A.tick, B.tick); was('score', A.score, B.score);
    was('statistics', JSON.stringify(A.stats), JSON.stringify(B.stats)); if (stateText(A) !== stateText(B)) bad.push('final state ' + hash(A) + ' became ' + hash(B));
    if (bad.length) diffs.push(label + ': ' + bad.join(', '));
  };
  // The case of an Archer afloat with a light torpedo of the frigates' side running is also made by hand below.
  const all = OLD ? Object.keys(MISSIONS).filter(id => OLD.MISSIONS[id]) : [], ids = frigates ? all : all.filter(id => ['shakedown', 'duel', 'convoy'].includes(id));
  for (const id of ids) for (const kind of Object.keys(kinds)) for (const seed of kinds[kind]) {
    const a = OLD.createSim({ mission: id, seed }), b = createSim({ mission: id, seed });
    const mk = () => { const pl = (kind === 'idle' ? idle : kind === 'random' ? randomPlayer : PLAYERS[id])(seed), fd = kind === 'replay' ? fiddle(seed) : null; return fd ? st => Object.assign({}, pl(st), fd(st)) : pl; };
    pair(id + ' ' + kind + ' seed ' + seed, a, b, mk(), mk(), kind === 'replay' ? 9000 : Infinity);
  }
  if (OLD && frigates) for (const g of M_GAMES) {
    const a = mSetup(g[0], g[1], OLD), b = mSetup(g[0], g[1]);
    pair('missile game ' + g[0], a.sim, b.sim, mHand(g[0], a.tgt.id, g[1]), mHand(g[0], b.tgt.id, g[1]), 4500);
  }
  // A friendly frigate with a picture of the Archer and its helicopter put 600 m from the Archer in Silent Hunt, the boat 30 km off (the sides check's twin world, built in
  // both games): the frigate and the helicopter hunt the Archer, so a light torpedo of their side is in the water while the Archer is afloat.
  if (OLD) {
    const mount = (sim0, M) => { const s0 = M.duel.setup; M.duel.setup = G => { s0(G); const a = G.st.ships.find(q => q.kind === 'submarine');
      const f = G.addShip({ x: a.x + Math.cos(a.h) * 600, z: a.z - Math.sin(a.h) * 600, h: a.h, guard: true, wp: [{ x: a.x + 3000, z: a.z }, { x: a.x - 3000, z: a.z }] });
      f.convoy = true; f.pic = { base: 0, level: 0, x: 0, z: 0, err: 0, age: 0, fixAge: 0, cues: 0 }; G.addHelo(f, true); };
      const g = sim0.createSim({ mission: 'duel', seed: 7 }); M.duel.setup = s0; const a = g.state.ships.find(q => q.kind === 'submarine'); g.state.player.x = a.x + 30000; g.state.player.z = a.z;
      a.depth = a.wantD = 20; sim0.V.archer.sonar = 0; sim0.V.archer.ears = 0; return g; };
    const sA = OLD.V.archer.sonar, eA = OLD.V.archer.ears, sB = SIM.V.archer.sonar, eB = SIM.V.archer.ears;
    const a = mount(OLD, OLD.MISSIONS), b = mount(SIM, MISSIONS), still = A => { const q = A.ships.find(x => x.kind === 'submarine'); q.speed = 0; q.mode = 'listen'; q.modeT = 1e9; q.wantD = q.depth; return { throttle: 0, depthCmd: 60 }; };
    pair('Silent Hunt with a friendly frigate beside the Archer', a, b, still, still, 30 * 120);
    OLD.V.archer.sonar = sA; OLD.V.archer.ears = eA; SIM.V.archer.sonar = sB; SIM.V.archer.ears = eB;
  }
  // the games must have gone through the rules the change touches: what the other side knows and says, torpedoes of both kinds, missiles and the ships' defences.
  // With no enemy frigate to fight, only what Shakedown, Silent Hunt and Convoy can produce is asked for (FEW below).
  const need = frigates ? ['alert', 'mastSeen', 'shipEvade', 'sighted', 'datum', 'mSeen', 'homing side 0', 'homing side 1', 'fooled', 'lostLock', 'wireCut', 'shipDecoy', 'shipFire', 'drop', 'hit', 'playerHit', 'collide', 'heloLaunch', 'buoy', 'wave', 'score']
    : FEW, missing = need.filter(k => !held[k]);
  const per = Object.keys(kinds).map(k => kinds[k].length + ' ' + k).join(', '), mg = frigates ? M_GAMES.length : 0, n = ids.length * Object.keys(kinds).reduce((q, k) => q + kinds[k].length, 0) + mg + 1;
  SIM.V.tow.fit = fit0;
  check(name, [[true, 'form: ' + form], [!!OLD, OLD ? 'the game file was read from git (' + BASE + '; its sim is ' + (sameText ? 'the same text as the one under test' : 'not the same text as the one under test') + ')' : 'the game file could not be read from git (git show ' + BASE + '), so nothing was compared: ' + why]
  ].concat(!OLD ? [] : [[!diffs.length && games === n && ids.length === (frigates ? Object.keys(OLD.MISSIONS).length : 3), games + ' games (' + ids.length + ' missions, ' + ids.join(' ') + ': ' + per + ' each; ' + mg + ' missile games; 1 friendly-frigate game), ' + steps + ' steps and ' + evs + ' events (' + threats + ' of them drop time compression)'
      + (diffs.length ? ' DIFFER in ' + diffs.length + ': ' + diffs.slice(0, 6).join(' | ') : ': result, reason, end tick, score, statistics, every event and the state after every step are the same in both')],
    [mixed.length > 0, mixed.length + ' game(s) ran on with an Archer afloat and a light torpedo in the water at the same time' + (mixed.length ? ' (' + mixed.join(', ') + ')' : ': NONE, so the case the sides could get wrong was never compared')],
    [!missing.length, (frigates ? '' : 'only what Shakedown, Silent Hunt and Convoy produce is asked for (with no enemy frigate there is no alert, mastSeen, shipEvade, collide, datum, mSeen, shipDecoy, shipFire, drop, buoy, wave or score): ') + 'the events compared held ' + need.filter(k => held[k]).map(k => held[k] + ' ' + k).join(', ') + (missing.length ? '; MISSING: ' + missing.join(', ') : '')]]));
  };
  if (towMain) compare('unchanged', 'all eight missions, sonar fitted', true, true);
  else {
    if (want('unchanged') || want('unchanged-unfitted')) compare('unchanged-unfitted', 'all eight missions, sonar not fitted', false, true);
    if (want('unchanged') || want('unchanged-fitted')) compare('unchanged-fitted', 'Shakedown, Silent Hunt and Convoy, sonar fitted', true, false);
  }
}
// Sides. The rules that ask whose a picture or a weapon is (the Duel plan, PR 1) have no user in any mission yet: every picture is the shown one and every heavy
// torpedo is the boat's. So the other branches are driven here by hand, each beside a twin that takes the branch the game takes today, to show that the twin
// does what the first must not. A picture that is not the shown one is written through the picture rules the sim hands out (sim.pictures); a heavy torpedo
// that a frigate owns is a record put into the state with that frigate's id as its owner.
if (want('sides')) {
  const V = SIM.V, parts = [], QUIET = ['alert', 'mastSeen', 'shipEvade'], count = (ev, type) => ev.filter(e => e.type === type).length;
  // a torpedo record as the sim makes one, already running and armed at its search depth, heading up the map
  // what an event says of whose weapon it was: 'foe' when it carries foe:1, 'own' when it has no such key at all, 'odd' for anything else or no event
  const whose = e => !e ? 'odd' : e.foe === 1 ? 'foe' : 'foe' in e ? 'odd' : 'own';
  const torp = (st, o) => { const t = Object.assign({ id: 880001 + st.torps.length, side: 1, phase: 'search', x: 0, z: 0, depth: V.torp.depth, alt: 0, h: PI / 2, speed: V.torp.speed, vy: 0, run: 1000, st: 0, life: 90, target: 0, pod: 0, spin: 1, wire: false, lock: 0, bait: 0, seen: [], tx: 0, tz: 0,
    launch: 1, enable: V.torp.enable, max: 1e9, deep: false, climbAt: 0, pat: 0, aimed: false, gyro: 0, aimRun: 1e9, base: 0, sw: 1, circ: 0, circled: false, patOn: false, again: 0, rej: [], from: 0, pref: false, goto: false, transT: 0 }, o); st.torps.push(t); return t; };
  // Pictures. The start of First Blood, with the frigate 900 m off and pointing at the boat, the mast up, and one of the boat's torpedoes and one of its noisemakers
  // close to the ship. Every picture rule is run on it by hand and nothing is stepped: 300 seconds of the ship's own sensors, a fix, an active echo, a noisemaker's
  // pull, a dipping sonar's ping, then three seconds of going stale. Once on a picture of its own that is not the shown one, once in a twin world on the shown one.
  const pictures = shown => { const sim = createSim({ mission: 'firstblood', seed: 7 }), st = sim.state, p = st.player, s = st.ships.find(q => q.kind === 'frigate'), P = sim.pictures;
    const tr = shown ? st.enemy : JSON.parse(JSON.stringify(st.enemy)), stats0 = JSON.stringify(st.stats), enemy0 = JSON.stringify(st.enemy);
    s.x = p.x + 900; s.z = p.z; s.h = bearing(s.x, s.z, p.x, p.z); p.mast = true; p.expo = 1; p.depth = V.periscope;
    torp(st, { side: 0, x: s.x + 200, z: s.z }); const dc = { id: 880100, side: 0, x: s.x + 100, z: s.z, depth: 20, life: 60 }; st.decoys.push(dc);
    for (let i = 0; i < 300; i++) { s.threat = 0; P.shipSense(s, tr, shown, 900, 1); }
    P.detect(tr, shown, 'fix', s.x, s.z); P.activeFix(tr, shown, s.x, s.z); P.lure(tr, shown, dc); P.dipPing({ id: 880200, x: p.x + 300, z: p.z, fix: false }, tr, shown);
    for (let i = 0; i < 90; i++) P.decay(tr, shown, STEP);
    return { tr: JSON.stringify(tr), ev: sim.events.slice(), stats: st.stats, statsSame: JSON.stringify(st.stats) === stats0, enemySame: JSON.stringify(st.enemy) === enemy0, level: tr.level }; };
  const hid = pictures(false), seen = pictures(true), said = ev => QUIET.map(k => count(ev, k) + ' ' + k).join(', ');
  parts.push([hid.level >= 3 && hid.tr === seen.tr, 'a picture that is not the shown one is written exactly as the shown one is in a twin world (it reaches level ' + hid.level + ', and every number in it is the same)']);
  parts.push([hid.statsSame && hid.enemySame && hid.stats.firstAlert < 0 && hid.stats.maxLevel === 0 && hid.stats.trackedT === 0, 'it leaves the statistics and the shown picture as they were (first alert ' + hid.stats.firstAlert + ', highest level ' + hid.stats.maxLevel + ', time tracked ' + hid.stats.trackedT + ')']);
  parts.push([QUIET.every(k => !count(hid.ev, k)) && JSON.stringify(hid.ev) === JSON.stringify(seen.ev.filter(e => !QUIET.includes(e.type))), 'it reports nothing (' + said(hid.ev) + '), and every other event is the same as in the twin (' + hid.ev.length + ')']);
  parts.push([QUIET.every(k => count(seen.ev, k) > 0) && !seen.statsSame && seen.stats.firstAlert >= 0 && seen.stats.maxLevel >= 3 && seen.stats.trackedT > 0,
    'the twin, on the shown picture, does report and count (' + said(seen.ev) + '; first alert ' + seen.stats.firstAlert + ', highest level ' + seen.stats.maxLevel + ', time tracked ' + seen.stats.trackedT.toFixed(1) + ' s)']);
  // A frigate's heavy torpedo and the boat, in Strait Shadow's waters. The torpedo starts 1,000 m astern of the boat and runs up its track at its search depth.
  // The frigate that owns it lies across the torpedo's track 300 m ahead, so the torpedo runs through its hull; the other frigate lies 400 m ahead and 40 m
  // clear of the track. Both are nearer than the boat and inside the seeker's cone.
  // The other side is kept unaware, so nothing else is fired.
  const hunt = depth => { const w = mWorld(11, { plain: true, level: 0, depth, mission: 'strait' }), st = w.st; w.tx = 40; w.tz = 700; w.v = 0; w.hold(); w.also('frigate', -40, 600, PI / 2);
    const t = torp(st, { owner: w.tgt.id, x: 0, z: 1000 }), o = { sub: false, own: false };
    w.run(95, {}, q => { if (t.target === -1) o.sub = true; else if (t.target) o.own = true; return q.torps.includes(t); });
    const mine = e => e.id === t.id; o.homing = w.ev.filter(e => e.type === 'homing' && mine(e)); o.hit = w.ev.filter(e => e.type === 'playerHit' && mine(e)); o.end = w.ev.filter(e => e.type === 'torpEnd' && mine(e)).length;
    o.struck = w.ev.filter(e => e.type === 'hit' && mine(e)).length; o.stats = st.stats; o.t = st.t; return o; };
  const shallow = hunt(V.periscope), under = hunt(14), deep = hunt(30);
  parts.push([shallow.homing.length >= 1 && shallow.homing[0].side === 1 && shallow.sub && !shallow.own && !shallow.struck && shallow.hit.length === 1 && shallow.stats.taken === 1 && shallow.stats.hits === 0 && shallow.stats.neutral === 0,
    "a frigate's heavy torpedo runs through the hull of the frigate that owns it unharmed, passes the other frigate, takes the boat at periscope depth for its target and strikes it (after " + shallow.t.toFixed(0) + ' s; hits taken ' + shallow.stats.taken + ')']);
  parts.push([under.homing.length >= 1 && under.sub && !under.hit.length && under.end === 1 && under.stats.taken === 0, 'with the boat at 14 m it hears the boat and follows it but passes over the hull and runs out (locked ' + under.homing.length + ' time(s), hits taken ' + under.stats.taken + ')']);
  parts.push([!deep.homing.length && !deep.sub && !deep.hit.length && deep.end === 1 && deep.stats.taken === 0, 'with the boat at 30 m, out of its seeker\'s hearing, it never locks on and runs out']);
  // A heavy torpedo and a neutral ship, on Hard: a merchant lies still across the torpedo's track 600 m ahead, with the boat 3,000 m away and deep. The frigate's
  // torpedo has its frigate across its track on the way; the twin is one of the boat's own, with the frigate far off.
  const strike = own => { const w = mWorld(11, { plain: true, level: 0, difficulty: 'hard' }), st = w.st; if (!own) { w.tx = 3040; w.tz = 800; w.v = 0; } w.hold();
    const m = w.also('merchant', 3000, 400, 0), hp = m.hp, score = st.score, t = torp(st, own ? { side: 0, x: 3000, z: 1000 } : { owner: w.tgt.id, x: 3000, z: 1000 });
    w.run(60, {}, q => q.torps.includes(t) && !q.over);
    const hit = w.ev.find(e => e.type === 'hit' && e.id === t.id);
    return { hit: !!hit && hit.ship === m.id && hit.neutral === true, whose: whose(hit), lost: hp - m.hp, neutral: st.stats.neutral, hits: st.stats.hits, over: st.over, result: st.result, score: st.score - score }; };
  const theirs = strike(false), ours = strike(true);
  parts.push([theirs.hit && theirs.lost === 2 && theirs.neutral === 0 && theirs.hits === 0 && !theirs.over && theirs.score === 0,
    "a frigate's heavy torpedo that strikes a merchant damages it (" + theirs.lost + ' points) and is not counted against the captain: neutral ships hit ' + theirs.neutral + ', and on Hard the mission goes on']);
  parts.push([ours.hit && ours.lost === 2 && ours.neutral === 1 && ours.over && ours.result === 'lose', 'the twin, one of the boat\'s own, is counted (neutral ships hit ' + ours.neutral + ') and on Hard ends the mission']);
  // A heavy torpedo and a frigate with two damage points left and no noisemakers, lying across the torpedo's track 600 m ahead in Strait Shadow's waters.
  // A torpedo goes off against any hull it runs into but its owner's, so the other frigate's torpedo sinks it too; only the boat's own is counted as a hit
  // and a ship put out of action.
  const sink = own => { const w = mWorld(11, { plain: true, level: 0, mission: 'strait' }), st = w.st; if (!own) { w.tx = 3040; w.tz = 800; w.v = 0; } w.hold();
    const f = w.also('frigate', 3000, 400, 0), t = torp(st, own ? { side: 0, x: 3000, z: 1000 } : { owner: w.tgt.id, x: 3000, z: 1000 }); f.hp = 2; f.cm = 0;
    w.run(60, {}, q => q.torps.includes(t) && !q.over);
    return { hit: w.ev.some(e => e.type === 'hit' && e.id === t.id && e.ship === f.id), whose: whose(w.ev.find(e => e.type === 'hit' && e.id === t.id)), sunk: f.out && w.ev.some(e => e.type === 'shipOut' && e.ship === f.id), hits: st.stats.hits, out: st.stats.out, scored: f.scored }; };
  const theirF = sink(false), ourF = sink(true);
  parts.push([theirF.hit && theirF.sunk && theirF.hits === 0 && theirF.out === 0 && theirF.scored === true && ourF.hit && ourF.sunk && ourF.hits === 1 && ourF.out === 1 && ourF.scored === false,
    "a frigate's heavy torpedo that runs into the other frigate sinks it without a hit or a ship out of action going to the captain (hits " + theirF.hits + ', out ' + theirF.out + '), and marks it as nothing for a Free Patrol to pay for; the twin, one of the boat\'s own, is counted (hits ' + ourF.hits + ', out ' + ourF.out + ') and left to be scored']);
  // A heavy torpedo and sea life, on Hard: a pod of whales or dolphins 300 m ahead of the torpedo at its depth, with no ship in front of it.
  const pod = own => { const w = mWorld(11, { plain: true, level: 0, difficulty: 'hard' }), st = w.st, b = st.bios.find(q => q.kind !== 'fish'); if (!b) return null; if (!own) { w.tx = 3040; w.tz = 900; w.v = 0; } w.hold();
    b.x = b.hx = b.tx = 3000; b.z = b.hz = b.tz = 700; b.depth = V.torp.depth; const t = torp(st, own ? { side: 0, x: 3000, z: 1000 } : { owner: w.tgt.id, x: 3000, z: 1000 });
    w.run(60, {}, q => q.torps.includes(t) && !q.over);
    return { hit: w.ev.some(e => e.type === 'bioHit' && e.id === t.id && e.pod === b.id), whose: whose(w.ev.find(e => e.type === 'bioHit' && e.id === t.id)), fled: whose(w.ev.find(e => e.type === 'bioScatter' && e.pod === b.id)),
      bio: st.stats.bio, over: st.over, result: st.result }; };
  const theirP = pod(false), ourP = pod(true);
  parts.push([!!theirP && !!ourP && theirP.hit && theirP.bio === 0 && !theirP.over && ourP.hit && ourP.bio === 1 && ourP.over && ourP.result === 'lose',
    "a frigate's heavy torpedo that goes off among sea life is not counted against the captain" + (theirP && ourP ? ' (sea life hit ' + theirP.bio + ', and on Hard the mission goes on); the twin, one of the boat\'s own, is counted (' + ourP.bio + ') and on Hard ends the mission' : ': NO POD in this world')]);
  // What the screen is told. Each of those events from the frigate's torpedo carries foe:1, which is what keeps the screen from calling the weapon the captain's;
  // the same events from the boat's own torpedo have no such key, as they never had.
  parts.push([theirs.whose === 'foe' && theirF.whose === 'foe' && !!theirP && theirP.whose === 'foe' && theirP.fled === 'foe' && ours.whose === 'own' && ourF.whose === 'own' && !!ourP && ourP.whose === 'own' && ourP.fled === 'own',
    "the events of a frigate's torpedo are marked as not the boat's (merchant hit: " + theirs.whose + ', frigate hit: ' + theirF.whose + ', sea life hit: ' + (theirP ? theirP.whose : 'none') + ', pod scattered: ' + (theirP ? theirP.fled : 'none') +
    "), and the twins' events carry no such mark (" + [ours.whose, ourF.whose, ourP ? ourP.whose : 'none', ourP ? ourP.fled : 'none'].join(', ') + ')']);
  // The owner gone: a heavy torpedo still on its wire whose ship is no longer there. The wire drops, and as it was never the boat's nothing is reported or counted.
  const orphan = (() => { const w = mWorld(11, { plain: true, level: 0 }), st = w.st, t = torp(st, { owner: 424242, wire: true, x: 3000, z: 1000 }); let threw = '';
    try { w.run(2, {}); } catch (e) { threw = String((e && e.message) || e); }
    return { threw, wire: t.wire, cuts: st.stats.wireCuts, said: count(w.ev, 'wireCut'), runs: st.torps.includes(t) }; })();
  parts.push([!orphan.threw && orphan.wire === false && orphan.cuts === 0 && !orphan.said && orphan.runs,
    'a heavy torpedo whose owning ship is gone drops its wire and runs on, with no wire cut reported or counted' + (orphan.threw ? ' (it threw: ' + orphan.threw + ')' : '')]);
  // The owner sunk: the same torpedo on its wire, 500 m from the frigate that owns it and well inside the wire's length. The frigate is out of action but still
  // among the ships. The wire drops on the first step, again with nothing reported or counted; in the twin, with the frigate afloat, the wire holds.
  const widow = sunk => { const w = mWorld(11, { plain: true, level: 0 }), st = w.st, f = w.tgt; w.tx = 3500; w.tz = 1000; w.v = 0; w.hold(); if (sunk) { f.out = true; f.outT = 0; }
    const t = torp(st, { owner: f.id, wire: true, x: 3000, z: 1000 }); w.step({});
    return { wire: t.wire, off: Math.hypot(t.x - f.x, t.z - f.z), cuts: st.stats.wireCuts, said: count(w.ev, 'wireCut'), runs: st.torps.includes(t), there: st.ships.includes(f) && f.out === sunk }; };
  const lost = widow(true), held = widow(false);
  parts.push([lost.wire === false && lost.there && lost.off < V.wire.len && lost.cuts === 0 && !lost.said && lost.runs && held.wire === true && held.there && held.runs,
    'a heavy torpedo whose owning ship is out of action but still there (' + lost.off.toFixed(0) + ' m off, the wire ' + V.wire.len + ' m long) drops its wire on the next step and runs on, with no wire cut reported or counted; with that ship afloat the wire holds']);
  // A twin world (the Convoy plan, PR 1): Silent Hunt with a frigate on guard and its helicopter put 600 m from the Archer, and the boat 30 km away. In one world
  // the frigate carries the convoy mark and a picture of its own, so it is a friend and hunts every submarine not on its side; in its twin it carries the same
  // picture and no mark, so it is the other side's and hunts only the boat, as every frigate does today. The Archer is held still, deaf and 20 m down, so nothing
  // hangs on what it does (much deeper, a torpedo that splashes right over it loses it as it dives, since Silent Hunt does not give it st.keen). inject: a light torpedo of the frigate's side is put 100 m from the Archer at its depth, pointing at it, and runs 20 s.
  const twin = (friend, inject) => { const A = V.archer, s0 = MISSIONS.duel.setup, son = A.sonar, ears = A.ears; let f = null;
    MISSIONS.duel.setup = G => { s0(G); const a = G.st.ships.find(q => q.kind === 'submarine');
      f = G.addShip({ x: a.x + Math.cos(a.h) * 600, z: a.z - Math.sin(a.h) * 600, h: a.h, guard: true, wp: [{ x: a.x + 3000, z: a.z }, { x: a.x - 3000, z: a.z }] });
      if (friend) f.convoy = true; f.pic = { base: 0, level: 0, x: 0, z: 0, err: 0, age: 0, fixAge: 0, cues: 0 }; G.addHelo(f, true); };
    const g = createSim({ mission: 'duel', seed: 7 }), st = g.state, p = st.player, a = st.ships.find(q => q.kind === 'submarine'), E = st.enemy; MISSIONS.duel.setup = s0;
    p.x = a.x + 30000; p.z = a.z; a.depth = a.wantD = 20; A.sonar = 0; A.ears = 0;
    const shown = () => JSON.stringify([E.base, E.level, E.cues, E.x, E.z, E.err, st.stats.firstAlert, st.stats.maxLevel, st.stats.trackedT]), e0 = shown();
    const r = { max: 0, held: 0, side: 0, dropped: 0, hit: false, alerts: 0, lock: false }, t = inject ? torp(st, { side: friend ? 2 : 1, phase: 'search', depth: a.depth, speed: V.light.speed, life: V.light.life, run: 0 }) : null;
    if (t) { t.h = a.h; t.x = a.x - Math.cos(a.h) * 100; t.z = a.z + Math.sin(a.h) * 100; }
    for (let i = 0; i < 30 * (inject ? 20 : 300) && !st.over && !r.hit; i++) { a.speed = 0; a.mode = 'listen'; a.modeT = 1e9; a.wantD = a.depth; g.step(STEP, { throttle: 0, depthCmd: 60 });
      for (const e of g.events) { if (e.type === 'alert') r.alerts++; if (e.type === 'drop' || e.type === 'shipFire') r.dropped++; if (e.type === 'hit' && e.ship === a.id) r.hit = true; }
      g.events.length = 0; r.max = Math.max(r.max, f.pic.base); if (f.pic.base >= 3 && Math.hypot(f.pic.x - a.x, f.pic.z - a.z) < 300) r.held += STEP;
      for (const q of st.torps) if (q.side !== 0 && !q.owner) { r.side = q.side; if (q.lock < 0) r.lock = true; } }
    A.sonar = son; A.ears = ears; r.same = shown() === e0; r.hp = a.hp + '/' + a.max; return r; };
  const fr = twin(true), op = twin(false), frT = twin(true, true), opT = twin(false, true);
  parts.push([fr.max >= 3 && fr.held >= 5 && fr.side === 2 && fr.dropped > 0 && fr.hit && frT.hit && fr.same && frT.same && !fr.alerts && !frT.alerts,
    'twin worlds, a frigate and its helicopter beside the Archer: as a friend it detects the Archer (its own picture reaches level ' + fr.max + ' and holds it within 300 m of the Archer for ' + fr.held.toFixed(0) + ' s), drops ' + fr.dropped + ' light torpedo(es) of side ' + fr.side + ' and '
    + (fr.hit ? 'hits it' : 'DOES NOT HIT IT') + '; a friend\'s light torpedo put 100 m from it ' + (frT.hit ? 'hits it' : 'DOES NOT HIT IT') + '; the boat\'s picture and the statistics stay as they were (' + (fr.same && frT.same ? 'unchanged' : 'CHANGED') + ', ' + (fr.alerts + frT.alerts) + ' alerts)']);
  parts.push([op.max === 0 && !op.dropped && !op.hit && !opT.hit && !opT.lock && opT.hp === '2/2' && op.same && opT.same && !op.alerts && !opT.alerts,
    'its twin, the same frigate on the other side, hunts only the boat: no picture of the Archer (level ' + op.max + '), nothing dropped (' + op.dropped + '), and a light torpedo of its side put 100 m from the Archer '
    + (opT.lock || opT.hit ? 'TAKES IT' : 'passes it by') + ' (its hull points ' + opT.hp + '); the boat\'s picture stays as it was (' + (op.same && opT.same ? 'unchanged' : 'CHANGED') + ')']);
  check('sides', parts);
}
// The friendly picture store and the drones (the Convoy plan, PR 2). A world is Duel with a friend MRCV put 6 km off the Archer's beam, its five drones, and the
// boat 40 km away so that nothing else is going on. Every store rule is run by hand on a picture put in by the test: a picture is [x, z, err, base].
if (want('friendly')) {
  const V = SIM.V, parts = [], mk = (x, z, err, base) => ({ base: base || 2, level: base || 2, x, z, err, age: 0, fixAge: 99, cues: 0 });
  const world = (o) => { o = o || {}; const s0 = MISSIONS.duel.setup; let m = null;
    MISSIONS.duel.setup = G => { s0(G); const a = G.st.ships.find(q => q.kind === 'submarine'); if (o.convoy !== false) G.friend();
      m = G.addShip({ kind: 'mrcv', convoy: o.convoy !== false, x: a.x - 6000, z: a.z, h: 0, wp: o.wp || [{ x: a.x + 20000, z: a.z }, { x: a.x + 30000, z: a.z + 8000 }, { x: a.x + 30000, z: a.z - 9000 }] }); G.addDrones(m); };
    const sim = createSim({ mission: 'duel', seed: o.seed || 7 }); MISSIONS.duel.setup = s0; sim.state.player.x = m.x + 40000; sim.state.player.z = m.z; return { sim, st: sim.state, m }; };
  const idle = (w, n, f, inp) => { for (let i = 0; i < n; i++) { if (f) f(i); w.sim.step(STEP, inp || { throttle: 0, depthCmd: 60 }); w.sim.events.length = 0; } };
  // store rules
  const R = () => { const w = world(), st = w.st, P = w.sim.pictures; st.friend.pics.length = 0; return { st, P, L: st.friend.pics }; };
  { const { st, P, L } = R(); L.push(mk(0, 0, 800), mk(1000, 0, 800)); P.detect(st.friend, false, 'fix', 600, 100, 600, 0);
    parts.push([L.length === 2 && L[1].base === 3 && L[0].base === 2 && Math.abs(L[1].x - 600) < 60, 'a fix inside two pictures updates the nearer of them (picture 2: level ' + L[1].base + ' at x ' + L[1].x.toFixed(0) + '; picture 1 untouched at level ' + L[0].base + '), and starts no new one']); }
  { const { st, P, L } = R(); L.push(mk(0, 0, 400)); P.detect(st.friend, false, 'area', 5000, 5100, 5000, 5000);
    parts.push([L.length === 2 && L[0].x === 0 && L[1].base === 2 && Math.hypot(L[1].x - 5000, L[1].z - 5000) < 400, 'an area detection outside every picture starts a new one (' + L.length + ' pictures, the first untouched)']); }
  { const { st, P, L } = R(); L.push(mk(0, 0, 100), mk(3000, 0, 100), mk(6000, 0, 100)); P.detect(st.friend, false, 'fix', 4000, 300, 4000, 300);
    parts.push([L.length === V.friend.max && L[1].base === 3 && Math.hypot(L[1].x - 4000, L[1].z - 300) < 60 && L[0].x === 0 && L[2].x === 6000, 'with the store full (' + V.friend.max + ') a detection outside them all updates the nearest (picture 2 moved to ' + L[1].x.toFixed(0) + ',' + L[1].z.toFixed(0) + ') and none is added (' + L.length + ')']); }
  { const { st, P, L } = R(); P.detect(st.friend, false, 'cue', 0, 0, 3000, 0);
    const first = L.length === 1 && L[0].base === 1; L[0].x = 9e3; L[0].z = 9e3; let grown = false;
    for (let i = 0; i < 30; i++) { P.detect(st.friend, false, 'cue', 0, 0, 3000 + i * 500, i * 300); if (L.length > 1) grown = true; }
    parts.push([first && !grown && L.length === 1, 'a bearing starts a picture only when there is none (' + (first ? 'it did' : 'IT DID NOT') + '), and 30 more bearings only refresh the one picture (' + L.length + ' in the store)']); }
  { const { st, P, L } = R(); L.push(mk(0, 0, 300), mk(3000, 0, 300)); const dc = { id: 880900, side: 0, x: 2500, z: 100, depth: 20, life: 60 }; P.lure(st.friend, false, dc);
    parts.push([L.length === 2 && L[0].x === 0 && Math.hypot(L[1].x - 2500, L[1].z - 100) <= 120, 'a noisemaker pulls the nearest friendly picture to itself (picture 2 now ' + Math.hypot(L[1].x - 2500, L[1].z - 100).toFixed(0) + ' m from it) and leaves the other where it was']); }
  { const { st, P, L } = R(); const dc = { id: 880901, side: 0, x: 2500, z: 100, depth: 20, life: 60 }; P.lure(st.friend, false, dc);
    parts.push([L.length === 1, 'a noisemaker with no friendly picture starts one (' + L.length + ')']); }
  { const w = world(), st = w.st; st.friend.pics.length = 0; st.friend.pics.push(mk(0, 0, 100, 1), mk(8000, 0, 100, 2)); let gone1 = -1, gone2 = -1;
    for (let i = 0; i < 30 * 400 && st.friend.pics.length; i++) { w.sim.step(STEP, { throttle: 0, depthCmd: 60 }); w.sim.events.length = 0; if (gone1 < 0 && st.friend.pics.length === 1) gone1 = i * STEP; }
    gone2 = st.friend.pics.length ? -1 : 1;
    parts.push([gone1 > 55 && gone1 < 65 && gone2 === 1 && !st.friend.pics.length, 'pictures that go stale are removed at level 0 (the level-1 one after ' + gone1.toFixed(0) + ' s, the other later; ' + st.friend.pics.length + ' left)']); }
  { const { st, P, L } = R(); P.detect(st.friend, false, 'fix', 0, 0, 100, 0); P.detect(st.friend, false, 'cue', 0, 0, 100, 0); P.lure(st.friend, false, { x: 50, z: 50 });
    const keys = Object.keys(L[0]).sort().join(','); parts.push([keys === 'age,base,cues,err,fixAge,level,x,z', 'a friendly picture says what it is of in no key (' + keys + ')']); }
  // drones
  // The route has real turns inside the 30 minutes (the MRCV covers about 9.9 km): east 2.2 km, a quarter turn to the south for 2.2 km, then a half turn back
  // to the north for 4.2 km. The gap is measured at every step, and the run asserts the turns happened (the way point index and the heading).
  const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
  const gapRun = (seed) => { const w0 = world({ seed }); const x0 = w0.m.x, z0 = w0.m.z; w0.m.wp = [{ x: x0 + 2200, z: z0 }, { x: x0 + 2200, z: z0 + 2200 }, { x: x0 + 2200, z: z0 - 2000 }]; w0.m.wi = 0;
    const w = w0, st = w.st, m = w.m, h0 = m.h; let min = 1e9, turn = 0, maxOff = 0, hp = m.h, wiMax = 0, atTurn = 0, steps = 0;
    const pairs = () => { const sd = st.drones.filter(d => d.kind === 'sdrone' && d.ship === m.id); for (let a = 0; a < sd.length; a++) for (let b = a + 1; b < sd.length; b++) min = Math.min(min, Math.hypot(sd[a].x - sd[b].x, sd[a].z - sd[b].z)); };
    idle(w, 30 * 1800, i => { if (i === 30 * 400) st.friend.threatened = true; if (i === 30 * 900) st.friend.threatened = false; if (i === 30 * 1300) st.friend.threatened = true;
      if (i > 0) { turn += Math.abs(wrap(m.h - hp)); maxOff = Math.max(maxOff, Math.abs(wrap(m.h - h0))); if (m.wi >= 1 && !atTurn) atTurn = i; } hp = m.h; wiMax = Math.max(wiMax, m.wi); pairs(); steps++; });
    return { min, turn, maxOff, wi: m.wi, wiMax, hEnd: wrap(m.h - h0), steps }; };
  const g1 = gapRun(7), g2 = gapRun(8), turned = g => g.wiMax === 2 && g.turn > 4.3 && g.maxOff > 1.4;
  parts.push([turned(g1) && turned(g2), 'the MRCV really turned in both 30-minute runs (way point ' + g1.wiMax + ' and ' + g2.wiMax + ' of 2 reached; the heading turned ' + (g1.turn * 57.3).toFixed(0) + ' and ' + (g2.turn * 57.3).toFixed(0) + ' degrees in all, up to ' + (g1.maxOff * 57.3).toFixed(0) + ' and ' + (g2.maxOff * 57.3).toFixed(0) + ' degrees off its first heading)']);
  parts.push([g1.steps === 54000 && g2.steps === 54000 && g1.min >= V.drone.gap && g2.min >= V.drone.gap, 'measured at all ' + g1.steps + ' steps of each of two 30-minute runs (the convoy turned threatened, calm, threatened), no two surface drones of one MRCV were closer than ' + Math.min(g1.min, g2.min).toFixed(0) + ' m (limit ' + V.drone.gap + ')']);
  // the correction itself: three surface drones of one MRCV put within about 100 m of each other, one step, then every pair is at least the gap apart
  { const w = world(), st = w.st, sd = st.drones.filter(d => d.kind === 'sdrone' && d.ship === w.m.id), bx = w.m.x + 2000, bz = w.m.z + 500;
    sd.forEach((d, i) => { d.x = bx + i * 40; d.z = bz + (i % 2) * 70; d.speed = 0; });
    let before = 1e9; for (let a = 0; a < sd.length; a++) for (let b = a + 1; b < sd.length; b++) before = Math.min(before, Math.hypot(sd[a].x - sd[b].x, sd[a].z - sd[b].z));
    idle(w, 1); let after = 1e9; for (let a = 0; a < sd.length; a++) for (let b = a + 1; b < sd.length; b++) after = Math.min(after, Math.hypot(sd[a].x - sd[b].x, sd[a].z - sd[b].z));
    parts.push([sd.length === 3 && before < 100 && after >= V.drone.gap, 'three surface drones put ' + before.toFixed(0) + ' m apart are pushed to at least ' + after.toFixed(0) + ' m apart by one step (limit ' + V.drone.gap + ')']); }
  // two layouts the four pushing passes alone leave too near (slots 0, 1, 2, metres from a point beside the MRCV): one found by a random search, where they leave a pair 741 m apart,
  // and slot 2 on the line between the other two with no room there, where it is pushed back and forth for ever
  for (const [name, lay] of [['searched', [[2309, 1971], [120, 2360], [1183, 2172]]], ['in line', [[0, 0], [2900, 0], [1450, 0]]]]) {
    const w = world(), st = w.st, sd = st.drones.filter(d => d.kind === 'sdrone' && d.ship === w.m.id).sort((p, q) => p.slot - q.slot), bx = w.m.x + 2000, bz = w.m.z + 500;
    sd.forEach((d, i) => { d.x = bx + lay[i][0]; d.z = bz + lay[i][1]; d.speed = 0; });
    idle(w, 1); let after = 1e9; for (let a = 0; a < sd.length; a++) for (let b = a + 1; b < sd.length; b++) after = Math.min(after, Math.hypot(sd[a].x - sd[b].x, sd[a].z - sd[b].z));
    parts.push([sd.length === 3 && after >= V.drone.gap, 'three surface drones laid out ' + name + ' are at least ' + after.toFixed(0) + ' m apart after one step (limit ' + V.drone.gap + ')']); }
  // reach: the farthest distance at which a hull sonar ever hears a boat 60 m down, ten times over at every step of 25 m, for a frigate and for a surface drone
  const reach = (kind) => { const w = world(), st = w.st, P = w.sim.pictures, s = { id: 9, kind, x: 0, z: 0, h: 0, speed: 0, depth: 0, threat: 1, ship: kind === 'sdrone' ? w.m.id : undefined };
    const q = { x: 0, z: 0, depth: 60, noise: 1, below: false, mast: false, expo: 0, mask: 0 }; let far = 0, quiet = 0;
    for (let d = 100; quiet < 80; d += 25) { let hit = false; q.x = d; q.z = 0;
      for (let k = 0; k < 400 && !hit; k++) { const tr = mk(0, 0, 0, 0); tr.base = 0; P.shipSense(s, tr, false, d, 1, q, true); hit = tr.base > 0; } if (hit) { far = d; quiet = 0; } else quiet++; }
    return far; };
  const rf = reach('frigate'), rd = reach('sdrone');
  parts.push([rf > 1000 && rd / rf > 0.5 && rd / rf < V.drone.reach + 0.02, "a surface drone hears a quiet boat out to " + rd + ' m, ' + (rd / rf).toFixed(2) + ' of the frigate\'s ' + rf + ' m (limit ' + V.drone.reach + ')']);
  // an air drone sees a mast, or a boat on the surface, only within V.drone.sight
  const sight = (surfaced) => { const w = world(), st = w.st, P = w.sim.pictures, d = st.drones.find(q => q.kind === 'adrone'); let far = 0, near = 0;
    for (let r = 200; r < 3000; r += 100) { let hit = false; const q = surfaced ? { x: d.x + r, z: d.z, depth: 0, mast: false, expo: 0 } : { x: d.x + r, z: d.z, depth: V.periscope, mast: true, expo: 1 };
      for (let k = 0; k < 600 && !hit; k++) { st.friend.pics.length = 0; P.droneSense(d, q, true); hit = st.friend.pics.length > 0; } if (hit) { far = r; if (r <= V.drone.sight - 200) near++; } }
    return { far, near }; };
  const sm = sight(false), sb = sight(true);
  parts.push([sm.far > 0 && sm.far <= V.drone.sight && sm.near >= 10 && sb.far > 0 && sb.far <= V.drone.sight && sb.near >= 10, 'an air drone sees a raised mast out to ' + sm.far + ' m and a boat on the surface out to ' + sb.far + ' m, and never beyond ' + V.drone.sight + ' m']);
  // sides: a friend MRCV's drones write only the friendly store; the same MRCV on the other side writes only the shown picture
  const side = (convoy) => { const w = world({ convoy }), st = w.st, p = st.player, d = st.drones.find(q => q.kind === 'adrone');
    for (const q of st.ships) if (q !== w.m) { q.x = 60000 + q.id * 500; q.z = 60000; q.wp = [{ x: q.x + 1e5, z: q.z }]; q.wi = 0; } for (const h of st.helos) { h.x = 90000; h.z = 90000; } for (const b of st.bios) { b.x = b.hx = b.tx = -60000; b.z = b.hz = b.tz = 60000; }
    const shownP = () => JSON.stringify([st.enemy.base, st.enemy.level, st.enemy.cues, st.enemy.x, st.enemy.z]), e0 = shownP(), s0 = JSON.stringify(st.stats);
    idle(w, 30 * 60, () => { const ux = d.x - w.m.x, uz = d.z - w.m.z, L = Math.hypot(ux, uz) || 1; p.depth = 9; p.x = d.x + ux / L * 1400; p.z = d.z + uz / L * 1400; p.speed = 0; }, { throttle: 0, depthCmd: 9, mast: true });      // beyond 2 km of the MRCV: a mast up within that would identify the boat (Convoy)
    return { friend: st.friend ? st.friend.pics.length : -1, enemy: st.enemy.base, enemySame: shownP() === e0 && JSON.stringify(st.stats) === s0, alerted: st.stats.firstAlert >= 0 }; };
  const fs = side(true), os = side(false);
  parts.push([fs.friend > 0 && fs.enemySame && !fs.alerted && os.friend === -1 && os.enemy > 0 && os.alerted, 'drones of a friend MRCV leave pictures in the friendly store only (' + fs.friend + ' pictures, the shown picture and the statistics unchanged); the same drones on the other side write the shown picture (level ' + os.enemy + ') and no friendly store is made']);
  check('friendly', parts);
}
// The Convoy (PR 3): the rules the plan's Definitions set, and the balance rows of design 8.5 (each within 10 points over 40 seeds).
if (want('convoy-rules')) {
  const V = SIM.V, parts = [], C = V.convoy, SEEDS40 = Array.from({ length: 40 }, (_, i) => 500 + i);
  // the two air rules, watched on every step of every game and world below: a drone or a missile never costs a convoy ship hit points (only a torpedo or a missile of the boat's does, and that arrives as a hit event), and a defence missile is never fired at a drone
  const mon = { steps: 0, airHits: 0, sunkByAir: 0, sams: 0, samAtDrone: 0 };
  const makeWatch = () => { const kind = new Map(), hp = new Map(); return (st, evs) => { mon.steps++; for (const d of st.air || []) kind.set(d.id, d.kind);
    for (const e of evs) { if (e.type === 'airHit') mon.airHits++; if (e.type === 'airSamFire') { mon.sams++; if (kind.get(e.id) !== 'amsl') mon.samAtDrone++; } }
    const hitIds = new Set(); for (const e of evs) if (e.type === 'hit') hitIds.add(e.ship);
    for (const s of st.ships) if (s.convoy) { const was = hp.get(s.id); if (was !== undefined && s.hp < was && !hitIds.has(s.id)) mon.sunkByAir++; hp.set(s.id, s.hp); } }; };
  const watched = f => { const w = makeWatch(); return (st, evs) => { w(st, evs); if (f) f(st, evs); }; };
  const world = seed => { const sim = createSim({ mission: 'convoy', seed }), st = sim.state, step0 = sim.step, watch = makeWatch(); sim.step = (dt, inp) => { step0(dt, inp); watch(st, sim.events); }; return { sim, st, a: st.ships.find(s => s.kind === 'submarine'), P: sim.pictures }; };
  const go = (w, n, f, inp) => { for (let i = 0; i < n && !w.st.over; i++) { if (f) f(i); w.sim.step(STEP, inp || { throttle: 0, depthCmd: 60 }); w.sim.events.length = 0; } };
  const convoyShips = st => st.ships.filter(s => s.convoy), merchants = st => st.ships.filter(s => s.kind === 'merchant' && s.convoy);
  const routeOf = st => { const k = st.marks.find(q => q.kind === 'route'); return { k, dir: k.x2 > k.x ? 1 : -1 }; };
  // the convoy and what it is not
  { const w = world(5), st = w.st, kinds = convoyShips(st).map(s => s.kind).sort().join();
    parts.push([kinds === 'frigate,merchant,merchant,merchant,merchant,merchant,mrcv' && convoyShips(st).every(s => !s.neutral && !s.out) && st.helos.every(h => !h.convoy) && st.drones.every(d => !d.convoy) && !w.a.convoy,
      'the convoy is five merchants, the escort frigate and the MRCV (' + kinds + '), none of them neutral; the helicopter, the drones and the Archer are not convoy ships']);
    parts.push([Math.abs(st.timeLimit - (C.len / C.speed + C.extra)) < 1e-6 && C.extra === 300, 'the time limit is the crossing time plus five minutes (' + st.timeLimit.toFixed(1) + ' s for ' + C.len + ' m at ' + C.speed + ' m/s)']); }
  // the model fallback: a kind with no shape would be drawn as a frigate
  { const shape = html.match(/const SHIP_SHAPE=\{[\s\S]*?\};/), body = shape ? shape[0] : '';
    parts.push([['merchant', 'mrcv', 'sdrone'].every(k => new RegExp('[{,\\s]' + k + ':\\{').test(body)) && /function makeAirDrone\(/.test(html) && /if\(!SHIP_SHAPE\[kind\]\) kind='frigate'/.test(html),
      'the merchant, the MRCV and the surface drone have a model shape of their own (so none falls back to the frigate), and the air drone has its own builder']); }
  // threatened: the Archer's launch, a detection within 6 km at any level, not a noisemaker, latched, the same step
  { const w = world(5), st = w.st; go(w, 30 * 20); const before = st.friend.threatened;
    const near = merchants(st)[0], far = (d) => ({ x: near.x, z: near.z + d });
    const ax = st.ships.filter(s => s.convoy).reduce((b, s) => Math.min(b, Math.hypot(s.x - near.x, s.z - (near.z + 5900))), 1e9);
    const probe = (kind, d, base) => { const ww = world(5), s2 = ww.st; go(ww, 30 * 20); const n = merchants(s2)[0], f = s2.friend; let best = 1e9; const tz = n.z + d;
      ww.P.detect(f, false, kind, n.x, tz, n.x, tz); return { thr: f.threatened, lvl: f.pics.length ? f.pics[0].base : -1 }; };
    const cue = probe('cue', 100), fix6 = probe('fix', 5800), fix7 = probe('fix', 8000);
    const lure = world(5); go(lure, 30 * 20); const n = merchants(lure.st)[0]; lure.P.lure(lure.st.friend, false, { id: 880950, side: 0, x: n.x + 50, z: n.z + 50, depth: 20, life: 60 });
    parts.push([!before && cue.thr && fix6.thr && !fix7.thr && !lure.st.friend.threatened,
      'threatened: not set at the start (' + (before ? 'IT IS SET' : 'false') + '); a bearing (level ' + cue.lvl + ') and a fix within 6 km of a convoy ship set it; a fix 8 km away does not (' + fix7.thr + '); a noisemaker beside a convoy ship does not (' + lure.st.friend.threatened + ')']); }
  { const w = world(5), st = w.st, near = merchants(st)[0]; w.P.detect(st.friend, false, 'fix', near.x, near.z + 5500, near.x, near.z + 5500); const same = st.friend.threatened; go(w, 30 * 120);
    parts.push([same && st.friend.threatened, 'once threatened it stays so (the same step as the detection, and 120 s on, with nothing more heard)']); }
  // the launch: the Archer, put beside a convoy ship with a fresh picture of it, fires and threatens in the same step
  const armed = (seed, tweak) => { const w = world(seed), st = w.st, a = w.a, M = merchants(st)[0]; st.player.x = -30000; st.player.z = -30000; a.x = M.x; a.z = M.z + 800; a.depth = 40; a.torps = 6;
    let t = null; for (let i = 0; i < 30 * 30 && !t && !st.over; i++) { a.tpic = { base: 2, level: 2, x: M.x, z: M.z, err: 60, age: 0, fixAge: 0, cues: 0 }; a.tubeCd = 0; a.leave = 0; a.threat = 0; w.sim.step(STEP, { throttle: 0, depthCmd: 60 }); w.sim.events.length = 0; t = st.torps.find(q => q.owner === a.id); }
    w.t = t; w.M = M; return w; };
  { const w = armed(5), st = w.st; parts.push([!!w.t && st.friend.threatened && st.t < 30 * 1, 'the Archer fires on a convoy ship and the convoy is threatened in the same step (torpedo ' + (w.t ? 'in the water' : 'NOT fired') + ' at ' + st.t.toFixed(1) + ' s)']); }
  // the Archer's last torpedoes
  const finish = (w, n) => { go(w, n || 30 * 8); return { over: w.st.over, result: w.st.result, reason: w.st.reason }; };
  const onShip = (w, M) => { const t = w.t; t.run = 1e4; t.x = M.x; t.z = M.z; t.depth = 5; };
  const hits = []; 
  { const w = armed(5), st = w.st; onShip(w, w.M); w.a.out = true; const evs = []; for (let i = 0; i < 30 * 8 && !st.over; i++) { w.sim.step(STEP, { throttle: 0, depthCmd: 60 }); evs.push(...w.sim.events); w.sim.events.length = 0; }
    const hit = evs.find(e => e.type === 'hit' && e.friend), out = evs.find(e => e.type === 'shipOut' && e.friend);
    parts.push([st.over && st.result === 'lose' && /convoy ship was sunk/.test(st.reason), 'a convoy ship sunk in the same step the Archer is put out of action is a loss (' + st.reason + ')']);
    parts.push([!!hit && !!out && st.stats.neutral === 0 && st.stats.out === 0 && st.score === 0, 'a hit on a convoy ship is told as a friend (hit and out of action carry friend), and costs and scores nothing (neutral ' + st.stats.neutral + ', frigates out ' + st.stats.out + ', score ' + st.score + ')']); }
  { const w = armed(5), st = w.st; w.a.out = true; w.t.life = 0.02; const r = finish(w);
    parts.push([r.over && r.result === 'win' && /out of action/.test(r.reason), 'the Archer out of action with its last torpedo ending in the water without a hit is a win (' + r.reason + ')']); }
  { const w = armed(5), st = w.st; w.M.hp = w.M.max = 3; onShip(w, w.M); w.a.out = true; const r = finish(w, 30 * 6);
    parts.push([w.M.hp > 0 && w.M.hp < 3 && !w.M.out && r.over && r.result === 'win', 'a hit that only damages (hp ' + w.M.hp + ' of 3) counts as not sunk, so the mission is won (' + r.reason + ')']); }
  { const w = armed(5), st = w.st; w.a.out = true; w.t.x = w.t.z = -25000; w.t.life = 1e5; st.t = st.timeLimit - 1; go(w, 30 * 10); const waited = !st.over;
    const mk = routeOf(st); for (const s of convoyShips(st)) s.x = mk.k.x2 + mk.dir * 800; go(w, 30 * 10); const waited2 = !st.over; w.t.life = 0.02; const r = finish(w);
    parts.push([waited && waited2 && r.over && r.result === 'win' && /out of action/.test(r.reason), 'while an Archer torpedo is in the water neither the time limit (' + waited + ') nor the convoy leaving the area (' + waited2 + ') ends the mission; it is won when the torpedo ends (' + r.reason + ')']); }
  // with the Archer alive a torpedo of its still running at the time limit earns no wait: the mission ends there, lost on time
  { const w = armed(5), st = w.st; w.t.x = w.t.z = -25000; w.t.life = 1e5; w.a.torps = 0; w.a.x = w.a.z = 30000; w.a.wp = [{ x: 30000, z: 30000 }]; st.t = st.timeLimit - 1; go(w, 30 * 3);
    parts.push([st.over && st.result === 'lose' && /did not clear the area in time/.test(st.reason) && !w.a.out && st.torps.some(q => q.id === w.t.id) && st.t < st.timeLimit + 1, 'a live Archer with a torpedo running at the time limit: the mission ends there, lost on time (' + st.result + ' at ' + st.t.toFixed(1) + ' of ' + st.timeLimit.toFixed(1) + ' s: ' + st.reason + ')']); }
  // the Archer's picture of a target follows the nearest convoy ship: one ship 100 m off and another 600 m off, both heard, leaves the picture on the nearer.
  // The first 20 s are not counted: the ships are put beside the Archer at the start and it takes it a few seconds (13 s at most over these seeds) to hear the nearer one, so until then the picture is on whichever ship it heard first.
  { let worst = 0, n = 0, base = 0;
    for (const seed of [7, 5, 9, 11]) { const w = world(seed), st = w.st, a = w.a, ms = merchants(st); st.player.x = st.player.z = -30000; a.speed = 0; a.depth = 40; a.torps = 0; a.mode = 'listen'; a.modeT = 1e9;
      for (const m of convoyShips(st)) { m.speed = 0; m.x = m.z = 20000 + m.id * 3000; } ms[0].x = a.x + 100; ms[0].z = a.z; ms[1].x = a.x - 600; ms[1].z = a.z;
      for (let i = 0; i < 30 * 40; i++) { ms[0].speed = ms[1].speed = 0; ms[0].x = a.x + 100; ms[0].z = a.z; ms[1].x = a.x - 600; ms[1].z = a.z; w.sim.step(STEP, { throttle: 0, depthCmd: 60 }); w.sim.events.length = 0;
        const tp = a.tpic; if (i >= 30 * 20 && tp.base >= 2 && tp.age <= 8) { n++; const dn = Math.hypot(tp.x - ms[0].x, tp.z - ms[0].z), df = Math.hypot(tp.x - ms[1].x, tp.z - ms[1].z); if (dn > df + 100) worst++; base = Math.max(base, tp.base); } } }
    parts.push([n > 100 && worst === 0, 'the Archer\'s target picture follows the nearest convoy ship (100 m) and not the one 600 m off: in ' + n + ' fresh-picture steps after the first 20 s over 4 seeds, ' + worst + ' had it nearer the far ship']); }
  { const w = armed(5), st = w.st; w.a.out = true; w.t.x = w.t.z = -25000; w.t.life = 1e5; go(w, 30 * 5); const waited = !st.over; st.dmg.crush = 1; go(w, 30 * 3);
    parts.push([waited && st.over && st.result === 'lose' && /^Boat lost/.test(st.reason), 'the boat can still be lost while the mission waits for the torpedo (' + st.reason + ')']); }
  // a PLAYER torpedo that strikes a convoy ship: told as a friend hit, no credit, no neutral penalty, and on Hard no neutral ending (the Archer's torpedo above does not touch these counters at all)
  const playerShot = (diff, kind, hp) => { const sim = createSim({ mission: 'convoy', seed: 5, difficulty: diff }), st = sim.state, p = st.player, M = st.ships.find(q => q.kind === kind && q.convoy);
    for (const q of st.ships) if (q.kind === 'submarine') { q.x = 40000; q.z = 40000; q.wp = [{ x: 40000, z: 40000 }]; } if (hp) M.hp = M.max = hp;
    p.x = M.x; p.z = M.z + 900; p.depth = 20; p.speed = 0; let t = null; const evs = [];
    for (let i = 0; i < 30 * 20 && !t; i++) { const inp = blank(); presets(inp); inp.depthCmd = 20; inp.fire = true; sim.step(STEP, inp); sim.events.length = 0; t = st.torps.find(q => q.side === 0); }
    if (t) { t.run = 1e4; t.x = M.x; t.z = M.z; t.depth = 5; }
    for (let i = 0; i < 30 * 8 && !st.over; i++) { sim.step(STEP, { throttle: 0, depthCmd: 20 }); evs.push(...sim.events); sim.events.length = 0; }
    return { st, M, fired: !!t, hit: evs.find(e => e.type === 'hit' && e.friend), out: evs.find(e => e.type === 'shipOut' && e.friend) }; };
  { const rows = ['standard', 'hard'].map(d => ({ d, m: playerShot(d, 'merchant'), f: playerShot(d, 'frigate', 1) }));
    parts.push([rows.every(x => x.m.fired && x.f.fired && x.m.hit && !x.m.hit.foe && x.m.st.stats.hits === 0 && x.m.st.stats.neutral === 0 && x.m.st.stats.out === 0 && x.m.st.score === 0 && !/neutral/.test(x.m.st.reason || '')
        && x.f.out && x.f.st.stats.hits === 0 && x.f.st.stats.neutral === 0 && x.f.st.stats.out === 0 && x.f.st.score === 0 && !/neutral/.test(x.f.st.reason || '')),
      'a player torpedo that hits a convoy merchant, or sinks the escort frigate, is a friend hit with no hit, neutral or frigate-out count and no score, on Standard and on Hard with no neutral ending (' + rows.map(x => x.d + ': merchant hits ' + x.m.st.stats.hits + '/neutral ' + x.m.st.stats.neutral + '/over ' + x.m.st.over + ', frigate out ' + x.f.st.stats.out + ' ' + (x.f.st.reason || '-')).join('; ') + ')']); }
  // the friend's weapons are quiet: an escort frigate firing on the Archer, the helicopter dropping on it, a sonobuoy, the torpedo's splash, a lost lock and its end all carry fr; the same events of the other side's do not
  { const kinds = ['shipFire', 'drop', 'splash', 'buoy', 'lostLock', 'torpEnd'], evs = [], sc = world(5).st;
    // one run with only the frigate able to attack (no helicopter), one with only the helicopter (the frigate's tube held shut); each ends with its torpedo losing its lock and then running out of fuel
    for (const only of ['frigate', 'helo']) { const w = world(5), st = w.st, a = w.a, f = st.ships.find(q => q.kind === 'frigate' && q.convoy); st.player.x = -30000; st.player.z = -30000; st.friend.threatened = true; a.speed = 0; a.depth = 40; a.torps = 0; if (only === 'frigate') st.helos.length = 0;
      const step = () => { w.sim.step(STEP, { throttle: 0, depthCmd: 60 }); evs.push(...w.sim.events); w.sim.events.length = 0; }; let t2 = null;
      for (let i = 0; i < 30 * 150 && !t2 && !st.over; i++) { a.x = f.x + 500; a.z = f.z; if (only === 'helo') f.tubeCd = 1e9; st.friend.pics.length = 0; st.friend.pics.push({ base: 3, level: 3, x: a.x, z: a.z, err: 60, age: 0, fixAge: 0, cues: 0 }); step(); t2 = st.torps.find(q => q.side === 2 && q.phase === 'home'); }
      if (t2) { t2.lock = -999; t2.x = t2.z = -20000; a.x = 40000; a.z = 40000; for (let i = 0; i < 30 * 3; i++) { st.decoys.length = 0; step(); } for (const t of st.torps) if (t.side === 2) t.life = 0.01; for (let i = 0; i < 30; i++) step(); } }
    const all = evs.filter(e => kinds.includes(e.type)), seenT = new Set(all.map(e => e.type));
    parts.push([['shipFire', 'drop', 'splash', 'lostLock', 'torpEnd'].every(k => seenT.has(k)) && all.every(e => e.fr === 1 && !isThreat(e, sc)), 'the friend\'s weapons are quiet: a frigate firing on the Archer, a helicopter dropping on it, the splash, the lost lock and the end of the torpedo (' + [...seenT].join(', ') + '; ' + all.length + ' events) all carry fr and none is a threat to the captain']); }
  // the other side's weapons carry no fr: Hunted with an idle boat (the helicopter drops) and First Blood with the boat 400 m from the frigate (it fires), so the other side really attacks (shots, drops, splashes), and every one is still a threat
  { const evs = [], sts = []; for (const [mission, seed] of [['hunted', 6], ['hunted', 7], ['firstblood', 7], ['firstblood', 8]]) { const sim = createSim({ mission, seed }), st = sim.state; sts.push(st); if (mission === 'firstblood') { const f = st.ships.find(q => q.kind === 'frigate'); st.player.x = f.x + 400; st.player.z = f.z; st.player.depth = 20; st.player.speed = 0; } for (let i = 0; i < 30 * 360 && !st.over; i++) { sim.step(STEP, blank()); for (const e of sim.events) evs.push(e); sim.events.length = 0; } }
    const kinds = ['shipFire', 'drop', 'splash', 'lostLock', 'torpEnd'], mine = evs.filter(e => kinds.includes(e.type)), seenT = new Set(mine.map(e => e.type)), must = ['shipFire', 'drop', 'splash'];
    parts.push([must.every(k => seenT.has(k)) && mine.every(e => e.fr === undefined) && mine.filter(e => must.includes(e.type)).every(e => isThreat(e, sts[0])), 'the other side\'s weapons in Hunted and First Blood (' + [...seenT].join(', ') + '; ' + mine.length + ' events over 4 games) carry no fr, and its shots, drops and splashes are still threats']); }
  // a track keeps its periscope range in fr and the friend mark in friend: a fixed hostile frigate is never a friend, a convoy ship is, and its range is its range
  { const fb = createSim({ mission: 'firstblood', seed: 7 }), fs = fb.state, fr = fs.ships.find(q => q.kind === 'frigate'); fs.player.x = fr.x + 700; fs.player.z = fr.z; fs.player.depth = 9; fs.player.speed = 0; let ft = null;
    for (let i = 0; i < 30 * 40 && !ft; i++) { fb.step(STEP, { throttle: 0, depthCmd: 9, mast: true }); fb.events.length = 0; ft = fs.tracks.find(q => q.mark && q.fr > 0); }
    const w = world(5), st = w.st, p = st.player, m = merchants(st)[0]; let ct = null; for (let i = 0; i < 30 * 40 && !ct; i++) { p.x = m.x; p.z = m.z + 700; p.depth = 9; p.speed = 0; w.sim.step(STEP, { throttle: 0, depthCmd: 9, mast: true }); w.sim.events.length = 0; ct = st.tracks.find(q => q.mark && q.fr > 0 && q.friend); }
    parts.push([!!ft && !ft.friend && ft.fr > 0 && !!ct && ct.fr > 100, 'a periscope fix keeps its range in fr: a hostile frigate in First Blood is not a friend (friend ' + (ft && ft.friend) + ', range ' + (ft && Math.round(ft.fr)) + ' m) and a convoy ship is, with its range intact (' + (ct && Math.round(ct.fr)) + ' m)']); }
  // an anti-ship missile that hits a convoy ship is a friend hit and no missile hit in the statistics
  { const w = mWorld(16, { mission: 'convoy', kind: 'merchant', level: 0, range: 5000 }), st = w.st, M = w.tgt; w.exact(); const id = w.fire(1)[0]; w.fly(80);
    const hit = w.ev.find(e => e.type === 'hit' && e.weapon === 'missile' && e.ship === M.id), S = st.stats;
    parts.push([!!id && !!hit && !!hit.friend && S.mHit === 0 && S.hits === 0 && S.neutral === 0 && S.out === 0 && st.score === 0, 'a missile that hits a convoy ship is told as a friend hit and counts as no missile hit, hit, neutral or kill (mHit ' + S.mHit + ', hits ' + S.hits + ', hit event ' + (hit ? 'friend ' + hit.friend : 'NOT SEEN') + ')']); }
  // the isThreat rule: the friend's doings are quiet, an Archer or another side's are not
  { const st = createSim({ mission: 'convoy', seed: 5 }).state;
    parts.push([!isThreat({ type: 'contact', fr: 1 }, st) && isThreat({ type: 'contact' }, st) && !isThreat({ type: 'heloLaunch', fr: 1 }, st) && isThreat({ type: 'heloLaunch' }, st) && isThreat({ type: 'homing', side: 2 }, st) && isThreat({ type: 'homing', side: 1 }, st) && !isThreat({ type: 'homing', side: 2, quiet: true }, st),
      'the captain display stays quiet for the friend (fr events are no threat) and still counts an Archer or a friendly torpedo homing on the boat']); }
  // identify: mast up 1.5 s within 2 km of the frigate or the MRCV; drones do not count; pictures that hold the boat are dropped; no new picture; 90 s
  const ident = (seed, nearKind, secs, mastSecs) => { const w = world(seed), st = w.st, p = st.player; for (const s of st.ships) if (s.kind === 'submarine') { s.x = 40000; s.z = 40000; s.wp = [{ x: 40000, z: 40000 }]; }
    const tgt = nearKind === 'sdrone' ? () => st.drones.find(d => d.kind === 'sdrone') : nearKind === 'adrone' ? () => st.drones.find(d => d.kind === 'adrone') : () => st.ships.find(s => s.kind === nearKind);
    let id0 = 0, at = -1; go(w, 30 * secs, i => { const o = tgt(); p.x = o.x + 1400; p.z = o.z; p.depth = 9; p.speed = 0; if (nearKind === 'frigate' || nearKind === 'mrcv') { st.friend.pics.length = 0; st.friend.pics.push({ base: 2, level: 2, x: p.x, z: p.z, err: 500, age: 0, fixAge: 0, cues: 0 }); }
      if (i === 30 * mastSecs) id0 = st.friend.identT; }, { throttle: 0, depthCmd: 9, mast: true });
    return { w, id0, id: st.friend.identT, pics: st.friend.pics.length }; };
  { const a = ident(5, 'frigate', 4, 0.9), b = ident(5, 'frigate', 4, 3), d1 = ident(5, 'sdrone', 5, 3), d2 = ident(5, 'adrone', 5, 3), m = ident(5, 'mrcv', 4, 3);
    parts.push([a.id0 === 0 && a.id > 0 && b.id > 80 && m.id > 80 && d1.id === 0 && d2.id === 0, 'identify: the mast up near the frigate or the MRCV marks the boat (identT ' + b.id.toFixed(0) + ' and ' + m.id.toFixed(0) + ' s after 4 s; nothing before the mast has been up 1.5 s: ' + a.id0 + '), a drone beside the boat does not (' + d1.id + ', ' + d2.id + ')']);
    // the same world, mast down, mark still running: a real fix on the boat (the call a ping or a sighting makes) must not form a picture
    const bw = b.w, bst = bw.st, bp = bst.player, f0 = bst.ships.find(q => q.kind === 'frigate'); go(bw, 30 * 2, () => { bp.x = f0.x + 1400; bp.z = f0.z; bp.depth = 9; bp.speed = 0; }, { throttle: 0, depthCmd: 9 });
    const marked = bst.friend.identT > 0; bst.friend.pics.length = 0; bw.P.detect(bst.friend, false, 'fix', f0.x, f0.z, bp.x, bp.z); const formed = bst.friend.pics.length;
    const free = world(5); free.P.detect(free.st.friend, false, 'fix', free.st.player.x + 1, free.st.player.z, free.st.player.x, free.st.player.z); const control = free.st.friend.pics.length;
    parts.push([b.pics === 0 && marked && formed === 0 && control === 1, 'identify: the picture that held the boat is dropped (' + b.pics + ' left) and a real fix on the boat while the mark lasts with the mast down forms none (' + formed + '; the same fix on an unidentified boat forms ' + control + ')']); }
  { const w = world(5), st = w.st, p = st.player; for (const s of st.ships) if (s.kind === 'submarine') { s.x = 40000; s.z = 40000; s.wp = [{ x: 40000, z: 40000 }]; } const f = () => st.ships.find(s => s.kind === 'frigate');
    go(w, 30 * 4, () => { p.x = f().x + 1400; p.z = f().z; p.depth = 9; p.speed = 0; }, { throttle: 0, depthCmd: 9, mast: true }); const t0 = st.friend.identT;
    st.torps.push; let tid = 0; go(w, 30 * 60, () => { p.x = f().x + 4000; p.z = f().z; p.depth = 30; p.speed = 0; }, { throttle: 0, depthCmd: 30 }); const t60 = st.friend.identT; go(w, 30 * 40, () => { p.x = f().x + 4000; p.z = f().z; p.depth = 30; p.speed = 0; }, { throttle: 0, depthCmd: 30 });
    parts.push([t0 > 85 && t60 > 20 && t60 < 35 && st.friend.identT === 0, 'identify: the mark lasts 90 s from the last time the mast was up (' + t0.toFixed(0) + ' at the start, ' + t60.toFixed(0) + ' after 60 s, ' + st.friend.identT.toFixed(0) + ' after 100 s)']); }
  // a friend torpedo already in the water goes on when the boat identifies itself
  { const w = world(6), st = w.st, p = st.player; for (const s of st.ships) if (s.kind === 'submarine') { s.x = 40000; s.z = 40000; s.wp = [{ x: 40000, z: 40000 }]; }
    st.friend.threatened = true; const f = st.ships.find(s => s.kind === 'frigate'); p.x = f.x + 1500; p.z = f.z + 200; p.depth = 40; let seen = 0, id = 0;
    for (let i = 0; i < 30 * 200 && !st.over; i++) { st.friend.pics.length = 0; st.friend.pics.push({ base: 3, level: 3, x: p.x, z: p.z, err: 300, age: 0, fixAge: 0, cues: 0 }); p.x = f.x + 1500; p.z = f.z + 200; p.speed = 0;
      w.sim.step(STEP, { throttle: 0, depthCmd: 40 }); w.sim.events.length = 0; const t = st.torps.find(q => q.side === 2); if (t) { id = t.id; break; } }
    let still = false; if (id) { for (let i = 0; i < 30 * 3; i++) { p.depth = 9; p.x = f.x + 1500; p.z = f.z + 200; w.sim.step(STEP, { throttle: 0, depthCmd: 9, mast: true }); w.sim.events.length = 0; } still = st.friend.identT > 0 && (st.torps.some(q => q.id === id) || st.dmg.lost || p.hp < 1 || st.stats.taken > 0); }
    parts.push([id > 0 && still, 'a friendly torpedo already in the water is not taken back when the boat identifies itself (torpedo ' + (id ? 'launched' : 'NOT launched') + ', still there or struck: ' + still + ')']); }
  // contacts: a convoy ship is a friend contact only when classified
  { const w = world(5), st = w.st, p = st.player; const lead = merchants(st)[0]; p.x = lead.x; p.z = lead.z + 1500; let withFr = 0, bad = 0, sawUnk = 0;
    go(w, 30 * 150, () => { p.x = lead.x; p.z = lead.z + 1500; p.speed = 0; for (const c of st.contacts) { if (c.friend) { withFr++; if (!c.cls) bad++; } else if (c.kind === 'ship' && !c.cls) sawUnk++; } }, { throttle: 0, depthCmd: 20 });
    parts.push([withFr > 0 && bad === 0, 'a convoy ship is shown as a friend contact only once it is classified (' + withFr + ' friend contacts seen, ' + bad + ' unclassified among them)']); }
  // ---------- the Convoy rework, part 2: the narrows, the posts, the MRCV's chase, the raider and the stars ----------
  const P2 = V.post, frigOf = st => st.ships.find(s => s.kind === 'frigate' && s.convoy), mrcvOf = st => st.ships.find(s => s.kind === 'mrcv'), raiderOf = st => st.ships.find(s => s.kind === 'raider');
  const postMark = (st, label) => st.marks.find(k => k.kind === 'post' && k.label === label), dAway = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
  const clearAway = w => { const a = w.a; a.x = 40000; a.z = 40000; a.wp = [{ x: 40000, z: 40000 }]; w.st.player.x = w.st.player.z = -30000; };      // the Archer and the boat far off, so only the escorts' own rules show
  // 1. the start: each escort at its post; the posts at the middle of the narrows, 1.2 km either side of the route, the frigate on the side the intelligence report names; the narrows drawn as a band
  { const bad = [];
    for (const seed of SEEDS40.slice(0, 10)) { const w = world(seed), st = w.st, { k, dir } = routeOf(st), f = frigOf(st), m = mrcvOf(st), fp = postMark(st, 'Frigate post'), mp = postMark(st, 'Combat vessel post'), nk = st.marks.find(q => q.kind === 'narrows');
      const along = q => (q.x - k.x) * dir;
      if (!fp || !mp || !nk) { bad.push(seed + ': a mark is missing'); continue; }
      if (dAway(f, fp) > P2.r || dAway(m, mp) > P2.r || f.speed !== 0 || m.speed !== 0) bad.push(seed + ': an escort is not at rest at its post');
      if (Math.abs(along(fp) - P2.at) > 1 || Math.abs(along(mp) - P2.at) > 1 || Math.abs(Math.abs(fp.z - k.z) - P2.side) > 1 || Math.abs(Math.abs(mp.z - k.z) - P2.side) > 1 || Math.sign(fp.z - k.z) === Math.sign(mp.z - k.z)) bad.push(seed + ': the posts are not 1.2 km either side of the route at 4 km');
      if (Math.sign(fp.z - k.z) !== k.esc) bad.push(seed + ': the frigate is not on the side the report names');
      if (Math.abs(along(nk) - (P2.at - P2.half)) > 1 || Math.abs((nk.x2 - k.x) * dir - (P2.at + P2.half)) > 1 || nk.r !== P2.wide || f.escort) bad.push(seed + ': the narrows band or the frigate\'s station is wrong');
      if (!(along(f) > 3000 && along(f) < 5000)) bad.push(seed + ': the frigate is not in the narrows'); }
    parts.push([!bad.length, 'each escort starts at rest at its post, at the middle of the narrows (' + P2.at + ' m along) and ' + P2.side + ' m either side of the route, the frigate on the side the report names, and the narrows is marked as a band ' + 2 * P2.wide + ' m wide (' + (bad.length ? bad.slice(0, 3).join('; ') : '10 seeds') + ')']); }
  // 2. the frigate never strays: with a firm picture of a submarine put at the edge of its chase, it goes after it but is never more than 2.3 km from the post; the same picture 3.5 km off does not draw it at all
  { const chase = (D, ang) => { const w = world(5), st = w.st, f = frigOf(st), fp = postMark(st, 'Frigate post'); clearAway(w); st.friend.threatened = true; let max = 0;
      const tx = fp.x + Math.cos(ang) * D, tz = fp.z - Math.sin(ang) * D;
      for (let i = 0; i < 30 * 300 && !st.over; i++) { st.friend.pics.length = 0; st.friend.pics.push({ base: 3, level: 3, x: tx, z: tz, err: 60, age: 0, fixAge: 0, cues: 0 }); w.sim.step(STEP, { throttle: 0, depthCmd: 60 }); w.sim.events.length = 0; max = Math.max(max, dAway(f, fp)); }
      return max; };
    // a frigate put past its leash (2.6 km out, beyond a picture that is still inside its chase) is turned for home and does not carry on after it
    const leash = () => { const w = world(5), st = w.st, f = frigOf(st), fp = postMark(st, 'Frigate post'); clearAway(w); st.friend.threatened = true; f.x = fp.x + 2600; f.z = fp.z; f.h = 0; f.speed = 5;
      for (let i = 0; i < 30 * 120 && !st.over; i++) { st.friend.pics.length = 0; st.friend.pics.push({ base: 3, level: 3, x: fp.x + P2.chase - 50, z: fp.z, err: 60, age: 0, fixAge: 0, cues: 0 }); w.sim.step(STEP, { throttle: 0, depthCmd: 60 }); w.sim.events.length = 0; }
      return dAway(f, fp); };
    const near = chase(1500, 0), edge = [0, 1.5, 3, 4.5].map(a => chase(P2.chase - 50, a)), far = chase(3500, 0), back = leash();
    parts.push([near > 700 && edge.every(x => x <= 2300) && edge.some(x => x > 1200) && far < P2.r + 1 && back < 2400, 'a posted frigate goes after a firm picture 1.5 km from its post (it gets ' + Math.round(near) + ' m from the post), is never more than 2.3 km from it with the picture at the edge of its chase from four sides (at most '
      + Math.round(Math.max(...edge)) + ' m), ignores one 3.5 km off (' + Math.round(far) + ' m), and put 2.6 km out past its leash is back to ' + Math.round(back) + ' m from the post after 2 minutes (under 2400 m)']); }
  // ... and in the games themselves, with the Archer hunting and the sensible hunter's boat (it draws pictures and torpedoes): until the narrows is passed it is within 2.3 km of its post except while dodging a torpedo and the leg back from that (judged until it is first back inside 2.3 km)
  { let worst = 0, dodged = 0, wholeRuns = 0;
    for (const seed of SEEDS40.slice(0, 12)) { let away = false, left = false;
      run('convoy', seed, PLAYERS.convoy, { seconds: 1000, each: st => { const f = frigOf(st); if (!f || !f.post || f.post.left || left) { left = true; return; } const d = dAway(f, f.post); if (f.mode === 'evade') { away = true; dodged++; } if (away) { if (d <= 2300 && f.mode !== 'evade') away = false; return; } worst = Math.max(worst, d); } }); wholeRuns++; }
    parts.push([worst <= 2300 && wholeRuns === 12, 'in 12 games with the hunting boat the frigate is never more than 2.3 km from its post before the narrows is passed, not counting a torpedo dodge and the leg back (' + dodged + ' steps dodging; at most ' + Math.round(worst) + ' m)']); }
  // 3. the MRCV holds its post until a launch is reported, then goes for the newest launch area; it comes back once the raider is out of action or the narrows is passed
  { let before = 0, early = 0, chased = 0, launched = 0;
    for (const seed of SEEDS40.slice(0, 12)) { const mp = { x: 0, z: 0 }; let launchT = -1, set = false, moved = false;
      run('convoy', seed, idle, { seconds: 1000, each: (st, evs) => { const m = mrcvOf(st); if (!set) { mp.x = m.post.x; mp.z = m.post.z; set = true; }
        if (launchT < 0 && evs.some(e => e.type === 'airLaunch')) launchT = st.t; const d = dAway(m, mp);
        if (launchT < 0) before = Math.max(before, d); else if (m.post && !m.post.left && d > P2.r && !moved) { moved = true; chased++; } } });
      if (launchT >= 0) launched++; }
    parts.push([before <= P2.r && launched >= 10 && chased === launched, 'the MRCV never leaves its post before the first reported launch (at most ' + Math.round(before) + ' m off, over 12 games) and goes for the launch area after it (' + chased + ' of the ' + launched + ' games with a launch)']);
    const w = world(5), st = w.st, m = mrcvOf(st), rd = raiderOf(st); clearAway(w); let back = -1, left = -1, wasOut = false;
    for (let i = 0; i < 30 * 1500 && !st.over; i++) { if (!wasOut && m.post.chase) { rd.out = true; rd.outT = 0; rd.hp = 0; wasOut = true; } w.sim.step(STEP, { throttle: 0, depthCmd: 60 }); w.sim.events.length = 0; if (back < 0 && m.post.back) back = st.t; if (left < 0 && m.post.left) { left = st.t; break; } }
    parts.push([wasOut && back > 0 && left > back, 'once the raider is out of action the MRCV stops its chase and comes back (back at ' + back.toFixed(0) + ' s, on its route behind the convoy at ' + left.toFixed(0) + ' s)']);
    const nr = world(5), ns = nr.st, nm = mrcvOf(ns); clearAway(nr); raiderOf(ns).lT = 1e9; go(nr, 30 * 20); const still = !nm.post.chase && !nm.post.left; for (const q of ns.ships) if (q.convoy && q.kind === 'merchant') { const { k, dir } = routeOf(ns); q.x = k.x2 + dir * 800; } go(nr, 30 * 120);
    parts.push([still && nm.post.left, 'with no launch the MRCV is still at its post (' + still + ') and leaves it for the convoy once the narrows is passed (' + nm.post.left + ')']); }
  // 3b. once the narrows is passed the frigate takes the close escort station on its own flank (the side of its post, away from the MRCV), for both route directions
  { const bad = [], dirs = new Set();
    for (const seed of SEEDS40.slice(0, 10)) { const w = world(seed), st = w.st, f = frigOf(st), fp = postMark(st, 'Frigate post'), { k, dir } = routeOf(st); dirs.add(dir); clearAway(w); raiderOf(st).lT = 1e9;
      for (const q of st.ships) if (q.convoy && q.kind === 'merchant') q.x = k.x + dir * (P2.at + P2.half + 500);
      go(w, 30 * 300); const side = Math.sign(fp.z - k.z), ship = f.escort && st.ships.find(q => q.id === f.escort.ship), tz = ship ? ship.z + Math.cos(ship.h) * f.escort.side : NaN;
      if (!f.post.left || !ship) bad.push(seed + ': not on close escort'); else if (Math.sign(tz - k.z) !== side || Math.sign(f.z - k.z) !== side) bad.push(seed + ': station ' + Math.round(tz - k.z) + ' m, frigate ' + Math.round(f.z - k.z) + ' m off the route, post side ' + side); }
    parts.push([!bad.length && dirs.size === 2, 'after the narrows the frigate keeps to its own flank: its close escort station and its position 5 minutes later are on its post\'s side of the route, away from the MRCV (both route directions: ' + (dirs.size === 2) + '; ' + (bad.length ? bad.slice(0, 3).join('; ') : '10 seeds') + ')']); }
  // 4. nothing in the air turns an escort: over 12 games, in the steps with something in the air the frigate at its post (inside 300 m, no torpedo or missile about) keeps its heading exactly
  { let airSteps = 0, turned = 0;
    for (const seed of SEEDS40.slice(0, 12)) { let prev = null;
      run('convoy', seed, idle, { seconds: 1000, each: st => { const f = frigOf(st); if (!f || !f.post || f.post.left) { prev = null; return; } const atPost = dAway(f, f.post) < P2.r && f.mode === 'post' && !st.torps.length && !st.missiles.length;
        if (st.air && st.air.length && atPost) { airSteps++; if (prev !== null && Math.abs(wrap(f.h - prev)) > 1e-9) turned++; } prev = atPost ? f.h : null; } }); }
    parts.push([airSteps > 1000 && turned === 0, 'nothing in the air turns a frigate at its post: in ' + airSteps + ' steps with something in the air its heading changed ' + turned + ' times']); }
  // 4b. an engaged escort searches less: in one raid world (a raider pinned 2.5 km from the frigate so it keeps launching, a firm picture kept in front of the frigate) the steps are split by whether the frigate is engaged
  // (a raid in progress and something in the air inside its gun's reach, judged before the step) and its sonar pings and its helicopter's sorties are counted for each kind of minute.
  { const w = world(5), st = w.st, f = frigOf(st), rd = raiderOf(st); clearAway(w); st.friend.threatened = true; const c = { e: { n: 0, t: 0 }, q: { n: 0, t: 0 } };
    for (let i = 0; i < 30 * 1200 && !st.over; i++) { st.friend.pics.length = 0; st.friend.pics.push({ base: 3, level: 3, x: f.x + 1500, z: f.z, err: 60, age: 0, fixAge: 0, cues: 0 }); rd.x = f.x + 2500; rd.z = f.z; rd.speed = 0; rd.wp = [];
      const eng = !!f.post && st.raidT !== undefined && !!st.air && (st.air.length > 0 || st.t - st.raidT < V.raider.quiet) && st.air.some(d => !d.dead && dAway(d, f) <= V.air.gun.range), k = eng ? c.e : c.q; k.t += STEP;
      w.sim.step(STEP, { throttle: 0, depthCmd: 60 });
      for (const e of w.sim.events) if ((e.type === 'ping' && e.src === 'ship' && e.id === f.id) || (e.type === 'heloLaunch' && (st.helos.find(h => h.id === e.id) || {}).ship === f.id)) k.n++;
      w.sim.events.length = 0; }
    const re = c.e.n / (c.e.t / 60), rq = c.q.n / (c.q.t / 60);
    parts.push([c.e.t > 90 && c.q.t > 300 && re < 0.8 * rq, 'an engaged escort searches less: its frigate pings and sends its helicopter ' + re.toFixed(1) + ' times a minute over ' + c.e.t.toFixed(0) + ' s engaged, against ' + rq.toFixed(1) + ' a minute over ' + c.q.t.toFixed(0) + ' s not (at least 90 s and 300 s, and 20% fewer)']); }
  // 5. the convoy is through when its merchants are, with an escort still short of the line
  { const w = world(5), st = w.st, { k, dir } = routeOf(st); clearAway(w); for (const q of st.ships) if (q.convoy && q.kind === 'merchant') { q.x = k.x2 + dir * 800; }
    const f = frigOf(st), m = mrcvOf(st), short = (f.x - k.x2) * dir < 0 && (m.x - k.x2) * dir < 0; go(w, 30 * 3);
    parts.push([short && st.over && st.result === 'win' && /cleared the area/.test(st.reason), 'the five merchants across the line with both escorts still short of it end the mission as a win (' + (st.over ? st.result + ': ' + st.reason : 'it did not end') + ')']); }
  // 6. the third star: the raider put out of action by the boat, in a win; nothing else earns it, and nothing but the boat's own weapons can sink it
  { const star3 = (win, mut) => { const w = world(5), st = w.st; if (mut) mut(raiderOf(st), st); return MISSIONS.convoy.stars(st, win)[2]; };
    const sunk = star3(true, r => { r.out = true; }), other = star3(true, r => { r.out = true; r.scored = true; }), afloat = star3(true), lost = star3(false, r => { r.out = true; });
    parts.push([sunk[0] === true && other[0] === false && afloat[0] === false && lost[0] === false && /raider sunk by your boat/.test(sunk[1]), 'star 3 (' + sunk[1] + ') only for a win with the raider put out of action by the boat: sunk by it ' + sunk[0] + ', by another weapon ' + other[0] + ', afloat ' + afloat[0] + ', in a loss ' + lost[0]]);
    const w = armed(5), st = w.st, rd = raiderOf(st), hp0 = rd.hp; onShip(w, rd); go(w, 30 * 8);
    parts.push([!rd.out && rd.hp === hp0, 'an Archer torpedo that runs through the raider passes it by (hit points ' + rd.hp + ' of ' + hp0 + ', out ' + rd.out + ')']); }
  // 7. putting the Archer out of action ends the mission with the raider afloat, and then star 3 is out of reach
  { const w = world(5), st = w.st, rd = raiderOf(st); w.a.out = true; go(w, 30 * 3); const stars = MISSIONS.convoy.stars(st, st.result === 'win');
    parts.push([st.over && st.result === 'win' && /Archer is out of action/.test(st.reason) && !rd.out && stars[0][0] && !stars[2][0], 'the Archer out of action ends the mission at once with the raider afloat (' + st.reason + '): the first star is earned (' + stars[0][0] + ') and the third is not (' + stars[2][0] + ')']); }
  // 8. what the plot shows: the narrows, both posts and the launch areas; the raider is never marked exactly, and no contact calls it a raider before a look within the reveal range
  { const w = world(5), st = w.st, kinds = st.marks.map(q => q.kind + ':' + q.label), seen = { area: 0, exact: 0, named: 0, mark: 0 }, rd = raiderOf(st);
    for (let i = 0; i < 30 * 500 && !st.over; i++) { w.sim.step(STEP, { throttle: 0, depthCmd: 60 }); w.sim.events.length = 0;
      for (const m of st.airMarks || []) { seen.area++; if (dAway(m, rd) < 1) seen.exact++; } for (const q of st.marks) if (q.kind === 'raider' || (q.kind !== 'narrows' && q.kind !== 'route' && q.kind !== 'post' && dAway(q, rd) < 1)) seen.mark++;
      if (!rd.rev) for (const c of st.contacts) if (c.cls === 'raider') seen.named++; }
    parts.push([kinds.includes('narrows:The narrows') && kinds.includes('post:Frigate post') && kinds.includes('post:Combat vessel post') && seen.area > 100 && seen.exact === 0 && seen.mark === 0 && seen.named === 0,
      'the plot marks ' + kinds.filter(q => !q.startsWith('route')).join(', ') + ' and the launch areas (' + seen.area + ' area-steps seen); the raider is never at the middle of an area (' + seen.exact + ') or marked itself (' + seen.mark + ') and no contact names it before it is revealed (' + seen.named + ')']); }
  // balance rows (design 8.5), each within 10 points over 40 seeds
  const inside = (st, p) => st.friend.pics.some(q => q.base >= 2 && Math.hypot(q.x - p.x, q.z - p.z) < q.err);
  // 1. a Shallow torpedo, fired from abeam at the bearing of the convoy's centre. The plan says 3 km; a torpedo runs 2,600 m (V.torp life 100 s at 26 m/s), so 3 km reaches no ship at all: 2.5 km is the nearest to it that does
  const ABEAM = 2500, torpRow = seed => { const w = world(seed), st = w.st, p = st.player; const ms = merchants(st), cx = ms.reduce((s, m) => s + m.x, 0) / ms.length, cz = ms.reduce((s, m) => s + m.z, 0) / ms.length;
    p.x = cx; p.z = cz + (seed % 2 ? ABEAM : -ABEAM); p.depth = 20; p.h = bearing(p.x, p.z, cx, cz); p.speed = 0; let fired = false, hit = false;
    for (let i = 0; i < 30 * 420 && !st.over; i++) { const inp = blank(); presets(inp); inp.depthCmd = 20; if (!fired && p.readyT > 0) { inp.fire = true; fired = true; }
      w.sim.step(STEP, inp); for (const e of w.sim.events) if (e.type === 'hit' && e.friend && !e.foe && e.weapon !== 'missile') hit = true; w.sim.events.length = 0; }
    return { fired, hit }; };
  // 2. and 3. the loiterer: it closes at 5 kn on the nearest escort, from 2 km beyond the posts at the narrows on the frigate's side (away from the Archer), and holds 1 km from it for 3 minutes, depth 9 m with the mast up for 40 s in every 80 s when identified.
  // The old hold distances (2.5 km unidentified, 1.8 km identified) are out of reach of the escorts now: a frigate holding its post searches no farther than its sonar's 1.7 km and goes after a firm contact only within 2 km of the post.
  // Both rows hold at the same 1 km, so identifying is the only difference between them.
  const loiter = (seed, ident) => { const w = world(seed), st = w.st, p = st.player; const { k, dir } = routeOf(st), pk = st.marks.find(q => q.kind === 'post');      // from 3.5 km beyond the posts at the narrows, where the escorts now are
    st.friend.threatened = true; p.x = pk.x + dir * 2000; p.z = k.z + k.esc * 1200;      // on the frigate's side, away from the Archer's p.depth = 30; p.h = dir > 0 ? Math.PI : 0;
    const seen = new Set(), escorts = () => st.ships.filter(s => (s.kind === 'frigate' || s.kind === 'mrcv') && s.convoy && !s.out); let held = -1, inSearch = false, attacks = 0, afterId = 0, firstId = -1, tUp = -1e9; const task = new Map();
    // an attack counts only when its aim point is a picture that held the boat (a drop on the Archer's picture is not an attack on the boat)
    const holds = (ax, az) => st.friend.pics.some(q => q.base >= 2 && Math.hypot(q.x - p.x, q.z - p.z) < q.err && Math.hypot(q.x - ax, q.z - az) < 150);
    const nearest = () => escorts().reduce((b, s) => !b || Math.hypot(s.x - p.x, s.z - p.z) < Math.hypot(b.x - p.x, b.z - p.z) ? s : b, null), holdAt = 1000;
    for (let i = 0; i < 30 * 900 && !st.over; i++) { const e = nearest(); if (!e) break; const d = Math.hypot(e.x - p.x, e.z - p.z), inp = blank(); presets(inp); inp.depthCmd = 30;
      if (held < 0 && d <= holdAt) held = st.t; if (held < 0) { steer(inp, p, bearing(p.x, p.z, e.x, e.z)); inp.throttle = 1; } else inp.throttle = 0;
      if (ident && d < 2000 && (st.t - tUp > 80 || st.t - tUp < 40)) { if (st.t - tUp > 80) tUp = st.t; inp.depthCmd = 9; inp.mast = true; }
      if (held >= 0 && st.t - held > 180) break;
      if (inside(st, p)) inSearch = true; if (firstId < 0 && st.friend.identT > 0) firstId = st.t;
      w.sim.step(STEP, inp); w.sim.events.length = 0;
      // a ship's torpedo starts in transit towards its picture; a helicopter's starts on its parachute where it was dropped
      let att = false; for (const t of st.torps) if (t.side === 2 && !seen.has(t.id)) { seen.add(t.id); if (t.phase === 'chute' ? holds(t.x, t.z) : holds(t.tx, t.tz)) att = true; }
      for (const h of st.helos) { if (h.task === 'attack' && task.get(h.id) !== 'attack' && holds(h.tx, h.tz)) att = true; task.set(h.id, h.task); }
      if (att) { attacks++; if (firstId >= 0) afterId++; } }
    return { held: held >= 0, inSearch, attacked: attacks > 0, afterId: afterId > 0, ident: firstId >= 0 }; };
  const tr = SEEDS40.map(torpRow), lu = SEEDS40.map(s => loiter(s, false)), li = SEEDS40.map(s => loiter(s, true));
  const tHit = tr.filter(r => r.hit).length / 40, tFired = tr.every(r => r.fired);
  const luOk = lu.filter(r => r.inSearch), luRate = luOk.length ? luOk.filter(r => r.attacked).length / luOk.length : 0, luEx = 40 - luOk.length;
  const liOk = li.filter(r => r.ident), liRate = liOk.length ? liOk.filter(r => r.afterId).length / liOk.length : 1, liEx = 40 - liOk.length;
  parts.push([tFired && tHit >= 0.5, 'torpedo into the middle (fired from 2.5 km abeam): it hits a convoy ship in ' + pct(tHit) + ' of 40 seeds (target at least 50%)']);
  parts.push([luEx <= 10 && luRate >= 0.5, 'loiter, unidentified: attacked in ' + pct(luRate) + ' of the ' + luOk.length + ' seeds where it was inside a search area (' + luEx + ' excluded, at most 10; target at least 50%)']);
  parts.push([liEx <= 10 && liRate <= 0.1, 'loiter, identified: an attack started after its first identification in ' + pct(liRate) + ' of ' + liOk.length + ' seeds (' + liEx + ' excluded; target at most 10%)']);
  // ---------- the Convoy rework, part 2: balance rows (40 seeds, 500 to 539) ----------
  // the sensible hunter wins at least 50% (the missions check holds that mark; it is printed here too), the raider-first captain sinks the raider, an idle boat loses every game,
  // and engaged escorts search less. Every step of every game below, and of every world built above, is watched for the two air rules.
  const engagedNow = (st, e) => { if (!e.post || e.post.left || st.raidT === undefined || !st.air) return false; if (!st.air.length && st.t - st.raidT >= V.raider.quiet) return false; return st.air.some(d => !d.dead && dAway(d, e) <= V.air.gun.range); };
  const eng = { engT: 0, quietT: 0, engN: 0, quietN: 0 };
  const motherOf = (st, id) => { const d = st.drones && st.drones.find(q => q.id === id), h = st.helos.find(q => q.id === id), s = st.ships.find(q => q.id === id); return d ? d.ship : h ? h.ship : s ? s.id : 0; };
  const searching = (st, evs) => { if (!st.friend || !st.friend.threatened) return; const on = new Map();
    for (const e of st.ships) if (e.convoy && e.post && !e.post.left && (e.kind === 'frigate' || e.kind === 'mrcv')) { const g = engagedNow(st, e); on.set(e.id, g); if (g) eng.engT += STEP; else eng.quietT += STEP; }
    for (const e of evs) if ((e.type === 'ping' && (e.src === 'ship' || e.src === 'drone')) || e.type === 'heloLaunch') { const m = on.get(motherOf(st, e.id)); if (m === undefined) continue; if (m) eng.engN++; else eng.quietN++; } };
  const sens = SEEDS40.map(seed => run('convoy', seed, PLAYERS.convoy, { each: watched(searching) }));
  const rfst = SEEDS40.map(seed => run('convoy', seed, convoyRaiderFirst(), { each: watched() }));
  const idl = SEEDS40.map(seed => run('convoy', seed, idle, { each: watched() }));
  const wonS = sens.filter(r => r.result === 'win').length / 40;
  const sunkRd = r => { const q = raiderOf(r.state); return !!q && q.out && !q.scored; };
  const rdSunk = rfst.filter(sunkRd).length / 40, rdWon = rfst.filter(r => r.result === 'win').length / 40, rdStar = rfst.filter(r => r.result === 'win' && MISSIONS.convoy.stars(r.state, true)[2][0]).length / 40;
  const rate1 = (n, t) => t > 0 ? n / (t / 60) : 0, engRate = rate1(eng.engN, eng.engT), quietRate = rate1(eng.quietN, eng.quietT);
  parts.push([wonS >= 0.5, 'balance: the sensible hunter (waits for the Archer 7.9 km along) wins ' + pct(wonS) + ' of 40 seeds (at least 50%)']);
  parts.push([rdSunk >= 0.25 && rdWon >= 0.4 && rdStar >= 0.2, 'balance: the raider-first captain sinks the raider in ' + pct(rdSunk) + ' of 40 seeds (at least 25%), wins ' + pct(rdWon) + ' (at least 40%) and earns the third star in ' + pct(rdStar) + ' (at least 20%)']);
  parts.push([eng.engT > 60 && eng.quietT > 60 && engRate < quietRate, 'balance: engaged escorts search less: ' + engRate.toFixed(2) + ' pings and sorties a minute over ' + (eng.engT / 60).toFixed(0) + ' min engaged against ' + quietRate.toFixed(2) + ' over ' + (eng.quietT / 60).toFixed(0) + ' min not, across the sensible hunter\'s 40 seeds']);
  parts.push([idl.every(r => r.over && r.result === 'lose'), 'balance: an idle boat loses in every one of 40 seeds (' + idl.filter(r => r.result !== 'lose').length + ' not lost)']);
  parts.push([mon.steps > 1e6 && mon.sunkByAir === 0 && mon.samAtDrone === 0 && mon.airHits > 0 && mon.sams > 0, 'across every game and world of this check (' + (mon.steps / 1e6).toFixed(1) + ' million steps): no convoy ship lost hit points to a drone or a missile (' + mon.sunkByAir + ' of ' + mon.airHits + ' air strikes), and no defence missile was fired at a drone (' + mon.samAtDrone + ' of ' + mon.sams + ')']);
  // the MRCV hears a torpedo near it, the torpedo goes, and a later torpedo is heard too (it used to keep the first one's warning for the rest of the game)
  { const w = world(5), st = w.st, m = mrcvOf(st); clearAway(w);
    const T0 = { side: 1, phase: 'search', depth: V.torp.depth, alt: 0, h: 0, speed: 0, vy: 0, run: 1000, st: 0, life: 900, target: 0, pod: 0, spin: 1, wire: false, lock: 0, bait: 0, tx: 0, tz: 0,
      launch: 1, enable: V.torp.enable, max: 1e9, deep: false, climbAt: 0, pat: 0, aimed: false, gyro: 0, aimRun: 1e9, base: 0, sw: 1, circ: 0, circled: false, patOn: false, again: 0, from: 0, pref: false, goto: false, transT: 0 };
    const heard = id => { const t = Object.assign({}, T0, { id, seen: [], rej: [] }); st.torps.push(t); let at = -1;
      go(w, 30 * 20, i => { t.x = m.x + 600; t.z = m.z + 600; t.speed = 0; if (at < 0 && m.threat === id) at = i; });
      const k = st.torps.indexOf(t); if (k >= 0) st.torps.splice(k, 1); return at >= 0; };
    const first = heard(880101); go(w, 30 * 5); const cleared = !m.threat, second = heard(880102);
    parts.push([first && cleared && second, 'the MRCV hears a torpedo near it, drops the warning once that torpedo is gone, and hears the next one too (first heard: ' + first + ', warning cleared: ' + cleared + ', second heard: ' + second + ')']); }
  check('convoy-rules', parts);
}
// The raider (the Convoy plan, PR 1): a disguised ship, the things it sends into the air and the escorts' cheap defence layers. No mission uses any of it yet: every row runs in a world a test puts together
// (the duel's sea with a convoy, an escort pair and a raider added by hand, the Archer and everything else sent far off).
if (want('raider')) {
  const V = SIM.V, parts = [];
  // the convoy (two merchants, the frigate, the MRCV) sails east; the raider sails ahead of it, 6,000 m off. o.raider: its place (default ahead of the convoy); o.lT: seconds to its first launch
  const world = (seed, o) => { o = o || {}; const sim = createSim({ mission: 'duel', seed }), st = sim.state, api = sim.api, p = st.player;
    for (const q of st.ships) { q.x = 80000 + q.id * 500; q.z = -80000; q.wp = [{ x: q.x + 1e5, z: q.z }]; q.wi = 0; }
    for (const b of st.bios) { b.x = b.hx = b.tx = -60000; b.z = b.hz = b.tz = 60000; } for (const h of st.helos) { h.x = 90000; h.z = 90000; }
    api.friend(); p.x = 40000; p.z = 40000; p.speed = 0; p.depth = 60;
    const wp = [{ x: 40000, z: 0 }], put = (kind, x, z) => api.addShip({ kind, convoy: true, x, z, h: 0, wp });
    const w = { sim, st, api, p, ev: [], m1: put('merchant', 0, 0), m2: put('merchant', 0, 300), f: put('frigate', 200, -500), r: put('mrcv', -200, 500),
      rd: api.addShip({ kind: 'raider', x: o.raider ? o.raider[0] : 6000, z: o.raider ? o.raider[1] : 0, h: 0, wp, lT: o.lT === undefined ? 1 : o.lT }) };
    w.f.wp = wp; w.f.wi = 0; w.arch = st.ships.find(q => q.kind === 'submarine');
    w.step = inp => { sim.step(STEP, inp || { throttle: 0, depthCmd: 60 }); for (const e of sim.events) w.ev.push(e); sim.events.length = 0; };
    w.run = (n, f, inp) => { for (let i = 0; i < n && !st.over; i++) { if (f && f(i) === false) return false; w.step(inp); } return true; };
    return w; };
  // a NaN anywhere in a state (JSON would print it as null, so walk the numbers)
  const hasNaN = o => typeof o === 'number' ? Number.isNaN(o) : o && typeof o === 'object' ? Object.values(o).some(hasNaN) : false;
  const ofType = (w, t) => w.ev.filter(e => e.type === t), A = V.air, kinds = {};
  const keep = (o, f) => { const old = JSON.parse(JSON.stringify(o)); try { return f(); } finally { for (const k of Object.keys(old)) o[k] = old[k]; } };
  // 0. what the raider is
  { const w = world(3), r = w.rd, keys = Object.keys(w.m1).sort().join(), rk = Object.keys(r).sort().join();
    parts.push([r.kind === 'raider' && r.like === 'merchant' && r.hp === 1 && r.max === 1 && !r.neutral && !r.convoy && r.sam === undefined && r.cm === 0 && r.tubeCd === 15,
      'addShip makes a raider and never a frigate: kind ' + r.kind + ', looks like ' + r.like + ', ' + r.hp + ' hit point, not neutral, not of the convoy, no defence missiles, no noisemakers']);
    parts.push([!Object.keys(w.m1).includes('like') && !Object.keys(w.f).includes('like') && !Object.keys(w.m1).includes('lT') && !Object.keys(w.f).includes('airHits') && !('air' in w.st) && !('airShots' in w.st) && keys.length > 20,
      'no other ship carries a raider key (a convoy merchant\'s ' + keys.split(',').length + ' keys have no like, lT or rev), and the world has no air list until something is put in the air (' + Object.keys(w.st).includes('air') + ')']);
    // the model on the page: the raider has a shape and a model of its own, so the drawing code cannot hand it a frigate's
    const shape = /SHIP_SHAPE=\{[^;]*raider:\{bow:/.test(html), detail = /kind==='raider'\?raiderDetail\(true\)/.test(html), own = /function raiderDetail\(/.test(html) && /raider:'Raider'/.test(html) && /kind==='raider'\?'raider'/.test(html);
    parts.push([shape && detail && own, 'the page draws a raider with a model of its own: a ship shape for it (' + shape + '), a detailed model builder (' + detail + '), its class word and ship name (' + own + ')']); }
  // 1. it launches at a convoy ship in reach, never into the boat's missile list, and stops when it is put out of action; what is in the air flies on
  { const w = world(3), ids = new Set(), seenKinds = new Set(); let msl = 0, bad = 0, byBad = 0;
    const note = () => { if (w.st.missiles.length) msl++; for (const d of w.st.air || []) { ids.add(d.id); seenKinds.add(d.kind); const T = w.st.ships.find(q => q.id === d.tgt); if (!T || !T.convoy || d.by !== w.rd.id) bad++; } };
    w.run(30 * 100, () => { note(); });
    const launched = ids.size, n0 = w.rd.n, was = (w.st.air || []).map(d => d.id), x0 = (w.st.air || []).map(d => d.x);
    w.rd.out = true; w.rd.hp = 0; const before = ids.size; w.step(); note(); const stillFlying = (w.st.air || []).filter(d => was.includes(d.id)), moved = stillFlying.filter(d => x0[was.indexOf(d.id)] !== d.x).length;
    w.run(30 * 120, () => { note(); }); w.run(1);
    const launchEv = ofType(w, 'airLaunch'), after = ids.size - before;
    parts.push([launched >= 6 && launched <= 40 && bad === 0 && msl === 0 && n0 >= 3 && launchEv.length === n0 && seenKinds.has('drone') && seenKinds.has('amsl'),
      'in 100 s the raider launched ' + n0 + ' times (' + launched + ' things in the air, drones and missiles), every one sent at a convoy ship and none in the boat\'s missile list (' + msl + ' steps with one); each launch was reported as an area (' + launchEv.length + ' reports)']);
    parts.push([after === 0 && stillFlying.length > 0 && moved === stillFlying.length, 'put out of action it launches nothing more (' + after + ' new things in 120 s), and the ' + stillFlying.length + ' already in the air flew on (' + moved + ' of them moved)']);
    const none = world(3, { raider: [20000, 0] }); none.run(30 * 60);
    parts.push([!none.st.air && none.rd.n === 0, 'with no convoy ship within its reach (' + V.raider.reach + ' m) it launches nothing in 60 s (' + (none.rd.n) + ' launches)']);
    const full = world(3); full.run(30 * 5); for (let i = 0; i < V.raider.cap; i++) full.api.addAir('drone', 9000 + i * 10, 9000, full.m1.id, 0); for (const q of full.st.air) q.seen = false; full.rd.lT = 0; const nf = full.st.air.length, n1 = full.rd.n; full.step();
    parts.push([full.st.air.length === nf && full.rd.n === n1, 'with ' + nf + ' things already in the air (the cap is ' + V.raider.cap + ') it does not launch']);
    // one place left is not room for a wave of drones: the whole launch must fit under the cap
    const most = world(3); most.run(30 * 5); most.st.air.length = 0; for (let i = 0; i < V.raider.cap - 1; i++) most.api.addAir('drone', 9000 + i * 10, 9000, most.m1.id, 0); for (const q of most.st.air) q.seen = false;
    most.rd.n = 0; most.rd.lT = 0; const nm = most.st.air.length; most.step();
    parts.push([V.raider.wave > 1 && most.st.air.length === nm && most.rd.n === 0, 'with ' + nm + ' things in the air and a wave of ' + V.raider.wave + ' due, it waits rather than pass the cap of ' + V.raider.cap + ' (' + most.st.air.length + ' after the step)']); }
  // 2. each defence layer brings down drones, alone (the others switched off for the row and put back)
  const raid = (layer, seed) => keep(A, () => { const w = world(seed || 5, { lT: 1e9 }); const f = w.f;
    A.gun.drone = layer === 'gun' ? 0.16 : 0; A.gun.msl = layer === 'gun' ? V.missile.gun.low : 0; A.jam.p = layer === 'jam' ? 0.06 : 0; A.laser.range = layer === 'laser' ? 2200 : 0; if (layer !== 'all') f.sam = 0;
    const drones = []; for (let i = 0; i < 6; i++) drones.push(w.api.addAir('drone', 4000 + i * 80, -300 + i * 120, w.m1.id, 0));
    const hp = w.st.ships.filter(q => q.convoy).map(q => q.hp + ':' + q.speed.toFixed(2)); w.run(30 * 130);
    const by = {}; for (const e of ofType(w, 'airDown')) by[e.by] = (by[e.by] || 0) + 1;
    return { w, by, jam: ofType(w, 'airJam').length, hits: ofType(w, 'airHit').length, left: (w.st.air || []).length }; });
  { const g = raid('gun'), j = raid('jam'), l = raid('laser'), n = raid('none');
    parts.push([(g.by.gun || 0) >= 5 && !g.by.sea && !g.by.laser && !g.by.sam, 'the gun alone brings down ' + (g.by.gun || 0) + ' of 6 drones (' + g.hits + ' reached a ship)']);
    parts.push([(j.by.sea || 0) >= 5 && j.jam >= 5 && !j.by.gun && !j.by.laser, 'jamming alone makes ' + j.jam + ' of 6 drones lose their way and fall into the sea (' + (j.by.sea || 0) + ' fell; ' + j.hits + ' reached a ship)']);
    parts.push([(l.by.laser || 0) >= 4 && !l.by.gun && !l.by.sea, 'the laser alone burns ' + (l.by.laser || 0) + ' of 6 drones, one at a time (' + l.hits + ' reached a ship)']);
    parts.push([n.hits === 6 && Object.keys(n.by).length === 0 && n.left === 0, 'with every layer off all 6 drones strike (' + n.hits + ' air hits) and none is brought down']); }
  // the laser takes one drone at a time: at no step does one escort hold more than one drone
  { const w = world(5, { lT: 1e9 }); keep(A, () => { A.gun.drone = 0; A.jam.p = 0; for (let i = 0; i < 8; i++) w.api.addAir('drone', 4000 + i * 60, -200 + i * 60, w.m1.id, 0); let worst = 0;
      w.run(30 * 60, () => { const c = {}; for (const d of w.st.air || []) if (d.laserBy) c[d.laserBy] = (c[d.laserBy] || 0) + 1; worst = Math.max(worst, ...Object.values(c), 0); });
      parts.push([worst === 1, 'the laser holds one drone at a time on each escort (the most at once: ' + worst + ')']); }); }
  // an escort put out of action while its laser holds a drone lets go of it, and another escort may take it
  { const w = world(5, { lT: 1e9 }); keep(A, () => { A.gun.drone = 0; A.jam.p = 0; A.laser.time = 1e9; const d = w.api.addAir('drone', 1500, 0, w.m1.id, 0); d.seen = true; d.at = 0;
      let held = 0; w.run(30 * 10, () => { if (d.laserBy) { held = d.laserBy; return false; } }); const e = w.st.ships.find(q => q.id === held); if (e) e.out = true; w.run(3);
      parts.push([!!e && d.laserBy !== held && !!d.laserBy && w.st.ships.find(q => q.id === d.laserBy && !q.out), 'an escort put out of action while its laser holds a drone lets go of it, and the other escort takes it (held by ' + (e && e.kind) + ', now ' + ((w.st.ships.find(q => q.id === d.laserBy) || {}).kind || 'nobody') + ')']); }); }
  // order: a drone that the gun and the laser could both take within the same second is credited to the gun (the first layer that succeeds ends it)
  { const w = world(5, { lT: 1e9 }); keep(A, () => { A.gun.drone = 1; A.jam.p = 1; A.laser.time = 0; for (let i = 0; i < 4; i++) w.api.addAir('drone', 1800 + i * 40, -50 + i * 60, w.m1.id, 0);
      for (const d of w.st.air) { d.seen = true; d.at = 0; } w.st.t = 9.99; w.step(); w.run(60);
      const by = {}; for (const e of ofType(w, 'airDown')) by[e.by] = (by[e.by] || 0) + 1;
      parts.push([(by.gun || 0) === 4 && !by.laser && !ofType(w, 'airJam').length, 'with the gun, jamming and the laser all sure to work on the same drones, each is credited to the gun alone (' + JSON.stringify(by) + ', ' + ofType(w, 'airJam').length + ' jammed)']); }); }
  // 3. defence missiles only ever at a raider missile, from the frigate's own count; the boat's lists are never touched
  { const w = world(7, { lT: 1e9 }), f = w.f; const sam0 = f.sam; kinds.t = {}; let shotsBad = 0, boat = 0;
    for (let i = 0; i < 6; i++) { const d = w.api.addAir('drone', 6500 + i * 60, -300 + i * 100, w.m1.id, 0); kinds.t[d.id] = 'drone'; }
    for (let i = 0; i < 3; i++) { const d = w.api.addAir('amsl', 8500 + i * 400, -200 + i * 200, w.m1.id, 0); kinds.t[d.id] = 'amsl'; }
    w.run(30 * 100, () => { for (const sh of w.st.airShots || []) if (kinds.t[sh.m] !== 'amsl') shotsBad++; if (w.st.shots.length || w.st.missiles.length) boat++; });
    const fires = ofType(w, 'airSamFire');
    parts.push([fires.length >= 1 && shotsBad === 0 && fires.every(e => kinds.t[e.id] === 'amsl') && sam0 - f.sam === fires.length && boat === 0,
      'in a raid of 6 drones and 3 missiles the frigate fired ' + fires.length + ' defence missile(s), every one at a raider missile, none at a drone; its count fell from ' + sam0 + ' to ' + f.sam + '; the boat\'s missile and defence lists stayed empty']);
    const d2 = world(7, { lT: 1e9 }); for (let i = 0; i < 10; i++) d2.api.addAir('drone', 5000 + i * 60, -300 + i * 70, d2.m1.id, 0); const s2 = d2.f.sam; d2.run(30 * 90);
    parts.push([ofType(d2, 'airSamFire').length === 0 && d2.f.sam === s2 && !d2.st.airShots, 'against 10 drones alone the frigate fired no defence missile (' + d2.f.sam + ' of ' + s2 + ' left)']); }
  // 4. air damage is a record of its own: it never changes hit points or speed. The raid world and a twin without a raid keep every convoy ship's numbers equal at every step.
  { const A1 = world(9, { lT: 1 }), B1 = world(9, { lT: 1e9 }); let diff = 0, steps = 0, first = '';
    keep(A, () => { A.gun.drone = 0; A.gun.msl = 0; A.jam.p = 0; A.laser.range = 0; A1.f.sam = 0; B1.f.sam = 0;
      const row = w => JSON.stringify(w.st.ships.filter(q => q.convoy).map(q => { const o = Object.assign({}, q); delete o.airHits; return o; }));
      for (let i = 0; i < 30 * 200; i++) { A1.step(); B1.step(); steps++; if (row(A1) !== row(B1)) { diff++; if (!first) first = 't ' + A1.st.t.toFixed(1); } } });
    const hitsOn = ofType(A1, 'airHit'), marked = A1.st.ships.filter(q => q.airHits > 0);
    parts.push([hitsOn.length >= 5 && marked.length >= 1 && diff === 0 && A1.st.ships.filter(q => q.convoy).every(q => q.hp === q.max && !q.out),
      'with every layer off, ' + hitsOn.length + ' strikes marked ' + marked.length + ' convoy ship(s) air-damaged (' + marked.map(q => q.kind + ' ' + q.airHits).join(', ') + '); in ' + steps + ' steps every convoy ship\'s hit points, speed, position and course matched the twin with no raid exactly (' + diff + ' differences' + (first ? ', first at ' + first : '') + '); none was put out of action']);
    parts.push([!B1.st.ships.some(q => 'airHits' in q), 'a ship never struck from the air carries no air-damage record']); }
  // 5. sound never classifies the raider beyond merchant; a close look through the periscope reveals it
  { const w = world(11, { lT: 1e9, raider: [0, 3000] }), p = w.p, r = w.rd; r.speed = 0; r.wp = []; let leak = 0, cls = new Set(), idAt = -1;
    const hold = dx => { r.x = 0; r.z = 3000; p.x = r.x + dx; p.z = r.z; p.depth = V.periscope; p.speed = 0; p.h = Math.PI; };
    const look = () => { const txt = JSON.stringify([w.st.contacts, w.st.tracks, w.ev]); if (/raider/.test(txt) && !r.rev) leak++; for (const c of w.st.contacts) if (c.id === r.id && c.cls) cls.add(c.cls); };
    // 1. listening only, mast down, 3,000 m off, for ten minutes
    for (let i = 0; i < 30 * 600; i++) { hold(3000); w.step({ throttle: 0, depthCmd: V.periscope, mast: false }); look(); if (idAt < 0 && r.ident >= 1) idAt = w.st.t; }
    const listened = { ident: r.ident, rev: r.rev, cls: [...cls].join('/') };
    // 2. the mast up at 3,500 m: in sight, classified a merchant by sight, but not revealed
    for (let i = 0; i < 30 * 40; i++) { hold(3500); w.step({ throttle: 0, depthCmd: V.periscope, mast: true }); look(); }
    const far = { rev: r.rev, sighted: r.sighted, cls: [...cls].join('/'), kinds: ofType(w, 'sighted').concat(ofType(w, 'classified')).map(e => e.kind).join() };
    // 3. the mast up at 1,500 m: revealed
    const n0 = w.ev.length; for (let i = 0; i < 30 * 12; i++) { hold(1500); w.step({ throttle: 0, depthCmd: V.periscope, mast: true }); look(); }
    const c3 = w.st.contacts.find(c => c.id === r.id), k3 = w.st.tracks.find(k => k.id === r.id), cl = w.ev.slice(n0).filter(e => e.type === 'classified' && e.kind === 'raider');
    parts.push([listened.ident >= 1 && listened.cls === 'merchant' && !listened.rev && idAt > 0, 'listening for ten minutes from 3,000 m, the raider is classified (after ' + idAt.toFixed(0) + ' s) as a ' + listened.cls + ' and never as more (revealed: ' + listened.rev + ')']);
    parts.push([!far.rev && far.sighted && !/raider/.test(far.kinds) && far.cls === 'merchant', 'seen through the periscope from 3,500 m it is still only a merchant (sighted ' + far.sighted + ', revealed ' + far.rev + ', classes heard ' + far.cls + ')']);
    parts.push([r.rev && c3 && c3.cls === 'raider' && k3 && k3.cls === 'raider' && cl.length === 1, 'a look within ' + V.raider.reveal + ' m (here 1,500 m) reveals it: its contact and track are now a raider, announced once (' + cl.length + ')']);
    // a first look from inside the reveal range: the sighting itself names the raider, never a merchant first
    { const v = world(11, { lT: 1e9, raider: [0, 3000] }), q = v.rd, pp = v.p; q.speed = 0; q.wp = [];
      for (let i = 0; i < 30 * 8; i++) { q.x = 0; q.z = 3000; pp.x = 1500; pp.z = 3000; pp.depth = V.periscope; pp.speed = 0; pp.h = Math.PI; v.step({ throttle: 0, depthCmd: V.periscope, mast: true }); }
      const sg = ofType(v, 'sighted').filter(e => e.ship === q.id).map(e => e.kind);
      parts.push([q.rev && sg.length === 1 && sg[0] === 'raider', 'a first look from 1,500 m reveals it before the sighting is announced, so the sighting names it a raider (' + sg.join() + ')']); }
    parts.push([leak === 0, 'before the look, no contact, track or event of the whole run (about ' + Math.round(w.ev.length) + ' events) says "raider" (' + leak + ' steps that did)']); }
  // 6. a hit on an unrevealed raider brings no neutral penalty: a torpedo, and one of the boat\'s missiles
  { const sim = createSim({ mission: 'firstblood', seed: 4 }), st = sim.state, p = st.player;
    for (const q of st.ships) { q.x = 60000; q.z = 60000; q.wp = [{ x: 160000, z: 60000 }]; q.wi = 0; } for (const h of st.helos) h.fuel = 1e9;
    const r = sim.api.addShip({ kind: 'raider', x: 0, z: -3000, h: 0, wp: [], lT: 1e9 }); r.speed = 0; let hit = null, was = null; p.x = 0; p.z = r.z + 600; p.h = Math.PI / 2;
    for (let i = 0; i < 30 * 120 && !hit; i++) { r.x = 0; r.z = -3000; r.speed = 0; if (st.t < 0.1) was = { rev: r.rev, ident: r.ident }; sim.step(STEP, { throttle: 0, depthCmd: 20, fire: st.t > 1 && st.t < 1.2 }); for (const e of sim.events) if (e.type === 'hit') hit = e; sim.events.length = 0; }
    parts.push([hit && hit.kind === 'raider' && !hit.neutral && r.out && st.stats.neutral === 0 && st.stats.hits === 1 && !r.scored && !was.rev && !st.over,
      'one torpedo of the boat\'s puts an unrevealed raider out of action (hit points ' + (hit ? hit.hp : '?') + '); no neutral ship counted (' + st.stats.neutral + '), the hit counted for the boat (' + st.stats.hits + '), the mission goes on']);
    const w = mWorld(5, { plain: true, range: 5000, weapon: 1 }), t = w.tgt; Object.assign(t, { kind: 'raider', like: 'merchant', rev: false, hp: 1, max: 1, lT: 1e9, n: 0 }); w.load('MMMMMMMM'); w.exact(); const ids = w.fire(1); w.run(90);
    const mh = w.ev.find(e => e.type === 'hit');
    parts.push([ids[0] > 0 && mh && mh.weapon === 'missile' && mh.kind === 'raider' && !mh.neutral && t.out && w.st.stats.neutral === 0, 'one missile of the boat\'s puts it out of action as well (' + (mh ? 'hit ' + mh.where : 'no hit') + '; neutral ships counted ' + w.st.stats.neutral + ')']); }
  // 7. only the boat's weapons ever strike it: an Archer's torpedo that runs through its hull passes by, the boat's own torpedo on the same run hits
  { const run = side => { const w = world(2, { lT: 1e9, raider: [0, -3000] }), st = w.st, r = w.rd; r.speed = 0; r.wp = []; const a = w.arch;
      const t = { id: 880001, side, phase: 'search', x: -400, z: -3000, depth: V.torp.depth, alt: 0, h: 0, speed: V.torp.speed, vy: 0, run: 1000, st: 0, life: 90, target: 0, pod: 0, spin: 1, wire: false, lock: 0, bait: 0, seen: [], tx: 0, tz: 0,
        launch: 1, enable: V.torp.enable, max: 1e9, deep: false, climbAt: 0, pat: 0, aimed: false, gyro: 0, aimRun: 1e9, base: 0, sw: 1, circ: 0, circled: false, patOn: false, again: 0, rej: [], from: 0, pref: false, goto: false, transT: 0 };
      if (side) t.owner = a.id; st.torps.push(t); w.run(30 * 30, () => { r.x = 0; r.z = -3000; r.speed = 0; }); return { out: r.out, hp: r.hp }; };
    const foe = run(1), mine = run(0); parts.push([!foe.out && foe.hp === 1 && mine.out, 'an Archer\'s torpedo runs through the raider\'s hull and does nothing (out of action: ' + foe.out + '); the boat\'s torpedo on the same run puts it out of action (' + mine.out + ')']); }
  // 8. bad input and half-finished work
  { const w = world(6, { lT: 1e9 }); keep(A, () => { A.gun.drone = 0; A.jam.p = 0; A.laser.range = 0; w.f.sam = 0;
      const d = w.api.addAir('drone', 3000, 0, w.m2.id, 0), m = w.api.addAir('amsl', 3500, 200, w.m2.id, 0); w.run(5);
      w.m2.out = true; w.run(3); const re = w.st.air.map(q => q.tgt), ok = re.length === 2 && re.every(t => { const T = w.st.ships.find(q => q.id === t); return T && T.convoy && !T.out; });
      parts.push([ok, 'a target gone (a convoy merchant put out of action): what was sent at it picks the nearest convoy ship still in action (' + re.map(t => (w.st.ships.find(q => q.id === t) || {}).kind).join(', ') + ')']);
      for (const q of w.st.ships) if (q.convoy) q.out = true; w.run(3); const ev = ofType(w, 'airDown').filter(e => e.by === 'ditch');
      parts.push([ev.length === 2 && !w.st.air.length && !hasNaN(w.st), 'with no convoy ship left in action, what is in the air ditches (' + ev.length + ' ditched, ' + w.st.air.length + ' left, no NaN in the state)']); }); }
  { const w = world(6, { lT: 1 }); w.run(30 * 40); const air = w.st.air || [], n = air.length; w.api.end('win', 'test'); const pos = JSON.stringify(air.map(d => [d.x, d.z])), hits = w.st.ships.map(q => q.airHits || 0).join(); w.run(30 * 30, null, { throttle: 0, depthCmd: 60 });
    const nowPos = JSON.stringify((w.st.air || []).map(d => [d.x, d.z])), nowHits = w.st.ships.map(q => q.airHits || 0).join();
    parts.push([n > 0 && w.st.over && pos === nowPos && hits === nowHits, 'the mission ending mid-raid stops everything in the air (' + n + ' in the air at the end: none moved, struck or was shot down in the 30 s after)']); }
  // 9. the MRCV's jamming: a launch gap stretched within V.raider.jamR of the MRCV, not beyond
  { const count = (near, seed) => { const w = world(seed, { lT: 1 }); w.r.x = w.rd.x + (near ? -3000 : -6500); w.r.z = w.rd.z; w.r.speed = 0; w.r.wp = [{ x: 1e6, z: 0 }]; w.f.x = w.rd.x - 6000; w.f.z = w.rd.z - 400; w.f.wp = [{ x: 1e6, z: 0 }]; w.f.speed = 0;
      w.run(30 * 400, () => { if (w.st.air) w.st.air.length = 0; w.rd.x = 6000; w.rd.z = 0; w.rd.speed = 0; w.rd.wp = []; w.m1.x = 3000; w.m1.z = 0; w.m1.speed = 0; w.m1.wp = [{ x: 1e6, z: 0 }]; w.m2.x = 3000; w.m2.z = 300; w.m2.speed = 0; w.m2.wp = [{ x: 1e6, z: 0 }]; w.r.x = w.rd.x + (near ? -3000 : -6500); w.r.z = 0; w.f.x = w.rd.x - 6000; });
      return w.rd.n; };
    let a = 0, b = 0; for (let s = 1; s <= 6; s++) { a += count(true, s); b += count(false, s); }
    parts.push([a > 0 && b / a > 1.8 && b / a < 3.2, 'an MRCV within ' + V.raider.jamR + ' m stretches the raider\'s launch gap: ' + a + ' launches in 6 runs of 400 s with it near, ' + b + ' with it far (' + (b / a).toFixed(1) + ' times; the set stretch is ' + V.raider.jamK + ')']); }
  // 10. the captain's view in the state: a thing is reported only once an escort sees it, and a launch is an area, never the ship
  { const w = world(8, { lT: 1 }); for (const q of [w.f, w.r]) { q.x = -90000; q.z = 20000; q.speed = 0; q.wp = [{ x: -1e6, z: 20000 }]; }
    // a convoy merchant stays in the raider's reach, so it really launches; only the escorts are far away
    w.run(30 * 60, () => { w.m1.x = w.rd.x - 3000; w.m1.z = w.rd.z; w.m1.speed = 0; w.m1.wp = [{ x: 1e6, z: w.rd.z }]; });
    parts.push([w.rd.n > 0 && !(w.st.airMarks && w.st.airMarks.length) && !ofType(w, 'airLaunch').length, 'a launch no escort is within ' + V.raider.area.see + ' m of is never reported (' + w.rd.n + ' launches, ' + ofType(w, 'airLaunch').length + ' reports)']);
    // the raid itself, watched step by step: what reaches the captain never leads back to the raider
    const v = world(8, { lT: 1 }); let minMark = 1e9, minShown = 1e9, shownFar = 1e9, shownSeen = 0, seenFar = 1e9, evIdx = 0, evSeen = 0, evFar = 1e9;
    v.run(30 * 90, () => {
      const rd = v.rd; for (const m of v.st.airMarks || []) minMark = Math.min(minMark, Math.hypot(m.x - rd.x, m.z - rd.z));
      for (const d of v.st.air || []) { if (d.shown) { shownSeen++; minShown = Math.min(minShown, Math.hypot(d.x - rd.x, d.z - rd.z)); shownFar = Math.min(shownFar, Math.hypot(d.x - d.x0, d.z - d.z0)); if (!d.seen) shownFar = -1; } }
      for (; evIdx < v.ev.length; evIdx++) { const e = v.ev[evIdx]; if (e.type !== 'airSeen') continue; evSeen++; const d = (v.st.air || []).find(q => q.id === e.id); if (d) evFar = Math.min(evFar, Math.hypot(d.x - d.x0, d.z - d.z0)); }
    });
    const L = ofType(v, 'airLaunch'), seenAir = (v.st.air || []).filter(d => d.seen).length, shownAir = (v.st.air || []).filter(d => d.shown).length, mm = v.st.airMarks || [];
    parts.push([L.length >= 2 && L.every(e => e.r === V.raider.area.r) && !L.some(e => 'ship' in e || 'id' in e) && mm.length >= 1, 'launches reach the captain as an area ' + V.raider.area.r + ' m wide with no ship named (' + L.length + ' reports, ' + mm.length + ' still on the plot; ' + seenAir + ' of ' + (v.st.air || []).length + ' things in the air reported by an escort, ' + shownAir + ' shown)']);
    parts.push([minMark >= V.raider.area.off * V.raider.area.lo - V.raider.speed * V.raider.area.life && minMark >= 140 && V.raider.area.off * V.raider.area.lo - 5.5 * V.raider.area.life >= 140 && shownSeen > 0 && minShown >= 140,
      'over 90 s, at every step, no launch-area centre lies within 140 m of the raider (the nearest was ' + minMark.toFixed(0) + ' m: the centre is at least ' + V.raider.area.off * V.raider.area.lo + ' m off at launch and the raider moves ' + (5.5 * V.raider.area.life).toFixed(0) + ' m in the ' + V.raider.area.life + ' s it lasts), and no shown thing in the air is within 140 m of it (' + minShown.toFixed(0) + ' m over ' + shownSeen + ' shown steps)']);
    parts.push([V.air.shown >= 1500 && evSeen >= 1 && evFar >= V.air.shown - 1 && shownFar >= V.air.shown - 1,
      'nothing in the air is shown (on the plot, or reported to the captain as seen) until it is ' + V.air.shown + ' m from where it was launched: ' + evSeen + ' reports, the first at ' + evFar.toFixed(0) + ' m, and every shown thing at least ' + shownFar.toFixed(0) + ' m out, each also reported by an escort']);
    // a thing seen by an escort but still close to its launch is not shown
    const near = world(8, { lT: 1e9 }), nd = near.api.addAir('drone', near.f.x + 3000, near.f.z, near.m1.id, near.rd.id); near.run(30 * 3);
    parts.push([nd.seen === true && nd.shown === false && !ofType(near, 'airSeen').length, 'an escort has a drone on radar 3 s after it was launched 3,000 m from the frigate, and it is not shown (seen ' + nd.seen + ', shown ' + nd.shown + ', ' + ofType(near, 'airSeen').length + ' reports)']); }
  // 11. fuel: a thing in the air that never reaches its target ditches, and its place is free again
  keep(A, () => { const w = world(5, { lT: 1e9 }); A.gun.drone = 0; A.gun.msl = 0; A.jam.p = 0; A.laser.range = 0; w.f.sam = 0; const T = w.m1;
    const turn = (A.msl.speed / 1.2), ms = [];       // a missile at 210 m/s turns no tighter than this circle (m): a ship inside it can be circled, never struck
    for (let i = 0; i < V.raider.cap; i++) { const d = w.api.addAir('amsl', T.x - 40, T.z + 120, T.id, w.rd.id); d.h = SIM.wrap(SIM.bearing(d.x, d.z, T.x, T.z) + Math.PI / 2); ms.push(d); }
    const run = n => w.run(n, () => { T.speed = 0; for (const q of [w.m2, w.f, w.r]) q.speed = 0; });
    run(30 * 10); const alive10 = (w.st.air || []).length, full = w.st.air && w.st.air.length >= V.raider.cap, lock = w.rd.n; w.rd.lT = 0; w.step(); const blocked = w.rd.n === lock; w.rd.lT = 1e9;
    run(30 * (A.msl.fuel + 5)); const gone = !w.st.air || w.st.air.length === 0, ditched = ofType(w, 'airDown').filter(e => e.by === 'ditch').length, hits = ofType(w, 'airHit').length;
    w.rd.lT = 0; run(1); const launched = w.rd.n > lock;
    parts.push([full && alive10 === V.raider.cap && blocked && gone && ditched === V.raider.cap && hits === 0 && launched,
      V.raider.cap + ' missiles sent at a ship from a place inside their turn circle (' + turn.toFixed(0) + ' m) circle it without a strike: still ' + alive10 + ' in the air after 10 s, the raider held at the cap (' + (blocked ? 'no launch' : 'launched') + '); within the fuel of ' + A.msl.fuel + ' s all ' + ditched + ' ditched (' + hits + ' strikes) and the air is empty (' + gone + '), so the raider launches again (' + launched + ')']); });
  check('raider', parts, parts.length + ' rules hold');
}
if (mLines.length) { console.log('Missile balance over 200 seeds (the fixed scene of section 5; every layer counted together):'); for (const l of mLines) console.log(l); }
if (table.length && mRandom.mFire !== undefined) { const q = k => mRandom[k] || 0;
  console.log('Missiles in the 1,200 random games of the six missions (the scripted players fire torpedoes only): ' + q('mFire') + ' launched; they ended as hit ' + q('m:hit') + ', shot down ' + (q('m:sam') + q('m:gun')) + ' (' + q('m:sam') + ' by a defence missile, ' + q('m:gun')
    + ' by the gun), decoyed ' + q('m:decoyed') + ', missed ' + q('m:missed') + ', still in flight when the game ended ' + (q('mFire') - q('m:hit') - q('m:sam') - q('m:gun') - q('m:decoyed') - q('m:missed'))
    + '. Launches refused for the solution: ' + (q('no:none') + q('no:grade') + q('no:range') + q('no:other')) + ' (no fit ' + q('no:none') + ', graded None ' + q('no:grade') + ', graded Poor or better but with no range ' + q('no:range') + ', refitted in the same step ' + q('no:other') + ')'); }
if (table.length) console.log('Wins % scripted/random over 40 seeds: ' + table.join(', '));
console.log((failed ? failed + ' check(s) FAILED' : 'All checks passed') + ' in ' + ((Date.now() - t0) / 1000).toFixed(1) + ' s');
process.exit(failed ? 1 : 0);
