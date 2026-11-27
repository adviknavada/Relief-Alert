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

class CountingPhone extends SimulatedPhone {
  transmissionCount = 0;

  transmit(message) {
    this.transmissionCount++;
    super.transmit(message);
  }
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

test("A reaches E when the lower-hop copy arrives first", () => {
  const a = new SimulatedPhone("A");
  const b = new SimulatedPhone("B");
  const c = new SimulatedPhone("C");
  const d = new SimulatedPhone("D");
  const e = new SimulatedPhone("E");

  a.connect(b);
  b.connect(c);
  c.connect(d);
  d.connect(e);
  a.connect(c); // B is in A's neighbor list before C.

  const alert = alertFrom("A", 3);
  a.broadcast(alert);

  assert.equal(e.alertLog.length, 1);
  assert.equal(e.alertLog[0].id, alert.id);
});

test("two phones exchange only a small finite number of transmissions", () => {
  const left = new CountingPhone("L");
  const right = new CountingPhone("R");
  left.connect(right);

  left.broadcast(alertFrom("L", 3));

  const totalTransmissions = left.transmissionCount + right.transmissionCount;
  assert.equal(totalTransmissions, 2);
  assert.ok(totalTransmissions <= 2);
  assert.equal(left.alertLog.length, 1);
  assert.equal(right.alertLog.length, 1);
});

test("a lower-hop copy arriving later is dropped without relaying", () => {
  const receiver = new CountingPhone("B");
  const neighbor = new CountingPhone("C");
  receiver.connect(neighbor);

  const higherHopCopy = alertFrom("A", 3);
  receiver.receive(higherHopCopy);
  const transmissionsAfterHigherCopy = receiver.transmissionCount;

  receiver.receive({ ...higherHopCopy, hopLimit: 2 });

  assert.equal(receiver.transmissionCount, transmissionsAfterHigherCopy);
  assert.equal(receiver.alertLog.length, 1);
  assert.equal(neighbor.alertLog.length, 1);
});

test("relaying an improved copy does not duplicate alert-log entries", () => {
  const a = new SimulatedPhone("A");
  const b = new SimulatedPhone("B");
  const c = new SimulatedPhone("C");
  const d = new SimulatedPhone("D");

  a.connect(b);
  b.connect(c);
  c.connect(d);
  a.connect(c);

  const alert = alertFrom("A", 3);
  a.broadcast(alert);

  for (const phone of [a, b, c, d]) {
    assert.equal(phone.alertLog.filter((entry) => entry.id === alert.id).length, 1);
  }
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
