const assert = require("node:assert/strict");
const test = require("node:test");
const {
  DEFAULT_HOP_LIMIT,
  SimulatedPhone,
  createAlert,
  createCancel,
  createResponding,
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

test("the sender counts five distinct responders", () => {
  const sender = new SimulatedPhone("S");
  const responders = Array.from(
    { length: 5 },
    (_, index) => new SimulatedPhone(`R${index + 1}`),
  );
  const alert = alertFrom("S");

  for (const responder of responders) {
    sender.connect(responder);
  }
  sender.broadcast(alert);
  for (const responder of responders) {
    responder.broadcast(createResponding({ alert, responderId: responder.id }));
  }

  assert.equal(sender.getResponderCount(alert.id), 5);
});

test("the same responder arriving by two paths counts once", () => {
  const sender = new SimulatedPhone("S");
  const responder = new SimulatedPhone("R");
  const leftPath = new SimulatedPhone("L");
  const rightPath = new SimulatedPhone("M");
  const alert = alertFrom("S");

  responder.connect(leftPath);
  leftPath.connect(sender);
  responder.connect(rightPath);
  rightPath.connect(sender);
  responder.broadcast(createResponding({ alert, responderId: responder.id }));

  assert.equal(sender.getResponderCount(alert.id), 1);
});

test("responding messages for cancelled alerts are dropped without relaying", () => {
  const sender = new SimulatedPhone("S");
  const clearedPhone = new CountingPhone("M");
  const responder = new SimulatedPhone("R");
  const downstream = new CountingPhone("D");
  const alert = alertFrom("S");
  sender.connect(clearedPhone);
  sender.broadcast(createCancel({ alert, senderId: "S" }));

  clearedPhone.connect(downstream);
  responder.connect(clearedPhone);
  const transmissionsBeforeAck = clearedPhone.transmissionCount;
  responder.broadcast(createResponding({ alert, responderId: responder.id }));

  assert.equal(clearedPhone.getResponderCount(alert.id), 0);
  assert.equal(downstream.getResponderCount(alert.id), 0);
  assert.equal(clearedPhone.transmissionCount, transmissionsBeforeAck);
});

test("responding is counted and relayed even before the alert arrives", () => {
  const sender = new SimulatedPhone("S");
  const responder = new SimulatedPhone("R");
  const middle = new SimulatedPhone("M");
  const far = new SimulatedPhone("F");
  const alert = alertFrom("S");

  responder.connect(middle);
  middle.connect(far);
  responder.broadcast(createResponding({ alert, responderId: responder.id }));

  assert.equal(middle.getResponderCount(alert.id), 1);
  assert.equal(far.getResponderCount(alert.id), 1);
  assert.equal(middle.alertLog.length, 0);
  assert.equal(far.alertLog.length, 0);

  sender.connect(middle);
  sender.broadcast(alert);

  assert.equal(middle.getResponderCount(alert.id), 1);
  assert.equal(far.getResponderCount(alert.id), 1);
  assert.equal(middle.alertLog[0].id, alert.id);
  assert.equal(far.alertLog[0].id, alert.id);
});

test("responder entries are purged when the alert expires", () => {
  const phone = new SimulatedPhone("M");
  const alert = alertFrom("S");
  phone.receive(createResponding({ alert, responderId: "R" }));

  assert.equal(phone.getResponderCount(alert.id), 1);
  phone.purgeExpired(new Date(alert.expiresAt.getTime() + 1));
  assert.equal(phone.getResponderCount(alert.id), 0);
});

test("an alert and its cancel from one sender both get through", () => {
  const sender = new SimulatedPhone("S");
  const receiver = new SimulatedPhone("R");
  sender.connect(receiver);
  const alert = alertFrom("S");

  sender.broadcast(alert);
  const cancel = createCancel({ alert, senderId: "S" });
  sender.broadcast(cancel);

  assert.equal(receiver.alertLog.length, 1);
  assert.equal(receiver.alertLog[0].cancelledAt.getTime(), cancel.createdAt.getTime());
});
