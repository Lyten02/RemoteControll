import { parseTasks } from "../../src/application/taskParser.js";

describe("parseTasks", () => {
  it("parses every supported list marker and multiline bodies", () => {
    expect(parseTasks("- alpha\r\n  details\n* beta\n1. gamma\n2) delta\n- [ ] epsilon"))
      .toEqual([
        { title: "alpha", body: "alpha\ndetails" },
        { title: "beta", body: "beta" },
        { title: "gamma", body: "gamma" },
        { title: "delta", body: "delta" },
        { title: "epsilon", body: "epsilon" },
      ]);
  });
  it("requires explicit paragraph mode", () => {
    expect(parseTasks("first paragraph\n\nsecond paragraph")).toEqual([]);
    expect(parseTasks("first paragraph\n\nsecond paragraph", { paragraphs: true }))
      .toEqual([{ title: "first paragraph", body: "first paragraph" },
        { title: "second paragraph", body: "second paragraph" }]);
  });
  it("omits empty and marker-only items", () => {
    expect(parseTasks("-\n*\n1.\n- [ ]\n- real")).toEqual([{ title: "real", body: "real" }]);
  });
});
