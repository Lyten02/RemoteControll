import { assertResettable, SessionForkReservations } from "../../src/application/sessionControllerActivation.js";

it("rejects soft reset while a turn is streaming or queued", () => {
  expect(() => assertResettable({ streaming: true, currentTurnId: "turn", queue: [] } as never))
    .toThrow("Новый контекст недоступен");
  expect(() => assertResettable({ streaming: false, queue: [{ id: "queued" }] } as never))
    .toThrow("Новый контекст недоступен");
  expect(() => assertResettable(undefined)).not.toThrow();
});

it("requires a fully inactive source before reserving a fork snapshot", () => {
  const reservations = new SessionForkReservations();
  expect(() => reservations.reserve("session", new Map([["session", {} as never]]))).toThrow("must be inactive");
  const reservation = reservations.reserve("session", new Map()); reservation.release();
  expect(() => reservations.reserve("session", new Map())).not.toThrow();
});
