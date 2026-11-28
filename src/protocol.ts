// Protocol message types and an in-memory phone relay simulation.
//
// Cancel deduplication uses the alert ID plus message type.
// Only the original sender may cancel an alert.
// Expiry uses each phone's local clock; clock correction remains a TODO.
// TODO: Faster ack delivery, ack authentication, and responder withdrawal.

export type MessageId = string;

const ALERT_TTL_MS = 3 * 60 * 60 * 1000;
// fixed for the whole app; roughly 300 m on a dense site, more in open ground
export const DEFAULT_HOP_LIMIT = 25;

export function generateMessageId(): MessageId {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(8));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export interface CreateAlertInput {
  senderId: string;
  lat: number;
  lon: number;
  emergencyType: string;
}

export interface CreateCancelInput {
  alert: AlertMessage;
  senderId: string;
}

export interface CreateRespondingInput {
  alert: AlertMessage;
  responderId: string;
}

export interface AlertLogEntry {
  id: MessageId;
  lat: number;
  lon: number;
  createdAt: Date;
  emergencyType: string;
  cancelledAt: Date | null;
}

interface MessageFields {
  id: MessageId;
  senderId: string;
  lat: number;
  lon: number;
  emergencyType: string;
  createdAt: Date;
  expiresAt: Date;
  hopLimit: number;
}

interface SeenMessage {
  maxHopLimit: number;
  expiresAt: number;
}

interface ResponderEntry {
  responderIds: Set<string>;
  expiresAt: number;
}

export type AlertMessage = MessageFields & { type: "alert" };
export type CancelMessage = MessageFields & { type: "cancel" };
export type RespondingMessage = MessageFields & { type: "responding" };
export type ProtocolMessage = AlertMessage | CancelMessage | RespondingMessage;

export function createAlert(input: CreateAlertInput): AlertMessage {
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
    hopLimit: DEFAULT_HOP_LIMIT,
  };
}

export function createCancel(input: CreateCancelInput): CancelMessage {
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
    hopLimit: DEFAULT_HOP_LIMIT,
  };
}

export function createResponding(input: CreateRespondingInput): RespondingMessage {
  return {
    id: input.alert.id,
    type: "responding",
    senderId: input.responderId,
    lat: input.alert.lat,
    lon: input.alert.lon,
    emergencyType: input.alert.emergencyType,
    createdAt: new Date(),
    expiresAt: input.alert.expiresAt,
    hopLimit: DEFAULT_HOP_LIMIT,
  };
}

export class SimulatedPhone {
  readonly alertLog: AlertLogEntry[] = [];
  private readonly neighbors = new Set<SimulatedPhone>();
  private readonly seenMessages = new Map<string, SeenMessage>();
  private readonly clearedAlerts = new Map<MessageId, number>();
  private readonly respondersByAlert = new Map<MessageId, ResponderEntry>();

  constructor(readonly id: string) {}

  connect(other: SimulatedPhone): void {
    this.neighbors.add(other);
    other.neighbors.add(this);
  }

  broadcast(message: ProtocolMessage): void {
    if (message.senderId !== this.id) {
      throw new Error("A phone can only originate messages from its own senderId");
    }

    const now = new Date();
    this.purgeExpired(now);
    if (
      message.expiresAt.getTime() <= now.getTime() ||
      ((message.type === "alert" || message.type === "responding") &&
        this.clearedAlerts.has(message.id)) ||
      !this.rememberMessage(message, now, false)
    ) {
      return;
    }

    this.transmit(message);
  }

  receive(message: ProtocolMessage): void {
    const now = new Date();
    this.purgeExpired(now);
    if (message.expiresAt.getTime() <= now.getTime()) {
      return;
    }
    if (
      (message.type === "alert" || message.type === "responding") &&
      this.clearedAlerts.has(message.id)
    ) {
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

  purgeExpired(now: Date = new Date()): void {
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

  getResponderCount(alertId: MessageId): number {
    this.purgeExpired();
    return this.respondersByAlert.get(alertId)?.responderIds.size ?? 0;
  }

  private rememberMessage(
    message: ProtocolMessage,
    now: Date,
    allowHigherHopLimit: boolean,
  ): boolean {
    const seenKey =
      message.type === "responding"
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
    } else if (message.type === "cancel") {
      this.clearedAlerts.set(message.id, now.getTime() + ALERT_TTL_MS);
      const logEntry = this.alertLog.find((entry) => entry.id === message.id);
      if (logEntry) {
        logEntry.cancelledAt = message.createdAt;
      }
    } else {
      let responderEntry = this.respondersByAlert.get(message.id);
      if (!responderEntry) {
        responderEntry = {
          responderIds: new Set<string>(),
          expiresAt: message.expiresAt.getTime(),
        };
        this.respondersByAlert.set(message.id, responderEntry);
      }
      responderEntry.responderIds.add(message.senderId);
    }

    return true;
  }

  private transmit(message: ProtocolMessage): void {
    for (const neighbor of this.neighbors) {
      neighbor.receive(message);
    }
  }
}
