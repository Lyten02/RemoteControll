import { ProjectSearchRegistry } from "../../src/telegram/projectSearchRegistry.js";

describe("ProjectSearchRegistry", () => {
  it("saves query and retrieves it by id", () => {
    const registry = new ProjectSearchRegistry(10_000);
    const id = registry.save("my-query");
    expect(typeof id).toBe("string");
    expect(id).toMatch(/^[a-f0-9]{8}$/);
    expect(registry.get(id)).toBe("my-query");
  });

  it("returns undefined for unknown id", () => {
    const registry = new ProjectSearchRegistry(10_000);
    expect(registry.get("deadbeef")).toBeUndefined();
  });

  it("expires query after TTL", () => {
    let now = 1_000;
    const originalNow = Date.now;
    Date.now = () => now;
    try {
      const registry = new ProjectSearchRegistry(5_000);
      const id = registry.save("ephemeral");
      expect(registry.get(id)).toBe("ephemeral");

      now += 6_000;
      expect(registry.get(id)).toBeUndefined();
    } finally {
      Date.now = originalNow;
    }
  });

  it("prunes expired queries on save", () => {
    let now = 1_000;
    const originalNow = Date.now;
    Date.now = () => now;
    try {
      const registry = new ProjectSearchRegistry(5_000);
      const id1 = registry.save("first");

      now += 6_000;
      const id2 = registry.save("second");
      expect(registry.get(id1)).toBeUndefined();
      expect(registry.get(id2)).toBe("second");
    } finally {
      Date.now = originalNow;
    }
  });
});
