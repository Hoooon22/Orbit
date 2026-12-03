import { describe, expect, it } from "vitest";
import { doneToday, routineDay } from "./store";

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

  // 체크는 "체크한 루틴 날짜"로 파일에 남고, 풀렸는지는 볼 때마다 지금 날짜와 비교해 정한다.
  // 그래서 앱이 꺼져 있던 동안 9시가 지나도(며칠이 지나도) 다시 켜면 풀려 있다.
  it("앱을 꺼 둔 채 다음 날 9시가 지나면 체크가 풀려 있다", () => {
    const checked = { id: "a", text: "운동", doneOn: routineDay(new Date(2026, 11, 3, 20, 0)) };
    expect(doneToday(checked, routineDay(new Date(2026, 11, 3, 23, 0)))).toBe(true); // 같은 날 밤
    expect(doneToday(checked, routineDay(new Date(2026, 11, 4, 8, 59)))).toBe(true); // 다음 날 9시 전
    expect(doneToday(checked, routineDay(new Date(2026, 11, 4, 9, 0)))).toBe(false); // 9시부터 풀림
    expect(doneToday(checked, routineDay(new Date(2026, 11, 9, 14, 0)))).toBe(false); // 며칠 뒤에 켜도
  });
});
