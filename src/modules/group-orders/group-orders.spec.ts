/**
 * Task 12.6: Unit tests for group order deadline logic.
 * Requirements: 8.4
 */

function determineOutcome(members: Array<{ status: string }>, minQty: number): "confirmed" | "cancelled" {
  const submitted = members.filter((m) => m.status === "submitted").length;
  return submitted >= minQty ? "confirmed" : "cancelled";
}

describe("Group order deadline logic", () => {
  it("confirms when submitted count >= minQty", () => {
    const members = [
      { status: "submitted" },
      { status: "submitted" },
      { status: "pending" },
    ];
    expect(determineOutcome(members, 2)).toBe("confirmed");
  });

  it("confirms when submitted count exactly equals minQty", () => {
    const members = [{ status: "submitted" }, { status: "submitted" }];
    expect(determineOutcome(members, 2)).toBe("confirmed");
  });

  it("cancels when submitted count < minQty", () => {
    const members = [{ status: "submitted" }, { status: "pending" }];
    expect(determineOutcome(members, 2)).toBe("cancelled");
  });

  it("cancels when no members submitted", () => {
    const members = [{ status: "pending" }, { status: "pending" }];
    expect(determineOutcome(members, 1)).toBe("cancelled");
  });

  it("cancels when group is empty", () => {
    expect(determineOutcome([], 1)).toBe("cancelled");
  });

  it("confirms when all members submitted", () => {
    const members = Array(5).fill({ status: "submitted" });
    expect(determineOutcome(members, 3)).toBe("confirmed");
  });
});
