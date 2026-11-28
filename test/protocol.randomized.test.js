const assert = require("node:assert/strict");
const { after, test } = require("node:test");
const {
  DEFAULT_HOP_LIMIT,
  SimulatedPhone,
  createAlert,
  createCancel,
  createResponding,
} = require("../dist/protocol.js");

const SEED_COUNT = 200;
const FAKE_START = new Date("2025-01-01T00:00:00.000Z");
const ALERT_TTL_MS = 3 * 60 * 60 * 1000;

function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle(items, random) {
  for (let index = items.length - 1; index > 0; index--) {
    const otherIndex = Math.floor(random() * (index + 1));
    [items[index], items[otherIndex]] = [items[otherIndex], items[index]];
  }
  return items;
}

function makeRandomNetwork(seed, { interiorOrigin = false } = {}) {
  const random = mulberry32(seed);
  const count = 30 + (seed % 31);
  const phones = Array.from({ length: count }, (_, index) => new SimulatedPhone(`P${index}`));
  const adjacency = Array.from({ length: count }, () => new Set());
  const pathOrder = shuffle(Array.from({ length: count }, (_, index) => index), random);
  const edges = [];
  const edgeKeys = new Set();

  function addEdge(leftSlot, rightSlot) {
    const left = pathOrder[leftSlot];
    const right = pathOrder[rightSlot];
    const key = `${Math.min(left, right)}:${Math.max(left, right)}`;
    if (left === right || edgeKeys.has(key)) {
      return false;
    }

    edgeKeys.add(key);
    edges.push([left, right]);
    adjacency[left].add(right);
    adjacency[right].add(left);
    return true;
  }

  for (let slot = 0; slot < count - 1; slot++) {
    addEdge(slot, slot + 1);
  }

  const shortcutCount = 2 + Math.floor(random() * 3);
  let shortcutsAdded = 0;
  while (shortcutsAdded < shortcutCount) {
    const leftSlot = Math.floor(random() * count);
    const rightSlot = Math.floor(random() * count);
    if (Math.abs(leftSlot - rightSlot) <= 1) {
      continue;
    }
    if (addEdge(leftSlot, rightSlot)) {
      shortcutsAdded++;
    }
  }

  shuffle(edges, random);
  for (const [left, right] of edges) {
    phones[left].connect(phones[right]);
  }

  const originSlot = interiorOrigin
    ? 1 + Math.floor(random() * (count - 2))
    : Math.floor(random() * count);

  return {
    adjacency,
    count,
    originIndex: pathOrder[originSlot],
    pathOrder,
    phones,
    random,
  };
}

function makeImprovementNetwork(seed) {
  const random = mulberry32(seed);
  const count = 30 + (seed % 31);
  const phones = Array.from({ length: count }, (_, index) => new SimulatedPhone(`P${index}`));
  const adjacency = Array.from({ length: count }, () => new Set());
  const pathOrder = shuffle(Array.from({ length: count }, (_, index) => index), random);
  const edges = [];
  const edgeKeys = new Set();

  function addEdge(leftSlot, rightSlot) {
    const left = pathOrder[leftSlot];
    const right = pathOrder[rightSlot];
    const key = `${Math.min(left, right)}:${Math.max(left, right)}`;
    if (left === right || edgeKeys.has(key)) {
      return false;
    }

    edgeKeys.add(key);
    edges.push([left, right]);
    adjacency[left].add(right);
    adjacency[right].add(left);
    return true;
  }

  addEdge(0, 1);
  addEdge(1, 2);
  addEdge(2, 3);
  addEdge(0, 3);
  for (let slot = 3; slot < 27; slot++) {
    addEdge(slot, slot + 1);
  }

  for (let slot = 28; slot < count; slot++) {
    addEdge(0, slot);
  }
  const extraCount = count - 28;
  for (let index = 0; index < extraCount; index++) {
    for (let otherIndex = index + 1; otherIndex < extraCount; otherIndex++) {
      if (random() < 0.25) {
        addEdge(28 + index, 28 + otherIndex);
      }
    }
  }

  shuffle(edges, random);
  const firstOriginEdge = edges.findIndex(([left, right]) =>
    (left === pathOrder[0] && right === pathOrder[1]) ||
    (right === pathOrder[0] && left === pathOrder[1]),
  );
  const secondOriginEdge = edges.findIndex(([left, right]) =>
    (left === pathOrder[0] && right === pathOrder[3]) ||
    (right === pathOrder[0] && left === pathOrder[3]),
  );
  if (firstOriginEdge > secondOriginEdge) {
    [edges[firstOriginEdge], edges[secondOriginEdge]] = [
      edges[secondOriginEdge],
      edges[firstOriginEdge],
    ];
  }

  for (const [left, right] of edges) {
    phones[left].connect(phones[right]);
  }

  return {
    adjacency,
    count,
    originIndex: pathOrder[0],
    phones,
    targetIndex: pathOrder[27],
    betterCopyPhoneIndex: pathOrder[3],
  };
}

function bfsDistances(adjacency, originIndex) {
  const distances = Array(adjacency.length).fill(Infinity);
  const queue = [originIndex];
  distances[originIndex] = 0;

  for (let cursor = 0; cursor < queue.length; cursor++) {
    const current = queue[cursor];
    for (const neighbor of adjacency[current]) {
      if (distances[neighbor] === Infinity) {
        distances[neighbor] = distances[current] + 1;
        queue.push(neighbor);
      }
    }
  }

  return distances;
}

function alertFrom(senderId) {
  return createAlert({
    senderId,
    lat: 1.2,
    lon: 3.4,
    emergencyType: "test",
  });
}

function hasAlert(phone, alertId) {
  return phone.alertLog.some((entry) => entry.id === alertId);
}

function withSeed(seed, invariant, run) {
  try {
    run();
  } catch (error) {
    const detail = `seed=${seed} invariant=${invariant}`;
    console.error(detail);
    throw new Error(`${detail}: ${error.message}`, { cause: error });
  }
}

function fakeTime(t) {
  t.mock.timers.enable({ apis: ["Date"], now: FAKE_START });
}

function instrumentAlertTransmissions(phones, alertId) {
  const counts = new Map(phones.map((phone) => [phone.id, 0]));

  for (const phone of phones) {
    const originalTransmit = phone.transmit;
    phone.transmit = function (message) {
      if (message.id === alertId && message.type === "alert") {
        const nextCount = counts.get(phone.id) + 1;
        counts.set(phone.id, nextCount);
        if (nextCount > DEFAULT_HOP_LIMIT) {
          throw new Error(`phone=${phone.id} transmitted the alert more than ${DEFAULT_HOP_LIMIT} times`);
        }
      }
      return originalTransmit.call(this, message);
    };
  }

  return counts;
}

function installRuntimeMutation(name) {
  const prototype = SimulatedPhone.prototype;

  if (name === "M1") {
    const originalReceive = prototype.receive;
    prototype.receive = function (message) {
      if (message.type !== "alert") {
        return originalReceive.call(this, message);
      }
      const originalHas = this.clearedAlerts.has;
      this.clearedAlerts.has = () => false;
      try {
        return originalReceive.call(this, message);
      } finally {
        this.clearedAlerts.has = originalHas;
      }
    };
    return () => {
      prototype.receive = originalReceive;
    };
  }

  if (name === "M2") {
    const originalRememberMessage = prototype.rememberMessage;
    prototype.rememberMessage = function (message, now) {
      return originalRememberMessage.call(this, message, now, false);
    };
    return () => {
      prototype.rememberMessage = originalRememberMessage;
    };
  }

  if (name === "M3" || name === "M4") {
    const originalRememberMessage = prototype.rememberMessage;
    prototype.rememberMessage = function (message, now, allowHigherHopLimit) {
      const seenMessages = this.seenMessages;
      if (!seenMessages.__runtimeKeyMutation) {
        const originalGet = seenMessages.get.bind(seenMessages);
        const originalSet = seenMessages.set.bind(seenMessages);
        const normalize = name === "M3"
          ? (key) => String(key).split(":")[0]
          : (key) => {
              const parts = String(key).split(":");
              return parts[1] === "responding" ? `${parts[0]}:${parts[1]}` : key;
            };
        seenMessages.get = (key) => originalGet(normalize(key));
        seenMessages.set = (key, value) => originalSet(normalize(key), value);
        Object.defineProperty(seenMessages, "__runtimeKeyMutation", { value: true });
      }
      return originalRememberMessage.call(this, message, now, allowHigherHopLimit);
    };
    return () => {
      prototype.rememberMessage = originalRememberMessage;
    };
  }

  if (name === "M5") {
    const originalPurgeExpired = prototype.purgeExpired;
    prototype.purgeExpired = function () {};
    return () => {
      prototype.purgeExpired = originalPurgeExpired;
    };
  }

  if (name === "M6") {
    const originalReceive = prototype.receive;
    prototype.receive = function (message) {
      const hadOwnTransmit = Object.prototype.hasOwnProperty.call(this, "transmit");
      const previousTransmit = this.transmit;
      this.transmit = function (relayedMessage) {
        return previousTransmit.call(this, {
          ...relayedMessage,
          hopLimit: relayedMessage.hopLimit + 1,
        });
      };
      try {
        return originalReceive.call(this, message);
      } finally {
        if (hadOwnTransmit) {
          this.transmit = previousTransmit;
        } else {
          delete this.transmit;
        }
      }
    };
    return () => {
      prototype.receive = originalReceive;
    };
  }

  return null;
}

const restoreRuntimeMutation = installRuntimeMutation(process.env.RELIEF_ALERT_MUTATION);
if (restoreRuntimeMutation) {
  after(restoreRuntimeMutation);
}

test("I1 Reach, no faults", (t) => {
  fakeTime(t);
  let sawPhoneBeyondLimit = false;

  for (let seed = 1; seed <= SEED_COUNT; seed++) {
    withSeed(seed, "I1 Reach, no faults", () => {
      const network = makeRandomNetwork(seed);
      const distances = bfsDistances(network.adjacency, network.originIndex);
      const origin = network.phones[network.originIndex];
      const alert = alertFrom(origin.id);

      if (distances.some((distance) => distance > DEFAULT_HOP_LIMIT)) {
        sawPhoneBeyondLimit = true;
      }
      origin.broadcast(alert);

      for (let index = 0; index < network.count; index++) {
        const expected = distances[index] <= DEFAULT_HOP_LIMIT;
        assert.equal(
          hasAlert(network.phones[index], alert.id),
          expected,
          `phone=${network.phones[index].id} BFS distance=${distances[index]}`,
        );
      }
    });
  }

  assert.ok(sawPhoneBeyondLimit, "the seed set must exercise phones beyond the hop limit");
});

test("I2 Safety, with 30% of deliveries randomly dropped", (t) => {
  fakeTime(t);

  for (let seed = 1; seed <= SEED_COUNT; seed++) {
    withSeed(seed, "I2 Safety, with 30% of deliveries randomly dropped", () => {
      const network = makeRandomNetwork(seed);
      const distances = bfsDistances(network.adjacency, network.originIndex);
      const origin = network.phones[network.originIndex];
      const alert = alertFrom(origin.id);
      const dropRandom = mulberry32(seed ^ 0xa5a5a5a5);

      for (const phone of network.phones) {
        const originalReceive = phone.receive;
        phone.receive = function (message) {
          if (dropRandom() < 0.3) {
            return;
          }
          return originalReceive.call(this, message);
        };
      }

      origin.broadcast(alert);
      for (let index = 0; index < network.count; index++) {
        if (hasAlert(network.phones[index], alert.id)) {
          assert.ok(
            distances[index] <= DEFAULT_HOP_LIMIT,
            `phone=${network.phones[index].id} BFS distance=${distances[index]}`,
          );
        }
      }
    });
  }
});

test("I3 Termination and bounds", (t) => {
  fakeTime(t);

  for (let seed = 1; seed <= SEED_COUNT; seed++) {
    withSeed(seed, "I3 Termination and bounds", () => {
      const network = makeRandomNetwork(seed);
      const origin = network.phones[network.originIndex];
      const alert = alertFrom(origin.id);
      const counts = instrumentAlertTransmissions(network.phones, alert.id);

      origin.broadcast(alert);

      const total = [...counts.values()].reduce((sum, count) => sum + count, 0);
      assert.ok(Number.isFinite(total));
      for (const [phoneId, count] of counts) {
        assert.ok(count <= DEFAULT_HOP_LIMIT, `phone=${phoneId} transmissions=${count}`);
      }
    });
  }
});

test("I4 No resurrection", (t) => {
  fakeTime(t);

  for (let seed = 1; seed <= SEED_COUNT; seed++) {
    withSeed(seed, "I4 No resurrection", () => {
      const network = makeRandomNetwork(seed, { interiorOrigin: true });
      const origin = network.phones[network.originIndex];
      const originNeighbors = [...network.adjacency[network.originIndex]];
      const missedPhone = network.phones[originNeighbors[0]];
      const alert = alertFrom(origin.id);
      const originalReceive = missedPhone.receive;

      missedPhone.receive = function (message) {
        if (message.id === alert.id && message.type === "alert") {
          return;
        }
        return originalReceive.call(this, message);
      };
      origin.broadcast(alert);
      missedPhone.receive = originalReceive;

      assert.equal(hasAlert(missedPhone, alert.id), false);
      const alertSeenBeforeCancel = network.phones.filter((phone) => hasAlert(phone, alert.id));
      const cancel = createCancel({ alert, senderId: origin.id });
      origin.broadcast(cancel);

      const cancelRecipients = network.phones.filter((phone) =>
        phone.clearedAlerts.has(alert.id),
      );
      assert.ok(cancelRecipients.includes(missedPhone), "the missed-alert neighbor must receive cancel");
      assert.ok(alertSeenBeforeCancel.some((phone) =>
        phone.alertLog.some((entry) => entry.id === alert.id && entry.cancelledAt !== null),
      ));

      const replayRandom = mulberry32(seed ^ 0x3c6ef372);
      const replayTargets = network.phones.filter(
        (phone) => cancelRecipients.includes(phone) || replayRandom() < 0.5,
      );
      shuffle(replayTargets, replayRandom);
      for (const phone of replayTargets) {
        phone.receive(alert);
      }

      for (const phone of cancelRecipients) {
        assert.equal(
          phone.alertLog.some((entry) => entry.id === alert.id && entry.cancelledAt === null),
          false,
          `phone=${phone.id} gained an uncancelled alert log`,
        );
      }
    });
  }
});

test("I5 Counts", (t) => {
  fakeTime(t);

  for (let seed = 1; seed <= SEED_COUNT; seed++) {
    withSeed(seed, "I5 Counts", () => {
      const network = makeRandomNetwork(seed);
      const distances = bfsDistances(network.adjacency, network.originIndex);
      const sender = network.phones[network.originIndex];
      const alert = alertFrom(sender.id);
      const responderIndexes = distances
        .map((distance, index) => ({ distance, index }))
        .filter(({ distance, index }) =>
          index !== network.originIndex && distance <= DEFAULT_HOP_LIMIT,
        )
        .map(({ index }) => index);
      sender.broadcast(alert);

      const acknowledgements = [];
      for (const index of responderIndexes) {
        const responder = network.phones[index];
        const acknowledgement = createResponding({ alert, responderId: responder.id });
        acknowledgements.push(acknowledgement);
        responder.broadcast(acknowledgement);
      }
      for (const acknowledgement of acknowledgements) {
        sender.receive(acknowledgement);
        sender.receive(acknowledgement);
      }

      assert.equal(sender.getResponderCount(alert.id), responderIndexes.length);

      const cancelledAlert = alertFrom(sender.id);
      sender.broadcast(createCancel({ alert: cancelledAlert, senderId: sender.id }));
      let cancelledAckTransmissions = 0;
      for (const phone of network.phones) {
        const originalTransmit = phone.transmit;
        phone.transmit = function (message) {
          if (message.id === cancelledAlert.id && message.type === "responding") {
            cancelledAckTransmissions++;
          }
          return originalTransmit.call(this, message);
        };
      }

      for (const index of responderIndexes) {
        const responder = network.phones[index];
        responder.broadcast(
          createResponding({ alert: cancelledAlert, responderId: responder.id }),
        );
      }

      assert.equal(sender.getResponderCount(cancelledAlert.id), 0);
      assert.equal(cancelledAckTransmissions, 0);
    });
  }
});

test("I6 One log entry per alert per phone", (t) => {
  fakeTime(t);

  for (let seed = 1; seed <= SEED_COUNT; seed++) {
    withSeed(seed, "I6 One log entry per alert per phone", () => {
      const network = makeImprovementNetwork(seed);
      const origin = network.phones[network.originIndex];
      const alert = alertFrom(origin.id);
      const counts = instrumentAlertTransmissions(network.phones, alert.id);

      origin.broadcast(alert);

      assert.ok(
        counts.get(network.phones[network.betterCopyPhoneIndex].id) > 1,
        "the better-copy phone must re-relay",
      );
      assert.ok(hasAlert(network.phones[network.targetIndex], alert.id));
      for (const phone of network.phones) {
        assert.ok(
          phone.alertLog.filter((entry) => entry.id === alert.id).length <= 1,
          `phone=${phone.id} has duplicate alert-log entries`,
        );
      }
    });
  }
});

test("I7 Expiry", (t) => {
  fakeTime(t);

  for (let seed = 1; seed <= SEED_COUNT; seed++) {
    withSeed(seed, "I7 Expiry", () => {
      const network = makeRandomNetwork(seed);
      const sender = network.phones[network.originIndex];
      const alert = alertFrom(sender.id);
      sender.broadcast(alert);

      const responderIndex = [...network.adjacency[network.originIndex]][0];
      const responder = network.phones[responderIndex];
      responder.broadcast(createResponding({ alert, responderId: responder.id }));
      sender.broadcast(createCancel({ alert, senderId: sender.id }));

      const millisecondsToExpiry = alert.expiresAt.getTime() - Date.now() + 1;
      t.mock.timers.tick(millisecondsToExpiry);
      for (const phone of network.phones) {
        phone.purgeExpired();
        assert.equal(phone.seenMessages.size, 0, `phone=${phone.id} seen-list`);
        assert.equal(phone.clearedAlerts.size, 0, `phone=${phone.id} clear-list`);
        assert.equal(phone.respondersByAlert.size, 0, `phone=${phone.id} responder entries`);
      }
    });
  }
});
