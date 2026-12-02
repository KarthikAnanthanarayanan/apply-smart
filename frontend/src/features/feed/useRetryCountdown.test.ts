import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useRetryCountdown } from "./useRetryCountdown";

describe("useRetryCountdown", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("counts down each second and retries once at zero", () => {
    const retry = vi.fn();
    const retryAt = Date.now() + 3000;
    const { result } = renderHook(() => useRetryCountdown(retryAt, retry));
    expect(result.current).toBe(3);
    act(() => void vi.advanceTimersByTime(1000));
    expect(result.current).toBe(2);
    act(() => void vi.advanceTimersByTime(2000));
    expect(result.current).toBe(0);
    expect(retry).toHaveBeenCalledTimes(1);
    act(() => void vi.advanceTimersByTime(5000));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("is idle without a retry time", () => {
    const retry = vi.fn();
    const { result } = renderHook(() => useRetryCountdown(null, retry));
    act(() => void vi.advanceTimersByTime(5000));
    expect(result.current).toBeNull();
    expect(retry).not.toHaveBeenCalled();
  });
});
