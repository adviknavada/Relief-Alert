const assert = require("node:assert/strict");
const test = require("node:test");
const {
  DEFAULT_HOP_LIMIT,
  SimulatedPhone,
  createAlert,
  createCancel,
} = require("../dist/protocol.js");

function alertFrom(senderId) {
  return createAlert({
    senderId,
    lat: 1.2,
    lon: 3.4,
    emergencyType: "test",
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

  const alert = alertFrom("L");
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

  const alert = { ...alertFrom("A"), hopLimit: 3 };
  a.broadcast(alert);

  assert.equal(e.alertLog.length, 1);
  assert.equal(e.alertLog[0].id, alert.id);
});

test("two phones exchange only a small finite number of transmissions", () => {
  const left = new CountingPhone("L");
  const right = new CountingPhone("R");
  left.connect(right);

  left.broadcast(alertFrom("L"));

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

  const higherHopCopy = { ...alertFrom("A"), hopLimit: 3 };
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

  const alert = alertFrom("A");
  a.broadcast(alert);

  for (const phone of [a, b, c, d]) {
    assert.equal(phone.alertLog.filter((entry) => entry.id === alert.id).length, 1);
  }
});

test("the default hop limit reaches phone 25 but not phone 26", () => {
  const sender = new SimulatedPhone("A");
  const chain = Array.from({ length: 29 }, (_, index) => new SimulatedPhone(`phone${index + 1}`));
  sender.connect(chain[0]);
  for (let index = 0; index < chain.length - 1; index++) {
    chain[index].connect(chain[index + 1]);
  }

  const alert = alertFrom("A");
  assert.equal(alert.hopLimit, DEFAULT_HOP_LIMIT);
  sender.broadcast(alert);

  assert.equal(chain[24].alertLog.length, 1);
  assert.equal(chain[25].alertLog.length, 0);
});

test("a cancel received before its alert blocks a late alert rebroadcast", () => {
  const left = new SimulatedPhone("L");
  const middle = new SimulatedPhone("M");
  const right = new SimulatedPhone("R");
  left.connect(middle);

  const alert = alertFrom("L");
  alert.hopLimit = 2;
  left.broadcast(alert);
  middle.connect(right);
  const cancel = createCancel({ alert, senderId: "L" });
  assert.equal(cancel.hopLimit, DEFAULT_HOP_LIMIT);
  left.broadcast(cancel);

  assert.equal(right.alertLog.length, 0);
  right.receive(alert);
  assert.equal(right.alertLog.length, 0);
});

test("a second alert from the same sender ten minutes later is accepted", () => {
  const sender = new SimulatedPhone("L");
  const receiver = new SimulatedPhone("M");
  sender.connect(receiver);

  const first = alertFrom("L");
  sender.broadcast(first);

  const second = alertFrom("L");
  second.createdAt = new Date(first.createdAt.getTime() + 10 * 60 * 1000);
  second.expiresAt = new Date(second.createdAt.getTime() + 3 * 60 * 60 * 1000);
  sender.broadcast(second);

  assert.notEqual(first.id, second.id);
  assert.equal(receiver.alertLog.length, 2);
});

test("expired seen and clear entries are purged", () => {
  const phone = new SimulatedPhone("L");
  const alert = alertFrom("L");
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
