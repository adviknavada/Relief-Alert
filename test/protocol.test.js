const assert = require("node:assert/strict");
const test = require("node:test");
const {
  SimulatedPhone,
  createAlert,
  createCancel,
} = require("../dist/protocol.js");

function alertFrom(senderId, totalResponders) {
  return createAlert({
    senderId,
    lat: 1.2,
    lon: 3.4,
    emergencyType: "test",
    totalResponders,
  });
}

test("broadcast relays through the L-M-R chain", () => {
  const left = new SimulatedPhone("L");
  const middle = new SimulatedPhone("M");
  const right = new SimulatedPhone("R");
  left.connect(middle);
  middle.connect(right);

  const alert = alertFrom("L", 2);
  left.broadcast(alert);

  assert.equal(left.alertLog.length, 1);
  assert.equal(middle.alertLog.length, 1);
  assert.equal(right.alertLog.length, 1);
  assert.equal(right.alertLog[0].id, alert.id);
});

test("seen-list prevents a relay loop between two phones", () => {
  const left = new SimulatedPhone("L");
  const middle = new SimulatedPhone("M");
  left.connect(middle);

  left.broadcast(alertFrom("L", 2));

  assert.equal(left.alertLog.length, 1);
  assert.equal(middle.alertLog.length, 1);
});

test("a cancel received before its alert blocks a late alert rebroadcast", () => {
  const left = new SimulatedPhone("L");
  const middle = new SimulatedPhone("M");
  const right = new SimulatedPhone("R");
  left.connect(middle);

  const alert = alertFrom("L", 2);
  left.broadcast(alert);
  middle.connect(right);
  left.broadcast(createCancel({ alert, senderId: "L" }));

  assert.equal(right.alertLog.length, 0);
  right.receive(alert);
  assert.equal(right.alertLog.length, 0);
});

test("a second alert from the same sender ten minutes later is accepted", () => {
  const sender = new SimulatedPhone("L");
  const receiver = new SimulatedPhone("M");
  sender.connect(receiver);

  const first = alertFrom("L", 1);
  sender.broadcast(first);

  const second = alertFrom("L", 1);
  second.createdAt = new Date(first.createdAt.getTime() + 10 * 60 * 1000);
  second.expiresAt = new Date(second.createdAt.getTime() + 3 * 60 * 60 * 1000);
  sender.broadcast(second);

  assert.notEqual(first.id, second.id);
  assert.equal(receiver.alertLog.length, 2);
});

test("expired seen and clear entries are purged", () => {
  const phone = new SimulatedPhone("L");
  const alert = alertFrom("L", 1);
  phone.broadcast(alert);
  const cancel = createCancel({ alert, senderId: "L" });
  phone.broadcast(cancel);

  const afterExpiry = new Date(Date.now() + 3 * 60 * 60 * 1000 + 1000);
  phone.purgeExpired(afterExpiry);

  const rebroadcast = {
    ...alert,
    createdAt: afterExpiry,
    expiresAt: new Date(afterExpiry.getTime() + 3 * 60 * 60 * 1000),
  };
  phone.receive(rebroadcast);

  assert.equal(phone.alertLog.length, 2);
});
