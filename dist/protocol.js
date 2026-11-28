"use strict";
// Protocol message types and an in-memory phone relay simulation.
//
// Cancel deduplication uses the alert ID plus message type.
// Only the original sender may cancel an alert.
// Expiry uses each phone's local clock; clock correction remains a TODO.
// TODO: Faster ack delivery, ack authentication, and responder withdrawal.
Object.defineProperty(exports, "__esModule", { value: true });
exports.SimulatedPhone = exports.DEFAULT_HOP_LIMIT = void 0;
exports.generateMessageId = generateMessageId;
exports.createAlert = createAlert;
exports.createCancel = createCancel;
exports.createResponding = createResponding;
const ALERT_TTL_MS = 3 * 60 * 60 * 1000;
// fixed for the whole app; roughly 300 m on a dense site, more in open ground
exports.DEFAULT_HOP_LIMIT = 25;
function generateMessageId() {
    const bytes = globalThis.crypto.getRandomValues(new Uint8Array(8));
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
function createAlert(input) {
    const createdAt = new Date();
    return {
        id: generateMessageId(),
        type: "alert",
        senderId: input.senderId,
        lat: input.lat,
        lon: input.lon,
        emergencyType: input.emergencyType,
        createdAt,
        expiresAt: new Date(createdAt.getTime() + ALERT_TTL_MS),
        hopLimit: exports.DEFAULT_HOP_LIMIT,
    };
}
function createCancel(input) {
    if (input.senderId !== input.alert.senderId) {
        throw new Error("Only the original sender may cancel an alert");
    }
    const createdAt = new Date();
    return {
        id: input.alert.id,
        type: "cancel",
        senderId: input.senderId,
        lat: input.alert.lat,
        lon: input.alert.lon,
        emergencyType: input.alert.emergencyType,
        createdAt,
        expiresAt: new Date(createdAt.getTime() + ALERT_TTL_MS),
        hopLimit: exports.DEFAULT_HOP_LIMIT,
    };
}
function createResponding(input) {
    return {
        id: input.alert.id,
        type: "responding",
        senderId: input.responderId,
        lat: input.alert.lat,
        lon: input.alert.lon,
        emergencyType: input.alert.emergencyType,
        createdAt: new Date(),
        expiresAt: input.alert.expiresAt,
        hopLimit: exports.DEFAULT_HOP_LIMIT,
    };
}
class SimulatedPhone {
    id;
    alertLog = [];
    neighbors = new Set();
    seenMessages = new Map();
    clearedAlerts = new Map();
    respondersByAlert = new Map();
    constructor(id) {
        this.id = id;
    }
    connect(other) {
        this.neighbors.add(other);
        other.neighbors.add(this);
    }
    broadcast(message) {
        if (message.senderId !== this.id) {
            throw new Error("A phone can only originate messages from its own senderId");
        }
        const now = new Date();
        this.purgeExpired(now);
        if (message.expiresAt.getTime() <= now.getTime() ||
            ((message.type === "alert" || message.type === "responding") &&
                this.clearedAlerts.has(message.id)) ||
            !this.rememberMessage(message, now, false)) {
            return;
        }
        this.transmit(message);
    }
    receive(message) {
        const now = new Date();
        this.purgeExpired(now);
        if (message.expiresAt.getTime() <= now.getTime()) {
            return;
        }
        if ((message.type === "alert" || message.type === "responding") &&
            this.clearedAlerts.has(message.id)) {
            return;
        }
        if (message.hopLimit <= 0 || !this.rememberMessage(message, now, true)) {
            return;
        }
        if (message.hopLimit <= 1) {
            return;
        }
        this.transmit({ ...message, hopLimit: message.hopLimit - 1 });
    }
    purgeExpired(now = new Date()) {
        const nowMs = now.getTime();
        for (const [key, seenMessage] of this.seenMessages) {
            if (seenMessage.expiresAt <= nowMs) {
                this.seenMessages.delete(key);
            }
        }
        for (const [id, expiresAt] of this.clearedAlerts) {
            if (expiresAt <= nowMs) {
                this.clearedAlerts.delete(id);
            }
        }
        for (const [id, responderEntry] of this.respondersByAlert) {
            if (responderEntry.expiresAt <= nowMs) {
                this.respondersByAlert.delete(id);
            }
        }
    }
    getResponderCount(alertId) {
        this.purgeExpired();
        return this.respondersByAlert.get(alertId)?.responderIds.size ?? 0;
    }
    rememberMessage(message, now, allowHigherHopLimit) {
        const seenKey = message.type === "responding"
            ? `${message.id}:${message.type}:${message.senderId}`
            : `${message.id}:${message.type}`;
        const seenMessage = this.seenMessages.get(seenKey);
        if (seenMessage) {
            if (!allowHigherHopLimit || message.hopLimit <= seenMessage.maxHopLimit) {
                return false;
            }
            seenMessage.maxHopLimit = message.hopLimit;
            return true;
        }
        this.seenMessages.set(seenKey, {
            maxHopLimit: message.hopLimit,
            expiresAt: message.expiresAt.getTime(),
        });
        if (message.type === "alert") {
            this.alertLog.push({
                id: message.id,
                lat: message.lat,
                lon: message.lon,
                createdAt: message.createdAt,
                emergencyType: message.emergencyType,
                cancelledAt: null,
            });
        }
        else if (message.type === "cancel") {
            this.clearedAlerts.set(message.id, now.getTime() + ALERT_TTL_MS);
            const logEntry = this.alertLog.find((entry) => entry.id === message.id);
            if (logEntry) {
                logEntry.cancelledAt = message.createdAt;
            }
        }
        else {
            let responderEntry = this.respondersByAlert.get(message.id);
            if (!responderEntry) {
                responderEntry = {
                    responderIds: new Set(),
                    expiresAt: message.expiresAt.getTime(),
                };
                this.respondersByAlert.set(message.id, responderEntry);
            }
            responderEntry.responderIds.add(message.senderId);
        }
        return true;
    }
    transmit(message) {
        for (const neighbor of this.neighbors) {
            neighbor.receive(message);
        }
    }
}
exports.SimulatedPhone = SimulatedPhone;
