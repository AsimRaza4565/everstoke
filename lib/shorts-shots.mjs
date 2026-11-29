// Which footage each section of a Short plays over (2026-11-29).
//
// Layout (owner go):
//   hook + point 1   → the topic-matched clip (the opening that decides
//                      swipe-away, and the thumbnail frame) — unchanged
//   points 2, 3, 4   → one different clip each, from the channel's own
//                      scenery list; a missing clip keeps the previous shot
//   closing          → continues the last shot
// No shot repeats and the opening is never touched. Pure, so it is unit-tested.

// sections in order: [hook, point 1, point 2, ..., closing]
// extraClips: scenery clips for points 2 onward; entries may be null.
export function planShortShots({ sectionCount, baseClip, extraClips = [] }) {
  const shots = [];
  let current = baseClip;
  let next = 0;
  for (let i = 0; i < sectionCount; i++) {
    const isClosing = i === sectionCount - 1;
    const takesNewShot = i >= 2 && !isClosing;
    if (takesNewShot) {
      if (extraClips[next]) current = extraClips[next];
      next++;
    }
    shots.push(current);
  }
  return shots;
}

// Number of scenery clips a Short needs: one for every point after the first.
export function sceneryClipCount(sectionCount) {
  return Math.max(0, sectionCount - 3);
}
