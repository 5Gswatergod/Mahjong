import { describe, expect, it } from "vitest";
import { buildWall, canWin, createTileFromKey, decomposeWinningHand } from "../src/index.js";
import type { Meld } from "@taiwan-mahjong/shared";

describe("bounded boolean hand cache", () => {
  it("matches uncached decompositions across permutations and exposed group counts", () => {
    const wall = buildWall();
    let seed = 123456;
    const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
    for (let groups = 0; groups <= 5; groups++) {
      const melds: Meld[] = Array.from({ length: groups }, (_, index) => ({ id: `test-${index}`, type: "pong", tiles: [0, 1, 2].map((copy) => createTileFromKey("characters:1", copy)), concealed: false }));
      for (let sample = 0; sample < 40; sample++) {
        const shuffled = [...wall];
        for (let i = shuffled.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!]; }
        const hand = shuffled.filter((tile) => tile.kind !== "flower").slice(0, (5 - groups) * 3 + 2);
        const expected = decomposeWinningHand(hand, melds).length > 0;
        expect(canWin(hand, melds)).toBe(expected);
        expect(canWin([...hand].reverse(), melds)).toBe(expected);
      }
    }
  });
});
