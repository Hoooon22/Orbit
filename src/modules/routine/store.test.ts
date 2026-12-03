import { describe, expect, it } from "vitest";
import { routineDay } from "./store";

describe("routineDay", () => {
  it("아침 9시 전은 아직 전날", () => {
    expect(routineDay(new Date(2026, 11, 3, 8, 59))).toBe("2026-12-02");
    expect(routineDay(new Date(2026, 11, 3, 0, 0))).toBe("2026-12-02");
  });

  it("9시부터 새 날", () => {
    expect(routineDay(new Date(2026, 11, 3, 9, 0))).toBe("2026-12-03");
    expect(routineDay(new Date(2026, 11, 3, 23, 59))).toBe("2026-12-03");
  });

  it("달·해가 바뀌는 날도 9시 기준", () => {
    expect(routineDay(new Date(2027, 0, 1, 3, 0))).toBe("2026-12-31");
  });
});
