import { vi } from "vitest";

// Mock next/headers cookies()
vi.mock("next/headers", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/headers")>();
  const cookieStore = new Map<string, { value: string; options?: Record<string, unknown> }>();
  return {
    ...actual,
    cookies: vi.fn(() => ({
      get: vi.fn((name: string) => cookieStore.get(name)),
      set: vi.fn((name: string, value: string, options?: Record<string, unknown>) => {
        cookieStore.set(name, { value, options });
      }),
      delete: vi.fn((name: string) => {
        cookieStore.delete(name);
      }),
    })),
    __cookieStore: cookieStore,
  };
});

// Mock server-only to allow importing in test environment
vi.mock("server-only", () => ({}));
